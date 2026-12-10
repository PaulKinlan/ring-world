// Deterministic sunlit gorge & cascade mist spray-bows placement
// (`?flags=gorge-spraybows`, unused order 396 = PASS_ORDER.clouds + 86).
// Wrap-safe 72 m concentric outward gorge/cascade grid with warm-frame 0-probe cell cache,
// zero per-frame allocations, steep wet cliff/gorge relief detection near water/lowlands,
// generator-aware gating ('gorge-rich' on karst-towers-v1 / alpine-fjord-v1 / cloud-forest-v1 /
// braided-delta-v1, strict 0-draw 'dry-biome' skip on desert-dunes-v1 / salt-flats-v1 /
// mesa-buttes-v1 / volcanic-caldera-v1 / glacial-icecap-v1), strict O'Neill Option B glass
// window-strip exclusion (even 6 & odd 3 bands, 1.5% + half-span margin pre-probe), and
// strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createGorgeSpraybowsWasmViews,
  GORGE_SPRAYBOWS_WASM_MAX_CELLS,
  GORGE_SPRAYBOWS_WASM_MAX_INSTANCES,
  GORGE_SPRAYBOWS_WASM_STATIC_F32S,
  type GorgeSpraybowsWasmViews,
  GS_F64_BIOME_SCALE,
  GS_F64_CELL_SIZE_M,
  GS_F64_CIRC,
  GS_F64_EFFECTIVE_SPAWN,
  GS_F64_HALF_WIDTH,
  GS_F64_PROBE_STEP_M,
  GS_I32_ANCHOR_COUNT,
  GS_I32_BANDS,
  GS_I32_CENTER_CELL_S,
  GS_I32_CENTER_CELL_U,
  GS_I32_GRID_RADIUS,
  GS_I32_SEED_LO,
  GS_I32_TOTAL_CELLS_S,
  GS_SF32_ARC_TILT,
  GS_SF32_BASE_Z,
  GS_SF32_DRIFT_S,
  GS_SF32_DRIFT_U,
  GS_SF32_HEIGHT_M,
  GS_SF32_PHASE01,
  GS_SF32_SEED01,
  GS_SF32_SHIMMER_FREQ,
  isGorgeSpraybowsTsFallbackForced,
} from './wasm/runtime.ts';

