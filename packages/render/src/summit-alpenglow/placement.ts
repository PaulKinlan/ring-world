// Deterministic wrap-safe high-summit finder & zero-allocation packing for
// High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo (`?flags=summit-alpenglow`,
// order 384 = PASS_ORDER.clouds + 74).
//
// Features:
// - Activates during golden/blue-hour twilight (`sunElevRad in [-0.09, +0.18]`) on atmospheric
//   worlds (`density > 0.02`), wrapping high mountain summits & prominent ridges (`h >= 340 m`)
//   in a luminous rose-coral & warm-crimson atmospheric alpenglow scattering veil.
// - Wrap-safe `120 m` high-summit concentric shell grid with warm-frame `0`-probe cache,
//   zero per-frame heap allocations, and injectable `SummitHeightSampler`.
// - Strict O'Neill Option B glass window-strip exclusion (even `6` & odd `3` bands, `1.5%` margin
//   checked at both summit center & lateral halo edges).
// - Strict `0`-draw / `0`-writeBuffer skips: `inactive`, `midday` (`> 0.18`), `deep-night`
//   (`< -0.09`), `vacuum` (`<= 0.02`), `wrecked`, `no-summits`, `zero-viewport`.
// - WCAG-calm additive HDR cap (`<= 0.28`) & exact `0`-byte `reducedMotion` freeze.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  createSummitAlpenglowWasmViews,
  isSummitAlpenglowTsFallbackForced,
  SA_F64_CAM_S,
  SA_F64_CAM_U,
  SA_F64_CELL_M,
  SA_F64_CIRC_M,
  SA_F64_HALF_WIDTH_LIMIT,
  SA_F64_MAX_RANGE2,
  SA_F64_MIN_ELEV_M,
  SA_F64_MIN_RANGE2,
  SA_F64_SNAP_STEP,
  SA_I32_CAM_CELL_S,
  SA_I32_CAM_CELL_U,
  SA_I32_CELLS_AROUND,
  SA_I32_MAX_SUMMITS,
  SA_I32_PAIRS,
  SA_I32_SEED_LO,
  SA_PROP_CRIMSON_BIAS,
  SA_PROP_HALF_HEIGHT_M,
  SA_PROP_HALF_WIDTH_M,
  SA_PROP_PHASE_01,
  SA_PROP_PROMINENCE_01,
  SA_PROP_SUMMIT_H,
  SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES,
  SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS,
  SUMMIT_ALPENGLOW_WASM_PROP_F64S,
  type SummitAlpenglowWasmViews,
} from './wasm/runtime.ts';

/** Feature flag gating high-peak rose-coral alpenglow halos (`?flags=summit-alpenglow`). */
export const SUMMIT_ALPENGLOW_FLAG = 'summit-alpenglow';

/**
 * Unused pass order: `PASS_ORDER.clouds + 74` (`384`), strictly after `meadow-butterflies` (`383`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const SUMMIT_ALPENGLOW_PASS_ORDER = PASS_ORDER.clouds + 74; // 384

/** Minimum sun elevation (rad) before `deep-night` skip (`-0.09 rad ~ -5.2 deg`). */
export const SUMMIT_ALPENGLOW_MIN_SUN_ELEV_RAD = -0.09;
/** Maximum sun elevation (rad) before `midday` skip (`+0.18 rad ~ +10.3 deg`). */
export const SUMMIT_ALPENGLOW_MAX_SUN_ELEV_RAD = 0.18;
/** Minimum atmospheric density below which no atmospheric alpenglow scatter exists. */
export const SUMMIT_ALPENGLOW_MIN_AIR_DENSITY = 0.02;
/** Minimum summit elevation (metres) to receive high-peak alpenglow halo (`>= 340 m`). */
export const SUMMIT_ALPENGLOW_MIN_ELEV_M = 340;
/** WCAG-calm additive HDR luminance ceiling per channel. */
export const SUMMIT_ALPENGLOW_HDR_CAP = 0.28;

