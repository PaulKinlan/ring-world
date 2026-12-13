// Pure deterministic ring geometry, O'Neill Option B Land-Strip grounding, and regional
// migration corridor waypoint construction (`packages/worldgen/src/features/experiences/corridors.ts`).
// Strictly `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*` or `Date`).
import { floorMod, type MaterialId, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import type { RingContext } from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { snapLoreAbsSToOneillLandStrip } from '../../lore/option-b.ts';
import { heightAt, materialAt } from '../../terrain/layers.ts';
import {
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
  wrapFeatureAbsS,
} from '../profiles.ts';
import type {
  ExperienceCorridor,
  ExperienceCorridorWaypoint,
  WorldExperienceKind,
} from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const CORRIDOR_WAYPOINT_COUNT = 5;
const MIN_CORRIDOR_LENGTH_M = 1_600;
const MAX_CORRIDOR_LENGTH_M = 4_200;
const TWO_PI = 2 * Math.PI;

const ANCHOR_PROBE_OFFSETS: readonly (readonly [number, number])[] = [
  [0, 0],
  [96, 0],
  [-96, 0],
  [0, 96],
  [0, -96],
  [240, 120],
  [-240, -120],
];

export interface TerrainSurfaceSample {
  readonly pos: RingPos;
  readonly absS: number;
  readonly heightM: number;
  readonly materialId: MaterialId;
  readonly onDryLand: boolean;
}

export interface GroundedExperienceAnchor {
  readonly pos: RingPos;
  readonly absS: number;
  readonly elevationM: number;
  readonly materialId: MaterialId;
  readonly onDryLand: boolean;
  readonly snappedFromOptionBWindow: boolean;
}

/** Precision-safe wrap of `(ts0, s)` into `[0, circumferenceM)`. */
export function wrappedAbsS(ctx: RingContext, ts0: number, s: number): number {
  const C = ctx.spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return 0;
  return wrapFeatureAbsS(ts0, s, C);
}

/** Converts wrapped `(absS, u, h)` into a canonical `RingPos`. */
export function ringPosFromAbsS(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  const C = ctx.spec.circumferenceM;
  const safeC = Number.isFinite(C) && C > 0 ? C : 1;
  const wrapped = absS >= 0 && absS < safeC ? absS : floorMod(absS, safeC);
  const cleanAbsS = wrapped === 0 ? 0 : wrapped;
  let ts0 = Math.floor(cleanAbsS * INV_TILE_BASE);
  let s = cleanAbsS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  const tiles = ctx.tilesAround0;
  if (Number.isFinite(tiles) && tiles > 0 && (ts0 < 0 || ts0 >= tiles)) {
    ts0 = floorMod(ts0, tiles);
  }
  const safeU = Number.isFinite(u) ? (u === 0 ? 0 : u) : 0;
  const safeH = Number.isFinite(h) ? (h === 0 ? 0 : h) : 0;
  return { ts0, s, u: safeU, h: safeH };
}

/** Signed shortest circumferential delta `toS - fromS` in `(-C/2, C/2]`. */
export function wrappedDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  let ds = floorMod(toS - fromS, circumferenceM);
  if (ds > circumferenceM * 0.5) ds -= circumferenceM;
  return ds === 0 ? 0 : ds;
}

/** Overflow-safe cylindrical 2D distance `(ds, du)` on a ring of circumference `circumferenceM`. */
export function wrappedDistance2D(
  absSA: number,
  uA: number,
  absSB: number,
  uB: number,
  circumferenceM: number,
): number {
  const ds = wrappedDeltaS(absSA, absSB, circumferenceM);
  const du = (Number.isFinite(uB) ? uB : 0) - (Number.isFinite(uA) ? uA : 0);
  const sq = ds * ds + du * du;
  if (Number.isFinite(sq)) return dsqrt(sq);
  const ads = ds < 0 ? -ds : ds;
  const adu = du < 0 ? -du : du;
  const m = Math.max(ads, adu);
  if (!(m > 0) || !Number.isFinite(m)) return Number.POSITIVE_INFINITY;
  const rs = ds / m;
  const ru = du / m;
  return m * dsqrt(rs * rs + ru * ru);
}

/**
 * Ensures `absS` lies strictly on a solid O'Neill Option B Land Strip (outside transparent glass
 * strips and mullion seam margins). Returns wrapped `absS` unchanged on open rings and Option A.
 */