/** Feature flag gating sunlit gorge & cascade mist spray-bows (`?flags=gorge-spraybows`). */
export const GORGE_SPRAYBOWS_FLAG = 'gorge-spraybows';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 86 = 396` (strictly before `PASS_ORDER.resolve` `800`).
 */
export const GORGE_SPRAYBOWS_PASS_ORDER = PASS_ORDER.clouds + 86; // 396

/** Single instanced vertical mist spray-bow billboard quad (`draw(6, visible)`). */
export const GORGE_SPRAYBOWS_VERTS_PER_INSTANCE = 6;
/** Maximum visible gorge mist spray-bows per frame (`low: 24`, `high: 48`). */
export const GORGE_SPRAYBOWS_MAX_INSTANCES = 48;
export const GORGE_SPRAYBOWS_LOW_INSTANCES = 24;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const GORGE_SPRAYBOWS_INSTANCE_FLOATS = 12;
export const GORGE_SPRAYBOWS_INSTANCE_BYTES = GORGE_SPRAYBOWS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const GORGE_SPRAYBOWS_UNIFORM_FLOATS = 16;
export const GORGE_SPRAYBOWS_UNIFORM_BYTES = GORGE_SPRAYBOWS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density required for suspended waterfall spray mist. */
export const GORGE_SPRAYBOWS_MIN_DENSITY = 0.02;
/** Minimum solar elevation (rad) & solar visibility required to refract prismatic spray-bows. */
export const GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD = 0.08;
export const GORGE_SPRAYBOWS_MIN_SUN_VIS = 0.12;
/** Maximum camera altitude (m) above which localized gorge spray-bows fast-skip cleanly. */
export const GORGE_SPRAYBOWS_MAX_ALT_M = 1600;
/** Minimum vertical relief (m) across the 4-neighbor gorge probe cross (`probeStepM = 20 m`). */
export const GORGE_SPRAYBOWS_MIN_RELIEF_M = 12;
/** Lowland / water-adjacent floor bounds (`-12 m <= minNeighbor <= 85 m`). */
export const GORGE_SPRAYBOWS_MIN_FLOOR_H_M = -12;
export const GORGE_SPRAYBOWS_MAX_FLOOR_H_M = 85;
/** WCAG-calm premultiplied HDR cap (`<= 0.34`). */
export const GORGE_SPRAYBOWS_HDR_CAP = 0.34;
/** Default gorge grid cell size (72 m), probe step (20 m), and search radius (`+-10` -> 720 m). */
export const GORGE_SPRAYBOWS_CELL_SIZE_M = 72;
export const GORGE_SPRAYBOWS_PROBE_STEP_M = 20;
export const GORGE_SPRAYBOWS_GRID_RADIUS = 10;
export const GORGE_SPRAYBOWS_FAR_FADE_M = 720;

const WINDOW_STRIP_MARGIN = 0.015;

const GORGE_RICH_GENERATORS = new Set<string>([
  'karst-towers-v1',
  'alpine-fjord-v1',
  'cloud-forest-v1',
  'braided-delta-v1',
]);
const DRY_EXCLUDED_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
  'glacial-icecap-v1',
]);

export type GorgeSpraybowsBiomeMode = 'gorge-rich' | 'standard' | 'dry-excluded';

export type GorgeSpraybowsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'dry-biome'
  | 'night'
  | 'high-altitude'
  | 'no-gorges'
  | 'zero-viewport';

export interface GorgeSpraybowsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: GorgeSpraybowsSkipReason;
  usedF16: boolean;
}

export type GorgeSpraybowsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultGorgeSpraybowsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackGorgeSpraybowsOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly probeStepM?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackGorgeSpraybowsResult {
  readonly skipReason: GorgeSpraybowsSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
}

interface MutablePackGorgeSpraybowsResult {
  skipReason: GorgeSpraybowsSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

function writeGorgeSpraybowsResult(
  out: MutablePackGorgeSpraybowsResult,
  skipReason: GorgeSpraybowsSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackGorgeSpraybowsResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  return out;
}

interface CachedGorgeSpraybowAnchor {
  absS: number;
  absU: number;
  baseZ: number;
  halfWidthM: number;
  heightM: number;
  driftS: number;
  driftU: number;
  arcTilt: number;
  intensity: number;
  phase01: number;
  shimmerFreq: number;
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
    return Number(BigInt.asUintN(32, seed ^ (seed >> 21n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x4e7c92a5;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * Classifies generator suitability for sunlit waterfall & gorge mist spray-bows:
 * - `'dry-excluded'` (`0`-draw skip): `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
 *   `volcanic-caldera-v1`, `glacial-icecap-v1`
 * - `'gorge-rich'`: `karst-towers-v1`, `alpine-fjord-v1`, `cloud-forest-v1`, `braided-delta-v1`
 * - `'standard'`: `ring-v1`, `oneill-banded-v1`, `oneill-habitat-v1`, etc.
 */
export function gorgeSpraybowsBiomeMode(
  ring: RingSpec | null | undefined,
): GorgeSpraybowsBiomeMode {
  const gen = ring?.generator ?? '';
  if (DRY_EXCLUDED_GENERATORS.has(gen)) return 'dry-excluded';
  if (GORGE_RICH_GENERATORS.has(gen)) return 'gorge-rich';
  return 'standard';
}

/**
 * True when circumferential coordinate `absSM` (or either mist-arc edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isGorgeSpraybowInOneillWindow(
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
 * wrecked, airless (`density <= 0.02`), dry/volcanic/glacial biome, night (`sunElevRad < 0.08`
 * or `sunVisible <= 0.12`), or above `1,600 m` altitude.
 */