/** High-summit probe grid spacing (metres). */
export const SUMMIT_ALPENGLOW_CELL_M = 120;
/** Concentric outward shell count (`±12` cells = `±1,440 m` visibility range). */
export const SUMMIT_ALPENGLOW_GRID_RADIUS = 12;
export const SUMMIT_ALPENGLOW_MAX_RANGE_M = SUMMIT_ALPENGLOW_CELL_M * SUMMIT_ALPENGLOW_GRID_RADIUS; // 1,440 m

/** Maximum visible summit halos packed in 1 instanced draw (`draw(6, visible)`) on `high`. */
export const SUMMIT_ALPENGLOW_MAX_SUMMITS = 48;
/** Reduced instance cap on `low` quality preset. */
export const SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS = 24;

/** Uniform block: 4 x vec4<f32> = 64 bytes. */
export const SUMMIT_ALPENGLOW_UNIFORM_FLOATS = 16;
export const SUMMIT_ALPENGLOW_UNIFORM_BYTES = SUMMIT_ALPENGLOW_UNIFORM_FLOATS * 4;
/** Per-summit instance: 3 x vec4<f32> = 48 bytes. */
export const SUMMIT_ALPENGLOW_INSTANCE_FLOATS = 12;
export const SUMMIT_ALPENGLOW_INSTANCE_BYTES = SUMMIT_ALPENGLOW_INSTANCE_FLOATS * 4;
export const SUMMIT_ALPENGLOW_STORAGE_FLOATS =
  SUMMIT_ALPENGLOW_MAX_SUMMITS * SUMMIT_ALPENGLOW_INSTANCE_FLOATS;
export const SUMMIT_ALPENGLOW_STORAGE_BYTES = SUMMIT_ALPENGLOW_STORAGE_FLOATS * 4;

export type SummitHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type SummitAlpenglowSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'midday'
  | 'deep-night'
  | 'no-summits';

export interface SummitAlpenglowViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface SummitAlpenglowDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly strengthBoost?: number | null;
}

interface CachedAlpenglowSummit {
  worldS: number;
  worldU: number;
  summitH: number;
  halfWidthM: number;
  halfHeightM: number;
  prominence01: number;
  phase01: number;
  crimsonBias: number;
}

export interface SummitAlpenglowScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly summits: CachedAlpenglowSummit[];
  readonly dist2: Float64Array;
  readonly wasmViews: SummitAlpenglowWasmViews;
  summitCount: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedSampler: SummitHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  cachedMaxSummits: number;
  hasCache: boolean;
}

export interface SummitAlpenglowPackResult {
  skip: boolean;
  reason: SummitAlpenglowSkipReason;
  summitCount: number;
  cacheHit: boolean;
  probes: number;
  sunElevRad: number;
  twilightWeight: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function ringSeedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x517cc1b7;
}

function ringSeedBigInt(ring: RingSpec): bigint {
  const s = ring.seed;
  if (typeof s === 'bigint') return s;
  if (typeof s === 'number' && Number.isFinite(s)) return BigInt(Math.trunc(s));
  return 0n;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

function probeAt(
  sampler: SummitHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circM = ring.circumferenceM;
  const wrappedS = circM > 0 ? floorMod(worldS, circM) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOff = wrappedS - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, sOff, worldU);
  return Number.isFinite(h) ? h : 0;
}

