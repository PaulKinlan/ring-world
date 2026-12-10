// Shared terrain probing, 1.7m eye vista sightlines, landform classification, and scoring
// helpers for sector-scale and walking-scale notable features.
// Pure deterministic math + @arcward/detmath + @arcward/rng only (no Math.sin/cos/hypot/**).
import {
  type FeatureKind,
  floorMod,
  type RingPos,
  TILE_BASE_M,
  WATER_KIND_IDS,
} from '@arcward/core';
import { clamp, smoothstep } from '@arcward/detmath';
import { hash2 } from '@arcward/rng';
import {
  createProvinceBlend,
  type RingContext,
  sampleProvinceInto,
  TERRAIN_OCTAVES,
} from '../context/ring-context.ts';
import { resolveNonDefaultGenerator } from '../generators/dispatch.ts';
import {
  classifyMaterial,
  evalBaseHeightNormalised,
  groundAndWaterAt,
  heightAt,
} from '../terrain/layers.ts';
import { type ProvinceCarve, SEG_DRY } from '../water/carve/prepare.ts';
import { emptyWaterInfo, type WaterInfo } from '../water/carve/valley.ts';
import { WATERFALL_DROP_M, WATERFALL_SLOPE } from '../water/network/features.ts';
import {
  getProbeWaterfallWasmRuntime,
  PROBE_WATERFALL_CHUNK_SEGS,
  PROBE_WATERFALL_WASM_MIN_SEGS,
} from './probe-wasm/index.ts';
import {
  getGeneratorFeatureProfile,
  isFeatureInOneillOptionBWindow,
  resolveFeatureOptionBBandPairs,
} from './profiles.ts';
import {
  evalBaseHeightAbsWasm,
  evalStencil8Wasm,
  evalVistaEye17Wasm,
  snapFindBaseCandidateWasm,
} from './wasm/runtime.ts';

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
const snapCoordsScratch = new Float64Array(2);

const DIR8_COS = [1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2, 0, Math.SQRT1_2];
const DIR8_SIN = [0, Math.SQRT1_2, 1, Math.SQRT1_2, 0, -Math.SQRT1_2, -1, -Math.SQRT1_2];
const DIR4_COS = [1, 0, -1, 0];
const DIR4_SIN = [0, 1, 0, -1];

/** Normalise `(ts0, s, u, h)` safely without overflowing `ts0 * TILE_BASE_M` on large finite `ts0` or `s`. */
export function normaliseRingPos(ctx: RingContext, pos: RingPos): RingPos {
  if (!pos) {
    return { ts0: 0, s: 0, u: 0, h: 0 };
  }
  const safeU = Number.isFinite(pos.u) ? pos.u : 0;
  const safeH = Number.isFinite(pos.h) ? pos.h : 0;
  const tiles = ctx?.tilesAround0;
  const C = ctx?.spec?.circumferenceM;
  if (!Number.isFinite(tiles) || tiles <= 0 || !Number.isFinite(C) || C <= 0) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const rawTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  let nTs0 = rawTs0 < 0 || rawTs0 >= tiles ? floorMod(rawTs0, tiles) : rawTs0;
  let nS = Number.isFinite(pos.s) ? pos.s : 0;
  if (!Number.isInteger(nTs0)) {
    const whole = Math.floor(nTs0);
    nS += (nTs0 - whole) * TILE_BASE_M;
    nTs0 = whole;
  }
  if (nS < 0 || nS >= TILE_BASE_M) {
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
  return { ts0: nTs0, s: nS, u: safeU, h: safeH };
}

/** Normalise absolute `(absS, u, h)` onto `[0, C) x [-halfW, halfW]` as a canonical `RingPos`. */
export function makeNormPos(ctx: RingContext, absS: number, u: number, h: number): RingPos {
  const safeU = Number.isFinite(u) ? u : 0;
  const safeH = Number.isFinite(h) ? h : 0;
  const C = ctx?.spec?.circumferenceM;
  const tiles = ctx?.tilesAround0;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(tiles) || tiles <= 0) {
    return { ts0: 0, s: 0, u: safeU, h: safeH };
  }
  const safeAbsS = Number.isFinite(absS) ? absS : 0;
  const wrappedAbsS = safeAbsS >= 0 && safeAbsS < C ? safeAbsS : floorMod(safeAbsS, C);
  let ts0 = Math.floor(wrappedAbsS * INV_TILE_BASE);
  let s = wrappedAbsS - ts0 * TILE_BASE_M;
  if (s >= TILE_BASE_M) {
    s = 0;
    ts0 += 1;
  } else if (s < 0) {
    s = 0;
  }
  if (ts0 < 0 || ts0 >= tiles) {
    ts0 = floorMod(ts0, tiles);
  }
  return { ts0, s, u: safeU, h: safeH };
}

