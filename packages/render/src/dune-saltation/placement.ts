// Deterministic wrap-safe dune-crest saltation finder & zero-allocation streamer packing for
// Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (`?flags=dune-saltation`,
// order 370 = PASS_ORDER.clouds + 60).
//
// Features:
// - Generator-aware gating: lush on `desert-dunes-v1` & `mesa-buttes-v1`, selective arid sandy
//   crests elsewhere, strict `0`-draw `'non-arid'` skip on `glacial-icecap-v1`, `coral-atoll-v1`,
//   `alpine-fjord-v1`, and `braided-delta-v1`.
// - Wrap-safe concentric outward shell grid with warm-frame `0`-probe cache & zero per-frame allocs.
// - Low-lying golden-ochre streamers skimming `0.5–14 m` off dune crests along Coriolis wind vector.
// - Strict O'Neill Option B glass window-strip exclusion (even `6` & odd `3` bands, `1.5%` margin
//   checked at both crest center AND downwind streamer tip).
// - Strict `0`-draw / `0`-writeBuffer skips: `inactive`, `vacuum` (`<= 0.02`), `wrecked`,
//   `non-arid`, `night`, `high-altitude` (`> 320 m AGL`), `no-dunes`, `zero-viewport`.
// - WCAG-calm premultiplied alpha HDR cap (`<= 0.34`) & exact `0`-byte `reducedMotion` freeze.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createDuneSaltationWasmViews,
  DK_F64_CAM_S,
  DK_F64_CAM_U,
  DK_F64_CELL_SIZE_M,
  DK_F64_CIRC_M,
  DK_F64_HALF_WIDTH_LIMIT,
  DK_F64_MAX_RANGE2,
  DK_F64_WIDTH_M,
  DK_I32_BAND_PAIRS,
  DK_I32_CAM_CELL_S,
  DK_I32_CAM_CELL_U,
  DK_I32_CELLS_AROUND,
  DK_I32_GEN_MODE,
  DK_I32_GRID_RADIUS,
  DK_I32_MAX_STREAMERS,
  DK_I32_SEED_LO,
  DUNE_WASM_MAX_CANDS,
  DUNE_WASM_MAX_STREAMERS,
  type DuneSaltationWasmViews,
  isDuneSaltationTsFallbackForced,
} from './wasm/runtime.ts';

/** Feature flag gating desert dune-crest sand saltation streamers (`?flags=dune-saltation`). */
export const DUNE_SALTATION_FLAG = 'dune-saltation';

/**
 * Unused pass order: `PASS_ORDER.clouds + 60` (`370`), strictly after `river-rapids` (`369`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const DUNE_SALTATION_PASS_ORDER = PASS_ORDER.clouds + 60; // 370

/** Grid cell spacing (metres) around camera for dune-crest detection. */
export const DUNE_SALTATION_CELL_M = 48;
/** Concentric outward shell count (`±8` cells = `±384 m` visibility radius). */
export const DUNE_SALTATION_GRID_RADIUS = 8;
export const DUNE_SALTATION_MAX_RANGE_M = DUNE_SALTATION_CELL_M * DUNE_SALTATION_GRID_RADIUS; // 384 m

/** Minimum atmospheric density required for aeolian sand saltation. */
export const DUNE_SALTATION_MIN_AIR_DENSITY = 0.02;
/** Maximum camera altitude above ground level (metres AGL) before `high-altitude` fast-skip. */
export const DUNE_SALTATION_MAX_AGL_M = 320;
/** Minimum lift above dune crest (metres). */
export const DUNE_SALTATION_MIN_LIFT_M = 0.5;
/** Maximum saltation veil top height above dune crest (metres). */
export const DUNE_SALTATION_MAX_HEIGHT_M = 14.0;
/** WCAG-calm premultiplied alpha / HDR ceiling. */
export const DUNE_SALTATION_HDR_CAP = 0.34;
/** Deterministic frozen animation timestamp (seconds) under `reducedMotion`. */
export const DUNE_SALTATION_REDUCED_MOTION_TIME_S = 14.5;

/** Maximum streamers drawn in 1 instanced draw (`draw(6, visible)`) on `high` quality. */
export const DUNE_SALTATION_MAX_STREAMERS = 96;
/** Reduced streamer cap on `low` quality preset. */
export const DUNE_SALTATION_LOW_MAX_STREAMERS = 48;

