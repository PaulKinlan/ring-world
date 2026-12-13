// Authenticated `World` session bindings and `sidekickUndo` handler for `sim-sidekick-terraform` (#4876).
import { normalisePos, type RingPos, type RingSpec, type SidekickTask } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { VolumeChunkKey } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import type { World } from '../core/types.ts';
import {
  diggingEnabled,
  ensureDigStore,
  getDiggingState,
  recordDirtyChunks,
} from '../digging/state.ts';
import { isFullRingSpec } from '../player/system.ts';
import { startSidekickTerraformTask, stepSidekickTerraformRuntime } from './behaviours.ts';
import { isFiniteRingPos } from './guards.ts';
import {
  type ActiveTerraformRuntime,
  SIDEKICK_TERRAFORM_FLAG,
  type SidekickDronePose,
  type SidekickTargetResolver,
  type SidekickTerraformSessionConfig,
  type SidekickTerraformStepOutcome,
  type TerraformUndoOutcome,
} from './types.ts';
import { isValidSidekickIdentifier, TaskScopedVolumeLog } from './undo.ts';

const EMPTY_TOUCHED: readonly VolumeChunkKey[] = [];

interface WorldTerraformSession {
  readonly ownerId: string;
  readonly ring: RingSpec;
  readonly resolve: SidekickTargetResolver;
  readonly featureSource: FeatureSource | null;
  readonly spawnAnchor: RingPos | null;
  readonly log: TaskScopedVolumeLog;
}

const worldSessions = new WeakMap<World, WorldTerraformSession>();

/**
 * Worker-only session binding on `World`: authenticates `ownerId`, protects landmarks/spawn,
 * and integrates task-scoped chunk undo with `World` dirty chunk notifications.
 */
export function bindSidekickTerraform(
  world: World,
  config: SidekickTerraformSessionConfig | null,
): TaskScopedVolumeLog | null {
  worldSessions.delete(world);
  const ring = world?.ring;
  if (
    !config ||
    !world?.flags.has(SIDEKICK_TERRAFORM_FLAG) ||
    !ring ||
    !isFullRingSpec(ring) ||
    !isValidSidekickIdentifier(config.ownerId)
  ) {
    return null;
  }
  const log = new TaskScopedVolumeLog(config.maxHistory);
  worldSessions.set(world, {
    ownerId: config.ownerId,
    ring,
    resolve: config.resolve ?? (() => null),
    featureSource: config.featureSource ?? null,
    spawnAnchor: isFiniteRingPos(config.spawnAnchor)
      ? normalisePos(config.spawnAnchor, ring.circumferenceM)
      : null,
    log,
  });
  return log;
}

function getWorldSession(world: World): WorldTerraformSession | null {
  const session = worldSessions.get(world);
  if (
    session &&
    world.flags.has(SIDEKICK_TERRAFORM_FLAG) &&
    world.ring === session.ring &&
    diggingEnabled(world)
  ) {
    return session;
  }
  return null;
}

/** Steps one world-bound `terraform` / `dig_down` task tick and syncs dirty volume chunks. */
export function stepWorldSidekickTerraform(
  world: World,
  runtime: ActiveTerraformRuntime | null,
  taskOrNull: SidekickTask | null,
  drone: SidekickDronePose,
): {
  readonly runtime: ActiveTerraformRuntime | null;
  readonly outcome: SidekickTerraformStepOutcome;
} {
  const session = getWorldSession(world);
  const storeBundle = session ? ensureDigStore(world) : null;
  if (!session || !storeBundle) {
    return {
      runtime: null,
      outcome: { status: 'refused', reason: 'invalid', opsExecuted: 0, touched: EMPTY_TOUCHED },
    };
  }
  const rt = getDiggingState(world);
  let active = runtime;
  if (!active) {
    if (!taskOrNull) {
      return {
        runtime: null,
        outcome: { status: 'refused', reason: 'invalid', opsExecuted: 0, touched: EMPTY_TOUCHED },
      };
    }
    const started = startSidekickTerraformTask(
      storeBundle.ctx,
      storeBundle.store,
      session.ownerId,
      drone,
      taskOrNull,
      session.resolve,
      { featureSource: session.featureSource, spawnAnchor: session.spawnAnchor },
    );
    if (!started.runtime) {
      if (started.rejected) world.outbox.push({ v: 1, type: 'sidekickEvent', ...started.rejected });
      return {
        runtime: null,
        outcome: {
          status: started.rejected?.event ?? 'refused',
          reason: started.rejected?.reason ?? 'invalid',
          opsExecuted: 0,
          event: started.rejected,
          touched: EMPTY_TOUCHED,
        },
      };
    }
    active = started.runtime;
  }

  const outcome = stepSidekickTerraformRuntime(
    storeBundle.ctx,
    storeBundle.store,
    session.log,
    active,
    drone,
    world.tick,
    { featureSource: session.featureSource, spawnAnchor: session.spawnAnchor },
  );
  if (outcome.touched.length > 0 && rt) {
    recordDirtyChunks(rt, storeBundle.ctx, outcome.touched, true);
    obs.count('dig.apply', 1);
  }
  if (outcome.event) {
    world.outbox.push({ v: 1, type: 'sidekickEvent', ...outcome.event });
    return { runtime: null, outcome };
  }
  return { runtime: active, outcome };
}

/** Handles an incoming `sidekickUndo` message on `World`, dirtying restored chunks on success. */
export function handleWorldSidekickUndo(
  world: World,
  msg: { readonly ownerId: string; readonly sidekick: string; readonly taskId: string },
): TerraformUndoOutcome {
  const session = worldSessions.get(world);
  if (!session || !world.flags.has(SIDEKICK_TERRAFORM_FLAG) || !diggingEnabled(world)) {
    return {
      ok: false,
      reason: 'disabled',
      taskId: typeof msg?.taskId === 'string' ? msg.taskId : '',
      ownerId: typeof msg?.ownerId === 'string' ? msg.ownerId : '',
      removedCount: 0,
      touched: [],
    };
  }
  if (!isFullRingSpec(world.ring) || session.ring !== world.ring) {
    return {
      ok: false,
      reason: 'no-ring',
      taskId: typeof msg?.taskId === 'string' ? msg.taskId : '',
      ownerId: session.ownerId,
      removedCount: 0,
      touched: [],
    };
  }
  const storeBundle = ensureDigStore(world);
  if (!storeBundle) {
    return {
      ok: false,
      reason: 'no-ring',
      taskId: typeof msg?.taskId === 'string' ? msg.taskId : '',
      ownerId: session.ownerId,
      removedCount: 0,
      touched: [],
    };
  }
  const outcome = session.log.undoTask(storeBundle.ctx, storeBundle.store, session.ownerId, msg);
  const rt = getDiggingState(world);
  if (outcome.ok && outcome.touched.length > 0 && rt) {
    recordDirtyChunks(rt, storeBundle.ctx, outcome.touched, true);
  }
  return outcome;
}