function isWindowStripByPairs(
  circM: number,
  pairs: number,
  worldS: number,
  halfWidthM: number,
): boolean {
  if (pairs <= 0 || !Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(worldS / circM, 1);
  const lateralNorm = Math.max(0, halfWidthM) / circM;
  const marginNorm = lateralNorm + 0.015 / (2 * pairs);
  const checkStrip = (sn: number): boolean => {
    const f = floorMod(sn, 1);
    const p = floorMod(f * pairs, 1);
    return p >= 0.5;
  };
  return checkStrip(sNorm) || checkStrip(sNorm - marginNorm) || checkStrip(sNorm + marginNorm);
}

function prepSummitCellsTs(v: SummitAlpenglowWasmViews): number {
  const iv = v.cfgI32;
  const fv = v.cfgF64;
  const cellsAround = iv[SA_I32_CELLS_AROUND] ?? 0;
  const camCellS = iv[SA_I32_CAM_CELL_S] ?? 0;
  const camCellU = iv[SA_I32_CAM_CELL_U] ?? 0;
  const seedLo = iv[SA_I32_SEED_LO] ?? 0;
  const pairs = iv[SA_I32_PAIRS] ?? 0;

  const cellM = fv[SA_F64_CELL_M] ?? 0;
  const circM = fv[SA_F64_CIRC_M] ?? 0;
  const halfWidthLimit = fv[SA_F64_HALF_WIDTH_LIMIT] ?? 0;
  const camS = fv[SA_F64_CAM_S] ?? 0;
  const camU = fv[SA_F64_CAM_U] ?? 0;
  const minRange2 = fv[SA_F64_MIN_RANGE2] ?? 0;
  const maxRange2 = fv[SA_F64_MAX_RANGE2] ?? 0;

  if (
    cellsAround <= 0 ||
    !Number.isFinite(cellM) ||
    cellM <= 0 ||
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU)
  ) {
    return 0;
  }

  let candCount = 0;
  for (let shell = 1; shell <= SUMMIT_ALPENGLOW_GRID_RADIUS; shell++) {
    for (let duIdx = -shell; duIdx <= shell; duIdx++) {
      for (let dsIdx = -shell; dsIdx <= shell; dsIdx++) {
        if (Math.abs(dsIdx) !== shell && Math.abs(duIdx) !== shell) continue;
        if (candCount >= SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES) continue;

        const gS = floorMod(camCellS + dsIdx, cellsAround);
        const gU = camCellU + duIdx;

        const h0 = hashU32(gS, gU, seedLo ^ 0x414c5045);
        const jitterS = (hashUnit(mixHashU32(h0, 17)) - 0.5) * 0.4 * cellM;
        const jitterU = (hashUnit(mixHashU32(h0, 31)) - 0.5) * 0.4 * cellM;

        const baseS = floorMod((gS + 0.5) * cellM + jitterS, circM);
        const baseU = (gU + 0.5) * cellM + jitterU;

        if (Math.abs(baseU) > halfWidthLimit) continue;

        const ds0 = wrapDeltaS(baseS, camS, circM);
        const du0 = baseU - camU;
        const d20 = ds0 * ds0 + du0 * du0;
        if (d20 < minRange2 || d20 > maxRange2) continue;

        const haloHalfW = 105 + hashUnit(mixHashU32(h0, 53)) * 115;
        if (isWindowStripByPairs(circM, pairs, baseS, haloHalfW)) continue;

        v.candBaseS[candCount] = baseS;
        v.candBaseU[candCount] = baseU;
        v.candHalfW[candCount] = haloHalfW;
        v.candH0[candCount] = h0;
        candCount++;
      }
    }
  }
  return candCount;
}