/** Uniform block: 4 x vec4<f32> = 64 bytes. */
export const DUNE_SALTATION_UNIFORM_FLOATS = 16;
export const DUNE_SALTATION_UNIFORM_BYTES = DUNE_SALTATION_UNIFORM_FLOATS * 4;
/** Per-streamer instance: 3 x vec4<f32> = 48 bytes. */
export const DUNE_SALTATION_INSTANCE_FLOATS = 12;
export const DUNE_SALTATION_INSTANCE_BYTES = DUNE_SALTATION_INSTANCE_FLOATS * 4;
export const DUNE_SALTATION_STORAGE_FLOATS =
  DUNE_SALTATION_MAX_STREAMERS * DUNE_SALTATION_INSTANCE_FLOATS;
export const DUNE_SALTATION_STORAGE_BYTES = DUNE_SALTATION_STORAGE_FLOATS * 4;

export type DuneHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type DuneGeneratorMode = 'arid-rich' | 'selective' | 'non-arid';

export type DuneSaltationSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'non-arid'
  | 'night'
  | 'high-altitude'
  | 'no-dunes';

export interface DuneSaltationViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface DuneSaltationDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly sunColor?: readonly [number, number, number] | null;
  readonly windBoost?: number | null;
}

interface CachedDuneStreamer {
  worldS: number;
  worldU: number;
  baseH: number;
  windS: number;
  windU: number;
  lengthM: number;
  heightM: number;
  density: number;
  phase01: number;
  speedScale: number;
  warmth: number;
}

export interface DuneSaltationScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly streamers: CachedDuneStreamer[];
  readonly dist2: Float64Array;
  readonly wasmViews: DuneSaltationWasmViews;
  streamerCount: number;
  cachedCamGroundH: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedRingGen: string;
  cachedSampler: DuneHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  cachedMaxStreamers: number;
  hasCache: boolean;
}

export interface DuneSaltationPackResult {
  skip: boolean;
  reason: DuneSaltationSkipReason;
  streamerCount: number;
  cacheHit: boolean;
  probes: number;
  generatorMode: DuneGeneratorMode;
  camAglM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v === 0 ? 0 : v;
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

function floorModWasm(a: number, m: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(m) || m === 0) return Number.NaN;
  const q = Math.trunc(a / m);
  const r = a - q * m;
  if (r === 0) return 0;
  if (r < 0) {
    const wrapped = r + m;
    return wrapped >= m ? 0 : wrapped;
  }
  return r >= m ? r - m : r;
}

const sinCosScratch: [number, number] = [1, 0];

function evalSinCosPoly(theta: number, out: [number, number] = sinCosScratch): [number, number] {
  const kf = Math.floor(theta * 0.6366197723675814 + 0.5);
  const q = Math.trunc(kf) & 3;
  const r =
    theta - kf * 1.5707963267341256 - kf * 6.077100506303966e-11 - kf * 2.0222662487959506e-21;
  const r2 = r * r;
  const s =
    r *
    (1.0 +
      r2 *
        (-0.16666666666666666 +
          r2 *
            (0.008333333333333333 +
              r2 *
                (-0.0001984126984126984 +
                  r2 *
                    (0.0000027557319223985893 +
                      r2 *
                        (-2.505210838544172e-8 +
                          r2 * (1.6059043836821613e-10 + r2 * -7.647163731819816e-13)))))));
  const c =
    1.0 +
    r2 *
      (-0.5 +
        r2 *
          (0.041666666666666664 +
            r2 *
              (-0.001388888888888889 +
                r2 *
                  (0.0000248015873015873 +
                    r2 *
                      (-2.755731922398589e-7 +
                        r2 * (2.08767569878681e-9 + r2 * -1.1470745597729725e-11))))));
  if (q === 0) {
    out[0] = c;
    out[1] = s;
  } else if (q === 1) {
    out[0] = -s;
    out[1] = c;
  } else if (q === 2) {
    out[0] = -c;
    out[1] = -s;
  } else {
    out[0] = s;
    out[1] = -c;
  }
  return out;
}

function isWindowStripByPairs(pairsF: number, sNorm: number): boolean {
  const f = floorModWasm(sNorm, 1.0);
  const p = floorModWasm(f * pairsF, 1.0);
  return p >= 0.5;
}

function isOneillWindowRaw(
  circM: number,
  pairs: number,
  worldS: number,
  tipWorldS: number,
): boolean {
  if (pairs <= 0 || !Number.isFinite(circM) || circM <= 0) return false;
  const marginNorm = 0.015 / (2.0 * pairs);
  const sCenterNorm = floorModWasm(worldS / circM, 1.0);
  const sTipNorm = floorModWasm(tipWorldS / circM, 1.0);
  return (
    isWindowStripByPairs(pairs, sCenterNorm) ||
    isWindowStripByPairs(pairs, sCenterNorm - marginNorm) ||
    isWindowStripByPairs(pairs, sCenterNorm + marginNorm) ||
    isWindowStripByPairs(pairs, sTipNorm) ||
    isWindowStripByPairs(pairs, sTipNorm - marginNorm) ||
    isWindowStripByPairs(pairs, sTipNorm + marginNorm)
  );
}

