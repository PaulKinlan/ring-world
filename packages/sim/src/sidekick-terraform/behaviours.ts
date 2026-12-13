// Deterministic `terraform` and `dig_down` behaviour state machine for `sim-sidekick-terraform` (#4876, design 39).
import { normalisePos, type RingPos, type SidekickEvent, type SidekickTask } from '@arcward/core';
import type { RingContext, VolumeBrushOp, VolumeChunkKey, VolumeStore } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import type { DigEditLog } from '../digging/edit-log.ts';
import { sanitizeFillMaterial } from '../digging/state.ts';
import {
  buildStrokePlan,
  isDroneWithinReach,
  isFiniteRingPos,
  isProtectedTerraformArea,
  sampleSurfaceHeightM,
} from './guards.ts';
import {
  type ActiveTerraformRuntime,
  SIDEKICK_CADENCE_TICKS,
  SIDEKICK_DIG_DOWN_MAX_DEPTH_M,
  SIDEKICK_DIG_DOWN_RADIUS_M,
  SIDEKICK_DIG_DOWN_STEP_H,
  SIDEKICK_MAX_AREA_OPS,
  SIDEKICK_MAX_RADIUS_M,
  SIDEKICK_MAX_STROKE_RADIUS_M,
  SIDEKICK_MIN_RADIUS_M,
  SIDEKICK_STALL_LIMIT,
  type SidekickDronePose,
  type SidekickTargetResolver,
  type SidekickTerraformStepOutcome,
  type SidekickTerraformTask,
  type TerraformStrokeExecutor,
} from './types.ts';
import { formatSidekickAuthor, isValidSidekickIdentifier } from './undo.ts';

const EMPTY_TOUCHED: readonly VolumeChunkKey[] = [];
const FLATTEN_CONVERGENCE_EPS_M = 0.18;
const MAX_FLATTEN_PASSES = 3;

function makeEvent(
  task: SidekickTask,
  event: SidekickEvent['event'],
  reason: SidekickEvent['reason'],
): SidekickEvent {
  return {
    ownerId: task.ownerId,
    sidekick: task.sidekick,
    taskId: task.id,
    commandId: task.commandId,
    event,
    reason,
  };
}

function isFlattenConverged(
  ctx: RingContext,
  store: VolumeStore,
  plan: readonly RingPos[],
  targetHM: number,
): boolean {
  for (let i = 0; i < plan.length; i++) {
    const pt = plan[i] as RingPos;
    if (Math.abs(sampleSurfaceHeightM(ctx, store, pt) - targetHM) > FLATTEN_CONVERGENCE_EPS_M) {
      return false;
    }
  }
  return true;
}

/** Validates a `terraform` or `dig_down` task and constructs its deterministic runtime cursor. */
export function startSidekickTerraformTask(
  ctx: RingContext,
  store: VolumeStore,
  sessionOwnerId: string | null,
  drone: SidekickDronePose,
  task: SidekickTask,
  resolve: SidekickTargetResolver,
  opts?: {
    readonly featureSource?: FeatureSource | null;
    readonly spawnAnchor?: Readonly<RingPos> | null;
  },
): { readonly runtime: ActiveTerraformRuntime | null; readonly rejected?: SidekickEvent } {
  if (!isValidSidekickIdentifier(sessionOwnerId) || task?.ownerId !== sessionOwnerId) {
    return { runtime: null, rejected: makeEvent(task, 'refused', 'owner') };
  }
  const agent = formatSidekickAuthor(sessionOwnerId, task.sidekick);
  if (!agent || !isValidSidekickIdentifier(task.id) || !isValidSidekickIdentifier(task.commandId)) {
    return { runtime: null, rejected: makeEvent(task, 'refused', 'invalid') };
  }
  const b = task.behaviour;
  if (!b || (b.kind !== 'terraform' && b.kind !== 'dig_down')) {
    return { runtime: null, rejected: makeEvent(task, 'refused', 'invalid') };
  }

  let checkRadiusM = SIDEKICK_DIG_DOWN_RADIUS_M;
  if (b.kind === 'terraform') {
    if (
      !Number.isFinite(b.radiusM) ||
      b.radiusM < SIDEKICK_MIN_RADIUS_M ||
      b.radiusM > SIDEKICK_MAX_RADIUS_M ||
      (b.shape !== 'dig' && b.shape !== 'fill' && b.shape !== 'flatten' && b.shape !== 'smooth')
    ) {
      return { runtime: null, rejected: makeEvent(task, 'refused', 'invalid') };
    }
    checkRadiusM = b.radiusM;
  } else if (
    !Number.isFinite(b.depthM) ||
    b.depthM <= 0 ||
    b.depthM > SIDEKICK_DIG_DOWN_MAX_DEPTH_M
  ) {
    return { runtime: null, rejected: makeEvent(task, 'refused', 'invalid') };
  }

  const resolved = resolve(b.kind === 'terraform' ? b.area : b.at);
  if (!isFiniteRingPos(resolved)) {
    return { runtime: null, rejected: makeEvent(task, 'blocked', 'unresolved') };
  }
  const target = normalisePos(resolved, ctx.spec.circumferenceM);

  if (isProtectedTerraformArea(ctx, target, checkRadiusM, opts)) {
    return { runtime: null, rejected: makeEvent(task, 'refused', 'protected') };
  }
  if (!isDroneWithinReach(drone, target, ctx.spec)) {
    return { runtime: null, rejected: makeEvent(task, 'stuck', 'unreachable') };
  }

  const surfaceH = sampleSurfaceHeightM(ctx, store, target);
  const strokeRadiusM =
    b.kind === 'terraform'
      ? Math.min(b.radiusM, SIDEKICK_MAX_STROKE_RADIUS_M)
      : SIDEKICK_DIG_DOWN_RADIUS_M;
  const strokePlan =
    b.kind === 'terraform' ? buildStrokePlan(ctx, { ...target, h: surfaceH }, b.radiusM) : [target];

  let targetHM = surfaceH;
  if (b.kind === 'terraform' && b.shape === 'flatten') {
    let sum = 0;
    for (let i = 0; i < strokePlan.length; i++) {
      sum += sampleSurfaceHeightM(ctx, store, strokePlan[i] as RingPos);
    }
    targetHM = sum / Math.max(1, strokePlan.length);
  }

  const bottomH = b.kind === 'dig_down' ? surfaceH - b.depthM : surfaceH;
  return {
    runtime: {
      task: task as SidekickTerraformTask,
      agent,
      target,
      strokeRadiusM,
      strokePlan,
      targetHM,
      bottomH,
      currentH: b.kind === 'dig_down' ? surfaceH - SIDEKICK_DIG_DOWN_STEP_H * 0.5 : targetHM,
      stepIndex: 0,
      passCount: 0,
      opsExecuted: 0,
      ticksUntilStroke: 0,
      noProgressCount: 0,
      opSeq: 1,
    },
  };
}