/** Convert a `RingPos` to continuous `[0, C)` along-ring distance. */
export function posToAbsS(pos: RingPos): number {
  return pos.ts0 * TILE_BASE_M + pos.s;
}

/** Shortest signed cylindrical delta along `s` from `absA` to `absB`. */
export function shortestDeltaS(absA: number, absB: number, circumferenceM: number): number {
  if (
    !Number.isFinite(absA) ||
    !Number.isFinite(absB) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    return 0;
  }
  let d = absB - absA;
  if (!Number.isFinite(d)) {
    d = floorMod(absB, circumferenceM) - floorMod(absA, circumferenceM);
  }
  const half = circumferenceM * 0.5;
  if (d > half) {
    d = d <= circumferenceM + half ? d - circumferenceM : floorMod(d + half, circumferenceM) - half;
  } else if (d < -half) {
    d =
      d >= -(circumferenceM + half)
        ? d + circumferenceM
        : floorMod(d + half, circumferenceM) - half;
  }
  return d;
}

/** Evaluate full-detail ground height at continuous absolute `(absS, u)`, safely wrapping `s`. */
export function heightAtAbs(ctx: RingContext, absS: number, u: number): number {
  const n = makeNormPos(ctx, absS, u, 0);
  return heightAt(ctx, n.ts0, n.s, n.u);
}

/** Pure-TS coarse base-terrain sample at continuous `(absS, u)`, clamped inside ring width. */
export function baseHeightAtAbsTs(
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
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  if (customGen !== null) {
    return customGen.heightAt(ctx, ts0, s, uClamped);
  }
  return evalBaseHeightNormalised(ctx, ts0, s, uClamped, octaveEnd);
}

/** Fast coarse base-terrain sample at continuous `(absS, u)`, clamped inside ring width. */
export function baseHeightAtAbs(
  ctx: RingContext,
  absS: number,
  u: number,
  octaveEnd: number,
): number {
  if (resolveNonDefaultGenerator(ctx.spec) === null) {
    const wasmVal = evalBaseHeightAbsWasm(ctx, absS, u, octaveEnd);
    if (wasmVal !== null) return wasmVal;
  }
  return baseHeightAtAbsTs(ctx, absS, u, octaveEnd);
}

/**
 * Sample 8-neighbour stencil `(hE, hW, hN, hS, hNE, hNW, hSE, hSW)` around `(ps, pu)` at `spanM`,
 * using the synchronous WAT/WASM probe kernel when available and pure TS fallback otherwise.
 */
export function evalStencilHeightsInto(
  ctx: RingContext,
  ps: number,
  pu: number,
  spanM: number,
  octaveEnd: number,
  outHeights: Float64Array,
): void {
  if (!outHeights || outHeights.length < 8) {
    throw new RangeError(
      `evalStencilHeightsInto: outHeights length (${outHeights?.length ?? 0}) must be >= 8`,
    );
  }
  if (
    resolveNonDefaultGenerator(ctx.spec) === null &&
    evalStencil8Wasm(ctx, ps, pu, spanM, octaveEnd, outHeights)
  ) {
    return;
  }
  outHeights[0] = baseHeightAtAbsTs(ctx, ps + spanM, pu, octaveEnd);
  outHeights[1] = baseHeightAtAbsTs(ctx, ps - spanM, pu, octaveEnd);
  outHeights[2] = baseHeightAtAbsTs(ctx, ps, pu + spanM, octaveEnd);
  outHeights[3] = baseHeightAtAbsTs(ctx, ps, pu - spanM, octaveEnd);
  outHeights[4] = baseHeightAtAbsTs(ctx, ps + spanM, pu + spanM, octaveEnd);
  outHeights[5] = baseHeightAtAbsTs(ctx, ps - spanM, pu + spanM, octaveEnd);
  outHeights[6] = baseHeightAtAbsTs(ctx, ps + spanM, pu - spanM, octaveEnd);
  outHeights[7] = baseHeightAtAbsTs(ctx, ps - spanM, pu - spanM, octaveEnd);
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
  if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) {
    return null;
  }
  const pos = makeNormPos(ctx, absS, u, 0);
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  const h = customGen
    ? customGen.heightAt(ctx, pos.ts0, pos.s, pos.u)
    : groundAndWaterAt(ctx, pos.ts0, pos.s, pos.u, scratchWater);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return null;
  if (customGen === null && scratchWater.kind !== 0 && scratchWater.surfaceM > h + 0.01) {
    return null;
  }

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
  const surfaceM =
    customGen === null && scratchWater.kind !== 0 ? scratchWater.surfaceM : Number.NaN;
  const matId = customGen
    ? customGen.materialAt(ctx, pos.ts0, pos.s, pos.u, h)
    : classifyMaterial(ctx, h, slope, uAbs, surfaceM);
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
 * Pure-TS vista calculation matching `evalVistaEye17` bit-for-bit.
 */