function mixHashU32(a: number, b: number, c: number, salt: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^
      Math.imul(b | 0, 0x85ebca77) ^
      Math.imul(c | 0, 0xc2b2ae3d) ^
      Math.imul(salt | 0, 0x27d4eb2f)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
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
  let d = floorModWasm(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d === 0 ? 0 : d;
}

function prepDuneCellsTs(views: DuneSaltationWasmViews): number {
  const camCellS = views.cfgI32[DK_I32_CAM_CELL_S] ?? 0;
  const camCellU = views.cfgI32[DK_I32_CAM_CELL_U] ?? 0;
  const seedLo = views.cfgI32[DK_I32_SEED_LO] ?? 0;
  const cellsAround = views.cfgI32[DK_I32_CELLS_AROUND] ?? 0;
  const bandPairs = views.cfgI32[DK_I32_BAND_PAIRS] ?? 0;
  const gridRadius = views.cfgI32[DK_I32_GRID_RADIUS] ?? 0;
  const genMode = views.cfgI32[DK_I32_GEN_MODE] ?? 0;

  if (genMode !== 1 && genMode !== 2) return 0;
  if (cellsAround <= 0 || gridRadius < 0 || gridRadius > 8) return 0;

  const camS = views.cfgF64[DK_F64_CAM_S] ?? 0;
  const camU = views.cfgF64[DK_F64_CAM_U] ?? 0;
  const circM = views.cfgF64[DK_F64_CIRC_M] ?? 0;
  const rawWidthM = views.cfgF64[DK_F64_WIDTH_M] ?? 0;
  const halfWidthLimit = views.cfgF64[DK_F64_HALF_WIDTH_LIMIT] ?? 0;
  const cellSizeM = views.cfgF64[DK_F64_CELL_SIZE_M] ?? 0;
  const maxRange2 = views.cfgF64[DK_F64_MAX_RANGE2] ?? 0;

  if (
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(cellSizeM) ||
    cellSizeM <= 0 ||
    !Number.isFinite(halfWidthLimit) ||
    halfWidthLimit <= 0 ||
    !Number.isFinite(maxRange2) ||
    maxRange2 <= 0
  ) {
    return 0;
  }

  const spawnProb = genMode === 1 ? 0.24 : 0.48;
  const widthM = Number.isFinite(rawWidthM) ? rawWidthM : 100_000;
  const halfW = Math.max(1000.0, widthM * 0.5);
  const seedAngle = (hashUnit(seedLo ^ 0x57494e44) - 0.5) * 0.55;

  let candCount = 0;
  for (let shell = 0; shell <= gridRadius; shell++) {
    for (let duIdx = -shell; duIdx <= shell; duIdx++) {
      const absDu = duIdx < 0 ? -duIdx : duIdx;
      for (let dsIdx = -shell; dsIdx <= shell; dsIdx++) {
        const absDs = dsIdx < 0 ? -dsIdx : dsIdx;
        if (shell > 0 && absDs !== shell && absDu !== shell) continue;

        let gS = (camCellS + dsIdx) % cellsAround;
        if (gS < 0) gS += cellsAround;
        const gU = camCellU + duIdx;

        const hSpawn = mixHashU32(gS, gU, seedLo, 0x44554e45);
        if (hashUnit(hSpawn) < spawnProb) continue;

        const jitterS = (hashUnit(mixHashU32(gS, gU, seedLo, 0x297a2d39)) - 0.5) * 0.68 * cellSizeM;
        const jitterU = (hashUnit(mixHashU32(gS, gU, seedLo, 0x517cc1b7)) - 0.5) * 0.68 * cellSizeM;

        const worldS = floorModWasm((gS + 0.5) * cellSizeM + jitterS, circM);
        const worldU = (gU + 0.5) * cellSizeM + jitterU;
        if (Math.abs(worldU) > halfWidthLimit) continue;

        const ds = wrapDeltaS(worldS, camS, circM);
        const du = worldU - camU;
        const dist2 = ds * ds + du * du;
        if (!Number.isFinite(dist2) || dist2 > maxRange2 || dist2 < 25.0) continue;

        if (candCount >= DUNE_WASM_MAX_CANDS) continue;

        const latFrac = clamp(worldU / halfW, -1.0, 1.0);
        const coriolisAngle = seedAngle + latFrac * 0.62;
        const trig = evalSinCosPoly(coriolisAngle);
        const ws = trig[0];
        const wu = trig[1];
        const len = Math.sqrt(ws * ws + wu * wu) || 1.0;
        const windS = ws / len;
        const windU = wu / len;

        const lengthM = 18.0 + hashUnit(mixHashU32(gS, gU, seedLo, 0x6b2f1d93)) * 38.0;
        const tipWorldS = floorModWasm(worldS + windS * lengthM, circM);
        if (bandPairs > 0 && isOneillWindowRaw(circM, bandPairs, worldS, tipWorldS)) continue;

        views.candGS[candCount] = gS;
        views.candGU[candCount] = gU;
        views.candWorldS[candCount] = worldS;
        views.candWorldU[candCount] = worldU;
        views.candWindS[candCount] = windS;
        views.candWindU[candCount] = windU;
        views.candLenM[candCount] = lengthM;
        views.candDist2[candCount] = dist2;
        candCount++;
      }
    }
  }
  return candCount;
}

function evalDuneCellsTs(
  views: DuneSaltationWasmViews,
  candCount: number,
  maxStreamers: number,
): number {
  if (candCount <= 0 || candCount > DUNE_WASM_MAX_CANDS) return 0;
  if (maxStreamers <= 0 || maxStreamers > DUNE_WASM_MAX_STREAMERS) return 0;

  const genMode = views.cfgI32[DK_I32_GEN_MODE] ?? 0;
  if (genMode !== 1 && genMode !== 2) return 0;
  const minCrestH = genMode === 1 ? 1.5 : 8.0;
  const minProminence = genMode === 1 ? 0.15 : 0.85;
  const seedLo = views.cfgI32[DK_I32_SEED_LO] ?? 0;

  let count = 0;
  for (let c = 0; c < candCount; c++) {
    const centerH = views.candCenterH[c] ?? Number.NaN;
    if (!Number.isFinite(centerH) || centerH < minCrestH) continue;

    const hDown = views.candHDown[c] ?? Number.NaN;
    const hUp = views.candHUp[c] ?? Number.NaN;
    if (!Number.isFinite(hDown) || !Number.isFinite(hUp) || hDown < 0.0 || hUp < 0.0) continue;

    const slope = Math.abs(hDown - hUp) / 28.0;
    if (slope > 1.35) continue;

    const avgNeighbor = 0.5 * (hDown + hUp);
    const crestDrop = centerH - Math.min(hDown, avgNeighbor);
    if (crestDrop < minProminence && slope < 0.06) continue;

    const dist2 = views.candDist2[c] ?? 0;
    let slot = count;
    if (count < maxStreamers) {
      count++;
    } else {
      let worstIdx = -1;
      let worstD2 = dist2;
      for (let i = 0; i < maxStreamers; i++) {
        const d2i = views.dist2[i] ?? 0;
        if (d2i > worstD2) {
          worstD2 = d2i;
          worstIdx = i;
        }
      }
      if (worstIdx < 0) continue;
      slot = worstIdx;
    }

    const gS = views.candGS[c] ?? 0;
    const gU = views.candGU[c] ?? 0;
    const liftM = 0.5 + hashUnit(mixHashU32(gS, gU, seedLo, 0x7c3e9a15)) * 1.5;
    const heightM = clamp(
      2.8 + hashUnit(mixHashU32(gS, gU, seedLo, 0x8f41c2b7)) * 8.2,
      2.5,
      14.0 - liftM,
    );
    const crestStrength = clamp01(0.45 + crestDrop * 0.22 + slope * 0.35);
    const density = clamp01((genMode === 1 ? 0.65 : 0.48) + 0.35 * crestStrength);

    views.dist2[slot] = dist2;
    views.stWorldS[slot] = views.candWorldS[c] ?? 0;
    views.stWorldU[slot] = views.candWorldU[c] ?? 0;
    views.stBaseH[slot] = centerH + liftM;
    views.stWindS[slot] = views.candWindS[c] ?? 1;
    views.stWindU[slot] = views.candWindU[c] ?? 0;
    views.stLenM[slot] = views.candLenM[c] ?? 0;
    views.stHeightM[slot] = heightM;
    views.stDensity[slot] = density;
    views.stPhase01[slot] = hashUnit(mixHashU32(gS, gU, seedLo, 0xa153d4e9));
    views.stSpeedScale[slot] = 0.8 + hashUnit(mixHashU32(gS, gU, seedLo, 0xb265e71b)) * 0.65;
    views.stWarmth[slot] = clamp01(0.35 + hashUnit(mixHashU32(gS, gU, seedLo, 0xc377f94d)) * 0.65);
  }
  return count;
}

function packDuneSaltationUniformsInto(
  u: Float32Array,
  camAglM: number,
  animTimeS: number,
  windBoost: number,
  sx: number,
  sy: number,
  sz: number,
  sunVis: number,
  skyLight: number,
  sunR: number,
  sunG: number,
  sunB: number,
): void {
  const altFade = 1.0 - smoothstep(220.0, DUNE_SALTATION_MAX_AGL_M, camAglM);
  u[0] = animTimeS;
  u[1] = DUNE_SALTATION_HDR_CAP;
  u[2] = clamp(sunVis * altFade * windBoost, 0.0, 1.5);
  u[3] = clamp(skyLight * altFade, 0.0, 1.0);
  u[4] = sx;
  u[5] = sy;
  u[6] = sz;
  u[7] = 0.58;
  u[8] = clamp(1.0 * (0.65 + 0.35 * sunR), 0.3, 1.2);
  u[9] = clamp(0.79 * (0.65 + 0.35 * sunG), 0.25, 1.05);
  u[10] = clamp(0.42 * (0.65 + 0.35 * sunB), 0.12, 0.78);
  u[11] = 0.0;
  u[12] = 0.72;
  u[13] = 0.55;
  u[14] = 0.34;
  u[15] = 0.0;
}

function packDuneSaltationInstancesTs(
  views: DuneSaltationWasmViews,
  streamerCount: number,
  camS: number,
  camU: number,
  circM: number,
): number {
  if (streamerCount <= 0 || streamerCount > DUNE_WASM_MAX_STREAMERS) return 0;
  if (!Number.isFinite(camS) || !Number.isFinite(camU) || !Number.isFinite(circM) || circM <= 0) {
    return 0;
  }

  const farStart = DUNE_SALTATION_MAX_RANGE_M * 0.68;
  const inst = views.instances;
  for (let i = 0; i < streamerCount; i++) {
    const ds = wrapDeltaS(views.stWorldS[i] ?? 0, camS, circM);
    const du = (views.stWorldU[i] ?? 0) - camU;
    const distM = Math.sqrt(ds * ds + du * du);
    const nearFade = smoothstep(4.0, 16.0, distM);
    const farFade = 1.0 - smoothstep(farStart, DUNE_SALTATION_MAX_RANGE_M, distM);
    const distFade = clamp01(nearFade * Math.max(farFade, 0.08));

    const off = i * DUNE_SALTATION_INSTANCE_FLOATS;
    inst[off] = ds;
    inst[off + 1] = du;
    inst[off + 2] = views.stBaseH[i] ?? 0;
    inst[off + 3] = views.stLenM[i] ?? 0;
    inst[off + 4] = views.stWindS[i] ?? 1;
    inst[off + 5] = views.stWindU[i] ?? 0;
    inst[off + 6] = views.stHeightM[i] ?? 0;
    inst[off + 7] = (views.stDensity[i] ?? 0) * distFade;
    inst[off + 8] = views.stPhase01[i] ?? 0;
    inst[off + 9] = views.stSpeedScale[i] ?? 1;
    inst[off + 10] = views.stWarmth[i] ?? 0.5;
    inst[off + 11] = distFade;
  }
  return streamerCount;
}

function syncDuneStreamers(
  streamers: CachedDuneStreamer[],
  views: DuneSaltationWasmViews,
  count: number,
): void {
  for (let i = 0; i < count; i++) {
    const dst = streamers[i];
    if (!dst) continue;
    dst.worldS = views.stWorldS[i] ?? 0;
    dst.worldU = views.stWorldU[i] ?? 0;
    dst.baseH = views.stBaseH[i] ?? 0;
    dst.windS = views.stWindS[i] ?? 1;
    dst.windU = views.stWindU[i] ?? 0;
    dst.lengthM = views.stLenM[i] ?? 0;
    dst.heightM = views.stHeightM[i] ?? 0;
    dst.density = views.stDensity[i] ?? 0;
    dst.phase01 = views.stPhase01[i] ?? 0;
    dst.speedScale = views.stSpeedScale[i] ?? 1;
    dst.warmth = views.stWarmth[i] ?? 0.5;
  }
}

function probeAt(
  sampler: DuneHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circM = ring.circumferenceM;
  const wrappedS =
    circM > 0 ? (worldS >= 0 && worldS < circM ? worldS : floorMod(worldS, circM)) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOff = wrappedS - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, sOff, worldU);
  return Number.isFinite(h) ? h : -100;
}

