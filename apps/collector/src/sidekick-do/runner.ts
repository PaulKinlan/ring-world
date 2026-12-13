// Deterministic server-side sidekick stepping and op-log replay using public `@arcward/sim`
// and `@arcward/worldgen` seams (`docs/tasks/collector-sidekick-do.md`, Design 39 §7).
import {
  deltaPosS,
  type Ground,
  normalisePos,
  type RingPos,
  type RingSpec,
  type SidekickEvent,
  type SidekickRef,
  type SidekickSnapshot,
  type SidekickState,
  type SidekickTask,
} from '@arcward/core';
import {
  DigEditLog,
  exportDigSnapshot,
  importDigSnapshot,
  isDigPosOnOptionBWindow,
  MAX_DIG_RADIUS_M,
  MIN_DIG_RADIUS_M,
} from '@arcward/sim';
import {
  createVolumeStore,
  groundFor,
  groundWithVolume,
  type RingContext,
  ringContext,
  type VolumeBrushOp,
  type VolumeStore,
} from '@arcward/worldgen';
import { packAreaEditsBinary, unpackAreaEditsBinary } from './codec.ts';
import {
  SIDEKICK_DO_MAX_STEP_TICKS,
  type SidekickRecordedOp,
  type SidekickResolvedRefsMap,
  type SidekickStopReason,
} from './types.ts';

export interface ActiveTaskCursor {
  readonly taskId: string;
  readonly stepIndex: number;
  readonly targetHM: number | null;
  readonly targetPos: RingPos;
}

export interface RunnerStepBudget {
  readonly maxOps: number;
  readonly maxTicks?: number;
}

export interface RunnerStepResult {
  readonly opsEmitted: readonly SidekickRecordedOp[];
  readonly eventsEmitted: readonly SidekickEvent[];
  readonly finished: boolean;
  readonly stopReason: SidekickStopReason;
}

const DEFAULT_SIDEKICK_FLIGHT_STEP_M = 12;
const ARRIVAL_EPS_M = 1.5;
const DIG_DOWN_STEP_M = 1.25;

/** Deterministic ring distance between two positions on `circumferenceM`. */
function distanceOnRingM(a: RingPos, b: RingPos, circumferenceM: number): number {
  const ds = deltaPosS(a, b, circumferenceM);
  const du = b.u - a.u;
  const dh = b.h - a.h;
  return Math.hypot(ds, du, dh);
}

/** Deterministic brush offsets around `(s, u)` covering a circular `radiusM` cleanly. */
function buildTerraformSamplePoints(
  centre: RingPos,
  radiusM: number,
  circumferenceM: number,
): RingPos[] {
  const clampedR = Math.max(MIN_DIG_RADIUS_M, Math.min(8, radiusM));
  const points: RingPos[] = [normalisePos(centre, circumferenceM)];
  if (clampedR > 1.75) {
    const ringDist = Math.min(clampedR * 0.55, 3.2);
    const dirs: readonly [number, number][] = [
      [ringDist, 0],
      [0, ringDist],
      [-ringDist, 0],
      [0, -ringDist],
    ];
    for (const [ds, du] of dirs) {
      points.push(
        normalisePos(
          { ts0: centre.ts0, s: centre.s + ds, u: centre.u + du, h: centre.h },
          circumferenceM,
        ),
      );
    }
  }
  return points;
}

function buildDigDownSamplePoints(
  centre: RingPos,
  depthM: number,
  circumferenceM: number,
): RingPos[] {
  const safeDepth = Math.max(0.5, Math.min(24, depthM));
  const steps = Math.max(1, Math.min(16, Math.ceil(safeDepth / DIG_DOWN_STEP_M)));
  const points: RingPos[] = [];
  for (let i = 0; i < steps; i++) {
    const d = Math.min(safeDepth, (i + 1) * (safeDepth / steps));
    points.push(
      normalisePos({ ts0: centre.ts0, s: centre.s, u: centre.u, h: centre.h - d }, circumferenceM),
    );
  }
  return points;
}

function resolveRefPosition(
  ref: SidekickRef,
  fallbackPos: RingPos,
  resolvedRefs: SidekickResolvedRefsMap,
  circumferenceM: number,
): RingPos | null {
  const explicit = Object.hasOwn(resolvedRefs, ref) ? resolvedRefs[ref] : undefined;
  if (explicit) return normalisePos(explicit, circumferenceM);
  if (ref === '@player' || ref === '@target') {
    return normalisePos(fallbackPos, circumferenceM);
  }
  return null;
}

