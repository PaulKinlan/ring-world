// Shared terrain probing, 1.7m eye vista sightlines, landform classification, and scoring
// helpers for sector-scale and walking-scale notable features.
// Pure deterministic math + @arcward/detmath + @arcward/rng only (no Math.sin/cos/hypot/**).
import { type FeatureKind, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  groundAndWaterAt,
  heightAt,
} from '../terrain/layers.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';

export const EYE_HEIGHT_M = 1.7;
export const WALK_CELL_M = 256;
export const MAX_STANDABLE_SLOPE = 0.88; // < tan(45 deg) = 1.0 walkable limit with margin
export const SECTOR_ID_OFFSET = 1_000_000;
export const WALK_ROW_STRIDE = 40_960;

const INV_TILE_BASE = 1 / TILE_BASE_M;
const SLOPE_EPS_M = 0.5;
const INV_TWO_SLOPE_EPS = 1 / (2 * SLOPE_EPS_M);
const DRY_CLEARANCE_M = 0.08;
const MAX_U_MARGIN_M = 2.0;

// Module-level transient scratch buffers overwritten before every single read (zero leak across calls).
const scratchWater: WaterInfo = emptyWaterInfo();
const scratchBlend = createProvinceBlend();

const DIR8_COS = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
const DIR8_SIN = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];
const DIR4_COS = [1, 0, -1, 0];
const DIR4_SIN = [0, 1, 0, -1];

/** Normalise `(ts0, s, u, h)` safely without overflowing `ts0 * TILE_BASE_M` on large finite `ts0` or `s`. */
export function normaliseRingPos(ctx: RingContext, pos: RingPos): RingPos {
  const tiles = ctx.tilesAround0;
  let nTs0 = pos.ts0 < 0 || pos.ts0 >= tiles ? floorMod(pos.ts0, tiles) : pos.ts0;
  let nS = pos.s;
  if (!Number.isInteger(nTs0)) {
    const whole = Math.floor(nTs0);
    nS += (nTs0 - whole) * TILE_BASE_M;
    nTs0 = whole;
  }
  if (nS < 0 || nS >= TILE_BASE_M) {
    const C = ctx.spec.circumferenceM;
    if (Math.abs(nS) >= C) {
      nS = floorMod(nS, C);
    }
    let carry = Math.floor(nS * INV_TILE_BASE);
    nS -= carry * TILE_BASE_M;
    if (nS >= TILE_BASE_M) {
      nS = 0;
      carry += 1;
    } else if (nS < 0) {
      nS = 0;
    }
    nTs0 += carry < 0 || carry >= tiles ? floorMod(carry, tiles) : carry;
  }
  if (nTs0 < 0 || nTs0 >= tiles) {
    nTs0 = floorMod(nTs0, tiles);
  }
  return { ts0: nTs0, s: nS, u: pos.u, h: pos.h };
}

/** Normalise absolute `(absS, u, h)` onto `[0, C) x [-halfW, halfW]` as a canonical `RingPos`. */
export function makeNormPos(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  const C = ctx.spec.circumferenceM;
  const wrappedAbsS = absS >= 0 && absS < C ? absS : floorMod(absS, C);
  let ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  let s = wrappedAbsS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) {
    ts0 = floorMod(ts0, ctx.tilesAround0);
  }
  return { ts0, s, u, h };
}

/** Convert a `RingPos` to continuous `[0, C)` along-ring distance. */
export function posToAbsS(pos: RingPos): number {
  return pos.ts0 * TILE_BASE_M + pos.s;
}

/** Shortest signed cylindrical delta along `s` from `absA` to `absB`. */
export function shortestDeltaS(absA: number, absB: number, circumferenceM: number): number {
  let d = absB - absA;
  const half = circumferenceM * 0.5;
  if (d > half) d -= circumferenceM;
  else if (d < -half) d += circumferenceM;
  return d;
}

/** Evaluate full-detail ground height at continuous absolute `(absS, u)`, safely wrapping `s`. */
export function heightAtAbs(ctx: RingContext, absS: number, u: number): number {
  const n = makeNormPos(ctx, absS, u, 0);
  return heightAt(ctx, n.ts0, n.s, n.u);
}

/** Fast coarse base-terrain sample at continuous `(absS, u)`, clamped inside ring width. */
export function baseHeightAtAbs(
  ctx: RingContext,
  absS: number,
  u: number,
  octaveEnd: number,
): number {
  const C = ctx.spec.circumferenceM;
  const wrapped = absS >= 0 && absS < C ? absS : floorMod(absS, C);
  let ts0 = Math.floor(wrapped * INV_TILE_BASE);
  let s = wrapped - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= ctx.tilesAround0) {
    ts0 = floorMod(ts0, ctx.tilesAround0);
  }
  const uClamped = clamp(u, -ctx.halfWidthM, ctx.halfWidthM);
  return evalBaseHeightNormalised(ctx, ts0, s, uClamped, octaveEnd);
}

