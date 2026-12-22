// Deterministic `modify(instance, step)` blueprint transforms and preflight planner (#7194, design 77 §4).
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_PARTS,
  type Blueprint,
  type BlueprintPart,
  deltaPosS,
} from '@arcward/core';
import { featuresNear } from '@arcward/worldgen';
import type { FeatureSource } from '../atlas/state.ts';
import type { SiteOptions } from '../blueprints/index.ts';
import { gridPosition, validateBlueprint } from '../blueprints/validate.ts';
import { RingBuildingLog, snapBuildingGridPos } from '../building/log.ts';
import { approxTerrainSlopeRad, isPosFinite } from '../building/log-shared.ts';
import { buildingEnabled, getBuildingLog } from '../building/system.ts';
import {
  BUILDING_GRID_M,
  BUILDING_MAX_PARTS,
  BUILDING_MAX_SLOPE_RAD,
  type BuildingPartRecord,
  type BuildingPlaceRequest,
  MAX_BUILDING_PLACE_REACH_M,
} from '../building/types.ts';
import { PROTECTED_ZONE_RADIUS_M } from '../cairns/types.ts';
import type { World } from '../core/types.ts';
import { RIM_MARGIN_M } from '../craft/tuning.ts';
import { getPlayerGround, isFullRingSpec } from '../player/system.ts';
import { isProtectedTerraformArea, ringDistanceM } from '../sidekick-terraform/guards.ts';
import { sharedRingContext } from '../water/state.ts';
import {
  type BuildInstance,
  type BuildModifyStep,
  formatSidekickBuildAuthor,
  SIDEKICK_BUILD_FLAG,
} from './types.ts';

function cloneParts(parts: readonly BlueprintPart[]): BlueprintPart[] {
  return parts.map((p) => (p.mat === undefined ? { ...p } : { ...p, mat: p.mat }));
}

function footprintFor(
  parts: readonly BlueprintPart[],
  minWidthM: number,
  minDepthM: number,
): [number, number] {
  let minS = 0;
  let maxS = 0;
  let minU = 0;
  let maxU = 0;
  for (const p of parts) {
    minS = Math.min(minS, p.s);
    maxS = Math.max(maxS, p.s);
    minU = Math.min(minU, p.u);
    maxU = Math.max(maxU, p.u);
  }
  const reqW = (maxS - minS + 1) * BLUEPRINT_GRID_M;
  const reqD = (maxU - minU + 1) * BLUEPRINT_GRID_M;
  return [Math.max(minWidthM, reqW), Math.max(minDepthM, reqD)];
}