/** Compares two ArrayBuffers byte-for-byte. */
export function bytesEqualArrayBuffer(a: ArrayBuffer, b: ArrayBuffer): boolean {
  if (a.byteLength !== b.byteLength) return false;
  const va = new Uint8Array(a);
  const vb = new Uint8Array(b);
  for (let i = 0; i < va.length; i++) {
    if (va[i] !== vb[i]) return false;
  }
  return true;
}

/** Deterministic runner advancing a sidekick snapshot in bounded CPU/op slices. */
export class SidekickRunner {
  readonly #spec: RingSpec;
  readonly #ctx: RingContext;
  readonly #store: VolumeStore;
  readonly #baseGround: Ground;
  readonly #volumeGround: Ground;
  readonly #editLog = new DigEditLog(256);
  readonly #resolvedRefs: SidekickResolvedRefsMap;

  #state: SidekickState;
  #tick: number;
  #nextSeq: number;
  #cursor: ActiveTaskCursor | null;
  #stopReason: SidekickStopReason = 'none';

  constructor(
    snapshot: SidekickSnapshot,
    opts: {
      readonly resolvedRefs?: SidekickResolvedRefsMap;
      readonly tick?: number;
      readonly nextSeq?: number;
      readonly cursor?: ActiveTaskCursor | null;
    } = {},
  ) {
    this.#spec = snapshot.spec;
    this.#ctx = ringContext(snapshot.spec);
    this.#store = createVolumeStore(this.#ctx);
    this.#baseGround = groundFor(this.#ctx);
    importDigSnapshot(this.#ctx, this.#store, unpackAreaEditsBinary(snapshot.areaEdits));
    this.#volumeGround = groundWithVolume(this.#ctx, this.#store, this.#baseGround);
    this.#resolvedRefs = opts.resolvedRefs ?? {};
    this.#state = {
      ...snapshot.state,
      pose: {
        pos: normalisePos(snapshot.state.pose.pos, snapshot.spec.circumferenceM),
        look: { ...snapshot.state.pose.look },
      },
      queue: [...snapshot.state.queue],
    };
    this.#tick = opts.tick ?? 1;
    this.#nextSeq = opts.nextSeq ?? 1;
    this.#cursor = opts.cursor ?? null;
    if (this.#state.queue.length === 0) {
      this.#state = { ...this.#state, status: 'idle' };
      this.#stopReason = 'completed';
    }
  }

  get state(): SidekickState {
    return this.#state;
  }

  get tick(): number {
    return this.#tick;
  }

  get nextSeq(): number {
    return this.#nextSeq;
  }

  get cursor(): ActiveTaskCursor | null {
    return this.#cursor;
  }

  get stopReason(): SidekickStopReason {
    return this.#stopReason;
  }

  get isFinished(): boolean {
    return this.#state.queue.length === 0 || this.#stopReason !== 'none';
  }

