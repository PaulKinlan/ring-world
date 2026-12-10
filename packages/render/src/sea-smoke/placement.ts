// Deterministic Arctic fjord evaporation sea-smoke steam tendrils placement
// (`?flags=sea-smoke`, unused order 385 = PASS_ORDER.clouds + 75).
// Wrap-safe 64 m concentric outward cold-water grid with warm-frame 0-probe cell cache,
// zero per-frame allocations, generator-aware gating ('polar-rich' on glacial-icecap-v1 /
// alpine-fjord-v1, 'selective' on cool stars elsewhere, strict 0-draw 'non-polar' skip on
// desert-dunes-v1 / coral-atoll-v1 / mesa-buttes-v1 / salt-flats-v1 / volcanic-caldera-v1 /
// cloud-forest-v1 and warm stars on non-polar generators), frigid fjord depth gating
// (-60 m <= h <= -1.5 m), O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands
// checked at BOTH center and +-halfWidthM span edges with 1.5% margin), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createSeaSmokeWasmViews,
  isSeaSmokeTsFallbackForced,
  SEA_SMOKE_WASM_MAX_CELLS,
  SEA_SMOKE_WASM_MAX_INSTANCES,
  SEA_SMOKE_WASM_STATIC_F32S,
  type SeaSmokeWasmViews,
  SK_F64_BIOME_SCALE,
  SK_F64_CELL_SIZE_M,
  SK_F64_CIRC,
  SK_F64_EFFECTIVE_SPAWN,
  SK_F64_HALF_WIDTH,
  SK_I32_ANCHOR_COUNT,
  SK_I32_BANDS,
  SK_I32_CENTER_CELL_S,
  SK_I32_CENTER_CELL_U,
  SK_I32_GRID_RADIUS,
  SK_I32_SEED_LO,
  SK_I32_TOTAL_CELLS_S,
  SK_SF32_BASE_Z,
  SK_SF32_CURL_FREQ,
  SK_SF32_DEPTH_WEIGHT,
  SK_SF32_DRIFT_DIR_S,
  SK_SF32_DRIFT_DIR_U,
  SK_SF32_HEIGHT_M,
  SK_SF32_INTENSITY,
  SK_SF32_PHASE01,
  SK_SF32_SEED01,
} from './wasm/runtime.ts';