/** Applies one validated `modify` op to a blueprint, returning a new validated blueprint or reason. */
export function computeModifiedBlueprint(
  blueprint: Blueprint,
  step: BuildModifyStep,
):
  | { readonly ok: true; readonly blueprint: Blueprint }
  | { readonly ok: false; readonly reason: string } {
  const parts = cloneParts(blueprint.parts);
  if (parts.length === 0) return { ok: false, reason: 'empty-result' };

  let nextParts: BlueprintPart[];
  let nextFootprint: [number, number] = [blueprint.footprintM[0], blueprint.footprintM[1]];

  switch (step.op) {
    case 'taller': {
      let maxH = -Infinity;
      for (const p of parts) maxH = Math.max(maxH, p.h);
      const topParts = parts.filter((p) => p.h === maxH);
      const topIsRoof = topParts.every((p) => p.kind === 'roof-slate');
      const belowParts = parts.filter((p) => p.h === maxH - 1);
      const liftRoof = topIsRoof && belowParts.length > 0;
      const layerSize = liftRoof ? belowParts.length : topParts.length;
      if (parts.length + step.cells * layerSize > BLUEPRINT_MAX_PARTS) {
        return { ok: false, reason: 'too-many-parts' };
      }
      if (liftRoof) {
        const base = parts.filter((p) => p.h < maxH);
        const inserted: BlueprintPart[] = [];
        for (let i = 0; i < step.cells; i++) {
          for (const p of belowParts) inserted.push({ ...p, h: maxH + i });
        }
        const liftedRoof = topParts.map((p) => ({ ...p, h: p.h + step.cells }));
        nextParts = [...base, ...inserted, ...liftedRoof];
      } else {
        const inserted: BlueprintPart[] = [];
        for (let i = 1; i <= step.cells; i++) {
          for (const p of topParts) inserted.push({ ...p, h: p.h + i });
        }
        nextParts = [...parts, ...inserted];
      }
      break;
    }
    case 'shorter': {
      let minH = Infinity;
      let maxH = -Infinity;
      for (const p of parts) {
        minH = Math.min(minH, p.h);
        maxH = Math.max(maxH, p.h);
      }
      if (maxH - minH < step.cells) return { ok: false, reason: 'empty-result' };
      const topParts = parts.filter((p) => p.h === maxH);
      const topIsRoof = topParts.every((p) => p.kind === 'roof-slate');
      if (topIsRoof && maxH - minH >= step.cells + 1) {
        const cutoff = maxH - step.cells;
        const kept = parts.filter((p) => p.h < cutoff);
        const loweredRoof = topParts.map((p) => ({ ...p, h: p.h - step.cells }));
        nextParts = [...kept, ...loweredRoof];
      } else {
        const cutoff = maxH - step.cells;
        nextParts = parts.filter((p) => p.h <= cutoff);
      }
      if (nextParts.length === 0) return { ok: false, reason: 'empty-result' };
      break;
    }
    case 'wider': {
      let maxS = -Infinity;
      for (const p of parts) maxS = Math.max(maxS, p.s);
      const edgeParts = parts.filter((p) => p.s === maxS);
      if (parts.length + step.cells * edgeParts.length > BLUEPRINT_MAX_PARTS) {
        return { ok: false, reason: 'too-many-parts' };
      }
      const added: BlueprintPart[] = [];
      for (let i = 1; i <= step.cells; i++) {
        for (const p of edgeParts) added.push({ ...p, s: p.s + i });
      }
      nextParts = [...parts, ...added];
      nextFootprint = footprintFor(nextParts, blueprint.footprintM[0], blueprint.footprintM[1]);
      break;
    }
    case 'rotate': {
      nextParts = parts.map((p) => {
        let s = p.s;
        let u = p.u;
        for (let t = 0; t < step.turns; t++) {
          const nextS = -u;
          const nextU = s;
          s = nextS;
          u = nextU;
        }
        const rot = ((p.rot + step.turns) % 4) as 0 | 1 | 2 | 3;
        return { ...p, s, u, rot };
      });
      const odd = step.turns % 2 === 1;
      const baseW = odd ? blueprint.footprintM[1] : blueprint.footprintM[0];
      const baseD = odd ? blueprint.footprintM[0] : blueprint.footprintM[1];
      nextFootprint = footprintFor(nextParts, baseW, baseD);
      break;
    }
    case 'swap_material': {
      nextParts = parts.map((p) => ({ ...p, mat: step.mat }));
      break;
    }
    case 'remove_group': {
      nextParts = parts.filter((p) => p.kind !== step.group);
      if (nextParts.length === parts.length) return { ok: false, reason: 'no-matching-parts' };
      if (nextParts.length === 0) return { ok: false, reason: 'empty-result' };
      break;
    }
    default:
      return { ok: false, reason: 'invalid-modify' };
  }

  const candidate: Blueprint = {
    v: 1,
    parts: nextParts,
    footprintM: nextFootprint,
    ...(blueprint.tags ? { tags: [...blueprint.tags] } : {}),
  };
  const checked = validateBlueprint(candidate);
  if (!checked.ok) return { ok: false, reason: checked.reason };
  return { ok: true, blueprint: checked.blueprint };
}

function yawEqual(a: number, b: number): boolean {
  const diff = Math.atan2(Math.sin(a - b), Math.cos(a - b));
  return Math.abs(diff) < 1e-3;
}

function samePlacedPart(
  existing: BuildingPartRecord,
  desired: BuildingPlaceRequest,
  circumferenceM: number,
): boolean {
  if (existing.kind !== desired.kind) return false;
  // Material is part of identity, so swap_material replaces the parts it changes.
  if ((existing.mat ?? 0) !== (desired.mat ?? 0)) return false;
  if (!yawEqual(existing.yawRad, desired.yawRad ?? 0)) return false;
  const ds = Math.abs(deltaPosS(existing.pos, desired.pos, circumferenceM));
  const du = Math.abs(existing.pos.u - desired.pos.u);
  const dh = Math.abs(existing.pos.h - desired.pos.h);
  return ds < 0.25 && du < 0.25 && dh < 0.25;
}

type ModifyPlanResult =
  | {
      readonly ok: true;
      readonly targetBlueprint: Blueprint;
      readonly removes: readonly number[];
      readonly places: readonly BuildingPlaceRequest[];
    }
  | { readonly ok: false; readonly reason: string };

/**
 * Preflights a `modify(instance, step)` job against ownership, footprint rules, claims,
 * protected zones, slope, and a private dry-run of `RingBuildingLog` before mutating anything.
 */