  /** Serializes current VolumeStore edits into packed `SidekickSnapshot.areaEdits` binary form. */
  exportAreaEdits(): ArrayBuffer {
    const snap = exportDigSnapshot(this.#store);
    return packAreaEditsBinary(snap.chunks);
  }

  /** Exports full deterministic `SidekickSnapshot` at current runner state. */
  exportSnapshot(): SidekickSnapshot {
    return {
      spec: this.#spec,
      state: this.#state,
      areaEdits: this.exportAreaEdits(),
    };
  }

  /** Executes at most `budget.maxOps` world edits / `budget.maxTicks` movement steps. */
  stepSlice(budget: RunnerStepBudget): RunnerStepResult {
    const opsEmitted: SidekickRecordedOp[] = [];
    const eventsEmitted: SidekickEvent[] = [];
    if (this.isFinished) {
      return {
        opsEmitted,
        eventsEmitted,
        finished: true,
        stopReason: this.#stopReason === 'none' ? 'completed' : this.#stopReason,
      };
    }

    const maxOps = Math.max(1, Math.floor(budget.maxOps));
    const maxTicks = Math.max(1, Math.floor(budget.maxTicks ?? 64));
    let ticksUsed = 0;

    while (!this.isFinished && opsEmitted.length < maxOps && ticksUsed < maxTicks) {
      const task = this.#state.queue[0];
      if (!task) {
        this.#state = { ...this.#state, status: 'idle' };
        this.#stopReason = 'completed';
        break;
      }

      if (task.ownerId !== this.#state.ownerId || task.sidekick !== this.#state.sidekick) {
        eventsEmitted.push(this.#emitEvent(task, 'refused', 'owner'));
        this.#advanceQueue();
        continue;
      }

      const stepOutcome = this.#stepTask(task, opsEmitted, eventsEmitted);
      ticksUsed += 1;
      this.#tick += 1;
      if (ticksUsed >= SIDEKICK_DO_MAX_STEP_TICKS) {
        eventsEmitted.push(this.#emitEvent(task, 'stuck', 'budget'));
        this.#state = { ...this.#state, status: 'stuck' };
        this.#stopReason = 'stuck';
        break;
      }
      if (stepOutcome === 'halt') break;
    }

    if (this.#state.queue.length === 0 && this.#stopReason === 'none') {
      this.#state = { ...this.#state, status: 'idle' };
      this.#stopReason = 'completed';
    }
    return { opsEmitted, eventsEmitted, finished: this.isFinished, stopReason: this.#stopReason };
  }

  #stepTask(
    task: SidekickTask,
    opsOut: SidekickRecordedOp[],
    eventsOut: SidekickEvent[],
  ): 'continue' | 'halt' {
    const b = task.behaviour;
    if (b.kind === 'follow' || b.kind === 'wait') {
      eventsOut.push(this.#emitEvent(task, 'done', 'completed'));
      this.#advanceQueue();
      return 'continue';
    }

    const targetRef: SidekickRef =
      b.kind === 'go_to'
        ? b.to
        : b.kind === 'terraform' || b.kind === 'survey'
          ? b.area
          : b.kind === 'dig_down'
            ? b.at
            : '@player';

    const resolvedTarget = resolveRefPosition(
      targetRef,
      this.#state.pose.pos,
      this.#resolvedRefs,
      this.#spec.circumferenceM,
    );
    if (!resolvedTarget) {
      eventsOut.push(this.#emitEvent(task, 'blocked', 'unresolved'));
      this.#state = { ...this.#state, status: 'blocked' };
      this.#stopReason = 'blocked';
      return 'halt';
    }

    if (!this.#cursor || this.#cursor.taskId !== task.id) {
      const surfaceH = this.#volumeGround.heightAt(
        resolvedTarget.ts0,
        resolvedTarget.s,
        resolvedTarget.u,
      );
      const targetPos = normalisePos(
        {
          ts0: resolvedTarget.ts0,
          s: resolvedTarget.s,
          u: resolvedTarget.u,
          h: Number.isFinite(surfaceH) ? surfaceH : resolvedTarget.h,
        },
        this.#spec.circumferenceM,
      );
      const targetHM = Math.round(targetPos.h * 100) / 100;
      this.#cursor = { taskId: task.id, stepIndex: 0, targetHM, targetPos };
    }

    const dist = distanceOnRingM(
      this.#state.pose.pos,
      this.#cursor.targetPos,
      this.#spec.circumferenceM,
    );
    if (dist > ARRIVAL_EPS_M) {
      this.#moveToward(this.#cursor.targetPos);
      this.#state = { ...this.#state, status: 'running' };
      return 'continue';
    }

    if (b.kind === 'go_to' || b.kind === 'return' || b.kind === 'survey') {
      eventsOut.push(this.#emitEvent(task, 'done', 'completed'));
      this.#advanceQueue();
      return 'continue';
    }

    const radiusCheck = b.kind === 'terraform' ? b.radiusM : 2;
    if (isDigPosOnOptionBWindow(this.#spec, this.#cursor.targetPos, radiusCheck)) {
      eventsOut.push(this.#emitEvent(task, 'refused', 'protected'));
      this.#state = { ...this.#state, status: 'blocked' };
      this.#stopReason = 'blocked';
      return 'halt';
    }

    const samplePoints =
      b.kind === 'terraform'
        ? buildTerraformSamplePoints(this.#cursor.targetPos, b.radiusM, this.#spec.circumferenceM)
        : buildDigDownSamplePoints(this.#cursor.targetPos, b.depthM, this.#spec.circumferenceM);

    const idx = this.#cursor.stepIndex;
    if (idx >= samplePoints.length) {
      eventsOut.push(this.#emitEvent(task, 'done', 'completed'));
      this.#advanceQueue();
      return 'continue';
    }

    const samplePt = samplePoints[idx] as RingPos;
    const brushOp = this.#buildBrushOp(b, samplePt, this.#cursor.targetHM ?? samplePt.h);
    const author = `agent:sidekick:${this.#state.sidekick}`;
    const { entry, result } = this.#editLog.applyEdit(this.#ctx, this.#store, brushOp, this.#tick, {
      author,
      authorKind: 'agent',
    });

    if (entry) {
      opsOut.push({
        seq: this.#nextSeq++,
        tick: this.#tick,
        taskId: task.id,
        commandId: task.commandId,
        author,
        authorKind: 'agent',
        op: entry.op,
        hitFoundation: result.hitFoundation,
        clampedVoxels: result.clampedVoxels,
      });
    }

    if (result.hitFoundation) {
      eventsOut.push(this.#emitEvent(task, 'blocked', 'protected'));
      this.#state = { ...this.#state, status: 'blocked' };
      this.#stopReason = 'blocked';
      return 'halt';
    }

    this.#cursor = { ...this.#cursor, stepIndex: idx + 1 };
    this.#state = { ...this.#state, status: 'running' };
    if (this.#cursor.stepIndex >= samplePoints.length) {
      eventsOut.push(this.#emitEvent(task, 'done', 'completed'));
      this.#advanceQueue();
    }
    return 'continue';
  }

  #buildBrushOp(
    behaviour: Extract<SidekickTask['behaviour'], { kind: 'terraform' | 'dig_down' }>,
    centre: RingPos,
    targetHM: number,
  ): VolumeBrushOp {
    if (behaviour.kind === 'dig_down') {
      return { kind: 'dig', centre, radiusM: 1.75, strength: 0.75 };
    }
    const radiusM = Math.max(
      MIN_DIG_RADIUS_M,
      Math.min(MAX_DIG_RADIUS_M, Math.min(2.25, behaviour.radiusM * 0.55)),
    );
    switch (behaviour.shape) {
      case 'flatten':
        return { kind: 'flatten', centre, radiusM, targetHM, strength: 0.75 };
      case 'dig':
        return { kind: 'dig', centre, radiusM, strength: 0.65 };
      case 'fill':
        return {
          kind: 'fill',
          centre,
          radiusM,
          material: this.#ctx.materialIds.grass,
          strength: 0.65,
        };
      case 'smooth':
        return { kind: 'smooth', centre, radiusM, strength: 0.65 };
    }
  }

  #moveToward(target: RingPos): void {
    const pos = this.#state.pose.pos;
    const ds = deltaPosS(pos, target, this.#spec.circumferenceM);
    const du = target.u - pos.u;
    const dh = target.h - pos.h;
    const dist = Math.hypot(ds, du, dh);
    if (dist <= ARRIVAL_EPS_M) {
      this.#state = { ...this.#state, pose: { ...this.#state.pose, pos: target } };
      return;
    }
    const step = Math.min(1, DEFAULT_SIDEKICK_FLIGHT_STEP_M / dist);
    const nextPos = normalisePos(
      { ts0: pos.ts0, s: pos.s + ds * step, u: pos.u + du * step, h: pos.h + dh * step },
      this.#spec.circumferenceM,
    );
    this.#state = {
      ...this.#state,
      mode: dist > 6 ? 'fly' : 'walk',
      pose: {
        pos: nextPos,
        look: { yaw: Math.atan2(du, ds), pitch: Math.atan2(dh, Math.hypot(ds, du)) },
      },
    };
  }

  #advanceQueue(): void {
    this.#cursor = null;
    const rest = this.#state.queue.slice(1);
    this.#state = {
      ...this.#state,
      queue: rest,
      status: rest.length === 0 ? 'idle' : 'running',
    };
    if (rest.length === 0) this.#stopReason = 'completed';
  }

  #emitEvent(
    task: SidekickTask,
    event: SidekickEvent['event'],
    reason: SidekickEvent['reason'],
  ): SidekickEvent {
    return {
      ownerId: this.#state.ownerId,
      sidekick: this.#state.sidekick,
      taskId: task.id,
      commandId: task.commandId,
      event,
      reason,
    };
  }
}

/**
 * Deterministically replays a server op log onto `initialAreaEdits`, returning the exact
 * resulting packed `areaEdits` buffer and chunk count for parity checks with the client sim.
 */
export function replaySidekickOpLog(
  spec: RingSpec,
  initialAreaEdits: ArrayBuffer,
  ops: readonly SidekickRecordedOp[],
): { readonly packedAreaEdits: ArrayBuffer; readonly chunkCount: number } {
  const ctx = ringContext(spec);
  const store = createVolumeStore(ctx);
  importDigSnapshot(ctx, store, unpackAreaEditsBinary(initialAreaEdits));
  const editLog = new DigEditLog(Math.max(128, ops.length + 16));
  for (let i = 0; i < ops.length; i++) {
    const rec = ops[i];
    if (!rec) continue;
    editLog.applyEdit(ctx, store, rec.op, rec.tick, {
      author: rec.author,
      authorKind: rec.authorKind,
    });
  }
  const snap = exportDigSnapshot(store);
  return {
    packedAreaEdits: packAreaEditsBinary(snap.chunks),
    chunkCount: snap.chunks.length,
  };
}
