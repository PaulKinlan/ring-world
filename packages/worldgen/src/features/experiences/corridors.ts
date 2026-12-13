// Pure deterministic ring geometry, O'Neill Option B Land-Strip grounding, habitat suitability
// scorers for all 5 Signature World Experience kinds, and 3-8 km cross-province migration corridor
// spline builder (`packages/worldgen/src/features/experiences/corridors.ts`, Wave 40 Pillar 4A).
// Strictly `@arcward/detmath` + `@arcward/rng` + `@arcward/core` (zero banned `Math.*` or `Date`).
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt } from '@arcward/detmath';
import type { Pcg32 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
} from '../../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../../generators/dispatch.ts';
import { snapLoreAbsSToOneillLandStrip } from '../../lore/option-b.ts';
import { heightAt } from '../../terrain/layers.ts';
import {
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
  wrapFeatureAbsS,
} from '../profiles.ts';
import type { WorldExperienceKind } from './types.ts';

const INV_TILE_BASE = 1 / TILE_BASE_M;
const CORRIDOR_WAYPOINT_COUNT = 7;
const MIN_CORRIDOR_LENGTH_M = 3_000;
const MAX_CORRIDOR_LENGTH_M = 8_000;
const DEEP_SEA_THRESHOLD_M = -4.0;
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

const corridorProvinceScratch = createProvinceBlend();

export interface HeightSample {
  readonly pos: RingPos;
  readonly absS: number;
  readonly heightM: number;
  readonly onDryLand: boolean;
}