export function snapSafeLandAbsS(
  ctx: RingContext,
  absS: number,
): { readonly absS: number; readonly snapped: boolean } {
  const C = ctx.spec.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return { absS: 0, snapped: false };
  const wrapped = floorMod(Number.isFinite(absS) ? absS : 0, C);
  const clean = wrapped === 0 ? 0 : wrapped;
  const pairs = resolveFeatureOptionBBandPairs(ctx.spec);
  if (pairs <= 0 || !isFeatureInOneillOptionBWindow(ctx.spec, clean)) {
    return { absS: clean, snapped: false };
  }
  const snappedS = snapLoreAbsSToOneillLandStrip(ctx.spec, clean);
  return { absS: snappedS === 0 ? 0 : snappedS, snapped: true };
}

/** Fast height-only terrain sample used during candidate scanning (avoids 5x slope recomputation). */
export function sampleTerrainHeightOnly(
  ctx: RingContext,
  absS: number,
  u: number,
): {
  readonly pos: RingPos;
  readonly absS: number;
  readonly heightM: number;
  readonly onDryLand: boolean;
} {
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const safeU = clamp(Number.isFinite(u) ? u : 0, -halfW * 0.92, halfW * 0.92);
  const basePos = ringPosFromAbsS(ctx, absS, safeU, 0);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const rawH = customGen
    ? customGen.heightAt(ctx, basePos.ts0, basePos.s, basePos.u)
    : heightAt(ctx, basePos.ts0, basePos.s, basePos.u);
  const heightM = Number.isFinite(rawH) ? rawH : 0;
  return {
    pos: { ts0: basePos.ts0, s: basePos.s, u: basePos.u, h: heightM },
    absS: wrappedAbsS(ctx, basePos.ts0, basePos.s),
    heightM,
    onDryLand: heightM > ctx.waterLevelM,
  };
}

/** Evaluates active-generator height and material at wrapped `(absS, u)`. */
export function sampleTerrainSurface(
  ctx: RingContext,
  absS: number,
  u: number,
): TerrainSurfaceSample {
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const safeU = clamp(Number.isFinite(u) ? u : 0, -halfW * 0.92, halfW * 0.92);
  const basePos = ringPosFromAbsS(ctx, absS, safeU, 0);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const rawH = customGen
    ? customGen.heightAt(ctx, basePos.ts0, basePos.s, basePos.u)
    : heightAt(ctx, basePos.ts0, basePos.s, basePos.u);
  const heightM = Number.isFinite(rawH) ? rawH : 0;
  const mat = customGen
    ? customGen.materialAt(ctx, basePos.ts0, basePos.s, basePos.u, heightM)
    : materialAt(ctx, basePos.ts0, basePos.s, basePos.u);
  const ids = ctx.materialIds;
  const onDryLand = heightM > ctx.waterLevelM && mat !== ids.water && mat !== ids.foundation;
  return {
    pos: { ts0: basePos.ts0, s: basePos.s, u: basePos.u, h: heightM },
    absS: wrappedAbsS(ctx, basePos.ts0, basePos.s),
    heightM,
    materialId: mat,
    onDryLand,
  };
}

function scoreHeightSample(
  heightM: number,
  onDryLand: boolean,
  kind: WorldExperienceKind,
  waterLevelM: number,
): number {
  const relH = heightM - waterLevelM;
  if (kind === 'tidal-mirror-basin') {
    const distFromShore = Math.abs(relH - 1.5);
    return (onDryLand ? 25 : 15) - Math.min(40, distFromShore * 0.6);
  }
  if (kind === 'geothermal-updraft-spire') {
    return (onDryLand ? 60 : -40) + clamp(relH, -50, 450) * 0.15;
  }
  if (kind === 'biolum-bloom-valley') {
    const valleyFit = 20 - Math.min(30, Math.abs(relH - 35) * 0.25);
    return (onDryLand ? 60 : -40) + valleyFit;
  }
  return (onDryLand ? 60 : -40) + clamp(relH, -40, 220) * 0.05;
}

/**
 * Grounds an experience anchor onto active-generator terrain strictly outside O'Neill Option B
 * glass strips, probing a compact local stencil to pick the best terrain fit for `kind`.
 */
