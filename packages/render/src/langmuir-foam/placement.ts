// Deterministic open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps placement
// (`?flags=langmuir-foam`, unused order 391 = PASS_ORDER.clouds + 81).
// Wrap-safe 84 m concentric outward open-ocean grid (`h <= -2.5 m`) with warm-frame 0-probe
// cell cache, zero per-frame allocations, deterministic wind alignment, strict arid-biome
// skip (`salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`), strict O'Neill Option B glass
// window-strip exclusion (even 6 & odd 3 bands, 1.5% + half-span margin pre-probe so recessed
// `-8 m` Option B structural glass never receives ocean foam), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createLangmuirFoamWasmViews,
  isLangmuirFoamTsFallbackForced,
  LANGMUIR_FOAM_WASM_MAX_CELLS,
  LANGMUIR_FOAM_WASM_MAX_INSTANCES,
  LANGMUIR_FOAM_WASM_STATIC_F32S,
  type LangmuirFoamWasmViews,
  LF_F64_CELL_SIZE_M,
  LF_F64_CIRC,
  LF_F64_HALF_WIDTH,
  LF_F64_MAX_WATER_H_M,
  LF_F64_SPAWN_CHANCE,
  LF_I32_ANCHOR_COUNT,
  LF_I32_BANDS,
  LF_I32_CENTER_CELL_S,
  LF_I32_CENTER_CELL_U,
  LF_I32_GRID_RADIUS,
  LF_I32_SEED_LO,
  LF_I32_TOTAL_CELLS_S,
  LF_SF32_BASE_Z,
  LF_SF32_DEPTH_WEIGHT,
  LF_SF32_PHASE01,
  LF_SF32_SEED01,
  LF_SF32_STREAK_FREQ,
  LF_SF32_YAW_JITTER,
} from './wasm/runtime.ts';