export interface StandableProbe {
  readonly pos: RingPos;
  readonly absS: number;
  readonly slope: number;
  readonly matId: number;
  readonly maxAmpM: number;
  readonly ridgeWeight: number;
}

/**
 * Probe `(absS, u)` at full terrain detail and return standable ground metadata, or `null`
 * if submerged in sea/river/lake or steeper than `MAX_STANDABLE_SLOPE`.
 */
export function probeStandableAbs(
  ctx: RingContext,
  absS: number,
  u: number,
): StandableProbe | null {
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    Math.abs(u) > ctx.halfWidthM - MAX_U_MARGIN_M
  ) {
    return null;
  }
  const pos = makeNormPos(ctx, absS, u, 0);
  const h = groundAndWaterAt(ctx, pos.ts0, pos.s, pos.u, scratchWater);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
  if (scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) return null;

  const hPS = heightAt(ctx, pos.ts0, pos.s + SLOPE_EPS_M, pos.u);
  const hMS = heightAt(ctx, pos.ts0, pos.s - SLOPE_EPS_M, pos.u);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (!Number.isFinite(dhds) || dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) {
    return null;
  }

  const hPU = heightAt(ctx, pos.ts0, pos.s, pos.u + SLOPE_EPS_M);
  const hMU = heightAt(ctx, pos.ts0, pos.s, pos.u - SLOPE_EPS_M);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  const slopeSq = dhds * dhds + dhdu * dhdu;
  if (!Number.isFinite(slopeSq) || slopeSq > MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE) return null;

  const slope = Math.sqrt(slopeSq);
  const uAbs = (u < 0 ? -u : u) * ctx.invHalfWidthM;
  const surfaceM = scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  const matId = classifyMaterial(ctx, h, slope, uAbs, surfaceM);
  if (matId === ctx.materialIds.water || matId === ctx.materialIds.foundation) return null;

  let sNorm = (pos.ts0 + pos.s * INV_TILE_BASE) * ctx.invTilesAround0;
  if (sNorm >= 1) sNorm = 0;
  sampleProvinceInto(ctx, sNorm, u * ctx.invHalfWidthM, scratchBlend);

  return {
    pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h },
    absS: posToAbsS(pos),
    slope,
    matId,
    maxAmpM: scratchBlend.heightAmplitudeM,
    ridgeWeight: scratchBlend.ridgeWeight,
  };
}

/**
 * Compute what an eye at `h + 1.7 m` sees of both far ground and the overhead climbing arch.
 * Returns a `[0, 1]` score: exposed high overlooks and sweeping clear horizons score high;
 * enclosed pits and walled gullies score near 0.
 */
export function evalVistaEye17(
  ctx: RingContext,
  absS: number,
  u: number,
  h0: number,
  detailed: boolean,
): number {
  const eyeH = h0 + EYE_HEIGHT_M;
  const R = ctx.spec.radiusM;
  const inv2R = 0.5 / R;
  const cosList = detailed ? DIR8_COS : DIR4_COS;
  const sinList = detailed ? DIR8_SIN : DIR4_SIN;
  const dists = detailed ? [120, 480, 1800, 5200] : [140, 620];
  const octaveEnd = detailed ? 5 : 4;

  let openDirs = 0;
  let farDropScore = 0;
  let archClear = 0;

  for (let dIdx = 0; dIdx < cosList.length; dIdx++) {
    const cs = cosList[dIdx] as number;
    const cu = sinList[dIdx] as number;
    let maxSlopeAngle = -10;
    let minTerrainRel = 0;

    for (let k = 0; k < dists.length; k++) {
      const d = dists[k] as number;
      const su = u + cu * d;
      if (su < -ctx.halfWidthM || su > ctx.halfWidthM) continue;
      const sh = baseHeightAtAbs(ctx, absS + cs * d, su, octaveEnd);
      const archLift = d * d * (cs * cs) * inv2R;
      const tanAngle = (sh + archLift - eyeH) / d;
      if (tanAngle > maxSlopeAngle) maxSlopeAngle = tanAngle;
      const drop = (h0 - sh) / (15 + d * 0.08);
      if (drop > minTerrainRel) minTerrainRel = drop;
    }

    // Horizon is unobstructed if no nearby hill blocks above ~3 degrees (0.052 tan).
    const rayOpen = 1 - smoothstep(-0.02, 0.11, maxSlopeAngle);
    openDirs += rayOpen;
    farDropScore += clamp(minTerrainRel, 0, 1);

    // Along +-s (first or opposite arch axis), clear horizon keeps the arch sweeping down to ground.
    if (Math.abs(cs) > 0.7) {
      archClear = Math.max(archClear, rayOpen);
    }
  }

  const invCount = 1 / cosList.length;
  const horizonOpen = openDirs * invCount;
  const groundSweep = clamp(farDropScore * invCount * 0.75, 0, 1);
  return clamp(0.45 * horizonOpen + 0.35 * groundSweep + 0.2 * archClear, 0, 1);
}