function evalSummitCellTs(
  v: SummitAlpenglowWasmViews,
  candIdx: number,
  hC: number,
  hSp: number,
  hSm: number,
  hUp: number,
  hUm: number,
  count: number,
): number {
  const iv = v.cfgI32;
  const fv = v.cfgF64;
  let maxSummits = iv[SA_I32_MAX_SUMMITS] ?? 0;
  if (maxSummits <= 0) return 0;
  if (maxSummits > SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS) {
    maxSummits = SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS;
  }
  let curCount = count < 0 ? 0 : Math.min(count, maxSummits);
  if (candIdx < 0 || candIdx >= SUMMIT_ALPENGLOW_WASM_MAX_CANDIDATES) return curCount;

  const pairs = iv[SA_I32_PAIRS] ?? 0;
  const circM = fv[SA_F64_CIRC_M] ?? 0;
  const camS = fv[SA_F64_CAM_S] ?? 0;
  const camU = fv[SA_F64_CAM_U] ?? 0;
  const minRange2 = fv[SA_F64_MIN_RANGE2] ?? 0;
  const maxRange2 = fv[SA_F64_MAX_RANGE2] ?? 0;
  const snapStep = fv[SA_F64_SNAP_STEP] ?? 45;
  const minElevM = fv[SA_F64_MIN_ELEV_M] ?? SUMMIT_ALPENGLOW_MIN_ELEV_M;

  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(camS) || !Number.isFinite(camU)) {
    return curCount;
  }

  const sHC = Number.isFinite(hC) ? hC : 0;
  const sHSp = Number.isFinite(hSp) ? hSp : 0;
  const sHSm = Number.isFinite(hSm) ? hSm : 0;
  const sHUp = Number.isFinite(hUp) ? hUp : 0;
  const sHUm = Number.isFinite(hUm) ? hUm : 0;

  const baseS = v.candBaseS[candIdx] ?? 0;
  const baseU = v.candBaseU[candIdx] ?? 0;
  const haloHalfW = v.candHalfW[candIdx] ?? 0;
  const h0 = v.candH0[candIdx] ?? 0;

  let bestH = sHC;
  let bestS = baseS;
  let bestU = baseU;
  if (sHSp > bestH) {
    bestH = sHSp;
    bestS = floorMod(baseS + snapStep, circM);
    bestU = baseU;
  }
  if (sHSm > bestH) {
    bestH = sHSm;
    bestS = floorMod(baseS - snapStep, circM);
    bestU = baseU;
  }
  if (sHUp > bestH) {
    bestH = sHUp;
    bestS = baseS;
    bestU = baseU + snapStep;
  }
  if (sHUm > bestH) {
    bestH = sHUm;
    bestS = baseS;
    bestU = baseU - snapStep;
  }

  if (bestH < minElevM) return curCount;
  const minN = Math.min(sHC, sHSp, sHSm, sHUp, sHUm);
  const prominence = bestH - minN;
  if (prominence < 10) return curCount;

  if (isWindowStripByPairs(circM, pairs, bestS, haloHalfW)) return curCount;

  const ds = wrapDeltaS(bestS, camS, circM);
  const du = bestU - camU;
  const dist2 = ds * ds + du * du;
  if (dist2 < minRange2 || dist2 > maxRange2) return curCount;

  const prominence01 = clamp01((prominence - 10) / 140 + (bestH - 340) / 900);
  const halfHeightM = clamp(65 + prominence * 0.45 + hashUnit(mixHashU32(h0, 79)) * 55, 65, 195);
  const phase01 = hashUnit(mixHashU32(h0, 107));
  const crimsonBias = clamp01(0.25 + hashUnit(mixHashU32(h0, 139)) * 0.65);

  let slot = curCount;
  if (curCount < maxSummits) {
    curCount++;
  } else {
    let worstIdx = -1;
    let worstD2 = dist2;
    for (let i = 0; i < maxSummits; i++) {
      const d2i = v.dist2[i] ?? 0;
      if (d2i > worstD2) {
        worstD2 = d2i;
        worstIdx = i;
      }
    }
    if (worstIdx < 0) return curCount;
    slot = worstIdx;
  }

  v.sumWorldS[slot] = bestS;
  v.sumWorldU[slot] = bestU;
  v.dist2[slot] = dist2;
  const pOff = slot * SUMMIT_ALPENGLOW_WASM_PROP_F64S;
  v.sumProps[pOff + SA_PROP_SUMMIT_H] = bestH;
  v.sumProps[pOff + SA_PROP_HALF_HEIGHT_M] = halfHeightM;
  v.sumProps[pOff + SA_PROP_HALF_WIDTH_M] = haloHalfW;
  v.sumProps[pOff + SA_PROP_PROMINENCE_01] = prominence01;
  v.sumProps[pOff + SA_PROP_PHASE_01] = phase01;
  v.sumProps[pOff + SA_PROP_CRIMSON_BIAS] = crimsonBias;
  return curCount;
}

