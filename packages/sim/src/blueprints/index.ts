import type { RingPos } from '@arcward/core';
import { featuresNear } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import { RingBuildingLog, snapBuildingGridPos } from '../building/log.ts';
import {
  approxTerrainSlopeRad,
  isPosFinite,
  normalizeAuthorString,
} from '../building/log-shared.ts';
import { buildingEnabled, getBuildingLog } from '../building/system.ts';
import {
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  MAX_BUILDING_PLACE_REACH_M,
} from '../building/types.ts';
import { PROTECTED_ZONE_RADIUS_M } from '../cairns/types.ts';
import type { World } from '../core/types.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { getPlayerGround, isFullRingSpec } from '../player/system.ts';
import { isProtectedTerraformArea, ringDistanceM } from '../sidekick-terraform/guards.ts';
import { isValidSidekickIdentifier } from '../sidekick-terraform/undo.ts';
import { sharedRingContext } from '../water/state.ts';
import { gridPosition, reject, requests, validateBlueprint } from './validate.ts';

export { instantiateBlueprint, validateBlueprint } from './validate.ts';

export interface SiteOptions {
  /** Supply the session job id to receive job-scoped requests, otherwise preflight only. */
  readonly job?: string;
  readonly spawnAnchor?: RingPos;
  readonly featureSource?: FeatureSource;
  /** Trusted permission query for a whole 2 m cell. Shared edits require it (#7216). */
  readonly canBuild?: (cell: Readonly<RingPos>, owner: string) => boolean;
}

/** No placement or log mutation. The behaviour still submits each op through normal building checks. */
export function checkSite(
  world: World,
  value: unknown,
  anchor: RingPos,
  owner: string,
  options: SiteOptions = {},
) {
  const { ring, flags } = world;
  if (!ring || !flags.has('sidekick') || !flags.has('sidekick-build') || !buildingEnabled(world))
    return reject('inactive');
  if (!isFullRingSpec(ring)) return reject('out-of-bounds');
  const result = validateBlueprint(value);
  if (!result.ok) return result;
  const { blueprint, minS, minU } = result;
  const { job, canBuild } = options;
  if (
    !isValidSidekickIdentifier(owner) ||
    owner.includes(':') ||
    (job !== undefined && !isValidSidekickIdentifier(job))
  )
    return reject('invalid-author');
  const author = `agent:sidekick:${owner}:${job ?? 'preview'}`;
  if (normalizeAuthorString(author) !== author) return reject('invalid-author');
  const shared = flags.has('shared-edits') || flags.has('shared-worlds');
  const land = shared ? world.canBuildOnLand : undefined;
  if (!canBuild && !land && shared) return reject('claimed');
  if (!isPosFinite(anchor) || !isPosFinite(world.view.pos)) return reject('invalid-pos');
  const live = getBuildingLog(world);
  if (
    !Number.isFinite(live.maxParts) ||
    live.parts.length + blueprint.parts.length > Math.min(live.maxParts, BUILDING_MAX_PARTS)
  )
    return reject('capacity-full');

  const C = ring.circumferenceM;
  const origin = snapBuildingGridPos(anchor, C);
  if (ringDistanceM(world.view.pos, origin, C) > MAX_BUILDING_PLACE_REACH_M)
    return reject('out-of-reach');
  const [width, depth] = blueprint.footprintM;
  const ground = getPlayerGround(world, ring);
  const ctx = sharedRingContext(ring);
  const radius = BUILDING_GRID_M / Math.SQRT2;
  // One worldgen query covers the entire signed footprint, including empty cells.
  const search = PROTECTED_ZONE_RADIUS_M + Math.hypot(width, depth);
  let nearby: ReturnType<FeatureSource['featuresNear']>;
  try {
    nearby = options.featureSource
      ? options.featureSource.featuresNear(ring, origin, search)
      : featuresNear(ctx, origin, search);
  } catch {
    return reject('protected-zone');
  }
  if (!Array.isArray(nearby) || (options.spawnAnchor && !isPosFinite(options.spawnAnchor)))
    return reject('protected-zone');
  const guards = {
    spawnAnchor: options.spawnAnchor ?? { ts0: 0, s: 0, u: 0, h: 0 },
    featureSource: { featuresNear: () => nearby },
  };
  for (let s = 0; s < width / BUILDING_GRID_M; s++) {
    for (let u = 0; u < depth / BUILDING_GRID_M; u++) {
      const cell = gridPosition(origin, minS + s, minU + u, 0, C);
      if (Math.abs(cell.u) > ring.widthM / 2 - RIM_MARGIN_M) return reject('out-of-bounds');
      if (ringDistanceM(world.view.pos, cell, C) > MAX_BUILDING_PLACE_REACH_M)
        return reject('out-of-reach');
      if (isProtectedTerraformArea(ctx, cell, radius, guards)) return reject('protected-zone');
      try {
        if (land && land(cell, owner) !== true) return reject('claimed');
        if (canBuild && canBuild !== land && canBuild(cell, owner) !== true)
          return reject('claimed');
      } catch {
        return reject('claimed');
      }
      if (approxTerrainSlopeRad(ground, cell, C) > BUILDING_MAX_SLOPE_RAD)
        return reject('steep-slope');
    }
  }

  // Exercise the same support, collision, vertical reach and seam rules as placement.
  // place only reads existing records and appends new ones to this private log.
  const trial = new RingBuildingLog();
  trial.parts.push(...live.parts);
  const ops = requests(blueprint, origin, C, author);
  for (const op of ops) {
    const outcome = trial.place(op, ring, world.view.pos, ground, world.tick);
    if (!outcome.placed) return reject(outcome.reason);
  }
  return { ok: true as const, ops: job === undefined ? [] : ops };
}