export function gorgeSpraybowsSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  sunVisible: number,
  camAltM: number,
  active = true,
): GorgeSpraybowsSkipReason {
  if (!active || !ring) return 'disabled';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= GORGE_SPRAYBOWS_MIN_DENSITY) return 'vacuum';
  if (gorgeSpraybowsBiomeMode(ring) === 'dry-excluded') return 'dry-biome';
  if (
    !Number.isFinite(sunElevRad) ||
    sunElevRad < GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD ||
    !Number.isFinite(sunVisible) ||
    sunVisible <= GORGE_SPRAYBOWS_MIN_SUN_VIS
  ) {
    return 'night';
  }
  if (!Number.isFinite(camAltM) || camAltM > GORGE_SPRAYBOWS_MAX_ALT_M) return 'high-altitude';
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

function prepGorgeCellsTs(
  views: GorgeSpraybowsWasmViews,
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
    anchorHalfWidthM,
    anchorIntensity,
    candSMinus,
  } = views;
  const totalCellsS = overrideTotalCellsS ?? cfgI32[GS_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = overrideCenterCellS ?? cfgI32[GS_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = overrideCenterCellU ?? cfgI32[GS_I32_CENTER_CELL_U] ?? 0;
  const seedLo = cfgI32[GS_I32_SEED_LO] ?? 0;
  const bands = cfgI32[GS_I32_BANDS] ?? 0;
  const gridRadius = Math.min(16, cfgI32[GS_I32_GRID_RADIUS] ?? 0);
  const cellSizeM = cfgF64[GS_F64_CELL_SIZE_M] ?? 0;
  const circ = cfgF64[GS_F64_CIRC] ?? 0;
  const halfWidth = cfgF64[GS_F64_HALF_WIDTH] ?? 0;
  const probeStepM = cfgF64[GS_F64_PROBE_STEP_M] ?? 0;
  const effectiveSpawn = cfgF64[GS_F64_EFFECTIVE_SPAWN] ?? 0;

  if (
    totalCellsS <= 0 ||
    gridRadius <= 0 ||
    !Number.isFinite(cellSizeM) ||
    !(cellSizeM > 0) ||
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(probeStepM) ||
    !Number.isFinite(effectiveSpawn)
  ) {
    return 0;
  }

  let candCount = 0;
  const tryCellTs = (dsCell: number, duCell: number): void => {
    if (candCount >= GORGE_SPRAYBOWS_WASM_MAX_CELLS) return;
    const cellS = Math.trunc(floorMod(centerCellS + dsCell, totalCellsS));
    const cellU = (centerCellU + duCell) | 0;

    if (hashCell(seedLo, cellS, cellU, 0x19d1) > effectiveSpawn) return;
    const jS = hashCell(seedLo, cellS, cellU, 0x2f63);
    const jU = hashCell(seedLo, cellS, cellU, 0x45b7);

    const absS = floorMod((cellS + 0.16 + 0.68 * jS) * cellSizeM, circ);
    const absU = (cellU + 0.16 + 0.68 * jU) * cellSizeM;
    if (Math.abs(absU) > halfWidth) return;

    const rSpan = hashCell(seedLo, cellS, cellU, 0x5c39);
    const halfWidthM = 16 + rSpan * 18;
    if (bands > 0 && isInOneillWindowRaw(circ, bands, absS, halfWidthM)) return;

    candCellS[candCount] = cellS;
    candCellU[candCount] = cellU;
    anchorAbsS[candCount] = absS;
    anchorAbsU[candCount] = absU;
    anchorHalfWidthM[candCount] = halfWidthM;
    anchorIntensity[candCount] = floorMod(absS + probeStepM, circ);
    candSMinus[candCount] = floorMod(absS - probeStepM, circ);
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

function evalGorgeCellTs(
  views: GorgeSpraybowsWasmViews,
  candIdx: number,
  h0: number,
  hPS: number,
  hMS: number,
  hPU: number,
  hMU: number,
  anchorCount: number,
): number {
  let aIdx = Math.max(anchorCount, 0);
  if (aIdx >= GORGE_SPRAYBOWS_WASM_MAX_CELLS) return GORGE_SPRAYBOWS_WASM_MAX_CELLS;
  if (candIdx < 0 || candIdx >= GORGE_SPRAYBOWS_WASM_MAX_CELLS || aIdx > candIdx) return aIdx;
  if (
    !Number.isFinite(h0) ||
    !Number.isFinite(hPS) ||
    !Number.isFinite(hMS) ||
    !Number.isFinite(hPU) ||
    !Number.isFinite(hMU)
  ) {
    return aIdx;
  }

  const minH = Math.min(h0, hPS, hMS, hPU, hMU);
  const maxH = Math.max(h0, hPS, hMS, hPU, hMU);
  const reliefM = maxH - minH;
  if (
    minH < GORGE_SPRAYBOWS_MIN_FLOOR_H_M ||
    minH > GORGE_SPRAYBOWS_MAX_FLOOR_H_M ||
    h0 > GORGE_SPRAYBOWS_MAX_FLOOR_H_M + 35 ||
    reliefM < GORGE_SPRAYBOWS_MIN_RELIEF_M
  ) {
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
    anchorIntensity,
    anchorStaticF32,
  } = views;

  const seedLo = cfgI32[GS_I32_SEED_LO] ?? 0;
  const biomeScale = cfgF64[GS_F64_BIOME_SCALE] ?? 1.0;
  const cellS = candCellS[candIdx] ?? 0;
  const cellU = candCellU[candIdx] ?? 0;
  const absS = anchorAbsS[candIdx] ?? 0;
  const absU = anchorAbsU[candIdx] ?? 0;
  const halfWidthM = anchorHalfWidthM[candIdx] ?? 0;

  const rHeight = hashCell(seedLo, cellS, cellU, 0x7391);
  const rTilt = hashCell(seedLo, cellS, cellU, 0x8ad5);
  const rPhase = hashCell(seedLo, cellS, cellU, 0xa13b);
  const rShimmer = hashCell(seedLo, cellS, cellU, 0xb78f);
  const rSeed = hashCell(seedLo, cellS, cellU, 0xce41);

  const gradS = hPS - hMS;
  const gradU = hPU - hMU;
  const gradLen = Math.sqrt(gradS * gradS + gradU * gradU) || 1;
  const reliefStrength = smoothstep(GORGE_SPRAYBOWS_MIN_RELIEF_M, 42, reliefM);

  anchorAbsS[aIdx] = absS;
  anchorAbsU[aIdx] = absU;
  anchorHalfWidthM[aIdx] = halfWidthM;
  anchorIntensity[aIdx] = clamp(biomeScale * (0.45 + 0.55 * reliefStrength), 0.3, 1.0);

  const sOff = aIdx * GORGE_SPRAYBOWS_WASM_STATIC_F32S;
  anchorStaticF32[sOff + GS_SF32_BASE_Z] = Math.max(0.5, minH) + 1.4 + 3.6 * rSeed;
  anchorStaticF32[sOff + GS_SF32_HEIGHT_M] = 12 + 16 * (0.3 + 0.7 * rHeight);
  anchorStaticF32[sOff + GS_SF32_DRIFT_S] = -gradS / gradLen;
  anchorStaticF32[sOff + GS_SF32_DRIFT_U] = -gradU / gradLen;
  anchorStaticF32[sOff + GS_SF32_ARC_TILT] = (rTilt - 0.5) * 0.24;
  anchorStaticF32[sOff + GS_SF32_PHASE01] = rPhase;
  anchorStaticF32[sOff + GS_SF32_SHIMMER_FREQ] = 0.85 + 0.5 * rShimmer;
  anchorStaticF32[sOff + GS_SF32_SEED01] = rSeed;

  aIdx += 1;
  return aIdx;
}

function packGorgeInstancesTs(
  views: GorgeSpraybowsWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  farDistSq: number,
  sunStrength: number,
  outTarget: Float32Array,
): number {
  if (anchorCount <= 0 || maxInstances <= 0) return 0;
  const clampedAnchors = Math.min(anchorCount, GORGE_SPRAYBOWS_WASM_MAX_CELLS);
  const clampedMax = Math.min(
    maxInstances,
    Math.floor(outTarget.length / GORGE_SPRAYBOWS_INSTANCE_FLOATS),
  );
  if (
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(farDistSq) ||
    !Number.isFinite(sunStrength)
  ) {
    return 0;
  }

  const { anchorAbsS, anchorAbsU, anchorHalfWidthM, anchorIntensity, anchorStaticF32 } = views;

  let visible = 0;
  for (let i = 0; i < clampedAnchors && visible < clampedMax; i += 1) {
    const dS = wrapDeltaS(anchorAbsS[i] ?? 0, camS, circ);
    const dU = (anchorAbsU[i] ?? 0) - camU;
    if (dS * dS + dU * dU > farDistSq) continue;

    const sOff = i * GORGE_SPRAYBOWS_WASM_STATIC_F32S;
    const base = visible * GORGE_SPRAYBOWS_INSTANCE_FLOATS;
    outTarget[base + 0] = dS;
    outTarget[base + 1] = dU;
    outTarget[base + 2] = anchorStaticF32[sOff + GS_SF32_BASE_Z] ?? 0;
    outTarget[base + 3] = anchorHalfWidthM[i] ?? 0;
    outTarget[base + 4] = anchorStaticF32[sOff + GS_SF32_HEIGHT_M] ?? 0;
    outTarget[base + 5] = anchorStaticF32[sOff + GS_SF32_DRIFT_S] ?? 0;
    outTarget[base + 6] = anchorStaticF32[sOff + GS_SF32_DRIFT_U] ?? 0;
    outTarget[base + 7] = anchorStaticF32[sOff + GS_SF32_ARC_TILT] ?? 0;
    outTarget[base + 8] = clamp((anchorIntensity[i] ?? 0) * sunStrength, 0.2, 1.0);
    outTarget[base + 9] = anchorStaticF32[sOff + GS_SF32_PHASE01] ?? 0;
    outTarget[base + 10] = anchorStaticF32[sOff + GS_SF32_SHIMMER_FREQ] ?? 0;
    outTarget[base + 11] = anchorStaticF32[sOff + GS_SF32_SEED01] ?? 0;
    visible += 1;
  }
  return visible;
}

function syncGorgePool(
  pool: CachedGorgeSpraybowAnchor[],
  anchors: CachedGorgeSpraybowAnchor[],
  views: GorgeSpraybowsWasmViews,
  count: number,
): void {
  const { anchorAbsS, anchorAbsU, anchorHalfWidthM, anchorIntensity, anchorStaticF32 } = views;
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
        driftS: 0,
        driftU: 0,
        arcTilt: 0,
        intensity: 0,
        phase01: 0,
        shimmerFreq: 0,
        seed01: 0,
      };
      pool.push(slot);
    }
    const sOff = i * GORGE_SPRAYBOWS_WASM_STATIC_F32S;
    slot.absS = anchorAbsS[i] ?? 0;
    slot.absU = anchorAbsU[i] ?? 0;
    slot.baseZ = anchorStaticF32[sOff + GS_SF32_BASE_Z] ?? 0;
    slot.halfWidthM = anchorHalfWidthM[i] ?? 0;
    slot.heightM = anchorStaticF32[sOff + GS_SF32_HEIGHT_M] ?? 0;
    slot.driftS = anchorStaticF32[sOff + GS_SF32_DRIFT_S] ?? 0;
    slot.driftU = anchorStaticF32[sOff + GS_SF32_DRIFT_U] ?? 0;
    slot.arcTilt = anchorStaticF32[sOff + GS_SF32_ARC_TILT] ?? 0;
    slot.intensity = anchorIntensity[i] ?? 0;
    slot.phase01 = anchorStaticF32[sOff + GS_SF32_PHASE01] ?? 0;
    slot.shimmerFreq = anchorStaticF32[sOff + GS_SF32_SHIMMER_FREQ] ?? 0;
    slot.seed01 = anchorStaticF32[sOff + GS_SF32_SEED01] ?? 0;
    anchors.push(slot);
  }
}

