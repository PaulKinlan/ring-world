// Authenticated `World` session bindings for `sim-sidekick-build` (#7194, design 77 §3).
import {
  normalisePos,
  type RingSpec,
  type SidekickBuildJobMessage,
  type SidekickJobStateMessage,
  type SidekickJobStopMessage,
} from '@arcward/core';
import { buildingEnabled } from '../building/system.ts';
import type { BuildingPartRecord } from '../building/types.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { isFiniteRingPos } from '../sidekick-terraform/guards.ts';
import { SidekickBuildQueue } from './behaviours.ts';
import {
  type BuildEnqueueRequest,
  type BuildEnqueueResult,
  type BuildInstance,
  type BuildJobStatus,
  type BuildStepOutcome,
  type BuildUndoOutcome,
  isValidSidekickAddress,
  type ModifyEnqueueRequest,
  SIDEKICK_BUILD_FLAG,
  type SidekickBuildDronePose,
  type SidekickBuildSessionConfig,
} from './types.ts';

interface WorldBuildSession {
  readonly ring: RingSpec;
  readonly queue: SidekickBuildQueue;
}

const worldBuildSessions = new WeakMap<World, WorldBuildSession>();

/**
 * Worker-only session binding on `World`: authenticates `(ownerId, sidekick)`, binds ref/site
 * resolvers, and requires `?flags=sidekick`, `?flags=sidekick-build`, and active building.
 */
export function bindSidekickBuild(
  world: World,
  config: SidekickBuildSessionConfig | null,
): boolean {
  worldBuildSessions.delete(world);
  const ring = world?.ring;
  if (
    !config ||
    !world?.flags.has('sidekick') ||
    !world.flags.has(SIDEKICK_BUILD_FLAG) ||
    !buildingEnabled(world) ||
    !ring ||
    !isFullRingSpec(ring) ||
    !isValidSidekickAddress(config.ownerId, config.sidekick)
  ) {
    return false;
  }
  const normalizedConfig: SidekickBuildSessionConfig = {
    ...config,
    spawnAnchor: isFiniteRingPos(config.spawnAnchor)
      ? normalisePos(config.spawnAnchor, ring.circumferenceM)
      : null,
  };
  worldBuildSessions.set(world, {
    ring,
    queue: new SidekickBuildQueue(normalizedConfig),
  });
  return true;
}

function getWorldSession(world: World): WorldBuildSession | null {
  const session = worldBuildSessions.get(world);
  if (
    session &&
    world.flags.has('sidekick') &&
    world.flags.has(SIDEKICK_BUILD_FLAG) &&
    world.ring === session.ring &&
    buildingEnabled(world)
  ) {
    return session;
  }
  return null;
}

/** Enqueues a `build(blueprint, at)` behaviour onto the authenticated `World` sidekick queue. */
export function enqueueSidekickBuild(world: World, req: BuildEnqueueRequest): BuildEnqueueResult {
  const session = getWorldSession(world);
  if (!session) return { accepted: false, reason: 'inactive' };
  return session.queue.enqueueBuild(world, req);
}

/** Enqueues a `modify(instance, step)` behaviour onto the authenticated `World` sidekick queue. */
export function enqueueSidekickModify(world: World, req: ModifyEnqueueRequest): BuildEnqueueResult {
  const session = getWorldSession(world);
  if (!session) return { accepted: false, reason: 'inactive' };
  return session.queue.enqueueModify(world, req);
}

/** Dispatches a `sidekickBuildJob` or `sidekickJobStop` message to the `World` build queue. */
export function handleSidekickBuildMessage(
  world: World,
  msg: SidekickBuildJobMessage | SidekickJobStopMessage,
): boolean {
  const session = getWorldSession(world);
  if (!session) return false;
  return session.queue.handleMessage(world, msg);
}

export function recallSidekickBuild(world: World): void {
  const session = getWorldSession(world);
  if (!session) return;
  session.queue.stopAll();
  world.outbox.push(...session.queue.drainStates());
}

/** Advances the `World` sidekick build queue by one sim tick (`<= 8` parts/tick). */
export function stepWorldSidekickBuild(
  world: World,
  dt: number,
  drone?: SidekickBuildDronePose,
): BuildStepOutcome {
  const session = getWorldSession(world);
  if (!session) {
    return {
      activeJobId: null,
      phase: 'idle',
      opsThisTick: 0,
      rateLimited: false,
      statesEmitted: [],
    };
  }
  return session.queue.step(world, dt, drone);
}

/** Authenticates and rolls back all building ops authored by `agent:sidekick:<owner>:<job>`. */
export function undoWorldSidekickBuildJob(
  world: World,
  req: { readonly ownerId: string; readonly sidekick: string; readonly jobId: string },
): BuildUndoOutcome {
  const session = worldBuildSessions.get(world);
  if (!session) {
    return {
      ok: false,
      reason: 'disabled',
      jobId: typeof req?.jobId === 'string' ? req.jobId : '',
      ownerId: typeof req?.ownerId === 'string' ? req.ownerId : '',
      author: '',
      removedOps: 0,
      removedParts: 0,
      restoredParts: 0,
    };
  }
  return session.queue.undoJob(world, req.ownerId, req.sidekick, req.jobId);
}

/** Drains emitted `SidekickJobStateMessage` updates queued since the previous drain. */
export function drainSidekickBuildStates(world: World): SidekickJobStateMessage[] {
  const session = worldBuildSessions.get(world);
  return session ? session.queue.drainStates() : [];
}

/** Reads the latest phase and progress snapshot for a build/modify job id. */
export function getSidekickBuildJobState(world: World, jobId: string): BuildJobStatus | undefined {
  return worldBuildSessions.get(world)?.queue.getJobState(jobId);
}

/** Reads a live tracked `BuildInstance` by its numeric handle. */
export function getSidekickBuildInstance(
  world: World,
  instanceId: number,
): BuildInstance | undefined {
  return worldBuildSessions.get(world)?.queue.getInstance(instanceId);
}

/** Returns live tracked builds grouped by handle (compatible with `BuildSelection.resolve`). */
export function getSidekickBuildInstances(
  world: World,
): ReadonlyMap<number, readonly BuildingPartRecord[]> {
  const session = worldBuildSessions.get(world);
  return session ? session.queue.getLiveBuildsMap(world) : new Map();
}
