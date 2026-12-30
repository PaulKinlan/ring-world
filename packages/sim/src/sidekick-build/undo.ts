// Drone flight stepping and authenticated job-scoped undo for `sim-sidekick-build` (#7194).
import { type Blueprint, deltaPosS, normalisePos, type RingPos } from '@arcward/core';
import {
  buildingEnabled,
  getBuildingLog,
  rollbackWorldBuildingByAuthor,
} from '../building/system.ts';
import type { World } from '../core/types.ts';
import { isFullRingSpec } from '../player/system.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import {
  type BuildInstance,
  type BuildUndoOutcome,
  formatSidekickBuildAuthor,
  isValidSidekickAddress,
  SIDEKICK_BUILD_ARRIVAL_M,
  SIDEKICK_BUILD_FLAG,
  SIDEKICK_BUILD_FLIGHT_MPS,
  type SidekickBuildDronePose,
} from './types.ts';

export interface JobUndoRecord {
  readonly kind: 'build' | 'modify';
  readonly instanceId: number;
  readonly prevBlueprint?: Blueprint;
  readonly prevPartIds?: readonly number[];
}

export function cloneBlueprint(bp: Blueprint): Blueprint {
  return {
    v: 1,
    parts: bp.parts.map((p) => (p.mat === undefined ? { ...p } : { ...p, mat: p.mat })),
    footprintM: [bp.footprintM[0], bp.footprintM[1]],
    ...(bp.tags ? { tags: [...bp.tags] } : {}),
  };
}

/**
 * Advances `drone` smoothly toward `target` across the ring seam.
 * Returns `'ready'` if already within `SIDEKICK_BUILD_ARRIVAL_M`, `'arrived'` if landed on this
 * tick (spending the tick settling), or `'flying'` if still en route.
 */
export function advanceDroneTowardSite(
  drone: SidekickBuildDronePose,
  target: Readonly<RingPos>,
  circumferenceM: number,
  dt: number,
): 'ready' | 'arrived' | 'flying' {
  const ds = deltaPosS(drone.pos, target, circumferenceM);
  const du = target.u - drone.pos.u;
  const dist = Math.hypot(ds, du);
  if (!Number.isFinite(dist) || dist <= SIDEKICK_BUILD_ARRIVAL_M) {
    drone.grounded = true;
    return 'ready';
  }
  const maxStep = Math.max(0, SIDEKICK_BUILD_FLIGHT_MPS * dt);
  if (maxStep >= dist - SIDEKICK_BUILD_ARRIVAL_M) {
    const travel = Math.min(maxStep, dist - SIDEKICK_BUILD_ARRIVAL_M * 0.5);
    const frac = dist > 0 ? travel / dist : 1;
    drone.pos = normalisePos(
      {
        ts0: drone.pos.ts0,
        s: drone.pos.s + ds * frac,
        u: drone.pos.u + du * frac,
        h: target.h,
      },
      circumferenceM,
    );
    drone.grounded = true;
    return 'arrived';
  }
  const frac = maxStep / dist;
  drone.pos = normalisePos(
    {
      ts0: drone.pos.ts0,
      s: drone.pos.s + ds * frac,
      u: drone.pos.u + du * frac,
      h: Math.max(drone.pos.h, target.h + 4),
    },
    circumferenceM,
  );
  drone.grounded = false;
  return 'flying';
}

function undoFailure(
  reason: BuildUndoOutcome['reason'],
  jobId: string,
  ownerId: string,
  author = '',
): BuildUndoOutcome {
  return {
    ok: false,
    reason,
    jobId,
    ownerId,
    author,
    removedOps: 0,
    removedParts: 0,
    restoredParts: 0,
  };
}

/** Authenticates owner + sidekick and rolls back every building op authored by `agent:sidekick:<owner>:<job>`. */
export function executeBuildJobUndo(
  world: World,
  sessionOwnerId: string,
  sessionSidekick: string,
  ownerId: string,
  sidekick: string,
  jobId: string,
  cancelActive: () => void,
  instances: Map<number, BuildInstance>,
  undoRecords: Map<string, JobUndoRecord>,
): BuildUndoOutcome {
  const safeOwner = typeof ownerId === 'string' ? ownerId : '';
  const safeJob = typeof jobId === 'string' ? jobId : '';
  if (safeOwner !== sessionOwnerId || !isValidSidekickIdentifier(sessionOwnerId)) {
    return undoFailure('forbidden-owner', safeJob, safeOwner);
  }
  if (!isValidSidekickAddress(safeOwner, sidekick) || sidekick !== sessionSidekick) {
    return undoFailure('invalid', safeJob, safeOwner);
  }
  const author = formatSidekickBuildAuthor(safeOwner, safeJob);
  if (!author) return undoFailure('invalid', safeJob, safeOwner);
  if (
    !world.flags.has('sidekick') ||
    !world.flags.has(SIDEKICK_BUILD_FLAG) ||
    !buildingEnabled(world)
  ) {
    return undoFailure('disabled', safeJob, safeOwner, author);
  }
  if (!isFullRingSpec(world.ring)) return undoFailure('no-ring', safeJob, safeOwner, author);

  cancelActive();

  // Undoing a build takes the whole instance down: first roll back every later modify of it,
  // newest first (restoring what each removed), so parts a modify added do not stay floating.
  let laterOps = 0;
  let laterParts = 0;
  const target = undoRecords.get(safeJob);
  if (target?.kind === 'build') {
    const later = [...undoRecords].filter(
      ([job, rec]) =>
        job !== safeJob && rec.kind === 'modify' && rec.instanceId === target.instanceId,
    );
    for (const [job] of later.reverse()) {
      const laterAuthor = formatSidekickBuildAuthor(safeOwner, job);
      if (laterAuthor) {
        const undone = rollbackWorldBuildingByAuthor(world, laterAuthor);
        laterOps += undone.removedOps;
        laterParts += undone.removedParts;
      }
      undoRecords.delete(job);
    }
  }

  const own = rollbackWorldBuildingByAuthor(world, author);
  const res = {
    ...own,
    removedOps: own.removedOps + laterOps,
    removedParts: own.removedParts + laterParts,
  };
  if (res.removedOps === 0 && res.removedParts === 0 && res.restoredParts === 0) {
    return undoFailure('unknown-job', safeJob, safeOwner, author);
  }

  const rec = undoRecords.get(safeJob);
  if (rec) {
    undoRecords.delete(safeJob);
    if (rec.kind === 'build') {
      instances.delete(rec.instanceId);
    } else if (rec.prevBlueprint) {
      const inst = instances.get(rec.instanceId);
      if (inst) {
        const liveIds = new Set(getBuildingLog(world).parts.map((p) => p.id));
        inst.blueprint = cloneBlueprint(rec.prevBlueprint);
        inst.partIds = (rec.prevPartIds ?? []).filter((id) => liveIds.has(id));
      }
    }
  }

  return {
    ok: true,
    reason: 'undone',
    jobId: safeJob,
    ownerId: safeOwner,
    author,
    removedOps: res.removedOps,
    removedParts: res.removedParts,
    restoredParts: res.restoredParts,
  };
}