export interface StencilAnalysis {
  readonly kind: FeatureKind;
  readonly prominenceM: number;
  readonly reliefM: number;
  readonly vistaScore: number;
  readonly baseScore: number;
}

/**
 * Analyse 4-neighbour height stencil `(hE, hW, hN, hS)` at baseline span `spanM` around standable
 * height `h0` to classify its landform kind and pre-rarity notability score.
 */
export function analyseStencil(
  ctx: RingContext,
  probe: StandableProbe,
  hE: number,
  hW: number,
  hN: number,
  hS: number,
  hNE: number,
  hNW: number,
  hSE: number,
  hSW: number,
  spanM: number,
  refReliefM: number,
  detailedVista: boolean,
): StencilAnalysis {
  const h0 = probe.pos.h;
  const hMean = (hE + hW + hN + hS) * 0.25;
  const hMax = Math.max(h0, hE, hW, hN, hS, hNE, hNW, hSE, hSW);
  const hMin = Math.min(h0, hE, hW, hN, hS, hNE, hNW, hSE, hSW);
  const reliefM = hMax - hMin;

  // Discrete Hessian eigenvalues across s, u and diagonals.
  const kS = hE - 2 * h0 + hW;
  const kU = hN - 2 * h0 + hS;
  const kSU = 0.25 * (hNE - hNW - hSE + hSW);
  const trace = kS + kU;
  const diff = kS - kU;
  const disc = Math.sqrt(diff * diff + 4 * kSU * kSU);
  const lamMin = 0.5 * (trace - disc); // Most convex (ridge/peak negative)
  const lamMax = 0.5 * (trace + disc); // Most concave (canyon/basin positive)

  const vistaScore = evalVistaEye17(ctx, probe.absS, probe.pos.u, h0, detailedVista);

  const prom = h0 - hMean;
  const absLamMin = Math.abs(lamMin);
  const absLamMax = Math.abs(lamMax);

  let kind: FeatureKind;
  let shapeSignal = 0;

  if (h0 >= hE && h0 >= hW && h0 >= hN && h0 >= hS && lamMin < -1.5 && lamMax < -0.5) {
    kind = 'peak';
    shapeSignal = (h0 - Math.min(hE, hW, hN, hS)) / (refReliefM + 10);
  } else if (
    lamMax > 4 &&
    lamMax > absLamMin * 1.45 &&
    Math.max(hE + hW - 2 * h0, hN + hS - 2 * h0) > 6
  ) {
    // Elongated steep-walled incision / trough where the floor itself stays dry & standable.
    kind = 'canyon';
    shapeSignal = (hMax - h0) / (refReliefM + 12);
  } else if (h0 <= Math.min(hE, hW, hN, hS) + 2 && lamMin > 0.5 && hMean - h0 > 3) {
    kind = 'basin';
    shapeSignal = (hMean - h0) / (refReliefM + 10);
  } else if (lamMin < -2 && absLamMin > absLamMax * 1.35 && prom > -2) {
    kind = 'ridge';
    shapeSignal = (prom + absLamMin * 0.35) / (refReliefM + 10);
  } else if (vistaScore >= 0.45 && prom >= -3) {
    kind = 'vista';
    shapeSignal = vistaScore;
  } else if (prom >= 1.5) {
    kind = absLamMin > absLamMax * 1.25 ? 'ridge' : 'peak';
    shapeSignal = prom / (refReliefM + 8);
  } else if (prom <= -2.5) {
    kind = absLamMax > absLamMin * 1.4 ? 'canyon' : 'basin';
    shapeSignal = -prom / (refReliefM + 8);
  } else {
    kind = 'vista';
    shapeSignal = Math.max(0.25, vistaScore);
  }

  // Prominence [0, 1] scaled against local province terrain relief.
  const relScale = Math.max(12, Math.min(refReliefM, probe.maxAmpM * 0.45 + 18));
  const prominenceMag = Math.max(Math.abs(prom), reliefM * 0.25);
  const promNorm = prominenceMag / (prominenceMag + relScale);

  // Material + province contrast: snow/rock peaks, sand basins, terraced cliffs, clear skylines.
  const ids = ctx.materialIds;
  let matContrast = 0.2;
  if (probe.matId === ids.snow) matContrast = 0.9;
  else if (probe.matId === ids.rock) matContrast = 0.72;
  else if (probe.matId === ids.sand) matContrast = 0.55;
  else matContrast = 0.3 + clamp(probe.slope * 0.65, 0, 0.45);
  const reliefContrast = reliefM / (reliefM + Math.max(20, spanM * 0.22));
  const contrastNorm = clamp(0.55 * reliefContrast + 0.45 * matContrast, 0, 1);

  // Province-conditioned rarity: flat low-ridge biomes value rare canyons/ridges; rugged ones value rare vistas/basins.
  let rarity = 0.45;
  if (kind === 'canyon' || kind === 'basin') {
    rarity = probe.ridgeWeight > 0.45 ? 0.85 : 0.65;
  } else if (kind === 'ridge' || kind === 'peak') {
    rarity = probe.ridgeWeight < 0.25 ? 0.85 : 0.48;
  } else if (kind === 'vista') {
    rarity = 0.5 + 0.4 * vistaScore;
  }

  const combined =
    0.38 * promNorm + 0.24 * contrastNorm + 0.2 * clamp(shapeSignal, 0, 1) + 0.18 * rarity;
  const baseScore = clamp(0.12 + 0.86 * combined, 0.12, 0.98);

  return {
    kind,
    prominenceM: prominenceMag,
    reliefM,
    vistaScore,
    baseScore,
  };
}