export function planModifyOps(
  world: World,
  instance: BuildInstance,
  step: BuildModifyStep,
  ownerId: string,
  jobId: string,
  options: SiteOptions & { readonly sharedWorld?: boolean } = {},
): ModifyPlanResult {
  const { ring, flags } = world;
  if (
    !ring ||
    !flags.has('sidekick') ||
    !flags.has(SIDEKICK_BUILD_FLAG) ||
    !buildingEnabled(world)
  ) {
    return { ok: false, reason: 'inactive' };
  }
  if (!isFullRingSpec(ring)) return { ok: false, reason: 'out-of-bounds' };
  if (instance.ownerId !== ownerId) return { ok: false, reason: 'forbidden-owner' };

  const author = formatSidekickBuildAuthor(ownerId, jobId);
  if (!author) return { ok: false, reason: 'invalid-author' };

  const { canBuild } = options;
  if (
    !canBuild &&
    (options.sharedWorld === true || flags.has('shared-edits') || flags.has('shared-worlds'))
  ) {
    return { ok: false, reason: 'claimed' };
  }

  const transformed = computeModifiedBlueprint(instance.blueprint, step);
  if (!transformed.ok) return transformed;
  const validated = validateBlueprint(transformed.blueprint);
  if (!validated.ok) return { ok: false, reason: validated.reason };
  const { blueprint: targetBlueprint, minS, minU } = validated;

  if (!isPosFinite(instance.anchor) || !isPosFinite(world.view.pos)) {
    return { ok: false, reason: 'invalid-pos' };
  }

  const C = ring.circumferenceM;
  const origin = snapBuildingGridPos(instance.anchor, C);
  const live = getBuildingLog(world);
  const ownedSet = new Set(instance.partIds);
  const liveInstanceParts = live.parts.filter((p) => ownedSet.has(p.id));

  const desiredOps: BuildingPlaceRequest[] = [...targetBlueprint.parts]
    .sort((a, b) => a.h - b.h)
    .map((part) => ({
      kind: part.kind,
      ...(part.mat !== undefined ? { mat: part.mat } : {}),
      pos: gridPosition(origin, part.s, part.u, part.h, C),
      yawRad: (part.rot * Math.PI) / 2,
      author,
      authorKind: 'agent',
    }));

  const matchedExisting = new Set<number>();
  const places: BuildingPlaceRequest[] = [];
  for (const desired of desiredOps) {
    const match = liveInstanceParts.find(
      (ex) => !matchedExisting.has(ex.id) && samePlacedPart(ex, desired, C),
    );
    if (match) {
      matchedExisting.add(match.id);
    } else {
      places.push(desired);
    }
  }
  const removes = liveInstanceParts
    .filter((ex) => !matchedExisting.has(ex.id))
    .sort((a, b) => b.pos.h - a.pos.h)
    .map((ex) => ex.id);

  const maxAllowed = Math.min(
    Number.isFinite(live.maxParts) ? live.maxParts : BUILDING_MAX_PARTS,
    BUILDING_MAX_PARTS,
  );
  if (live.parts.length - removes.length + places.length > maxAllowed) {
    return { ok: false, reason: 'capacity-full' };
  }

  const [width, depth] = targetBlueprint.footprintM;
  const ground = getPlayerGround(world, ring);
  const ctx = sharedRingContext(ring);
  const radius = BUILDING_GRID_M / Math.SQRT2;
  const search = PROTECTED_ZONE_RADIUS_M + Math.hypot(width, depth);
  let nearby: ReturnType<FeatureSource['featuresNear']>;
  try {
    nearby = options.featureSource
      ? options.featureSource.featuresNear(ring, origin, search)
      : featuresNear(ctx, origin, search);
  } catch {
    return { ok: false, reason: 'protected-zone' };
  }
  if (!Array.isArray(nearby) || (options.spawnAnchor && !isPosFinite(options.spawnAnchor))) {
    return { ok: false, reason: 'protected-zone' };
  }
  const guards = {
    spawnAnchor: options.spawnAnchor ?? { ts0: 0, s: 0, u: 0, h: 0 },
    featureSource: { featuresNear: () => nearby },
  };
  for (let s = 0; s < width / BUILDING_GRID_M; s++) {
    for (let u = 0; u < depth / BUILDING_GRID_M; u++) {
      const cell = gridPosition(origin, minS + s, minU + u, 0, C);
      if (Math.abs(cell.u) > ring.widthM / 2 - RIM_MARGIN_M) {
        return { ok: false, reason: 'out-of-bounds' };
      }
      if (ringDistanceM(world.view.pos, cell, C) > MAX_BUILDING_PLACE_REACH_M) {
        return { ok: false, reason: 'out-of-reach' };
      }
      if (isProtectedTerraformArea(ctx, cell, radius, guards)) {
        return { ok: false, reason: 'protected-zone' };
      }
      try {
        if (canBuild && canBuild(cell, ownerId) !== true) return { ok: false, reason: 'claimed' };
      } catch {
        return { ok: false, reason: 'claimed' };
      }
      if (approxTerrainSlopeRad(ground, cell, C) > BUILDING_MAX_SLOPE_RAD) {
        return { ok: false, reason: 'steep-slope' };
      }
    }
  }

  const trial = new RingBuildingLog();
  trial.maxParts = maxAllowed;
  trial.parts.push(...live.parts);
  for (const partId of removes) {
    trial.remove(partId, { author, authorKind: 'agent', tick: world.tick });
  }
  for (const op of places) {
    const outcome = trial.place(op, ring, world.view.pos, ground, world.tick);
    if (!outcome.placed) return { ok: false, reason: outcome.reason };
  }

  return { ok: true, targetBlueprint, removes, places };
}