export function groundExperienceAnchor(
  ctx: RingContext,
  rawAbsS: number,
  rawU: number,
  kind: WorldExperienceKind,
): GroundedExperienceAnchor {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const safeU = clamp(Number.isFinite(rawU) ? rawU : 0, -halfW * 0.88, halfW * 0.88);
  const { absS: anchorS, snapped } = snapSafeLandAbsS(ctx, rawAbsS);
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);

  let bestH = sampleTerrainHeightOnly(ctx, anchorS, safeU);
  let bestScore = scoreHeightSample(bestH.heightM, bestH.onDryLand, kind, ctx.waterLevelM);

  for (let i = 1; i < ANCHOR_PROBE_OFFSETS.length; i++) {
    const offset = ANCHOR_PROBE_OFFSETS[i] as readonly [number, number];
    const candS = floorMod(anchorS + offset[0], C);
    if (optionBBands > 0 && isFeatureInOneillOptionBWindow(ctx.spec, candS)) continue;
    const candU = clamp(safeU + offset[1], -halfW * 0.88, halfW * 0.88);
    const sample = sampleTerrainHeightOnly(ctx, candS, candU);
    const score = scoreHeightSample(sample.heightM, sample.onDryLand, kind, ctx.waterLevelM);
    if (score > bestScore) {
      bestScore = score;
      bestH = sample;
    }
  }

  // Classify material once on the winning grounded point (avoids 7x slope recomputation).
  const bestSample = sampleTerrainSurface(ctx, bestH.absS, bestH.pos.u);
  const finalH =
    kind === 'tidal-mirror-basin'
      ? Math.max(bestSample.heightM, ctx.waterLevelM + 0.15)
      : bestSample.heightM;
  return {
    pos: { ts0: bestSample.pos.ts0, s: bestSample.pos.s, u: bestSample.pos.u, h: finalH },
    absS: bestSample.absS,
    elevationM: finalH,
    materialId: bestSample.materialId,
    onDryLand: bestSample.onDryLand,
    snappedFromOptionBWindow: snapped,
  };
}

/**
 * Builds a deterministic 5-waypoint terrain-grounded migration ribbon centered at `(anchorAbsS, anchorU)`.
 * Every waypoint is clamped away from rim walls and strictly outside O'Neill Option B glass strips.
 */
export function buildMigrationCorridor(
  ctx: RingContext,
  anchorAbsS: number,
  anchorU: number,
  rng: Pcg32,
  maxCorridorM = MAX_CORRIDOR_LENGTH_M,
): ExperienceCorridor {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);

  const clampedMax = clamp(
    maxCorridorM,
    MIN_CORRIDOR_LENGTH_M,
    Math.min(MAX_CORRIDOR_LENGTH_M, C * 0.25),
  );
  const nominalLengthM =
    MIN_CORRIDOR_LENGTH_M + rng.nextFloat() * Math.max(0, clampedMax - MIN_CORRIDOR_LENGTH_M);

  // On Option B banded cylinders, orient corridors mostly along the cylinder axis (u) so all
  // waypoints stay cleanly inside the solid Land Strip without crossing glass bays.
  const headingRad =
    optionBBands > 0
      ? (rng.nextFloat() < 0.5 ? Math.PI * 0.5 : -Math.PI * 0.5) + (rng.nextFloat() - 0.5) * 0.35
      : rng.nextFloat() * TWO_PI;

  const dirS = dcos(headingRad);
  const dirU = dsin(headingRad);
  const perpS = -dirU;
  const perpU = dirS;
  const bendAmpM = (rng.nextFloat() - 0.5) * Math.min(360, nominalLengthM * 0.14);
  const widthM = Math.round(140 + rng.nextFloat() * 180);

  const waypoints: ExperienceCorridorWaypoint[] = [];
  let cumulativeM = 0;
  let prevAbsS = 0;
  let prevU = 0;

  for (let i = 0; i < CORRIDOR_WAYPOINT_COUNT; i++) {
    const t = i / (CORRIDOR_WAYPOINT_COUNT - 1);
    const alongM = (t - 0.5) * nominalLengthM;
    const lateralM = dsin(t * Math.PI) * bendAmpM;
    const rawS = floorMod(anchorAbsS + dirS * alongM + perpS * lateralM, C);
    const { absS: safeS } = snapSafeLandAbsS(ctx, rawS);
    const safeU = clamp(anchorU + dirU * alongM + perpU * lateralM, -halfW * 0.86, halfW * 0.86);

    const surface = sampleTerrainHeightOnly(ctx, safeS, safeU);
    const groundHeightM = Math.max(surface.heightM, ctx.waterLevelM);
    const clearanceM = 18 + dsin(t * Math.PI) * 26;
    const cruiseAltitudeM = Math.round((groundHeightM + clearanceM) * 100) / 100;

    if (i > 0) {
      cumulativeM += wrappedDistance2D(prevAbsS, prevU, surface.absS, surface.pos.u, C);
    }
    prevAbsS = surface.absS;
    prevU = surface.pos.u;

    waypoints.push({
      pos: { ts0: surface.pos.ts0, s: surface.pos.s, u: surface.pos.u, h: groundHeightM },
      absS: surface.absS,
      distanceFromStartM: Math.round(cumulativeM * 10) / 10,
      groundHeightM: Math.round(groundHeightM * 100) / 100,
      cruiseAltitudeM,
      onDryLand: surface.onDryLand,
    });
  }

  return {
    totalLengthM: Math.round(cumulativeM * 10) / 10,
    headingRad: Math.round(headingRad * 10_000) / 10_000,
    widthM,
    waypoints,
  };
}