function buildNextOp(
  ctx: RingContext,
  store: VolumeStore,
  runtime: ActiveTerraformRuntime,
  opts?: {
    readonly featureSource?: FeatureSource | null;
    readonly spawnAnchor?: Readonly<RingPos> | null;
  },
): VolumeBrushOp | null {
  const b = runtime.task.behaviour;
  if (b.kind === 'dig_down') {
    const strokePos: RingPos = {
      ts0: runtime.target.ts0,
      s: runtime.target.s,
      u: runtime.target.u,
      h: runtime.currentH,
    };
    if (isProtectedTerraformArea(ctx, strokePos, runtime.strokeRadiusM, opts)) return null;
    return { kind: 'dig', centre: strokePos, radiusM: runtime.strokeRadiusM, strength: 1 };
  }

  const pt = runtime.strokePlan[runtime.stepIndex] as RingPos;
  const h = b.shape === 'flatten' ? runtime.targetHM : sampleSurfaceHeightM(ctx, store, pt);
  const strokePos: RingPos = { ts0: pt.ts0, s: pt.s, u: pt.u, h };
  if (isProtectedTerraformArea(ctx, strokePos, runtime.strokeRadiusM, opts)) return null;

  if (b.shape === 'fill') {
    return {
      kind: 'fill',
      centre: strokePos,
      radiusM: runtime.strokeRadiusM,
      strength: 1,
      material: sanitizeFillMaterial(ctx, ctx.materialIds.sand),
    };
  }
  if (b.shape === 'flatten') {
    return {
      kind: 'flatten',
      centre: strokePos,
      radiusM: runtime.strokeRadiusM,
      strength: 1,
      targetHM: runtime.targetHM,
    };
  }
  return { kind: b.shape, centre: strokePos, radiusM: runtime.strokeRadiusM, strength: 1 };
}

/** Creates a `TerraformStrokeExecutor` backed directly by `DigEditLog.applyEdit`. */
export function digLogStrokeExecutor(
  ctx: RingContext,
  store: VolumeStore,
  log: DigEditLog,
  tick: number,
): TerraformStrokeExecutor {
  return (op, authorOpts) => {
    const { entry, result } = log.applyEdit(ctx, store, op, tick, authorOpts);
    return {
      applied: entry !== null,
      reason: entry ? undefined : 'no-change',
      result,
    };
  };
}