/** Allocates reusable zero-allocation scratch buffers for `DuneSaltationPass`. */
export function createDuneSaltationScratch(): DuneSaltationScratch {
  const views = createDuneSaltationWasmViews();
  const streamers: CachedDuneStreamer[] = [];
  for (let i = 0; i < DUNE_SALTATION_MAX_STREAMERS; i++) {
    streamers.push({
      worldS: 0,
      worldU: 0,
      baseH: 0,
      windS: 1,
      windU: 0,
      lengthM: 28,
      heightM: 5,
      density: 0.7,
      phase01: 0,
      speedScale: 1,
      warmth: 0.5,
    });
  }
  return {
    uniforms: views.uniforms,
    instances: views.instances,
    light: createLightSample(),
    streamers,
    dist2: views.dist2,
    wasmViews: views,
    streamerCount: 0,
    cachedCamGroundH: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedRingGen: '',
    cachedSampler: null,
    cachedCellS: 0,
    cachedCellU: 0,
    cachedMaxStreamers: 0,
    hasCache: false,
  };
}

/**
 * Classifies generator aridity mode without switching on `ringClass`:
 * - `'non-arid'` (`0`-draw skip): `glacial-icecap-v1`, `coral-atoll-v1`, `alpine-fjord-v1`, `braided-delta-v1`.
 * - `'arid-rich'`: `desert-dunes-v1`, `mesa-buttes-v1`, or low-ocean arid worlds (`oceanFraction <= 0.18`).
 * - `'selective'`: selective sandy crests on general temperate / habitat rings.
 */