/** Deterministic unsigned 32-bit `nameSeed` for `@arcward/address`'s `featureName(kind, nameSeed)`. */
export function computeNameSeed(baseSeed: number, ax: number, ay: number, kindId: number): number {
  const h = hash2(baseSeed ^ (kindId * 0x9e3779b9), ax | 0, ay | 0);
  return h >>> 0;
}

function isBaseWalkableAbs(ctx: RingContext, absS: number, u: number): boolean {
  const h = baseHeightAtAbs(ctx, absS, u, TERRAIN_OCTAVES);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return false;
  const hPS = baseHeightAtAbs(ctx, absS + SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const hMS = baseHeightAtAbs(ctx, absS - SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) return false;
  const hPU = baseHeightAtAbs(ctx, absS, u + SLOPE_EPS_M, TERRAIN_OCTAVES);
  const hMU = baseHeightAtAbs(ctx, absS, u - SLOPE_EPS_M, TERRAIN_OCTAVES);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  return dhds * dhds + dhdu * dhdu <= MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE;
}

/** Deterministic local nudge on base terrain first (zero water-network cost) before full-detail standable confirmation. */
export function snapToStandableNear(
  ctx: RingContext,
  absS: number,
  u: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  radiusM: number,
): StandableProbe | null {
  if (
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(radiusM) ||
    radiusM < 0 ||
    sMax < sMin ||
    uMax < uMin
  ) {
    return null;
  }
  const sPad = Math.min(0.5, (sMax - sMin) * 0.5);
  const uPad = Math.min(0.5, (uMax - uMin) * 0.5);
  const sLo = sMin + sPad;
  const sHi = sMax - sPad;
  const uLo = uMin + uPad;
  const uHi = uMax - uPad;
  const sSafe = clamp(absS, sLo, sHi);
  const uSafe = clamp(u, uLo, uHi);
  if (isBaseWalkableAbs(ctx, sSafe, uSafe)) {
    const direct = probeStandableAbs(ctx, sSafe, uSafe);
    if (direct) return direct;
  }

  // Filter candidate radial probes on fast base height + slope before invoking carved water queries.
  const radii = [radiusM * 0.25, radiusM * 0.55, radiusM];
  for (let rIdx = 0; rIdx < radii.length; rIdx++) {
    const r = radii[rIdx] as number;
    for (let dIdx = 0; dIdx < DIR8_COS.length; dIdx++) {
      const cs = clamp(sSafe + (DIR8_COS[dIdx] as number) * r, sLo, sHi);
      const cu = clamp(uSafe + (DIR8_SIN[dIdx] as number) * r, uLo, uHi);
      if (!isBaseWalkableAbs(ctx, cs, cu)) continue;
      const hit = probeStandableAbs(ctx, cs, cu);
      if (hit) return hit;
    }
  }
  return null;
}