/** Warm-frame 0-probe cache storing discovered steep wet gorge/cascade mist spray-bow anchors. */
export class GorgeSpraybowsCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: GorgeSpraybowsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  #anchorCount = 0;
  readonly #anchorPool: CachedGorgeSpraybowAnchor[] = [];
  readonly wasmViews: GorgeSpraybowsWasmViews = createGorgeSpraybowsWasmViews();
  readonly anchors: CachedGorgeSpraybowAnchor[] = [];
  readonly syncStats = { cacheHit: false, probes: 0 };
  readonly result: MutablePackGorgeSpraybowsResult = {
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
    this.wasmViews.cfgI32[GS_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;
    this.syncStats.cacheHit = false;
    this.syncStats.probes = 0;
  }

  sync(
    ring: RingSpec,
    sampler: GorgeSpraybowsHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    probeStepM: number,
    spawnChance: number,
  ): { cacheHit: boolean; probes: number } {
    if (
      this.#ringRef === ring &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#probeStepM === probeStepM &&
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
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.#anchorCount = 0;
    this.wasmViews.cfgI32[GS_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;

    const biomeMode = gorgeSpraybowsBiomeMode(ring);
    if (biomeMode === 'dry-excluded') {
      this.syncStats.cacheHit = false;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    const effectiveSpawn = biomeMode === 'gorge-rich' ? spawnChance : spawnChance * 0.62;
    const biomeScale = biomeMode === 'gorge-rich' ? 1.0 : 0.78;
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
      !isGorgeSpraybowsTsFallbackForced() &&
      this.wasmViews.hasWasm &&
      this.wasmViews.prepGorgeCells !== null &&
      this.wasmViews.evalGorgeCell !== null;

    const { cfgI32, cfgF64, anchorAbsS, anchorAbsU, anchorIntensity, candSMinus } = this.wasmViews;
    cfgI32[GS_I32_TOTAL_CELLS_S] = canUseInt32Grid ? totalCellsS : 1;
    cfgI32[GS_I32_CENTER_CELL_S] = canUseInt32Grid ? centerCellS : 0;
    cfgI32[GS_I32_CENTER_CELL_U] = canUseInt32Grid ? centerCellU : 0;
    cfgI32[GS_I32_SEED_LO] = seedLo | 0;
    cfgI32[GS_I32_BANDS] = bands;
    cfgI32[GS_I32_GRID_RADIUS] = gridRadius;
    cfgF64[GS_F64_CELL_SIZE_M] = cellSizeM;
    cfgF64[GS_F64_CIRC] = circ;
    cfgF64[GS_F64_HALF_WIDTH] = halfWidth;
    cfgF64[GS_F64_PROBE_STEP_M] = probeStepM;
    cfgF64[GS_F64_EFFECTIVE_SPAWN] = effectiveSpawn;
    cfgF64[GS_F64_BIOME_SCALE] = biomeScale;

    const candCount =
      useWasm && this.wasmViews.prepGorgeCells
        ? this.wasmViews.prepGorgeCells()
        : prepGorgeCellsTs(this.wasmViews, totalCellsS, centerCellS, centerCellU);

    let probes = 0;
    let count = 0;
    for (let c = 0; c < candCount; c += 1) {
      const s = anchorAbsS[c] ?? 0;
      const u = anchorAbsU[c] ?? 0;
      const h0 = sampler(ring, s, u);
      const hPS = sampler(ring, anchorIntensity[c] ?? 0, u);
      const hMS = sampler(ring, candSMinus[c] ?? 0, u);
      const hPU = sampler(ring, s, u + probeStepM);
      const hMU = sampler(ring, s, u - probeStepM);
      probes += 5;

      count =
        useWasm && this.wasmViews.evalGorgeCell
          ? this.wasmViews.evalGorgeCell(c, h0, hPS, hMS, hPU, hMU, count)
          : evalGorgeCellTs(this.wasmViews, c, h0, hPS, hMS, hPU, hMU, count);
    }

    this.#anchorCount = count;
    cfgI32[GS_I32_ANCHOR_COUNT] = count;
    syncGorgePool(this.#anchorPool, this.anchors, this.wasmViews, count);

    this.syncStats.cacheHit = false;
    this.syncStats.probes = probes;
    return this.syncStats;
  }
}

/**
 * Packs visible sunlit gorge & cascade mist spray-bow instances into `out` (`3 x vec4<f32>`
 * = 48 B per instance) with zero per-frame allocations and warm-frame 0-probe caching.
 */
export function packGorgeSpraybowsInto(
  out: Float32Array,
  cache: GorgeSpraybowsCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sunElevRad: number,
  sunVisible: number,
  sampler: GorgeSpraybowsHeightSampler = defaultGorgeSpraybowsHeightSampler,
  active = true,
  options?: PackGorgeSpraybowsOptions,
): PackGorgeSpraybowsResult {
  const skip = gorgeSpraybowsSkipReason(ring, sunElevRad, sunVisible, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return writeGorgeSpraybowsResult(cache.result, skip, 0, false, 0);
  }

  const cellSizeM = Math.max(24, options?.cellSizeM ?? GORGE_SPRAYBOWS_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(16, options?.gridRadius ?? GORGE_SPRAYBOWS_GRID_RADIUS));
  const probeStepM = Math.max(6, options?.probeStepM ?? GORGE_SPRAYBOWS_PROBE_STEP_M);
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / GORGE_SPRAYBOWS_INSTANCE_FLOATS),
      options?.maxInstances ?? GORGE_SPRAYBOWS_MAX_INSTANCES,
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
    probeStepM,
    spawnChance,
  );

  const farDistM = Math.max(cellSizeM * gridRadius, GORGE_SPRAYBOWS_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const sunStrength = clamp(
    sunVisible * smoothstep(GORGE_SPRAYBOWS_MIN_SUN_ELEV_RAD, 0.32, sunElevRad),
    0.2,
    1.0,
  );

  const anchorCount = cache.anchorCount;
  const wasmViews = cache.wasmViews;
  const canUseWasm =
    !isGorgeSpraybowsTsFallbackForced() &&
    wasmViews.hasWasm &&
    wasmViews.packGorgeInstances !== null &&
    maxInstances <= GORGE_SPRAYBOWS_WASM_MAX_INSTANCES;

  let visible = 0;
  if (canUseWasm && wasmViews.packGorgeInstances) {
    visible = wasmViews.packGorgeInstances(
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
      sunStrength,
    );
    const copyCount = visible * GORGE_SPRAYBOWS_INSTANCE_FLOATS;
    const src = wasmViews.instances;
    for (let k = 0; k < copyCount; k += 1) {
      out[k] = src[k] ?? 0;
    }
  } else {
    visible = packGorgeInstancesTs(
      wasmViews,
      anchorCount,
      maxInstances,
      camS,
      camU,
      circ,
      farDistSq,
      sunStrength,
      out,
    );
  }

  if (visible === 0) {
    return writeGorgeSpraybowsResult(
      cache.result,
      'no-gorges',
      0,
      syncRes.cacheHit,
      syncRes.probes,
    );
  }

  return writeGorgeSpraybowsResult(cache.result, 'ok', visible, syncRes.cacheHit, syncRes.probes);
}