/** Feature flag gating open-ocean Langmuir foam lanes & whitecaps (`?flags=langmuir-foam`). */
export const LANGMUIR_FOAM_FLAG = 'langmuir-foam';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 81 = 391` (strictly after `cirrus-wisps` `390`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const LANGMUIR_FOAM_PASS_ORDER = PASS_ORDER.clouds + 81; // 391

/** Single instanced wind-aligned horizontal foam ribbon quad (`draw(6, visible)`). */
export const LANGMUIR_FOAM_VERTS_PER_INSTANCE = 6;
/** Maximum visible Langmuir foam windrows per frame (`low: 48`, `high: 96`). */
export const LANGMUIR_FOAM_MAX_INSTANCES = 96;
export const LANGMUIR_FOAM_LOW_INSTANCES = 48;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const LANGMUIR_FOAM_INSTANCE_FLOATS = 12;
export const LANGMUIR_FOAM_INSTANCE_BYTES = LANGMUIR_FOAM_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const LANGMUIR_FOAM_UNIFORM_FLOATS = 16;
export const LANGMUIR_FOAM_UNIFORM_BYTES = LANGMUIR_FOAM_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which surface wind waves & foam do not form. */
export const LANGMUIR_FOAM_MIN_DENSITY = 0.02;
/** Minimum surface wind speed (m/s) required to sustain Langmuir circulation windrows. */
export const LANGMUIR_FOAM_MIN_WIND_MPS = 3.5;
/** Maximum open-water elevation (m) — excludes dry land & shallow shoreline surf (`h <= -2.5 m`). */
export const LANGMUIR_FOAM_MAX_WATER_H_M = -2.5;
/** Maximum camera altitude (m) above which surface ocean foam fast-skips cleanly. */
export const LANGMUIR_FOAM_MAX_ALT_M = 2200;
/** WCAG-calm premultiplied HDR cap (`<= 0.36`). */
export const LANGMUIR_FOAM_HDR_CAP = 0.36;
/** Default open-ocean grid cell size (84 m) and search radius (`+-12` -> 1,008 m). */
export const LANGMUIR_FOAM_CELL_SIZE_M = 84;
export const LANGMUIR_FOAM_GRID_RADIUS = 12;
export const LANGMUIR_FOAM_FAR_FADE_M = 1008;

const WINDOW_STRIP_MARGIN = 0.015;

const ARID_NO_OCEAN_GENERATORS = new Set<string>([
  'salt-flats-v1',
  'desert-dunes-v1',
  'mesa-buttes-v1',
]);

export type LangmuirFoamSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'calm-wind'
  | 'arid-biome'
  | 'high-altitude'
  | 'no-open-water'
  | 'zero-viewport';

export interface LangmuirFoamPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: LangmuirFoamSkipReason;
  usedF16: boolean;
}

export interface LangmuirWindSample {
  readonly dirS: number;
  readonly dirU: number;
  readonly speedMps: number;
}

export type LangmuirFoamHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultLangmuirFoamHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackLangmuirFoamOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackLangmuirFoamResult {
  skipReason: LangmuirFoamSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

function writeLangmuirFoamResult(
  out: PackLangmuirFoamResult,
  skipReason: LangmuirFoamSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackLangmuirFoamResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  return out;
}

interface CachedLangmuirAnchor {
  absS: number;
  absU: number;
  baseZ: number;
  halfLenM: number;
  halfWidthM: number;
  yawJitterRad: number;
  streakFreq: number;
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
    return Number(BigInt.asUintN(32, seed ^ (seed >> 17n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x6b2f4d93;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/** True for arid/salt-flat/desert/mesa generators that do not host open-ocean Langmuir lanes. */
export function isLangmuirFoamAridBiome(ring: RingSpec | null | undefined): boolean {
  const gen = ring?.generator ?? '';
  return ARID_NO_OCEAN_GENERATORS.has(gen);
}

/**
 * Deterministic open-ocean synoptic wind vector & speed (`m/s`) from ring seed, latitude `u`,
 * and atmospheric density. Zero allocations when writing into an optional target or returning
 * a lightweight sample; call with optional overrides in tests/debug hooks.
 */
export function resolveLangmuirWindInto(
  out: { dirS: number; dirU: number; speedMps: number },
  ring: RingSpec,
  camU: number,
  speedOverride?: number | null,
  angleOverrideRad?: number | null,
): void {
  const seedLo = seedLowBits(ring.seed);
  const density = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const halfW = Math.max(1000, ring.widthM * 0.5);
  const latNorm = clamp(camU / halfW, -1, 1);

  const baseAngle =
    angleOverrideRad !== null && angleOverrideRad !== undefined && Number.isFinite(angleOverrideRad)
      ? angleOverrideRad
      : (hashCell(seedLo, 11, 29, 0x31f7) - 0.5) * 0.9 + 0.25 * Math.sin(latNorm * Math.PI);

  const rawSpeed =
    speedOverride !== null && speedOverride !== undefined && Number.isFinite(speedOverride)
      ? Math.max(0, speedOverride)
      : (6.8 + 5.2 * hashCell(seedLo, 37, 53, 0x57c3) + 1.8 * Math.abs(latNorm)) *
        clamp(density, 0.25, 1.35);

  out.dirS = Math.cos(baseAngle);
  out.dirU = Math.sin(baseAngle);
  out.speedMps = rawSpeed;
}

/**
 * True when circumferential coordinate `absSM` (or either windrow span edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly so recessed `-8 m` Option B structural
 * glass NEVER receives open-ocean foam.
 */
export function isLangmuirFoamInOneillWindow(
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
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when disabled,
 * wrecked, airless (`density <= 0.02`), arid (`salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`),
 * calm wind (`< 3.5 m/s`), or above `2,200 m` altitude.
 */
export function langmuirFoamSkipReason(
  ring: RingSpec | null | undefined,
  windSpeedMps: number,
  camAltM: number,
  active = true,
): LangmuirFoamSkipReason {
  if (!active || !ring) return 'disabled';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= LANGMUIR_FOAM_MIN_DENSITY) return 'vacuum';
  if (isLangmuirFoamAridBiome(ring)) return 'arid-biome';
  if (!Number.isFinite(windSpeedMps) || windSpeedMps < LANGMUIR_FOAM_MIN_WIND_MPS) {
    return 'calm-wind';
  }
  if (!Number.isFinite(camAltM) || camAltM > LANGMUIR_FOAM_MAX_ALT_M) return 'high-altitude';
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

function sinSmallRad(x: number): number {
  const x2 = x * x;
  return (
    x *
    (1 +
      x2 *
        (-0.16666666666666666 +
          x2 *
            (0.008333333333333333 + x2 * (-0.0001984126984126984 + x2 * 0.0000027557319223985893))))
  );
}

function cosSmallRad(x: number): number {
  const x2 = x * x;
  return (
    1 +
    x2 *
      (-0.5 +
        x2 * (0.041666666666666664 + x2 * (-0.001388888888888889 + x2 * 0.0000248015873015873)))
  );
}

function prepFoamCellsTs(
  views: LangmuirFoamWasmViews,
  overrideTotalCellsS?: number,
  overrideCenterCellS?: number,
  overrideCenterCellU?: number,
): number {
  const {
    cfgI32,
    cfgF64,
    candCellS,
    candCellU,
    anchorAbsS,
    anchorAbsU,
    anchorHalfLenM,
    anchorHalfWidthM,
    anchorCosYaw,
  } = views;
  const totalCellsS = overrideTotalCellsS ?? cfgI32[LF_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = overrideCenterCellS ?? cfgI32[LF_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = overrideCenterCellU ?? cfgI32[LF_I32_CENTER_CELL_U] ?? 0;
  const seedLo = cfgI32[LF_I32_SEED_LO] ?? 0;
  const bands = cfgI32[LF_I32_BANDS] ?? 0;
  const gridRadius = Math.min(18, cfgI32[LF_I32_GRID_RADIUS] ?? 0);
  const cellSizeM = cfgF64[LF_F64_CELL_SIZE_M] ?? 0;
  const circ = cfgF64[LF_F64_CIRC] ?? 0;
  const halfWidth = cfgF64[LF_F64_HALF_WIDTH] ?? 0;
  const spawnChance = cfgF64[LF_F64_SPAWN_CHANCE] ?? 0;

  if (
    totalCellsS <= 0 ||
    gridRadius <= 0 ||
    !Number.isFinite(cellSizeM) ||
    !(cellSizeM > 0) ||
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(spawnChance)
  ) {
    return 0;
  }

  let candCount = 0;
  const tryCellTs = (dsCell: number, duCell: number): void => {
    if (candCount >= LANGMUIR_FOAM_WASM_MAX_CELLS) return;
    const cellS = Math.trunc(floorMod(centerCellS + dsCell, totalCellsS));
    const cellU = (centerCellU + duCell) | 0;

    if (hashCell(seedLo, cellS, cellU, 0x17b3) > spawnChance) return;
    const jS = hashCell(seedLo, cellS, cellU, 0x2d49);
    const jU = hashCell(seedLo, cellS, cellU, 0x43a1);

    const absS = floorMod((cellS + 0.14 + 0.72 * jS) * cellSizeM, circ);
    const absU = (cellU + 0.14 + 0.72 * jU) * cellSizeM;
    if (Math.abs(absU) > halfWidth) return;

    const rLen = hashCell(seedLo, cellS, cellU, 0x5c87);
    const halfLenM = 28 + rLen * 44;
    const rWid = hashCell(seedLo, cellS, cellU, 0x71e3);
    const halfWidthM = 6 + rWid * 9;

    if (bands > 0 && isInOneillWindowRaw(circ, bands, absS, Math.max(halfLenM, halfWidthM))) {
      return;
    }

    candCellS[candCount] = cellS;
    candCellU[candCount] = cellU;
    anchorAbsS[candCount] = absS;
    anchorAbsU[candCount] = absU;
    anchorHalfLenM[candCount] = halfLenM;
    anchorHalfWidthM[candCount] = halfWidthM;
    anchorCosYaw[candCount] = rLen;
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

function evalFoamAnchorTs(
  views: LangmuirFoamWasmViews,
  candIdx: number,
  h: number,
  maxWaterHM: number,
  anchorCount: number,
): number {
  let aIdx = Math.max(anchorCount, 0);
  if (aIdx >= LANGMUIR_FOAM_WASM_MAX_CELLS) return LANGMUIR_FOAM_WASM_MAX_CELLS;
  if (candIdx < 0 || candIdx >= LANGMUIR_FOAM_WASM_MAX_CELLS) return aIdx;
  if (aIdx > candIdx) return aIdx;
  if (!Number.isFinite(h) || !Number.isFinite(maxWaterHM) || h > maxWaterHM) return aIdx;

  const {
    cfgI32,
    candCellS,
    candCellU,
    anchorAbsS,
    anchorAbsU,
    anchorHalfLenM,
    anchorHalfWidthM,
    anchorCosYaw,
    anchorSinYaw,
    anchorIntensity,
    anchorStaticF32,
  } = views;

  const seedLo = cfgI32[LF_I32_SEED_LO] ?? 0;
  const cellS = candCellS[candIdx] ?? 0;
  const cellU = candCellU[candIdx] ?? 0;
  const absS = anchorAbsS[candIdx] ?? 0;
  const absU = anchorAbsU[candIdx] ?? 0;
  const halfLenM = anchorHalfLenM[candIdx] ?? 0;
  const halfWidthM = anchorHalfWidthM[candIdx] ?? 0;
  const rLen = anchorCosYaw[candIdx] ?? 0;

  const rYaw = hashCell(seedLo, cellS, cellU, 0x892d);
  const rFreq = hashCell(seedLo, cellS, cellU, 0x9e51);
  const rPhase = hashCell(seedLo, cellS, cellU, 0xb379);
  const rSeed = hashCell(seedLo, cellS, cellU, 0xc8a3);

  const depthWeight = clamp(0.28 + 0.72 * smoothstep(-2.5, -9.0, h), 0.25, 1);
  const yawJitter = (rYaw - 0.5) * 0.16;

  anchorAbsS[aIdx] = absS;
  anchorAbsU[aIdx] = absU;
  anchorHalfLenM[aIdx] = halfLenM;
  anchorHalfWidthM[aIdx] = halfWidthM;
  anchorCosYaw[aIdx] = cosSmallRad(yawJitter);
  anchorSinYaw[aIdx] = sinSmallRad(yawJitter);
  anchorIntensity[aIdx] = clamp(depthWeight * (0.68 + 0.32 * rLen), 0.25, 1);

  const sOff = aIdx * LANGMUIR_FOAM_WASM_STATIC_F32S;
  anchorStaticF32[sOff + LF_SF32_BASE_Z] = 0.08 + 0.14 * rSeed;
  anchorStaticF32[sOff + LF_SF32_STREAK_FREQ] = 0.85 + 0.55 * rFreq;
  anchorStaticF32[sOff + LF_SF32_PHASE01] = rPhase;
  anchorStaticF32[sOff + LF_SF32_DEPTH_WEIGHT] = depthWeight;
  anchorStaticF32[sOff + LF_SF32_SEED01] = rSeed;
  anchorStaticF32[sOff + LF_SF32_YAW_JITTER] = yawJitter;

  aIdx += 1;
  return aIdx;
}

function packFoamInstancesTs(
  views: LangmuirFoamWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  farDistSq: number,
  wS: number,
  wU: number,
  windStrength: number,
  outTarget: Float32Array,
): number {
  if (anchorCount <= 0 || maxInstances <= 0) return 0;
  const clampedAnchors = Math.min(anchorCount, LANGMUIR_FOAM_WASM_MAX_CELLS);
  const clampedMax = Math.min(
    maxInstances,
    Math.floor(outTarget.length / LANGMUIR_FOAM_INSTANCE_FLOATS),
  );
  if (
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(farDistSq) ||
    !Number.isFinite(windStrength) ||
    !Number.isFinite(wS) ||
    !Number.isFinite(wU)
  ) {
    return 0;
  }

  const {
    anchorAbsS,
    anchorAbsU,
    anchorHalfLenM,
    anchorHalfWidthM,
    anchorCosYaw,
    anchorSinYaw,
    anchorIntensity,
    anchorStaticF32,
  } = views;

  let visible = 0;
  for (let i = 0; i < clampedAnchors && visible < clampedMax; i += 1) {
    const dS = wrapDeltaS(anchorAbsS[i] ?? 0, camS, circ);
    const dU = (anchorAbsU[i] ?? 0) - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    const cJ = anchorCosYaw[i] ?? 1;
    const sJ = anchorSinYaw[i] ?? 0;
    const dirS = wS * cJ - wU * sJ;
    const dirU = wS * sJ + wU * cJ;

    const sOff = i * LANGMUIR_FOAM_WASM_STATIC_F32S;
    const base = visible * LANGMUIR_FOAM_INSTANCE_FLOATS;
    outTarget[base + 0] = dS;
    outTarget[base + 1] = dU;
    outTarget[base + 2] = anchorStaticF32[sOff + LF_SF32_BASE_Z] ?? 0;
    outTarget[base + 3] = anchorHalfLenM[i] ?? 0;
    outTarget[base + 4] = anchorHalfWidthM[i] ?? 0;
    outTarget[base + 5] = dirS;
    outTarget[base + 6] = dirU;
    outTarget[base + 7] = anchorStaticF32[sOff + LF_SF32_STREAK_FREQ] ?? 0;
    outTarget[base + 8] = clamp((anchorIntensity[i] ?? 0) * windStrength, 0.18, 1.0);
    outTarget[base + 9] = anchorStaticF32[sOff + LF_SF32_PHASE01] ?? 0;
    outTarget[base + 10] = anchorStaticF32[sOff + LF_SF32_DEPTH_WEIGHT] ?? 0;
    outTarget[base + 11] = anchorStaticF32[sOff + LF_SF32_SEED01] ?? 0;
    visible += 1;
  }
  return visible;
}

function syncAnchorsPool(
  pool: CachedLangmuirAnchor[],
  anchors: CachedLangmuirAnchor[],
  views: LangmuirFoamWasmViews,
  count: number,
): void {
  const {
    anchorAbsS,
    anchorAbsU,
    anchorHalfLenM,
    anchorHalfWidthM,
    anchorIntensity,
    anchorStaticF32,
  } = views;
  anchors.length = 0;
  for (let i = 0; i < count; i += 1) {
    let slot = pool[i];
    if (!slot) {
      slot = {
        absS: 0,
        absU: 0,
        baseZ: 0,
        halfLenM: 0,
        halfWidthM: 0,
        yawJitterRad: 0,
        streakFreq: 0,
        intensity: 0,
        phase01: 0,
        depthWeight: 0,
        seed01: 0,
      };
      pool.push(slot);
    }
    const sOff = i * LANGMUIR_FOAM_WASM_STATIC_F32S;
    slot.absS = anchorAbsS[i] ?? 0;
    slot.absU = anchorAbsU[i] ?? 0;
    slot.baseZ = anchorStaticF32[sOff + LF_SF32_BASE_Z] ?? 0;
    slot.halfLenM = anchorHalfLenM[i] ?? 0;
    slot.halfWidthM = anchorHalfWidthM[i] ?? 0;
    slot.yawJitterRad = anchorStaticF32[sOff + LF_SF32_YAW_JITTER] ?? 0;
    slot.streakFreq = anchorStaticF32[sOff + LF_SF32_STREAK_FREQ] ?? 0;
    slot.intensity = anchorIntensity[i] ?? 0;
    slot.phase01 = anchorStaticF32[sOff + LF_SF32_PHASE01] ?? 0;
    slot.depthWeight = anchorStaticF32[sOff + LF_SF32_DEPTH_WEIGHT] ?? 0;
    slot.seed01 = anchorStaticF32[sOff + LF_SF32_SEED01] ?? 0;
    anchors.push(slot);
  }
}

/** Warm-frame 0-probe cache storing discovered open-ocean Langmuir foam lane anchors. */
export class LangmuirFoamCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: LangmuirFoamHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  #anchorCount = 0;
  readonly #anchorPool: CachedLangmuirAnchor[] = [];
  readonly wasmViews: LangmuirFoamWasmViews = createLangmuirFoamWasmViews();
  readonly anchors: CachedLangmuirAnchor[] = [];
  readonly syncStats = { cacheHit: false, probes: 0 };
  readonly result: PackLangmuirFoamResult = {
    skipReason: 'disabled',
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
    this.wasmViews.cfgI32[LF_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;
    this.syncStats.cacheHit = false;
    this.syncStats.probes = 0;
  }

  sync(
    ring: RingSpec,
    sampler: LangmuirFoamHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
  ): { cacheHit: boolean; probes: number } {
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
    this.wasmViews.cfgI32[LF_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;

    if (isLangmuirFoamAridBiome(ring)) {
      this.syncStats.cacheHit = false;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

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
      !isLangmuirFoamTsFallbackForced() &&
      this.wasmViews.hasWasm &&
      this.wasmViews.prepFoamCells !== null &&
      this.wasmViews.evalFoamAnchor !== null;

    const { cfgI32, cfgF64, anchorAbsS, anchorAbsU } = this.wasmViews;
    cfgI32[LF_I32_TOTAL_CELLS_S] = canUseInt32Grid ? totalCellsS : 1;
    cfgI32[LF_I32_CENTER_CELL_S] = canUseInt32Grid ? centerCellS : 0;
    cfgI32[LF_I32_CENTER_CELL_U] = canUseInt32Grid ? centerCellU : 0;
    cfgI32[LF_I32_SEED_LO] = seedLo | 0;
    cfgI32[LF_I32_BANDS] = bands;
    cfgI32[LF_I32_GRID_RADIUS] = gridRadius;
    cfgF64[LF_F64_CELL_SIZE_M] = cellSizeM;
    cfgF64[LF_F64_CIRC] = circ;
    cfgF64[LF_F64_HALF_WIDTH] = halfWidth;
    cfgF64[LF_F64_SPAWN_CHANCE] = spawnChance;
    cfgF64[LF_F64_MAX_WATER_H_M] = LANGMUIR_FOAM_MAX_WATER_H_M;

    const candCount =
      useWasm && this.wasmViews.prepFoamCells
        ? this.wasmViews.prepFoamCells()
        : prepFoamCellsTs(this.wasmViews, totalCellsS, centerCellS, centerCellU);

    let probes = 0;
    let count = 0;
    for (let c = 0; c < candCount; c += 1) {
      const h = sampler(ring, anchorAbsS[c] ?? 0, anchorAbsU[c] ?? 0);
      probes += 1;
      count =
        useWasm && this.wasmViews.evalFoamAnchor
          ? this.wasmViews.evalFoamAnchor(c, h, LANGMUIR_FOAM_MAX_WATER_H_M, count)
          : evalFoamAnchorTs(this.wasmViews, c, h, LANGMUIR_FOAM_MAX_WATER_H_M, count);
    }

    this.#anchorCount = count;
    cfgI32[LF_I32_ANCHOR_COUNT] = count;
    syncAnchorsPool(this.#anchorPool, this.anchors, this.wasmViews, count);

    this.syncStats.cacheHit = false;
    this.syncStats.probes = probes;
    return this.syncStats;
  }
}

/**
 * Packs visible open-ocean Langmuir foam lanes & cresting whitecaps into `out` (`3 x vec4<f32>`
 * = 48 B per instance) with zero per-frame heap allocations and warm-frame 0-probe caching.
 */
export function packLangmuirFoamInto(
  out: Float32Array,
  cache: LangmuirFoamCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  wind: LangmuirWindSample,
  sampler: LangmuirFoamHeightSampler = defaultLangmuirFoamHeightSampler,
  active = true,
  options?: PackLangmuirFoamOptions,
): PackLangmuirFoamResult {
  const skip = langmuirFoamSkipReason(ring, wind.speedMps, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return writeLangmuirFoamResult(cache.result, skip, 0, false, 0);
  }

  const cellSizeM = Math.max(24, options?.cellSizeM ?? LANGMUIR_FOAM_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(18, options?.gridRadius ?? LANGMUIR_FOAM_GRID_RADIUS));
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / LANGMUIR_FOAM_INSTANCE_FLOATS),
      options?.maxInstances ?? LANGMUIR_FOAM_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.72, 0.05, 1);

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

  const farDistM = Math.max(cellSizeM * gridRadius, LANGMUIR_FOAM_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const windNorm = Math.hypot(wind.dirS, wind.dirU) || 1;
  const wS = wind.dirS / windNorm;
  const wU = wind.dirU / windNorm;
  const windStrength = clamp(
    smoothstep(LANGMUIR_FOAM_MIN_WIND_MPS, 12.0, wind.speedMps),
    0.2,
    1.25,
  );

  const anchorCount = cache.anchorCount;
  const wasmViews = cache.wasmViews;
  const canUseWasm =
    !isLangmuirFoamTsFallbackForced() &&
    wasmViews.hasWasm &&
    wasmViews.packFoamInstances !== null &&
    maxInstances <= LANGMUIR_FOAM_WASM_MAX_INSTANCES;

  let visible = 0;
  if (canUseWasm && wasmViews.packFoamInstances) {
    visible = wasmViews.packFoamInstances(
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
      wS,
      wU,
      windStrength,
    );
    const copyCount = visible * LANGMUIR_FOAM_INSTANCE_FLOATS;
    const src = wasmViews.instances;
    for (let k = 0; k < copyCount; k += 1) {
      out[k] = src[k] ?? 0;
    }
  } else {
    visible = packFoamInstancesTs(
      wasmViews,
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
      wS,
      wU,
      windStrength,
      out,
    );
  }

  if (visible === 0) {
    return writeLangmuirFoamResult(
      cache.result,
      'no-open-water',
      0,
      syncRes.cacheHit,
      syncRes.probes,
    );
  }

  return writeLangmuirFoamResult(cache.result, 'ok', visible, syncRes.cacheHit, syncRes.probes);
}