/** Advances one active `terraform` or `dig_down` task by one sim tick (`<= 1` stroke per cadence). */
export function stepSidekickTerraformRuntime(
  ctx: RingContext,
  store: VolumeStore,
  executor: TerraformStrokeExecutor | DigEditLog,
  runtime: ActiveTerraformRuntime,
  drone: SidekickDronePose,
  tick: number,
  opts?: {
    readonly featureSource?: FeatureSource | null;
    readonly spawnAnchor?: Readonly<RingPos> | null;
  },
): SidekickTerraformStepOutcome {
  if (!isDroneWithinReach(drone, runtime.target, ctx.spec)) {
    return {
      status: 'stuck',
      reason: 'unreachable',
      opsExecuted: runtime.opsExecuted,
      event: makeEvent(runtime.task, 'stuck', 'unreachable'),
      touched: EMPTY_TOUCHED,
    };
  }

  if (runtime.ticksUntilStroke > 0) {
    runtime.ticksUntilStroke--;
    return { status: 'active', opsExecuted: runtime.opsExecuted, touched: EMPTY_TOUCHED };
  }
  runtime.ticksUntilStroke = SIDEKICK_CADENCE_TICKS - 1;

  const b = runtime.task.behaviour;
  if (runtime.opsExecuted >= SIDEKICK_MAX_AREA_OPS) {
    const isFlatten = b.kind === 'terraform' && b.shape === 'flatten';
    return {
      status: isFlatten ? 'done' : 'stuck',
      reason: isFlatten ? 'completed' : 'budget',
      opsExecuted: runtime.opsExecuted,
      event: makeEvent(
        runtime.task,
        isFlatten ? 'done' : 'stuck',
        isFlatten ? 'completed' : 'budget',
      ),
      touched: EMPTY_TOUCHED,
    };
  }

  const op = buildNextOp(ctx, store, runtime, opts);
  if (!op) {
    return {
      status: 'blocked',
      reason: 'protected',
      opsExecuted: runtime.opsExecuted,
      event: makeEvent(runtime.task, 'blocked', 'protected'),
      touched: EMPTY_TOUCHED,
    };
  }

  const runStroke =
    typeof executor === 'function' ? executor : digLogStrokeExecutor(ctx, store, executor, tick);
  const stroke = runStroke(op, {
    author: runtime.agent.author,
    authorKind: 'agent',
    taskId: runtime.task.id,
    opId: `${runtime.task.id}:op:${runtime.opSeq++}`,
  });

  if (!stroke.applied) {
    if (stroke.reason === 'out-of-reach') {
      return {
        status: 'stuck',
        reason: 'unreachable',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'stuck', 'unreachable'),
        touched: EMPTY_TOUCHED,
      };
    }
    if (stroke.reason === 'protected-zone' || stroke.reason === 'option-b-window') {
      return {
        status: 'blocked',
        reason: 'protected',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'blocked', 'protected'),
        touched: EMPTY_TOUCHED,
      };
    }
  }

  runtime.opsExecuted++;
  const touched = stroke.result?.touched ?? EMPTY_TOUCHED;
  const hitFoundation = stroke.result?.hitFoundation ?? false;

  if (b.kind === 'dig_down') {
    if (hitFoundation && runtime.currentH > runtime.bottomH + 0.1) {
      return {
        status: 'blocked',
        reason: 'protected',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'blocked', 'protected'),
        touched,
      };
    }
    runtime.noProgressCount = touched.length === 0 ? runtime.noProgressCount + 1 : 0;
    if (runtime.noProgressCount >= SIDEKICK_STALL_LIMIT) {
      return {
        status: 'stuck',
        reason: 'unreachable',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'stuck', 'unreachable'),
        touched,
      };
    }
    if (runtime.currentH <= runtime.bottomH) {
      return {
        status: 'done',
        reason: 'completed',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'done', 'completed'),
        touched,
      };
    }
    runtime.currentH = Math.max(runtime.bottomH, runtime.currentH - SIDEKICK_DIG_DOWN_STEP_H);
    return { status: 'active', opsExecuted: runtime.opsExecuted, touched };
  }

  runtime.noProgressCount = touched.length === 0 ? runtime.noProgressCount + 1 : 0;
  runtime.stepIndex++;
  if (runtime.stepIndex >= runtime.strokePlan.length) {
    runtime.stepIndex = 0;
    runtime.passCount++;
    const finishedFlatten =
      b.shape === 'flatten' &&
      (isFlattenConverged(ctx, store, runtime.strokePlan, runtime.targetHM) ||
        runtime.passCount >= MAX_FLATTEN_PASSES ||
        runtime.noProgressCount >= runtime.strokePlan.length);
    if (b.shape !== 'flatten' || finishedFlatten) {
      return {
        status: 'done',
        reason: 'completed',
        opsExecuted: runtime.opsExecuted,
        event: makeEvent(runtime.task, 'done', 'completed'),
        touched,
      };
    }
  } else if (runtime.noProgressCount >= SIDEKICK_STALL_LIMIT && b.shape !== 'flatten') {
    return {
      status: 'stuck',
      reason: 'unreachable',
      opsExecuted: runtime.opsExecuted,
      event: makeEvent(runtime.task, 'stuck', 'unreachable'),
      touched,
    };
  }

  return { status: 'active', opsExecuted: runtime.opsExecuted, touched };
}