export function classifyDuneSaltationGenerator(
  ring: Pick<RingSpec, 'generator' | 'oceanFraction'>,
): DuneGeneratorMode {
  const rawGen = ring.generator;
  if (rawGen === 'desert-dunes-v1' || rawGen === 'mesa-buttes-v1') return 'arid-rich';
  if (
    rawGen === 'glacial-icecap-v1' ||
    rawGen === 'coral-atoll-v1' ||
    rawGen === 'alpine-fjord-v1' ||
    rawGen === 'braided-delta-v1'
  ) {
    return 'non-arid';
  }
  const gen = typeof rawGen === 'string' ? rawGen.toLowerCase() : '';
  if (
    gen === 'glacial-icecap-v1' ||
    gen === 'coral-atoll-v1' ||
    gen === 'alpine-fjord-v1' ||
    gen === 'braided-delta-v1' ||
    gen.includes('glacial') ||
    gen.includes('icecap') ||
    gen.includes('coral-atoll') ||
    gen.includes('alpine-fjord') ||
    gen.includes('braided-delta')
  ) {
    return 'non-arid';
  }
  if (
    gen === 'desert-dunes-v1' ||
    gen === 'mesa-buttes-v1' ||
    gen.includes('desert') ||
    gen.includes('dune') ||
    gen.includes('mesa') ||
    gen.includes('arid') ||
    (Number.isFinite(ring.oceanFraction) && ring.oceanFraction <= 0.18)
  ) {
    return 'arid-rich';
  }
  return 'selective';
}