function packSummitHalosTs(
  v: SummitAlpenglowWasmViews,
  summitCount: number,
  camS: number,
  camU: number,
  circM: number,
  maxRangeM: number,
): number {
  const count = Math.min(Math.max(0, summitCount), SUMMIT_ALPENGLOW_WASM_MAX_SUMMITS);
  const inst = v.instances;
  const sumProps = v.sumProps;
  for (let i = 0; i < count; i++) {
    const worldS = v.sumWorldS[i] ?? 0;
    const worldU = v.sumWorldU[i] ?? 0;
    const ds = wrapDeltaS(worldS, camS, circM);
    const du = worldU - camU;
    const distM = Math.hypot(ds, du);
    const nearFade = smoothstep(80, 210, distM);
    const farFade = 1.0 - smoothstep(maxRangeM * 0.72, maxRangeM, distM);
    const distFade = clamp01(nearFade * Math.max(farFade, 0.14));

    const pOff = i * SUMMIT_ALPENGLOW_WASM_PROP_F64S;
    const off = i * SUMMIT_ALPENGLOW_INSTANCE_FLOATS;
    inst[off] = ds;
    inst[off + 1] = du;
    inst[off + 2] = sumProps[pOff + SA_PROP_SUMMIT_H] ?? 0;
    inst[off + 3] = sumProps[pOff + SA_PROP_HALF_HEIGHT_M] ?? 0;
    inst[off + 4] = sumProps[pOff + SA_PROP_HALF_WIDTH_M] ?? 0;
    inst[off + 5] = sumProps[pOff + SA_PROP_PROMINENCE_01] ?? 0;
    inst[off + 6] = sumProps[pOff + SA_PROP_PHASE_01] ?? 0;
    inst[off + 7] = distFade;
    inst[off + 8] = sumProps[pOff + SA_PROP_CRIMSON_BIAS] ?? 0;
    inst[off + 9] = 0;
    inst[off + 10] = 0;
    inst[off + 11] = 0;
  }
  return count;
}

function syncSummitsPool(
  summits: CachedAlpenglowSummit[],
  v: SummitAlpenglowWasmViews,
  count: number,
): void {
  const sumWorldS = v.sumWorldS;
  const sumWorldU = v.sumWorldU;
  const sumProps = v.sumProps;
  for (let i = 0; i < count; i++) {
    const dst = summits[i];
    if (!dst) break;
    const pOff = i * SUMMIT_ALPENGLOW_WASM_PROP_F64S;
    dst.worldS = sumWorldS[i] ?? 0;
    dst.worldU = sumWorldU[i] ?? 0;
    dst.summitH = sumProps[pOff + SA_PROP_SUMMIT_H] ?? 0;
    dst.halfHeightM = sumProps[pOff + SA_PROP_HALF_HEIGHT_M] ?? 0;
    dst.halfWidthM = sumProps[pOff + SA_PROP_HALF_WIDTH_M] ?? 0;
    dst.prominence01 = sumProps[pOff + SA_PROP_PROMINENCE_01] ?? 0;
    dst.phase01 = sumProps[pOff + SA_PROP_PHASE_01] ?? 0;
    dst.crimsonBias = sumProps[pOff + SA_PROP_CRIMSON_BIAS] ?? 0;
  }
}