export interface HabitatCandidate {
  readonly absS: number;
  readonly u: number;
  readonly heightM: number;
  readonly onDryLand: boolean;
  readonly provinceIndex: number;
  readonly provinceStyleId: string;
  readonly ridgeWeight: number;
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

/** Computes total wrapped polyline length across a waypoint sequence. */
export function corridorPolylineLengthM(
  waypoints: readonly RingPos[],
  circumferenceM: number,
): number {
  if (waypoints.length < 2 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  let total = 0;
  let prev = waypoints[0] as RingPos;
  let prevS = wrapFeatureAbsS(prev.ts0, prev.s, circumferenceM);
  for (let i = 1; i < waypoints.length; i++) {
    const cur = waypoints[i] as RingPos;
    const curS = wrapFeatureAbsS(cur.ts0, cur.s, circumferenceM);
    total += wrappedDistance2D(prevS, prev.u, curS, cur.u, circumferenceM);
    prev = cur;
    prevS = curS;
  }
  return total;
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

/** Fast height-only terrain sample honoring active pluggable world generators. */
export function sampleTerrainHeight(ctx: RingContext, absS: number, u: number): HeightSample {
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const safeU = clamp(Number.isFinite(u) ? u : 0, -halfW * 0.9, halfW * 0.9);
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

/** Habitat suitability score for any of the 5 Signature World Experience kinds. */
export function scoreHabitatSuitability(
  cand: HabitatCandidate,
  kind: WorldExperienceKind,
  waterLevelM: number,
  halfWidthM: number,
  usedProvinces: ReadonlySet<string>,
): number {
  const provinceBonus = usedProvinces.has(cand.provinceStyleId) ? 0 : 120;
  const relH = cand.heightM - waterLevelM;
  const uFrac = halfWidthM > 0 ? Math.abs(cand.u) / halfWidthM : 0;

  switch (kind) {
    case 'tidal-mirror-basin': {
      // Flat shallow shelf or shoreline margin right near water level.
      const shoreFit = 45 - Math.min(55, Math.abs(relH - 1.2) * 0.7);
      const flatBonus = (1 - clamp(cand.ridgeWeight, 0, 1)) * 18;
      return provinceBonus + (relH >= -2 ? 25 : -40) + shoreFit + flatBonus;
    }
    case 'geothermal-updraft-spire': {
      const peakFit = clamp(relH, -50, 500) * 0.14 + cand.ridgeWeight * 38;
      return provinceBonus + (cand.onDryLand ? 55 : -60) + peakFit;
    }
    case 'biolum-bloom-valley': {
      const basinFit = 32 - Math.min(36, Math.abs(relH - 30) * 0.25);
      return provinceBonus + (cand.onDryLand ? 55 : -60) + basinFit;
    }
    case 'migration-corridor': {
      const insetBonus = uFrac < 0.65 ? 28 : (1 - uFrac) * 20;
      return provinceBonus + (cand.onDryLand ? 55 : -60) + insetBonus;
    }
    case 'monolith-sanctuary': {
      const vistaFit = clamp(relH, -20, 280) * 0.09 + cand.ridgeWeight * 16;
      return provinceBonus + (cand.onDryLand ? 55 : -60) + vistaFit;
    }
  }
}

/**
 * Grounds a site anchor onto active-generator terrain strictly outside O'Neill Option B glass strips,
 * probing a compact local stencil for the best terrain elevation for `kind`.
 */
export function groundSiteAnchor(
  ctx: RingContext,
  rawAbsS: number,
  rawU: number,
  kind: WorldExperienceKind,
): HeightSample {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const safeU = clamp(Number.isFinite(rawU) ? rawU : 0, -halfW * 0.88, halfW * 0.88);
  const { absS: anchorS } = snapSafeLandAbsS(ctx, rawAbsS);
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);

  const scoreSample = (sample: HeightSample): number => {
    const relH = sample.heightM - ctx.waterLevelM;
    if (kind === 'tidal-mirror-basin') {
      return (relH >= -2 ? 30 : -40) - Math.min(45, Math.abs(relH - 1.2) * 0.7);
    }
    if (kind === 'geothermal-updraft-spire') {
      return (sample.onDryLand ? 60 : -40) + clamp(relH, -50, 450) * 0.15;
    }
    if (kind === 'biolum-bloom-valley') {
      return (sample.onDryLand ? 60 : -40) + (20 - Math.min(30, Math.abs(relH - 30) * 0.25));
    }
    return (sample.onDryLand ? 60 : -40) + clamp(relH, -40, 220) * 0.06;
  };

  let best = sampleTerrainHeight(ctx, anchorS, safeU);
  let bestScore = scoreSample(best);

  for (let i = 1; i < ANCHOR_PROBE_OFFSETS.length; i++) {
    const off = ANCHOR_PROBE_OFFSETS[i] as readonly [number, number];
    const candS = floorMod(anchorS + off[0], C);
    if (optionBBands > 0 && isFeatureInOneillOptionBWindow(ctx.spec, candS)) continue;
    const candU = clamp(safeU + off[1], -halfW * 0.88, halfW * 0.88);
    const sample = sampleTerrainHeight(ctx, candS, candU);
    const sc = scoreSample(sample);
    if (sc > bestScore) {
      bestScore = sc;
      best = sample;
    }
  }

  const finalH =
    kind === 'tidal-mirror-basin' ? Math.max(best.heightM, ctx.waterLevelM + 0.15) : best.heightM;
  return {
    pos: { ts0: best.pos.ts0, s: best.pos.s, u: best.pos.u, h: finalH },
    absS: best.absS,
    heightM: finalH,
    onDryLand: best.onDryLand,
  };
}

/**
 * Builds a deterministic 3–8 km cross-province migration corridor spline (`RingPos[]`)
 * centered on `(anchorAbsS, anchorU)`, preferring headings that link two distinct provinces
 * while avoiding deep sea and O'Neill Option B glass strips.
 */
export function buildMigrationCorridorWaypoints(
  ctx: RingContext,
  anchorAbsS: number,
  anchorU: number,
  rng: Pcg32,
): readonly RingPos[] {
  const C = ctx.spec.circumferenceM;
  const halfW = Number.isFinite(ctx.halfWidthM) && ctx.halfWidthM > 0 ? ctx.halfWidthM : 1;
  const maxU = halfW * 0.86;
  const optionBBands = resolveFeatureOptionBBandPairs(ctx.spec);

  const maxFeasibleM = Math.min(
    MAX_CORRIDOR_LENGTH_M,
    Math.max(MIN_CORRIDOR_LENGTH_M, optionBBands > 0 ? maxU * 1.65 : C * 0.3),
  );
  const targetLengthM =
    MIN_CORRIDOR_LENGTH_M + rng.nextFloat() * Math.max(0, maxFeasibleM - MIN_CORRIDOR_LENGTH_M);

  // Sample 6 candidate headings and prefer one that links two distinct provinces on dry land.
  sampleProvinceInto(ctx, anchorAbsS, anchorU, corridorProvinceScratch);
  const startProvince = corridorProvinceScratch.dominantIndex;

  let bestHeading = optionBBands > 0 ? Math.PI * 0.5 : rng.nextFloat() * TWO_PI;
  let bestHeadingScore = -1e9;
  const basePhase = rng.nextFloat() * TWO_PI;

  for (let hIdx = 0; hIdx < 6; hIdx++) {
    const heading =
      optionBBands > 0
        ? (hIdx % 2 === 0 ? Math.PI * 0.5 : -Math.PI * 0.5) + (hIdx - 2.5) * 0.08
        : basePhase + (hIdx * TWO_PI) / 6;
    const endS = snapSafeLandAbsS(
      ctx,
      floorMod(anchorAbsS + dcos(heading) * targetLengthM * 0.5, C),
    ).absS;
    const endU = clamp(anchorU + dsin(heading) * targetLengthM * 0.5, -maxU, maxU);
    const endSample = sampleTerrainHeight(ctx, endS, endU);
    sampleProvinceInto(ctx, endSample.absS, endSample.pos.u, corridorProvinceScratch);
    const crossProvinceBonus = corridorProvinceScratch.dominantIndex !== startProvince ? 50 : 0;
    const dryBonus =
      endSample.heightM >= ctx.waterLevelM + DEEP_SEA_THRESHOLD_M
        ? endSample.onDryLand
          ? 30
          : 10
        : -60;
    const score = crossProvinceBonus + dryBonus;
    if (score > bestHeadingScore) {
      bestHeadingScore = score;
      bestHeading = heading;
    }
  }

  const dirS = dcos(bestHeading);
  const dirU = dsin(bestHeading);
  const perpS = -dirU;
  const perpU = dirS;
  const bendAmpM = (rng.nextFloat() - 0.5) * Math.min(480, targetLengthM * 0.12);

  // Shift anchor along u if needed so a cross-axis corridor fits cleanly inside [-maxU, maxU].
  const halfSpanU = Math.abs(dirU * targetLengthM * 0.5);
  const centeredU = halfSpanU < maxU ? clamp(anchorU, -(maxU - halfSpanU), maxU - halfSpanU) : 0;

  const waypoints: RingPos[] = [];
  for (let i = 0; i < CORRIDOR_WAYPOINT_COUNT; i++) {
    const t = i / (CORRIDOR_WAYPOINT_COUNT - 1);
    const alongM = (t - 0.5) * targetLengthM;
    const lateralM = dsin(t * Math.PI) * bendAmpM;
    const rawS = floorMod(anchorAbsS + dirS * alongM + perpS * lateralM, C);
    const { absS: safeS } = snapSafeLandAbsS(ctx, rawS);
    const safeU = clamp(centeredU + dirU * alongM + perpU * lateralM, -maxU, maxU);

    let sample = sampleTerrainHeight(ctx, safeS, safeU);
    // Avoid deep sea by nudging laterally onto shallower/dry ground when feasible.
    if (sample.heightM < ctx.waterLevelM + DEEP_SEA_THRESHOLD_M) {
      for (const nudge of [180, -180, 360, -360]) {
        const altS = snapSafeLandAbsS(ctx, floorMod(safeS + perpS * nudge, C)).absS;
        const altU = clamp(safeU + perpU * nudge, -maxU, maxU);
        const alt = sampleTerrainHeight(ctx, altS, altU);
        if (alt.heightM > sample.heightM) sample = alt;
        if (sample.onDryLand) break;
      }
    }

    const groundedH = Math.round(Math.max(sample.heightM, ctx.waterLevelM + 0.1) * 100) / 100;
    waypoints.push({
      ts0: sample.pos.ts0,
      s: sample.pos.s,
      u: sample.pos.u,
      h: groundedH,
    });
  }

  return Object.freeze(waypoints);
}