/**
 * Computes the deterministic ring-scale Coriolis wind unit vector `(windS, windU)` at `worldU`.
 * Trade winds blow predominantly along the ring spin (`+s`) with Coriolis cross-ring deflection.
 */
export function computeCoriolisWindDir(
  ring: Pick<RingSpec, 'widthM' | 'seed'>,
  worldU: number,
  out: [number, number],
): [number, number] {
  const halfW = Math.max(1000, (Number.isFinite(ring.widthM) ? ring.widthM : 100_000) * 0.5);
  const latFrac = clamp(worldU / halfW, -1, 1);
  const seedAngle = (hashUnit(ringSeedLow32(ring as RingSpec) ^ 0x57494e44) - 0.5) * 0.55;
  const coriolisAngle = seedAngle + latFrac * 0.62;
  const trig = evalSinCosPoly(coriolisAngle);
  const ws = trig[0];
  const wu = trig[1];
  const len = Math.sqrt(ws * ws + wu * wu) || 1;
  out[0] = ws / len;
  out[1] = wu / len;
  return out;
}

/**
 * Returns `true` when EITHER the dune crest anchor `worldS` OR the downwind streamer tip
 * `worldS + windS * lengthM` (including `1.5%` angular safety margin) lies inside a glass
 * window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`, `bands >= 2`,
 * supporting both even `6` and odd `3` strip counts).
 */
export function isDuneSaltationInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'>,
  worldS: number,
  tipWorldS: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  return isOneillWindowRaw(ring.circumferenceM, pairs, worldS, tipWorldS);
}

/**
 * Evaluates fast-skips, updates the warm-frame `0`-probe dune-crest cache, and packs
 * uniform (`64 B`) + streamer instances (`48 B` each) into `scratch` with zero heap allocations.
 */