/** Allocates reusable zero-allocation scratch buffers for `SummitAlpenglowPass`. */
export function createSummitAlpenglowScratch(): SummitAlpenglowScratch {
  const wasmViews = createSummitAlpenglowWasmViews();
  const summits: CachedAlpenglowSummit[] = [];
  for (let i = 0; i < SUMMIT_ALPENGLOW_MAX_SUMMITS; i++) {
    summits.push({
      worldS: 0,
      worldU: 0,
      summitH: 400,
      halfWidthM: 120,
      halfHeightM: 80,
      prominence01: 0.7,
      phase01: 0,
      crimsonBias: 0.5,
    });
  }
  return {
    uniforms: wasmViews.uniforms,
    instances: wasmViews.instances,
    light: createLightSample(),
    summits,
    dist2: wasmViews.dist2,
    wasmViews,
    summitCount: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedSampler: null,
    cachedCellS: 0,
    cachedCellU: 0,
    cachedMaxSummits: 0,
    hasCache: false,
  };
}

/**
 * Evaluates golden/blue-hour twilight alpenglow strength `[0, 1]` over `sunElevRad in [-0.09, +0.18]`,
 * peaking warmly right across the horizon crossing `[-0.02, +0.06]`.
 */
export function computeSummitAlpenglowTwilightWeight(sunElevRad: number): number {
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < SUMMIT_ALPENGLOW_MIN_SUN_ELEV_RAD ||
    sunElevRad > SUMMIT_ALPENGLOW_MAX_SUN_ELEV_RAD
  ) {
    return 0;
  }
  const rise = smoothstep(SUMMIT_ALPENGLOW_MIN_SUN_ELEV_RAD, -0.015, sunElevRad);
  const fall = 1.0 - smoothstep(0.065, SUMMIT_ALPENGLOW_MAX_SUN_ELEV_RAD, sunElevRad);
  return clamp01(rise * fall);
}

/**
 * Returns `true` when `worldS` (or its lateral halo `±halfWidthM` + `1.5%` angular safety margin)
 * lies inside a glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`, supporting both even `6` and odd `3` strip counts).
 */
export function isSummitAlpenglowInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>,
  worldS: number,
  halfWidthM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const sNorm = floorMod(worldS / circM, 1);
  const lateralNorm = Math.max(0, halfWidthM) / circM;
  const marginNorm = lateralNorm + 0.015 / (2 * pairs);
  return (
    isOneillWindowStrip(ring, sNorm) ||
    isOneillWindowStrip(ring, sNorm - marginNorm) ||
    isOneillWindowStrip(ring, sNorm + marginNorm)
  );
}

/**
 * Evaluates fast-skips, updates the warm-frame `0`-probe high-summit cache, and packs
 * uniform (`64 B`) + summit halo instances (`48 B` each) into `scratch` with zero allocations.
 */
