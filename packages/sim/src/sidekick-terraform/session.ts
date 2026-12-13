// Authenticated `World` session bindings delegating to `applyDigOp` and `rollbackWorldDigByTask` (#4876, #5774).
import { normalisePos, type RingPos, type RingSpec, type SidekickTask } from '@arcward/core';
import type { VolumeChunkKey } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import type { World } from '../core/types.ts';
import { diggingEnabled, ensureDigStore } from '../digging/state.ts';
import { applyDigOp } from '../digging/system.ts';
import { isFullRingSpec } from '../player/system.ts';
import { startSidekickTerraformTask, stepSidekickTerraformRuntime } from './behaviours.ts';
import { isFiniteRingPos } from './guards.ts';
import {
  type ActiveTerraformRuntime,
  SIDEKICK_TERRAFORM_FLAG,
  SIDEKICK_TERRAFORM_REACH_M,
  type SidekickDronePose,
  type SidekickTargetResolver,
  type SidekickTerraformSessionConfig,
  type SidekickTerraformStepOutcome,
  type TerraformUndoOutcome,
} from './types.ts';
import { isValidSidekickIdentifier, undoWorldSidekickTask } from './undo.ts';

const EMPTY_TOUCHED: readonly VolumeChunkKey[] = [];

interface WorldTerraformSession {
  readonly ownerId: string;
  readonly ring: RingSpec;
  readonly resolve: SidekickTargetResolver;
  readonly featureSource: FeatureSource | null;
  readonly spawnAnchor: RingPos | null;
}

const worldSessions = new WeakMap<World, WorldTerraformSession>();

/**
 * Worker-only session binding on `World`: authenticates `ownerId`, protects landmarks/spawn,
 * and delegates volume mutations and task rollback to `packages/sim/src/digging/`.
 */
export function bindSidekickTerraform(
  world: World,
  config: SidekickTerraformSessionConfig | null,
): boolean {
  worldSessions.delete(world);
  const ring = world?.ring;
  if (
    !config ||
    !world?.flags.has(SIDEKICK_TERRAFORM_FLAG) ||
    !ring ||
    !isFullRingSpec(ring) ||
    !isValidSidekickIdentifier(config.ownerId)
  ) {
    return false;
  }
  worldSessions.set(world, {
    ownerId: config.ownerId,
    ring,
    resolve: config.resolve ?? (() => null),
    featureSource: config.featureSource ?? null,
    spawnAnchor: isFiniteRingPos(config.spawnAnchor)
      ? normalisePos(config.spawnAnchor, ring.circumferenceM)
      : null,
  });
  return true;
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

/** Steps one world-bound `terraform` / `dig_down` task tick through `applyDigOp` with `reachOrigin`. */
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
    (op, authorOpts) => {
      const res = applyDigOp(world, op, {
        ...authorOpts,
        reachOrigin: drone.pos,
        maxReachM: SIDEKICK_TERRAFORM_REACH_M,
        ignoreCadence: true,
      });
      return { applied: res.applied, reason: res.reason, result: res.result };
    },
    active,
    drone,
    world.tick,
    { featureSource: session.featureSource, spawnAnchor: session.spawnAnchor },
  );
  if (outcome.event) {
    world.outbox.push({ v: 1, type: 'sidekickEvent', ...outcome.event });
    return { runtime: null, outcome };
  }
  return { runtime: active, outcome };
}

/** Handles an incoming `sidekickUndo` message on `World` via `undoWorldSidekickTask` -> `rollbackWorldDigByTask`. */
export function handleWorldSidekickUndo(
  world: World,
  msg: { readonly ownerId: string; readonly sidekick: string; readonly taskId: string },
): TerraformUndoOutcome {
  const session = worldSessions.get(world);
  if (!session) {
    return undoWorldSidekickTask(world, null, msg);
  }
  return undoWorldSidekickTask(world, session.ownerId, msg);
}