export function evalVistaEye17Ts(
  ctx: RingContext,
  absS: number,
  u: number,
  h0: number,
  detailed: boolean,
): number {
  if (
    !ctx?.spec ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(h0) ||
    !Number.isFinite(ctx.halfWidthM) ||
    ctx.halfWidthM <= 0
  ) {
    return 0;
  }
  const eyeH = h0 + EYE_HEIGHT_M;
  const R = ctx.spec.radiusM;
  const rawInv2R = Number.isFinite(R) && R > 0 ? 0.5 / R : 0;
  const inv2R = Number.isFinite(rawInv2R) ? rawInv2R : 0;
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
      const sh = baseHeightAtAbsTs(ctx, absS + cs * d, su, octaveEnd);
      if (!Number.isFinite(sh)) continue;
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
  if (resolveNonDefaultGenerator(ctx.spec) === null) {
    const wasmVista = evalVistaEye17Wasm(ctx, absS, u, h0, detailed);
    if (wasmVista !== null) return wasmVista;
  }
  return evalVistaEye17Ts(ctx, absS, u, h0, detailed);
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
  const h0 = Number.isFinite(probe?.pos?.h) ? probe.pos.h : 0;
  const sE = Number.isFinite(hE) ? hE : h0;
  const sW = Number.isFinite(hW) ? hW : h0;
  const sN = Number.isFinite(hN) ? hN : h0;
  const sS = Number.isFinite(hS) ? hS : h0;
  const sNE = Number.isFinite(hNE) ? hNE : h0;
  const sNW = Number.isFinite(hNW) ? hNW : h0;
  const sSE = Number.isFinite(hSE) ? hSE : h0;
  const sSW = Number.isFinite(hSW) ? hSW : h0;
  const safeSpanM = Number.isFinite(spanM) && spanM > 0 ? spanM : 1;
  const safeRefReliefM = Number.isFinite(refReliefM) && refReliefM >= 0 ? refReliefM : 0;
  const safeMaxAmpM = Number.isFinite(probe?.maxAmpM) && probe.maxAmpM >= 0 ? probe.maxAmpM : 0;
  const safeSlope = Number.isFinite(probe?.slope) && probe.slope >= 0 ? probe.slope : 0;
  const safeRidgeWeight = Number.isFinite(probe?.ridgeWeight) ? probe.ridgeWeight : 0;

  const hMean = (sE + sW + sN + sS) * 0.25;
  const hMax = Math.max(h0, sE, sW, sN, sS, sNE, sNW, sSE, sSW);
  const hMin = Math.min(h0, sE, sW, sN, sS, sNE, sNW, sSE, sSW);
  const reliefM = hMax - hMin;

  // Discrete Hessian eigenvalues across s, u and diagonals.
  const kS = sE - 2 * h0 + sW;
  const kU = sN - 2 * h0 + sS;
  const kSU = 0.25 * (sNE - sNW - sSE + sSW);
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

  if (h0 >= sE && h0 >= sW && h0 >= sN && h0 >= sS && lamMin < -1.5 && lamMax < -0.5) {
    kind = 'peak';
    shapeSignal = (h0 - Math.min(sE, sW, sN, sS)) / (safeRefReliefM + 10);
  } else if (
    lamMax > 4 &&
    lamMax > absLamMin * 1.45 &&
    Math.max(sE + sW - 2 * h0, sN + sS - 2 * h0) > 6
  ) {
    // Elongated steep-walled incision / trough where the floor itself stays dry & standable.
    kind = 'canyon';
    shapeSignal = (hMax - h0) / (safeRefReliefM + 12);
  } else if (h0 <= Math.min(sE, sW, sN, sS) + 2 && lamMin > 0.5 && hMean - h0 > 3) {
    kind = 'basin';
    shapeSignal = (hMean - h0) / (safeRefReliefM + 10);
  } else if (lamMin < -2 && absLamMin > absLamMax * 1.35 && prom > -2) {
    kind = 'ridge';
    shapeSignal = (prom + absLamMin * 0.35) / (safeRefReliefM + 10);
  } else if (vistaScore >= 0.45 && prom >= -3) {
    kind = 'vista';
    shapeSignal = vistaScore;
  } else if (prom >= 1.5) {
    kind = absLamMin > absLamMax * 1.25 ? 'ridge' : 'peak';
    shapeSignal = prom / (safeRefReliefM + 8);
  } else if (prom <= -2.5) {
    kind = absLamMax > absLamMin * 1.4 ? 'canyon' : 'basin';
    shapeSignal = -prom / (safeRefReliefM + 8);
  } else {
    kind = 'vista';
    shapeSignal = Math.max(0.25, vistaScore);
  }

  // Prominence [0, 1] scaled against local province terrain relief.
  const relScale = Math.max(12, Math.min(safeRefReliefM, safeMaxAmpM * 0.45 + 18));
  const prominenceMag = Math.max(Math.abs(prom), reliefM * 0.25);
  const promNorm = prominenceMag / (prominenceMag + relScale);

  // Material + province contrast: snow/rock peaks, sand basins, terraced cliffs, clear skylines.
  const ids = ctx.materialIds;
  let matContrast = 0.2;
  if (probe.matId === ids.snow) matContrast = 0.9;
  else if (probe.matId === ids.rock) matContrast = 0.72;
  else if (probe.matId === ids.sand) matContrast = 0.55;
  else matContrast = 0.3 + clamp(safeSlope * 0.65, 0, 0.45);
  const reliefContrast = reliefM / (reliefM + Math.max(20, safeSpanM * 0.22));
  const contrastNorm = clamp(0.55 * reliefContrast + 0.45 * matContrast, 0, 1);

  // Province-conditioned rarity: flat low-ridge biomes value rare canyons/ridges; rugged ones value rare vistas/basins.
  let rarity = 0.45;
  if (kind === 'canyon' || kind === 'basin') {
    rarity = safeRidgeWeight > 0.45 ? 0.85 : 0.65;
  } else if (kind === 'ridge' || kind === 'peak') {
    rarity = safeRidgeWeight < 0.25 ? 0.85 : 0.48;
  } else if (kind === 'vista') {
    rarity = 0.5 + 0.4 * vistaScore;
  }

  const safeShapeSignal = Number.isFinite(shapeSignal) ? clamp(shapeSignal, 0, 1) : 0;
  const combined =
    0.38 * (Number.isFinite(promNorm) ? promNorm : 0) +
    0.24 * (Number.isFinite(contrastNorm) ? contrastNorm : 0) +
    0.2 * safeShapeSignal +
    0.18 * rarity;
  const featureProfile = getGeneratorFeatureProfile(ctx.spec.generator);
  const kindBias = featureProfile ? (featureProfile.kindBias[kind] ?? 0) : 0;
  const baseScore = featureProfile
    ? clamp(0.12 + 0.86 * combined + kindBias, 0.12, 0.98)
    : clamp(0.12 + 0.86 * combined, 0.12, 0.98);

  return {
    kind,
    prominenceM: Number.isFinite(prominenceMag) ? prominenceMag : 0,
    reliefM: Number.isFinite(reliefM) ? reliefM : 0,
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
  if (ctx.spec.ends === 'caps' && isFeatureInOneillOptionBWindow(ctx.spec, absS)) return false;
  const h = baseHeightAtAbsTs(ctx, absS, u, TERRAIN_OCTAVES);
  if (!Number.isFinite(h) || h <= ctx.waterLevelM + DRY_CLEARANCE_M) return false;
  const hPS = baseHeightAtAbsTs(ctx, absS + SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const hMS = baseHeightAtAbsTs(ctx, absS - SLOPE_EPS_M, u, TERRAIN_OCTAVES);
  const dhds = (hPS - hMS) * INV_TWO_SLOPE_EPS;
  if (dhds > MAX_STANDABLE_SLOPE || dhds < -MAX_STANDABLE_SLOPE) return false;
  const hPU = baseHeightAtAbsTs(ctx, absS, u + SLOPE_EPS_M, TERRAIN_OCTAVES);
  const hMU = baseHeightAtAbsTs(ctx, absS, u - SLOPE_EPS_M, TERRAIN_OCTAVES);
  const dhdu = (hPU - hMU) * INV_TWO_SLOPE_EPS;
  return dhds * dhds + dhdu * dhdu <= MAX_STANDABLE_SLOPE * MAX_STANDABLE_SLOPE;
}

/** Pure-TS local nudge helper matching `snapToStandableNear` bit-for-bit. */
export function snapToStandableNearTs(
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

  if (
    resolveNonDefaultGenerator(ctx.spec) === null &&
    resolveFeatureOptionBBandPairs(ctx.spec) === 0
  ) {
    let k = 0;
    let usedWasm = false;
    while (k <= 24) {
      const foundK = snapFindBaseCandidateWasm(
        ctx,
        k,
        sSafe,
        uSafe,
        sLo,
        sHi,
        uLo,
        uHi,
        radiusM,
        snapCoordsScratch,
      );
      if (foundK === null) break;
      usedWasm = true;
      if (foundK < 0) return null;
      const hit = probeStandableAbs(
        ctx,
        snapCoordsScratch[0] as number,
        snapCoordsScratch[1] as number,
      );
      if (hit) return hit;
      k = foundK + 1;
    }
    if (usedWasm) return null;
  }

  return snapToStandableNearTs(ctx, absS, u, sMin, sMax, uMin, uMax, radiusM);
}

export interface WaterfallCandidate {
  readonly absS: number;
  readonly u: number;
  readonly dropM: number;
  readonly dischargeM3s: number;
  readonly halfWidthM: number;
  readonly rimCascade: boolean;
}

function emitWaterfallSegmentIfValid(
  p: ProvinceCarve,
  k: number,
  dropM: number,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): void {
  const ax = p.ax[k] as number;
  const ay = p.ay[k] as number;
  const bx = p.bx[k] as number;
  const by = p.by[k] as number;
  const dx = bx - ax;
  const dy = by - ay;
  const len = Math.sqrt(dx * dx + dy * dy);
  if (!Number.isFinite(len) || len <= 1e-6 || dropM / len < WATERFALL_SLOPE) return;
  const midS = floorMod(p.originS + (ax + bx) * 0.5, circumferenceM);
  const midU = p.originU + (ay + by) * 0.5;
  if (
    !Number.isFinite(midS) ||
    !Number.isFinite(midU) ||
    midS < sMin ||
    midS >= sMax ||
    midU < uMin ||
    midU > uMax
  ) {
    return;
  }
  const halfWidthM = ((p.ha[k] as number) + (p.hb[k] as number)) * 0.5;
  const avgDepth = ((p.da[k] as number) + (p.db[k] as number)) * 0.5;
  const avgSpeed = ((p.va[k] as number) + (p.vb[k] as number)) * 0.5;
  const dischargeM3s = 2 * halfWidthM * avgDepth * avgSpeed;
  if (!Number.isFinite(halfWidthM) || !Number.isFinite(dischargeM3s)) return;
  out.push({
    absS: midS,
    u: midU,
    dropM,
    dischargeM3s,
    halfWidthM,
    rimCascade: false,
  });
}

function resolveCarveWaterfallCount(
  p: ProvinceCarve,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): number {
  if (
    !p ||
    !out ||
    !Number.isFinite(p.count) ||
    p.count <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(sMin) ||
    !Number.isFinite(sMax) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(p.originS) ||
    !Number.isFinite(p.originU)
  ) {
    return 0;
  }
  const count = Math.min(
    Math.floor(p.count),
    p.flags.length,
    p.sa.length,
    p.sb.length,
    p.ax.length,
    p.ay.length,
    p.bx.length,
    p.by.length,
    p.ha.length,
    p.hb.length,
    p.da.length,
    p.db.length,
    p.va.length,
    p.vb.length,
  );
  return Math.max(0, count);
}

function collectBlockWaterfallsFromCountTs(
  p: ProvinceCarve,
  count: number,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): void {
  for (let k = 0; k < count; k++) {
    if (((p.flags[k] as number) & SEG_DRY) !== 0) continue;
    const dropM = (p.sa[k] as number) - (p.sb[k] as number);
    if (!Number.isFinite(dropM) || dropM < WATERFALL_DROP_M) continue;
    emitWaterfallSegmentIfValid(p, k, dropM, circumferenceM, sMin, sMax, uMin, uMax, out);
  }
}

/** Pure-TS waterfall collector reference matching `collectBlockWaterfalls` bit-for-bit. */
export function collectBlockWaterfallsTs(
  p: ProvinceCarve,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): void {
  const count = resolveCarveWaterfallCount(p, circumferenceM, sMin, sMax, uMin, uMax, out);
  if (count <= 0) return;
  collectBlockWaterfallsFromCountTs(p, count, circumferenceM, sMin, sMax, uMin, uMax, out);
}

/**
 * Collect wet river/stream waterfall reaches (`dropM >= WATERFALL_DROP_M`, `slope >= WATERFALL_SLOPE`)
 * from a prepared `ProvinceCarve` block whose midpoints lie inside `[sMin, sMax) x [uMin, uMax]`.
 */
export function collectBlockWaterfalls(
  p: ProvinceCarve,
  circumferenceM: number,
  sMin: number,
  sMax: number,
  uMin: number,
  uMax: number,
  out: WaterfallCandidate[],
): void {
  const count = resolveCarveWaterfallCount(p, circumferenceM, sMin, sMax, uMin, uMax, out);
  if (count <= 0) return;
  if (
    count >= PROBE_WATERFALL_WASM_MIN_SEGS &&
    p.flags instanceof Uint8Array &&
    p.sa instanceof Float64Array &&
    p.sb instanceof Float64Array
  ) {
    const rt = getProbeWaterfallWasmRuntime();
    if (rt !== null) {
      const wasmFlags = rt.flags;
      const wasmSa = rt.sa;
      const wasmSb = rt.sb;
      const outIdx = rt.outIdx;
      for (let base = 0; base < count; base += PROBE_WATERFALL_CHUNK_SEGS) {
        const end = Math.min(count, base + PROBE_WATERFALL_CHUNK_SEGS);
        const chunkLen = end - base;
        wasmFlags.set(
          base === 0 && p.flags.length === chunkLen ? p.flags : p.flags.subarray(base, end),
          0,
        );
        wasmSa.set(base === 0 && p.sa.length === chunkLen ? p.sa : p.sa.subarray(base, end), 0);
        wasmSb.set(base === 0 && p.sb.length === chunkLen ? p.sb : p.sb.subarray(base, end), 0);
        const hits = rt.filterWaterfallCandidates(chunkLen, SEG_DRY, WATERFALL_DROP_M);
        for (let h = 0; h < hits; h++) {
          const k = base + (outIdx[h] as number);
          const dropM = (p.sa[k] as number) - (p.sb[k] as number);
          emitWaterfallSegmentIfValid(p, k, dropM, circumferenceM, sMin, sMax, uMin, uMax, out);
        }
      }
      return;
    }
  }
  collectBlockWaterfallsFromCountTs(p, count, circumferenceM, sMin, sMax, uMin, uMax, out);
}

/**
 * Find the strongest wet waterfall segment inside a small walking-cell box `[sStart, sEnd) x [uMin, uMax]`
 * using `ProvinceCarve`'s O(1) CSR spatial buckets.
 */
export function findCellWaterfall(
  p: ProvinceCarve,
  circumferenceM: number,
  sStart: number,
  sEnd: number,
  uMin: number,
  uMax: number,
): WaterfallCandidate | null {
  if (
    !p ||
    !Number.isFinite(p.count) ||
    p.count <= 0 ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(p.cellM) ||
    p.cellM <= 0 ||
    !Number.isFinite(sStart) ||
    !Number.isFinite(sEnd) ||
    !Number.isFinite(uMin) ||
    !Number.isFinite(uMax) ||
    !Number.isFinite(p.originS) ||
    !Number.isFinite(p.originU) ||
    !Number.isFinite(p.spanS) ||
    !p.bucketStart ||
    !p.bucketItems
  ) {
    return null;
  }
  const sMid = (sStart + sEnd) * 0.5;
  let rsMid = sMid - p.originS;
  if (rsMid > (p.spanS + circumferenceM) * 0.5) rsMid -= circumferenceM;
  else if (rsMid < (p.spanS - circumferenceM) * 0.5) rsMid += circumferenceM;
  const halfS = (sEnd - sStart) * 0.5;
  const cellM = p.cellM;
  const pad = p.bucketPad ?? 0;
  const bnx = p.nx + 2 * pad;
  const bny = p.ny + 2 * pad;
  if (!Number.isFinite(bnx) || !Number.isFinite(bny) || bnx <= 0 || bny <= 0) return null;
  const ci0 = Math.max(0, Math.floor((rsMid - halfS) / cellM) + pad);
  const ci1 = Math.min(bnx - 1, Math.floor((rsMid + halfS) / cellM) + pad);
  const cj0 = Math.max(0, Math.floor((uMin - p.originU) / cellM) + pad);
  const cj1 = Math.min(bny - 1, Math.floor((uMax - p.originU) / cellM) + pad);
  if (ci1 < ci0 || cj1 < cj0) return null;

  const segCap = Math.min(
    Math.floor(p.count),
    p.flags.length,
    p.sa.length,
    p.sb.length,
    p.ax.length,
    p.ay.length,
    p.bx.length,
    p.by.length,
    p.ha.length,
    p.hb.length,
    p.da.length,
    p.db.length,
    p.va.length,
    p.vb.length,
  );
  if (segCap <= 0) return null;
  const bucketStartLen = p.bucketStart.length;
  const bucketItemsLen = p.bucketItems.length;

  let best: WaterfallCandidate | null = null;
  let bestMetric = -1;
  for (let cj = cj0; cj <= cj1; cj++) {
    const rowOff = cj * bnx;
    for (let ci = ci0; ci <= ci1; ci++) {
      const bcell = rowOff + ci;
      if (bcell < 0 || bcell + 1 >= bucketStartLen) continue;
      const b0 = Math.max(0, p.bucketStart[bcell] as number);
      const b1 = Math.min(bucketItemsLen, p.bucketStart[bcell + 1] as number);
      for (let q = b0; q < b1; q++) {
        const k = p.bucketItems[q] as number;
        if (k < 0 || k >= segCap) continue;
        if (((p.flags[k] as number) & SEG_DRY) !== 0) continue;
        const dropM = (p.sa[k] as number) - (p.sb[k] as number);
        if (!Number.isFinite(dropM) || dropM < WATERFALL_DROP_M) continue;
        const ax = p.ax[k] as number;
        const ay = p.ay[k] as number;
        const bx = p.bx[k] as number;
        const by = p.by[k] as number;
        const dx = bx - ax;
        const dy = by - ay;
        const len = Math.sqrt(dx * dx + dy * dy);
        if (!Number.isFinite(len) || len <= 1e-6 || dropM / len < WATERFALL_SLOPE) continue;
        const midS = floorMod(p.originS + (ax + bx) * 0.5, circumferenceM);
        const midU = p.originU + (ay + by) * 0.5;
        if (
          !Number.isFinite(midS) ||
          !Number.isFinite(midU) ||
          midS < sStart ||
          midS >= sEnd ||
          midU < uMin ||
          midU > uMax
        ) {
          continue;
        }
        const halfWidthM = ((p.ha[k] as number) + (p.hb[k] as number)) * 0.5;
        const avgDepth = ((p.da[k] as number) + (p.db[k] as number)) * 0.5;
        const avgSpeed = ((p.va[k] as number) + (p.vb[k] as number)) * 0.5;
        const dischargeM3s = 2 * halfWidthM * avgDepth * avgSpeed;
        const metric = dropM * (1 + dischargeM3s * 0.05);
        if (Number.isFinite(metric) && Number.isFinite(halfWidthM) && metric > bestMetric) {
          bestMetric = metric;
          best = {
            absS: midS,
            u: midU,
            dropM,
            dischargeM3s,
            halfWidthM,
            rimCascade: false,
          };
        }
      }
    }
  }
  return best;
}

const adjWaterScratch: WaterInfo = emptyWaterInfo();

/**
 * Probe 4 cardinal offsets at `spanM` around `(absS, u)` for open sea, lake, or river water.
 * Returns the adjacent water surface elevation in metres, or `NaN` when dry on all sides.
 */
export function probeAdjacentWaterM(
  ctx: RingContext,
  absS: number,
  u: number,
  spanM: number,
): number {
  if (
    !ctx ||
    !Number.isFinite(absS) ||
    !Number.isFinite(u) ||
    !Number.isFinite(spanM) ||
    spanM < 0 ||
    !Number.isFinite(ctx.halfWidthM)
  ) {
    return Number.NaN;
  }
  const customGen = resolveNonDefaultGenerator(ctx.spec);
  for (let dIdx = 0; dIdx < DIR4_COS.length; dIdx++) {
    const nu = u + (DIR4_SIN[dIdx] as number) * spanM;
    if (Math.abs(nu) > ctx.halfWidthM) continue;
    const np = makeNormPos(ctx, absS + (DIR4_COS[dIdx] as number) * spanM, nu, 0);
    if (customGen !== null) {
      const nh = customGen.heightAt(ctx, np.ts0, np.s, np.u);
      if (!Number.isFinite(nh)) continue;
      if (nh <= ctx.waterLevelM) return ctx.waterLevelM;
      if (customGen.materialAt(ctx, np.ts0, np.s, np.u, nh) === ctx.materialIds.water) {
        return ctx.waterLevelM;
      }
      continue;
    }
    const nh = groundAndWaterAt(ctx, np.ts0, np.s, np.u, adjWaterScratch);
    if (!Number.isFinite(nh)) continue;
    if (nh <= ctx.waterLevelM) return ctx.waterLevelM;
    const wk = adjWaterScratch.kind;
    if (
      (wk === WATER_KIND_IDS.sea || wk === WATER_KIND_IDS.lake || wk === WATER_KIND_IDS.river) &&
      Number.isFinite(adjWaterScratch.surfaceM) &&
      adjWaterScratch.surfaceM > nh + 0.05
    ) {
      return adjWaterScratch.surfaceM;
    }
  }
  return Number.NaN;
}

/** Deterministic notability score in `[0.24, 0.95]` for coastal/headland/lakeside `'shore'` landmarks. */
export function scoreShoreFeature(
  ctx: RingContext,
  probe: StandableProbe,
  reliefM: number,
  vistaScore: number,
  wetCount: number,
  waterSurfaceM: number,
): number {
  const safeH = Number.isFinite(probe?.pos?.h) ? probe.pos.h : 0;
  const safeWater = Number.isFinite(waterSurfaceM) ? waterSurfaceM : 0;
  const heightAboveWater = Math.max(0, safeH - safeWater);
  const headlandScore = heightAboveWater / (heightAboveWater + 38);
  const safeWet = Number.isFinite(wetCount) ? wetCount : 0;
  const exposureScore = clamp(safeWet / 5, 0.2, 1);
  const safeRelief = Number.isFinite(reliefM) && reliefM >= 0 ? reliefM : 0;
  const reliefScore = safeRelief / (safeRelief + 45);
  const safeVista = Number.isFinite(vistaScore) ? clamp(vistaScore, 0, 1) : 0;
  const ids = ctx.materialIds;
  let matScore = 0.55;
  if (probe.matId === ids.rock) matScore = 0.86;
  else if (probe.matId === ids.sand) matScore = 0.8;
  else if (probe.matId === ids.snow) matScore = 0.84;
  const combined =
    0.34 * safeVista +
    0.26 * exposureScore +
    0.22 * headlandScore +
    0.1 * reliefScore +
    0.08 * matScore;
  const featureProfile = getGeneratorFeatureProfile(ctx.spec.generator);
  const shoreBias = featureProfile ? (featureProfile.kindBias.shore ?? 0) : 0;
  return featureProfile
    ? clamp(0.24 + 0.71 * combined + shoreBias, 0.24, 0.95)
    : clamp(0.24 + 0.71 * combined, 0.24, 0.95);
}

/** Deterministic notability score in `[0.42, 0.98]` for steep river drops and flowing rim cascades. */
export function scoreWaterfallFeature(
  dropM: number,
  dischargeM3s: number,
  vistaScore: number,
  rimCascade: boolean,
): number {
  const safeDrop = Number.isFinite(dropM) && dropM >= 0 ? dropM : 0;
  const safeFlow = Number.isFinite(dischargeM3s) && dischargeM3s >= 0 ? dischargeM3s : 0;
  const safeVista = Number.isFinite(vistaScore) ? clamp(vistaScore, 0, 1) : 0;
  const dropScore = safeDrop / (safeDrop + 45);
  const flowScore = safeFlow / (safeFlow + 60);
  const rimBonus = rimCascade ? 0.14 : 0;
  const combined = 0.44 * dropScore + 0.28 * flowScore + 0.28 * safeVista + rimBonus;
  return clamp(0.42 + 0.56 * clamp(combined, 0, 1), 0.42, 0.98);
}