/** Feature flag gating Arctic fjord evaporation sea-smoke steam tendrils (`?flags=sea-smoke`). */
export const SEA_SMOKE_FLAG = 'sea-smoke';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 75 = 385` (strictly after `summit-alpenglow` `384`,
 * strictly before `river-dragonflies` `386` and `PASS_ORDER.resolve` `800`).
 */
export const SEA_SMOKE_PASS_ORDER = PASS_ORDER.clouds + 75; // 385

/** Single instanced curling sea-smoke steam ribbon quad (`draw(6, visible)`). */
export const SEA_SMOKE_VERTS_PER_INSTANCE = 6;
/** Maximum visible sea-smoke ribbons per frame (`low: 32`, `high: 64`). */
export const SEA_SMOKE_MAX_INSTANCES = 64;
export const SEA_SMOKE_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const SEA_SMOKE_INSTANCE_FLOATS = 12;
export const SEA_SMOKE_INSTANCE_BYTES = SEA_SMOKE_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const SEA_SMOKE_UNIFORM_FLOATS = 16;
export const SEA_SMOKE_UNIFORM_BYTES = SEA_SMOKE_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which evaporation steam plumes cannot condense. */
export const SEA_SMOKE_MIN_DENSITY = 0.02;
/** Maximum camera altitude (m) above which low-lying fjord sea-smoke fast-skips with 0 draws. */
export const SEA_SMOKE_MAX_ALT_M = 1100;
/** Open frigid fjord water depth band (`-60 m <= h <= -1.5 m`). */
export const SEA_SMOKE_MIN_WATER_H_M = -60;
export const SEA_SMOKE_MAX_WATER_H_M = -1.5;
/** Stellar luminosity threshold below which non-polar generators qualify for selective sea-smoke. */
export const SEA_SMOKE_COOL_STAR_MAX_LUM = 0.65;
/** Steam ribbon height envelope (`2..18 m` above sea level). */
export const SEA_SMOKE_MIN_HEIGHT_M = 2;
export const SEA_SMOKE_MAX_HEIGHT_M = 18;
/** WCAG-calm premultiplied HDR cap (`<= 0.30`). */
export const SEA_SMOKE_HDR_CAP = 0.3;
/** Default cold-water grid cell size (64 m) and search radius (`+-10` -> 640 m). */
export const SEA_SMOKE_CELL_SIZE_M = 64;
export const SEA_SMOKE_GRID_RADIUS = 10;
/** Far fade distance (m) matching the `+-10` cell radius. */
export const SEA_SMOKE_FAR_FADE_M = 640;

const WINDOW_STRIP_MARGIN = 0.015;

const POLAR_RICH_GENERATORS = new Set<string>(['glacial-icecap-v1', 'alpine-fjord-v1']);
const NON_POLAR_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'mesa-buttes-v1',
  'salt-flats-v1',
  'volcanic-caldera-v1',
  'cloud-forest-v1',
]);

export type SeaSmokeBiomeMode = 'polar-rich' | 'selective' | 'non-polar';

export type SeaSmokeSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'non-polar'
  | 'high-altitude'
  | 'no-fjord-water'
  | 'zero-viewport';

export interface SeaSmokePassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: SeaSmokeSkipReason;
  usedF16: boolean;
}

export type SeaSmokeHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultSeaSmokeHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackSeaSmokeOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackSeaSmokeResult {
  skipReason: SeaSmokeSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

export interface SeaSmokeSyncStats {
  cacheHit: boolean;
  probes: number;
}

function writeSeaSmokeResult(
  out: PackSeaSmokeResult,
  skipReason: SeaSmokeSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackSeaSmokeResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  return out;
}

interface CachedSeaSmokeAnchor {
  absS: number;
  absU: number;
  baseZ: number;
  halfWidthM: number;
  heightM: number;
  driftDirS: number;
  driftDirU: number;
  curlFreq: number;
  intensity: number;
  phase01: number;
  depthWeight: number;
  seed01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashCell(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 19n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x5c3e9a17;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/** True when the ring's star is cool enough (`red` / `orange` / low luminosity) to chill open water. */
export function isSeaSmokeCoolStar(ring: RingSpec | null | undefined): boolean {
  const star = ring?.star;
  if (!star) return false;
  if (star.starClass === 'red' || star.starClass === 'orange') return true;
  return (
    typeof star.luminositySun === 'number' &&
    Number.isFinite(star.luminositySun) &&
    star.luminositySun <= SEA_SMOKE_COOL_STAR_MAX_LUM
  );
}

/**
 * Classifies generator & stellar climate suitability for Arctic fjord sea-smoke:
 * - `'polar-rich'`: `glacial-icecap-v1`, `alpine-fjord-v1`
 * - `'non-polar'`: `desert-dunes-v1`, `coral-atoll-v1`, `mesa-buttes-v1`, `salt-flats-v1`,
 *   `volcanic-caldera-v1`, `cloud-forest-v1` (and warm-star non-polar generators)
 * - `'selective'`: other generators orbiting a cool star (`red` / `orange` / `luminositySun <= 0.65`)
 */
export function seaSmokeBiomeMode(ring: RingSpec | null | undefined): SeaSmokeBiomeMode {
  const gen = ring?.generator ?? '';
  if (NON_POLAR_GENERATORS.has(gen)) return 'non-polar';
  if (POLAR_RICH_GENERATORS.has(gen)) return 'polar-rich';
  return isSeaSmokeCoolStar(ring) ? 'selective' : 'non-polar';
}

/**
 * True when circumferential coordinate `absSM` (or either ribbon span edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isSeaSmokeInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  if (!ring || windowBandPairCount(ring) <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const spanNorm = Math.max(0, halfSpanM) / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm + margin, 1))) return true;
  if (isOneillWindowStrip(ring, floorMod(sNorm - margin, 1))) return true;
  return false;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * wrecked, airless (`density <= 0.02`), non-polar, or above `1,100 m` altitude.
 */
export function seaSmokeSkipReason(
  ring: RingSpec | null | undefined,
  camAltM: number,
  active = true,
): SeaSmokeSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= SEA_SMOKE_MIN_DENSITY) return 'vacuum';
  if (seaSmokeBiomeMode(ring) === 'non-polar') return 'non-polar';
  if (!Number.isFinite(camAltM) || camAltM > SEA_SMOKE_MAX_ALT_M) return 'high-altitude';
  return 'ok';
}

function isWindowStripByPairs(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

function isInOneillWindowRaw(
  circ: number,
  pairs: number,
  absSM: number,
  halfSpanM: number,
): boolean {
  if (pairs <= 0 || !Number.isFinite(circ) || circ <= 0) return false;
  const margin = WINDOW_STRIP_MARGIN + Math.max(0, halfSpanM) / circ;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isWindowStripByPairs(pairs, sNorm)) return true;
  if (isWindowStripByPairs(pairs, floorMod(sNorm + margin, 1))) return true;
  if (isWindowStripByPairs(pairs, floorMod(sNorm - margin, 1))) return true;
  return false;
}

function sinCosPoly(theta: number): readonly [number, number] {
  const kf = Math.floor(theta * 0.6366197723675814 + 0.5);
  const q = Math.trunc(kf) & 3;
  const r =
    theta - kf * 1.5707963267341256 - kf * 6.077100506303966e-11 - kf * 2.0222662487959506e-21;
  const r2 = r * r;
  const s =
    r *
    (1 +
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
    1 +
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
  if (q === 0) return [c, s];
  if (q === 1) return [-s, c];
  if (q === 2) return [-c, -s];
  return [s, -c];
}

function prepSeaSmokeCellsTs(
  views: SeaSmokeWasmViews,
  overrideTotalCellsS?: number,
  overrideCenterCellS?: number,
  overrideCenterCellU?: number,
): number {
  const { cfgI32, cfgF64, candCellS, candCellU, anchorAbsS, anchorAbsU, anchorHalfWidthM } = views;
  const totalCellsS = overrideTotalCellsS ?? cfgI32[SK_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = overrideCenterCellS ?? cfgI32[SK_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = overrideCenterCellU ?? cfgI32[SK_I32_CENTER_CELL_U] ?? 0;
  const seedLo = cfgI32[SK_I32_SEED_LO] ?? 0;
  const bands = cfgI32[SK_I32_BANDS] ?? 0;
  const gridRadius = Math.min(16, cfgI32[SK_I32_GRID_RADIUS] ?? 0);
  const cellSizeM = cfgF64[SK_F64_CELL_SIZE_M] ?? 0;
  const circ = cfgF64[SK_F64_CIRC] ?? 0;
  const halfWidth = cfgF64[SK_F64_HALF_WIDTH] ?? 0;
  const effectiveSpawn = cfgF64[SK_F64_EFFECTIVE_SPAWN] ?? 0;

  if (
    totalCellsS <= 0 ||
    gridRadius <= 0 ||
    !Number.isFinite(cellSizeM) ||
    !(cellSizeM > 0) ||
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(effectiveSpawn)
  ) {
    return 0;
  }

  let candCount = 0;
  const tryCellTs = (dsCell: number, duCell: number): void => {
    if (candCount >= SEA_SMOKE_WASM_MAX_CELLS) return;
    const cellS = Math.trunc(floorMod(centerCellS + dsCell, totalCellsS));
    const cellU = (centerCellU + duCell) | 0;

    if (hashCell(seedLo, cellS, cellU, 0x13a7) > effectiveSpawn) return;
    const jS = hashCell(seedLo, cellS, cellU, 0x29c1);
    const jU = hashCell(seedLo, cellS, cellU, 0x4b1d);

    const absS = floorMod((cellS + 0.16 + 0.68 * jS) * cellSizeM, circ);
    const absU = (cellU + 0.16 + 0.68 * jU) * cellSizeM;
    if (Math.abs(absU) > halfWidth) return;

    const rSpan = hashCell(seedLo, cellS, cellU, 0x62f3);
    const halfWidthM = 12 + rSpan * 16;
    if (bands > 0 && isInOneillWindowRaw(circ, bands, absS, halfWidthM)) return;

    candCellS[candCount] = cellS;
    candCellU[candCount] = cellU;
    anchorAbsS[candCount] = absS;
    anchorAbsU[candCount] = absU;
    anchorHalfWidthM[candCount] = halfWidthM;
    candCount++;
  };

  tryCellTs(0, 0);
  for (let shell = 1; shell <= gridRadius; shell += 1) {
    for (let d = -shell; d <= shell; d += 1) {
      tryCellTs(d, -shell);
      tryCellTs(d, shell);
    }
    for (let d = -shell + 1; d <= shell - 1; d += 1) {
      tryCellTs(-shell, d);
      tryCellTs(shell, d);
    }
  }

  return candCount;
}

function evalSeaSmokeCellTs(
  views: SeaSmokeWasmViews,
  candIdx: number,
  h: number,
  anchorCount: number,
): number {
  let aIdx = Math.max(anchorCount, 0);
  if (aIdx >= SEA_SMOKE_WASM_MAX_CELLS) return SEA_SMOKE_WASM_MAX_CELLS;
  if (candIdx < 0 || candIdx >= SEA_SMOKE_WASM_MAX_CELLS || aIdx > candIdx) return aIdx;
  if (!Number.isFinite(h) || h < SEA_SMOKE_MIN_WATER_H_M || h > SEA_SMOKE_MAX_WATER_H_M) {
    return aIdx;
  }

  const {
    cfgI32,
    cfgF64,
    candCellS,
    candCellU,
    anchorAbsS,
    anchorAbsU,
    anchorHalfWidthM,
    anchorStaticF32,
  } = views;

  const seedLo = cfgI32[SK_I32_SEED_LO] ?? 0;
  const biomeScale = cfgF64[SK_F64_BIOME_SCALE] ?? 1.0;
  const cellS = candCellS[candIdx] ?? 0;
  const cellU = candCellU[candIdx] ?? 0;
  const absS = anchorAbsS[candIdx] ?? 0;
  const absU = anchorAbsU[candIdx] ?? 0;
  const halfWidthM = anchorHalfWidthM[candIdx] ?? 0;

  const rHeight = hashCell(seedLo, cellS, cellU, 0x7e41);
  const rDrift = hashCell(seedLo, cellS, cellU, 0x91b9);
  const rCurl = hashCell(seedLo, cellS, cellU, 0xa52d);
  const rPhase = hashCell(seedLo, cellS, cellU, 0xb873);
  const rSeed = hashCell(seedLo, cellS, cellU, 0xcd91);

  const shallowFade = smoothstep(-1.5, -6.5, h);
  const deepFade = 1 - smoothstep(-48, -60, h);
  const depthWeight = clamp(0.35 + 0.65 * shallowFade * deepFade, 0.2, 1);

  const heightM =
    SEA_SMOKE_MIN_HEIGHT_M +
    (SEA_SMOKE_MAX_HEIGHT_M - SEA_SMOKE_MIN_HEIGHT_M) * (0.28 + 0.72 * rHeight);
  const baseZ = 0.18 + 0.22 * rSeed;
  const driftAngle = (rDrift - 0.5) * 1.15 + 0.35;
  const [driftDirS, driftDirU] = sinCosPoly(driftAngle);
  const curlFreq = 0.85 + 0.55 * rCurl;
  const intensity = clamp(biomeScale * depthWeight * (0.72 + 0.28 * rHeight), 0.25, 1);

  anchorAbsS[aIdx] = absS;
  anchorAbsU[aIdx] = absU;
  anchorHalfWidthM[aIdx] = halfWidthM;

  const sOff = aIdx * SEA_SMOKE_WASM_STATIC_F32S;
  anchorStaticF32[sOff + SK_SF32_BASE_Z] = baseZ;
  anchorStaticF32[sOff + SK_SF32_HEIGHT_M] = heightM;
  anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_S] = driftDirS;
  anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_U] = driftDirU;
  anchorStaticF32[sOff + SK_SF32_CURL_FREQ] = curlFreq;
  anchorStaticF32[sOff + SK_SF32_INTENSITY] = intensity;
  anchorStaticF32[sOff + SK_SF32_PHASE01] = rPhase;
  anchorStaticF32[sOff + SK_SF32_DEPTH_WEIGHT] = depthWeight;
  anchorStaticF32[sOff + SK_SF32_SEED01] = rSeed;

  aIdx += 1;
  return aIdx;
}

function packSeaSmokeInstancesTs(
  views: SeaSmokeWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  farDistSq: number,
  outTarget: Float32Array,
): number {
  if (anchorCount <= 0 || maxInstances <= 0) return 0;
  const clampedAnchors = Math.min(anchorCount, SEA_SMOKE_WASM_MAX_CELLS);
  const clampedMax = Math.min(
    maxInstances,
    Math.floor(outTarget.length / SEA_SMOKE_INSTANCE_FLOATS),
  );
  if (
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(farDistSq)
  ) {
    return 0;
  }

  const { anchorAbsS, anchorAbsU, anchorHalfWidthM, anchorStaticF32 } = views;

  let visible = 0;
  for (let i = 0; i < clampedAnchors && visible < clampedMax; i += 1) {
    const dS = wrapDeltaS(anchorAbsS[i] ?? 0, camS, circ);
    const dU = (anchorAbsU[i] ?? 0) - camU;
    if (dS * dS + dU * dU > farDistSq) continue;

    const sOff = i * SEA_SMOKE_WASM_STATIC_F32S;
    const base = visible * SEA_SMOKE_INSTANCE_FLOATS;
    outTarget[base + 0] = dS;
    outTarget[base + 1] = dU;
    outTarget[base + 2] = anchorStaticF32[sOff + SK_SF32_BASE_Z] ?? 0;
    outTarget[base + 3] = anchorHalfWidthM[i] ?? 0;
    outTarget[base + 4] = anchorStaticF32[sOff + SK_SF32_HEIGHT_M] ?? 0;
    outTarget[base + 5] = anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_S] ?? 0;
    outTarget[base + 6] = anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_U] ?? 0;
    outTarget[base + 7] = anchorStaticF32[sOff + SK_SF32_CURL_FREQ] ?? 0;
    outTarget[base + 8] = anchorStaticF32[sOff + SK_SF32_INTENSITY] ?? 0;
    outTarget[base + 9] = anchorStaticF32[sOff + SK_SF32_PHASE01] ?? 0;
    outTarget[base + 10] = anchorStaticF32[sOff + SK_SF32_DEPTH_WEIGHT] ?? 0;
    outTarget[base + 11] = anchorStaticF32[sOff + SK_SF32_SEED01] ?? 0;
    visible += 1;
  }
  return visible;
}

function syncSeaSmokePool(
  pool: CachedSeaSmokeAnchor[],
  anchors: CachedSeaSmokeAnchor[],
  views: SeaSmokeWasmViews,
  count: number,
): void {
  const { anchorAbsS, anchorAbsU, anchorHalfWidthM, anchorStaticF32 } = views;
  anchors.length = 0;
  for (let i = 0; i < count; i += 1) {
    let slot = pool[i];
    if (!slot) {
      slot = {
        absS: 0,
        absU: 0,
        baseZ: 0,
        halfWidthM: 0,
        heightM: 0,
        driftDirS: 0,
        driftDirU: 0,
        curlFreq: 0,
        intensity: 0,
        phase01: 0,
        depthWeight: 0,
        seed01: 0,
      };
      pool.push(slot);
    }
    const sOff = i * SEA_SMOKE_WASM_STATIC_F32S;
    slot.absS = anchorAbsS[i] ?? 0;
    slot.absU = anchorAbsU[i] ?? 0;
    slot.baseZ = anchorStaticF32[sOff + SK_SF32_BASE_Z] ?? 0;
    slot.halfWidthM = anchorHalfWidthM[i] ?? 0;
    slot.heightM = anchorStaticF32[sOff + SK_SF32_HEIGHT_M] ?? 0;
    slot.driftDirS = anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_S] ?? 0;
    slot.driftDirU = anchorStaticF32[sOff + SK_SF32_DRIFT_DIR_U] ?? 0;
    slot.curlFreq = anchorStaticF32[sOff + SK_SF32_CURL_FREQ] ?? 0;
    slot.intensity = anchorStaticF32[sOff + SK_SF32_INTENSITY] ?? 0;
    slot.phase01 = anchorStaticF32[sOff + SK_SF32_PHASE01] ?? 0;
    slot.depthWeight = anchorStaticF32[sOff + SK_SF32_DEPTH_WEIGHT] ?? 0;
    slot.seed01 = anchorStaticF32[sOff + SK_SF32_SEED01] ?? 0;
    anchors.push(slot);
  }
}

/** Warm-frame 0-probe cache storing discovered open frigid fjord sea-smoke ribbon anchors. */
export class SeaSmokeCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: SeaSmokeHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  #anchorCount = 0;
  readonly #anchorPool: CachedSeaSmokeAnchor[] = [];
  readonly wasmViews: SeaSmokeWasmViews = createSeaSmokeWasmViews();
  readonly anchors: CachedSeaSmokeAnchor[] = [];
  readonly syncStats: SeaSmokeSyncStats = { cacheHit: false, probes: 0 };
  readonly result: PackSeaSmokeResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };

  get anchorCount(): number {
    return this.#anchorCount;
  }

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.#anchorCount = 0;
    this.wasmViews.cfgI32[SK_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;
  }

  sync(
    ring: RingSpec,
    sampler: SeaSmokeHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
  ): SeaSmokeSyncStats {
    if (
      this.#ringRef === ring &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#spawnChance === spawnChance
    ) {
      this.syncStats.cacheHit = true;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#spawnChance = spawnChance;
    this.#anchorCount = 0;
    this.wasmViews.cfgI32[SK_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;

    const biomeMode = seaSmokeBiomeMode(ring);
    if (biomeMode === 'non-polar') {
      this.syncStats.cacheHit = false;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    const effectiveSpawn = biomeMode === 'polar-rich' ? spawnChance : spawnChance * 0.48;
    const biomeScale = biomeMode === 'polar-rich' ? 1.0 : 0.72;
    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    const bands = windowBandPairCount(ring);
    const canUseInt32Grid =
      totalCellsS <= 0x70000000 &&
      Math.abs(centerCellS) <= 0x70000000 &&
      Math.abs(centerCellU) <= 0x70000000;
    const useWasm =
      canUseInt32Grid &&
      !isSeaSmokeTsFallbackForced() &&
      this.wasmViews.hasWasm &&
      this.wasmViews.prepSeaSmokeCells !== null &&
      this.wasmViews.evalSeaSmokeCell !== null;

    const { cfgI32, cfgF64, anchorAbsS, anchorAbsU } = this.wasmViews;
    cfgI32[SK_I32_TOTAL_CELLS_S] = canUseInt32Grid ? totalCellsS : 1;
    cfgI32[SK_I32_CENTER_CELL_S] = canUseInt32Grid ? centerCellS : 0;
    cfgI32[SK_I32_CENTER_CELL_U] = canUseInt32Grid ? centerCellU : 0;
    cfgI32[SK_I32_SEED_LO] = seedLo | 0;
    cfgI32[SK_I32_BANDS] = bands;
    cfgI32[SK_I32_GRID_RADIUS] = gridRadius;
    cfgF64[SK_F64_CELL_SIZE_M] = cellSizeM;
    cfgF64[SK_F64_CIRC] = circ;
    cfgF64[SK_F64_HALF_WIDTH] = halfWidth;
    cfgF64[SK_F64_EFFECTIVE_SPAWN] = effectiveSpawn;
    cfgF64[SK_F64_BIOME_SCALE] = biomeScale;

    const candCount =
      useWasm && this.wasmViews.prepSeaSmokeCells
        ? this.wasmViews.prepSeaSmokeCells()
        : prepSeaSmokeCellsTs(this.wasmViews, totalCellsS, centerCellS, centerCellU);

    let probes = 0;
    let count = 0;
    for (let c = 0; c < candCount; c += 1) {
      const h = sampler(ring, anchorAbsS[c] ?? 0, anchorAbsU[c] ?? 0);
      probes += 1;
      count =
        useWasm && this.wasmViews.evalSeaSmokeCell
          ? this.wasmViews.evalSeaSmokeCell(c, h, count)
          : evalSeaSmokeCellTs(this.wasmViews, c, h, count);
    }

    this.#anchorCount = count;
    cfgI32[SK_I32_ANCHOR_COUNT] = count;
    syncSeaSmokePool(this.#anchorPool, this.anchors, this.wasmViews, count);

    this.syncStats.cacheHit = false;
    this.syncStats.probes = probes;
    return this.syncStats;
  }
}

/**
 * Packs visible Arctic fjord sea-smoke steam ribbon instances into `out` (`3 x vec4<f32>` = 48 B
 * per instance) with zero per-frame allocations and warm-frame 0-probe caching.
 */
export function packSeaSmokeInto(
  out: Float32Array,
  cache: SeaSmokeCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sampler: SeaSmokeHeightSampler = defaultSeaSmokeHeightSampler,
  active = true,
  options?: PackSeaSmokeOptions,
): PackSeaSmokeResult {
  const skip = seaSmokeSkipReason(ring, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return writeSeaSmokeResult(cache.result, skip, 0, false, 0);
  }

  const cellSizeM = Math.max(16, options?.cellSizeM ?? SEA_SMOKE_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(16, options?.gridRadius ?? SEA_SMOKE_GRID_RADIUS));
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / SEA_SMOKE_INSTANCE_FLOATS),
      options?.maxInstances ?? SEA_SMOKE_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.74, 0.05, 1);

  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(floorMod(camS, circ) / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const syncRes = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    spawnChance,
  );

  const farDistM = Math.max(cellSizeM * gridRadius, SEA_SMOKE_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const anchorCount = cache.anchorCount;
  const wasmViews = cache.wasmViews;
  const canUseWasm =
    !isSeaSmokeTsFallbackForced() &&
    wasmViews.hasWasm &&
    wasmViews.packSeaSmokeInstances !== null &&
    maxInstances <= SEA_SMOKE_WASM_MAX_INSTANCES;

  let visible = 0;
  if (canUseWasm && wasmViews.packSeaSmokeInstances) {
    visible = wasmViews.packSeaSmokeInstances(
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
    );
    const copyCount = visible * SEA_SMOKE_INSTANCE_FLOATS;
    const src = wasmViews.instances;
    for (let k = 0; k < copyCount; k += 1) {
      out[k] = src[k] ?? 0;
    }
  } else {
    visible = packSeaSmokeInstancesTs(
      wasmViews,
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
      out,
    );
  }

  if (visible === 0) {
    return writeSeaSmokeResult(cache.result, 'no-fjord-water', 0, syncRes.cacheHit, syncRes.probes);
  }

  return writeSeaSmokeResult(cache.result, 'ok', visible, syncRes.cacheHit, syncRes.probes);
}