export function packDuneSaltationInto(
  scratch: DuneSaltationScratch,
  ring: RingSpec | null,
  view: DuneSaltationViewInput,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  sampler: DuneHeightSampler | undefined,
  override: DuneSaltationDebugOverride | null,
  out: DuneSaltationPackResult,
): DuneSaltationPackResult {
  out.skip = true;
  out.reason = 'uninitialized';
  out.streamerCount = 0;
  out.cacheHit = false;
  out.probes = 0;
  out.generatorMode = 'selective';
  out.camAglM = 0;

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
  if (!Number.isFinite(density) || density <= DUNE_SALTATION_MIN_AIR_DENSITY) {
    out.reason = 'vacuum';
    return out;
  }

  const genMode = classifyDuneSaltationGenerator(ring);
  out.generatorMode = genMode;
  if (genMode === 'non-arid') {
    out.reason = 'non-arid';
    return out;
  }

  const camS = absS(view);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camH = Number.isFinite(view.h) ? view.h : 0;
  const circM = ring.circumferenceM;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  // Lighting & sunlit check (skip cleanly at night with 0 terrain probes & 0 draws).
  let sx: number;
  let sy: number;
  let sz: number;
  let sunVis: number;
  let skyLight: number;
  let sunR: number;
  let sunG: number;
  let sunB: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz) || 1;
    sx = ox / len;
    sy = oy / len;
    sz = oz / len;
    sunVis = clamp01(override.sunVisible ?? (sz > 0.04 ? 1 : 0));
    skyLight = clamp01(override.skyLight ?? Math.max(0.15, sunVis));
    sunR = override.sunColor?.[0] ?? 1.0;
    sunG = override.sunColor?.[1] ?? 0.92;
    sunB = override.sunColor?.[2] ?? 0.78;
  } else {
    lightAtInto(ring, camS, camU, safeTime, scratch.light);
    const lx = scratch.light.sunDirLocal[0];
    const ly = scratch.light.sunDirLocal[1];
    const lz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(lx, ly, lz) || 1;
    sx = lx / len;
    sy = ly / len;
    sz = lz / len;
    sunVis =
      override?.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : clamp01(scratch.light.sunVisible);
    skyLight =
      override?.skyLight !== undefined && override.skyLight !== null
        ? clamp01(override.skyLight)
        : clamp01(scratch.light.skyLight);
    sunR = override?.sunColor?.[0] ?? ring.star.colorRGB[0];
    sunG = override?.sunColor?.[1] ?? ring.star.colorRGB[1];
    sunB = override?.sunColor?.[2] ?? ring.star.colorRGB[2];
  }

  if (skyLight < 0.08 && sunVis < 0.05) {
    out.reason = 'night';
    return out;
  }

  const heightFn = sampler ?? syntheticHeightRaw;
  const maxStreamersBase =
    quality === 'low' ? DUNE_SALTATION_LOW_MAX_STREAMERS : DUNE_SALTATION_MAX_STREAMERS;
  const maxStreamers =
    genMode === 'arid-rich' ? maxStreamersBase : Math.max(16, Math.floor(maxStreamersBase * 0.67));

  const camCellS = Math.floor(floorMod(camS, circM) / DUNE_SALTATION_CELL_M);
  const camCellU = Math.floor(camU / DUNE_SALTATION_CELL_M);
  const ringSeed = ringSeedBigInt(ring);
  const ringBands = windowBandPairCount(ring);
  const ringGen = typeof ring.generator === 'string' ? ring.generator : '';

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circM &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === ringBands &&
    scratch.cachedRingGen === ringGen &&
    scratch.cachedSampler === heightFn &&
    scratch.cachedCellS === camCellS &&
    scratch.cachedCellU === camCellU &&
    scratch.cachedMaxStreamers === maxStreamers;

  let probes = 0;

  if (cacheHit) {
    const camAglM = camH - scratch.cachedCamGroundH;
    out.camAglM = camAglM;
    out.cacheHit = true;
    if (camAglM > DUNE_SALTATION_MAX_AGL_M) {
      out.reason = 'high-altitude';
      return out;
    }
  } else {
    const camGroundRaw = probeAt(heightFn, ring, camS, camU);
    probes++;
    const camGroundH = Math.max(0, camGroundRaw);
    const camAglM = camH - camGroundH;
    out.camAglM = camAglM;

    if (camAglM > DUNE_SALTATION_MAX_AGL_M) {
      out.reason = 'high-altitude';
      out.probes = probes;
      return out;
    }

    const seedLo = ringSeedLow32(ring);
    const cellsAround = Math.max(1, Math.round(circM / DUNE_SALTATION_CELL_M));
    const halfWidthLimit = Math.max(DUNE_SALTATION_CELL_M, ring.widthM * 0.5 - 120);
    const maxRange2 = DUNE_SALTATION_MAX_RANGE_M * DUNE_SALTATION_MAX_RANGE_M;

    const minCrestH = genMode === 'arid-rich' ? 1.5 : 8.0;
    const views = scratch.wasmViews;
    views.cfgI32[DK_I32_CAM_CELL_S] = camCellS;
    views.cfgI32[DK_I32_CAM_CELL_U] = camCellU;
    views.cfgI32[DK_I32_SEED_LO] = seedLo;
    views.cfgI32[DK_I32_CELLS_AROUND] = cellsAround;
    views.cfgI32[DK_I32_BAND_PAIRS] = ringBands;
    views.cfgI32[DK_I32_GRID_RADIUS] = DUNE_SALTATION_GRID_RADIUS;
    views.cfgI32[DK_I32_MAX_STREAMERS] = maxStreamers;
    views.cfgI32[DK_I32_GEN_MODE] = genMode === 'arid-rich' ? 1 : 2;

    views.cfgF64[DK_F64_CAM_S] = camS;
    views.cfgF64[DK_F64_CAM_U] = camU;
    views.cfgF64[DK_F64_CIRC_M] = circM;
    views.cfgF64[DK_F64_WIDTH_M] = ring.widthM;
    views.cfgF64[DK_F64_HALF_WIDTH_LIMIT] = halfWidthLimit;
    views.cfgF64[DK_F64_CELL_SIZE_M] = DUNE_SALTATION_CELL_M;
    views.cfgF64[DK_F64_MAX_RANGE2] = maxRange2;

    const useWasm =
      views.hasWasm &&
      !isDuneSaltationTsFallbackForced() &&
      views.prepDuneCells !== null &&
      views.evalDuneCells !== null;
    const candCount =
      useWasm && views.prepDuneCells ? views.prepDuneCells() : prepDuneCellsTs(views);

    for (let c = 0; c < candCount; c++) {
      const worldS = views.candWorldS[c] ?? 0;
      const worldU = views.candWorldU[c] ?? 0;

      const centerH = probeAt(heightFn, ring, worldS, worldU);
      probes++;
      if (centerH < minCrestH) {
        views.candCenterH[c] = Number.NaN;
        continue;
      }

      const windS = views.candWindS[c] ?? 1;
      const windU = views.candWindU[c] ?? 0;
      const probeStep = 14.0;
      const hDown = probeAt(heightFn, ring, worldS + windS * probeStep, worldU + windU * probeStep);
      const hUp = probeAt(heightFn, ring, worldS - windS * probeStep, worldU - windU * probeStep);
      probes += 2;

      if (hDown < 0.0 || hUp < 0.0) {
        views.candCenterH[c] = Number.NaN;
        continue;
      }
      views.candCenterH[c] = centerH;
      views.candHDown[c] = hDown;
      views.candHUp[c] = hUp;
    }

    const count =
      useWasm && views.evalDuneCells
        ? views.evalDuneCells(candCount, maxStreamers)
        : evalDuneCellsTs(views, candCount, maxStreamers);

    syncDuneStreamers(scratch.streamers, views, count);
    scratch.streamerCount = count;
    scratch.cachedCamGroundH = camGroundH;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circM;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = ringBands;
    scratch.cachedRingGen = ringGen;
    scratch.cachedSampler = heightFn;
    scratch.cachedCellS = camCellS;
    scratch.cachedCellU = camCellU;
    scratch.cachedMaxStreamers = maxStreamers;
    scratch.hasCache = true;
  }

  const streamerCount = scratch.streamerCount;
  if (streamerCount <= 0) {
    out.skip = true;
    out.reason = 'no-dunes';
    out.streamerCount = 0;
    out.cacheHit = cacheHit;
    out.probes = probes;
    return out;
  }

  // Pack uniforms (4 x vec4f = 64 bytes) and streamer instances relative to live camera position.
  const animTimeS = reducedMotion ? DUNE_SALTATION_REDUCED_MOTION_TIME_S : safeTime;
  const windBoost =
    override?.windBoost !== undefined &&
    override.windBoost !== null &&
    Number.isFinite(override.windBoost)
      ? clamp(override.windBoost, 0.25, 2.0)
      : 1.0;
  const views = scratch.wasmViews;
  packDuneSaltationUniformsInto(
    views.uniforms,
    out.camAglM,
    animTimeS,
    windBoost,
    sx,
    sy,
    sz,
    sunVis,
    skyLight,
    sunR,
    sunG,
    sunB,
  );
  const packUseWasm =
    views.hasWasm &&
    !isDuneSaltationTsFallbackForced() &&
    views.packDuneSaltationInstances !== null;
  if (packUseWasm && views.packDuneSaltationInstances) {
    views.packDuneSaltationInstances(streamerCount, camS, camU, circM);
  } else {
    packDuneSaltationInstancesTs(views, streamerCount, camS, camU, circM);
  }

  out.skip = false;
  out.reason = 'ok';
  out.streamerCount = streamerCount;
  out.cacheHit = cacheHit;
  out.probes = probes;
  return out;
}