export function packSummitAlpenglowInto(
  scratch: SummitAlpenglowScratch,
  ring: RingSpec | null,
  view: SummitAlpenglowViewInput,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  sampler: SummitHeightSampler | undefined,
  override: SummitAlpenglowDebugOverride | null,
  out: SummitAlpenglowPackResult,
): SummitAlpenglowPackResult {
  out.skip = true;
  out.reason = 'uninitialized';
  out.summitCount = 0;
  out.cacheHit = false;
  out.probes = 0;
  out.sunElevRad = 0;
  out.twilightWeight = 0;

  if (!ring) return out;
  if (!active) {
    out.reason = 'inactive';
    return out;
  }
  if (!(width > 0 && height > 0)) {
    out.reason = 'zero-viewport';
    return out;
  }
  if (ring.condition === 'wrecked') {
    out.reason = 'wrecked';
    return out;
  }
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= SUMMIT_ALPENGLOW_MIN_AIR_DENSITY) {
    out.reason = 'vacuum';
    return out;
  }

  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const circM = ring.circumferenceM;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  // Sample sun elevation & direction for golden/blue-hour alpenglow window.
  let sx: number;
  let sy: number;
  let sz: number;
  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz) || 1;
    sx = ox / len;
    sy = oy / len;
    sz = oz / len;
  } else {
    lightAtInto(ring, camS, camU, safeTime, scratch.light);
    const lx = scratch.light.sunDirLocal[0];
    const ly = scratch.light.sunDirLocal[1];
    const lz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(lx, ly, lz) || 1;
    sx = lx / len;
    sy = ly / len;
    sz = lz / len;
  }

  const sunElevRad = Math.asin(clamp(sz, -1, 1));
  out.sunElevRad = sunElevRad;

  if (sunElevRad > SUMMIT_ALPENGLOW_MAX_SUN_ELEV_RAD) {
    out.reason = 'midday';
    return out;
  }
  if (sunElevRad < SUMMIT_ALPENGLOW_MIN_SUN_ELEV_RAD) {
    out.reason = 'deep-night';
    return out;
  }

  const twilightWeight = computeSummitAlpenglowTwilightWeight(sunElevRad);
  out.twilightWeight = twilightWeight;
  if (twilightWeight <= 0.002) {
    out.reason = sunElevRad > 0 ? 'midday' : 'deep-night';
    return out;
  }

  const heightFn = sampler ?? syntheticHeightAt;
  const maxSummits =
    quality === 'low' ? SUMMIT_ALPENGLOW_LOW_MAX_SUMMITS : SUMMIT_ALPENGLOW_MAX_SUMMITS;
  const camCellS = Math.floor(floorMod(camS, circM) / SUMMIT_ALPENGLOW_CELL_M);
  const camCellU = Math.floor(camU / SUMMIT_ALPENGLOW_CELL_M);
  const ringSeed = ringSeedBigInt(ring);
  const ringBands = windowBandPairCount(ring);

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circM &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === ringBands &&
    scratch.cachedSampler === heightFn &&
    scratch.cachedCellS === camCellS &&
    scratch.cachedCellU === camCellU &&
    scratch.cachedMaxSummits === maxSummits;

  const v = scratch.wasmViews;
  const useWasm = !isSummitAlpenglowTsFallbackForced();
  let probes = 0;

  if (!cacheHit) {
    const seedLo = ringSeedLow32(ring);
    const cellsAround = Math.max(1, Math.round(circM / SUMMIT_ALPENGLOW_CELL_M));
    const halfWidthLimit = Math.max(SUMMIT_ALPENGLOW_CELL_M, ring.widthM * 0.5 - 240);
    const maxRange2 = SUMMIT_ALPENGLOW_MAX_RANGE_M * SUMMIT_ALPENGLOW_MAX_RANGE_M;
    const minRange2 = 85 * 85;
    const snapStep = 45;

    const iv = v.cfgI32;
    const fv = v.cfgF64;
    iv[SA_I32_CELLS_AROUND] = cellsAround;
    iv[SA_I32_CAM_CELL_S] = camCellS;
    iv[SA_I32_CAM_CELL_U] = camCellU;
    iv[SA_I32_SEED_LO] = seedLo | 0;
    iv[SA_I32_MAX_SUMMITS] = maxSummits;
    iv[SA_I32_PAIRS] = ringBands;

    fv[SA_F64_CELL_M] = SUMMIT_ALPENGLOW_CELL_M;
    fv[SA_F64_CIRC_M] = circM;
    fv[SA_F64_HALF_WIDTH_LIMIT] = halfWidthLimit;
    fv[SA_F64_CAM_S] = camS;
    fv[SA_F64_CAM_U] = camU;
    fv[SA_F64_MIN_RANGE2] = minRange2;
    fv[SA_F64_MAX_RANGE2] = maxRange2;
    fv[SA_F64_SNAP_STEP] = snapStep;
    fv[SA_F64_MIN_ELEV_M] = SUMMIT_ALPENGLOW_MIN_ELEV_M;

    const prepWasm = useWasm ? v.prepSummitCells : null;
    const evalWasm = useWasm ? v.evalSummitCell : null;
    const candCount = prepWasm !== null ? prepWasm() : prepSummitCellsTs(v);
    const candBaseS = v.candBaseS;
    const candBaseU = v.candBaseU;

    let count = 0;
    for (let k = 0; k < candCount; k++) {
      const baseS = candBaseS[k] ?? 0;
      const baseU = candBaseU[k] ?? 0;

      // Quick center probe first to skip low valleys/oceans in 1 probe!
      const hC = probeAt(heightFn, ring, baseS, baseU);
      probes++;
      if (hC < SUMMIT_ALPENGLOW_MIN_ELEV_M - 35) continue;

      // 4-neighbor cross check to snap cleanly onto high summit crest and measure prominence.
      const hSp = probeAt(heightFn, ring, baseS + snapStep, baseU);
      const hSm = probeAt(heightFn, ring, baseS - snapStep, baseU);
      const hUp = probeAt(heightFn, ring, baseS, baseU + snapStep);
      const hUm = probeAt(heightFn, ring, baseS, baseU - snapStep);
      probes += 4;

      count =
        evalWasm !== null
          ? evalWasm(k, hC, hSp, hSm, hUp, hUm, count)
          : evalSummitCellTs(v, k, hC, hSp, hSm, hUp, hUm, count);
    }

    syncSummitsPool(scratch.summits, v, count);
    scratch.summitCount = count;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circM;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = ringBands;
    scratch.cachedSampler = heightFn;
    scratch.cachedCellS = camCellS;
    scratch.cachedCellU = camCellU;
    scratch.cachedMaxSummits = maxSummits;
    scratch.hasCache = true;
  }

  const summitCount = scratch.summitCount;
  if (summitCount <= 0) {
    out.skip = true;
    out.reason = 'no-summits';
    out.summitCount = 0;
    out.cacheHit = cacheHit;
    out.probes = probes;
    return out;
  }

  // Pack uniforms (4 x vec4f = 64 bytes).
  const animTimeS = reducedMotion ? 0.0 : safeTime;
  const boost =
    override?.strengthBoost !== undefined &&
    override.strengthBoost !== null &&
    Number.isFinite(override.strengthBoost)
      ? clamp(override.strengthBoost, 0, 1.5)
      : 1.0;
  const airFactor = smoothstep(SUMMIT_ALPENGLOW_MIN_AIR_DENSITY, 0.35, density);
  const strength = clamp(twilightWeight * airFactor * boost, 0, 1.35);
  // Blue-hour shift: deeper rose-crimson when sun dips below horizon, warmer apricot-coral above.
  const deepTwilight01 = 1.0 - smoothstep(-0.05, 0.08, sunElevRad);

  const u = scratch.uniforms;
  // params: (animTimeS, hdrCap = 0.28, strength, deepTwilight01)
  u[0] = animTimeS;
  u[1] = SUMMIT_ALPENGLOW_HDR_CAP;
  u[2] = strength;
  u[3] = deepTwilight01;
  // sunDir: (sx, sy, sz, sunElevRad)
  u[4] = sx;
  u[5] = sy;
  u[6] = sz;
  u[7] = sunElevRad;
  // coralColor: warm sunlit rose-coral alpenglow (upper peak crest)
  u[8] = 1.0;
  u[9] = 0.46;
  u[10] = 0.44;
  u[11] = 0.0;
  // crimsonColor: deeper twilight magenta-crimson alpenglow (blue-hour scattering veil)
  u[12] = 0.94;
  u[13] = 0.28;
  u[14] = 0.5;
  u[15] = 0.0;

  // Pack summit halo instances relative to live camera position (zero heap allocations).
  const packWasm = useWasm ? v.packSummitHalos : null;
  if (packWasm !== null) {
    packWasm(summitCount, camS, camU, circM, SUMMIT_ALPENGLOW_MAX_RANGE_M);
  } else {
    packSummitHalosTs(v, summitCount, camS, camU, circM, SUMMIT_ALPENGLOW_MAX_RANGE_M);
  }

  out.skip = false;
  out.reason = 'ok';
  out.summitCount = summitCount;
  out.cacheHit = cacheHit;
  out.probes = probes;
  return out;
}
