// Deterministic dawn & dusk mountain-valley radiation fog sea placement
// (`?flags=valley-inversion`, unused order 378 = PASS_ORDER.clouds + 68).
// Wrap-safe 120 m basin grid with warm-frame 0-probe per-cell cache, zero per-frame allocations,
// enclosed inland valley detection (18 m <= h <= 220 m flanked by surrounding ridges
// maxNeighborH - h >= 40 m, rejecting open oceans, flat coastal plains & high peaks),
// strict exclusion of arid desert-dunes-v1 & mesa-buttes-v1, solar elevation gating
// sunElevRad in [-0.06, 0.34], O'Neill Option B glass window-strip exclusion (even 6 & odd 3
// bands checked at BOTH center and +-halfSpanM span edges), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createValleyInversionWasmViews,
  isValleyInversionTsFallbackForced,
  VALLEY_INVERSION_WASM_MAX_CELLS,
  VALLEY_INVERSION_WASM_MAX_GRID_RADIUS,
  VALLEY_INVERSION_WASM_MAX_INSTANCES,
  type ValleyInversionWasmViews,
  VI_F64_CELL_SIZE_M,
  VI_F64_CIRC,
  VI_F64_HALF_WIDTH,
  VI_F64_PROBE_STEP_M,
  VI_F64_SPAWN_CHANCE,
  VI_I32_ANCHOR_COUNT,
  VI_I32_BANDS,
  VI_I32_CENTER_CELL_S,
  VI_I32_CENTER_CELL_U,
  VI_I32_GRID_RADIUS,
  VI_I32_SEED_LO,
  VI_I32_TOTAL_CELLS_S,
} from './wasm/runtime.ts';

/** Feature flag gating dawn & dusk mountain-valley radiation fog sea (`?flags=valley-inversion`). */
export const VALLEY_INVERSION_FLAG = 'valley-inversion';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 68 = 378` (strictly after `subsun-glint` `377`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const VALLEY_INVERSION_PASS_ORDER = PASS_ORDER.clouds + 68; // 378

/** Single instanced horizontal fog-sea deck quad per valley basin (`draw(6, visible)`). */
export const VALLEY_INVERSION_VERTS_PER_INSTANCE = 6;
/** Maximum visible valley fog-sea decks per frame (`low: 32`, `high: 64`). */
export const VALLEY_INVERSION_MAX_INSTANCES = 64;
export const VALLEY_INVERSION_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const VALLEY_INVERSION_INSTANCE_FLOATS = 12;
export const VALLEY_INVERSION_INSTANCE_BYTES = VALLEY_INVERSION_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const VALLEY_INVERSION_UNIFORM_FLOATS = 16;
export const VALLEY_INVERSION_UNIFORM_BYTES = VALLEY_INVERSION_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which radiation fog cannot condense. */
export const VALLEY_INVERSION_MIN_DENSITY = 0.02;
/** Dawn/dusk low-sun elevation window (rad): -3.4 deg to +19.5 deg. */
export const VALLEY_INVERSION_MIN_SUN_ELEV_RAD = -0.06;
export const VALLEY_INVERSION_MAX_SUN_ELEV_RAD = 0.34;
/** Camera altitude ceiling above which valley inversion fog fast-skips with 0 draws. */
export const VALLEY_INVERSION_MAX_ALTITUDE_M = 2400;
/** Enclosed inland valley floor height band (m). */
export const VALLEY_INVERSION_MIN_FLOOR_M = 18;
export const VALLEY_INVERSION_MAX_FLOOR_M = 220;
/** Minimum surrounding ridge relief above valley floor (`maxNeighborH - h >= 40 m`). */
export const VALLEY_INVERSION_MIN_RELIEF_M = 40;
/** WCAG-calm premultiplied HDR cap. */
export const VALLEY_INVERSION_HDR_CAP = 0.32;
/** Default basin grid cell size (120 m) and search radius (`+-8` -> 960 m). */
export const VALLEY_INVERSION_CELL_SIZE_M = 120;
export const VALLEY_INVERSION_GRID_RADIUS = 8;

const WINDOW_STRIP_MARGIN = 0.015;
const ARID_GENERATORS = new Set<string>(['desert-dunes-v1', 'mesa-buttes-v1']);

export type ValleyInversionSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'arid'
  | 'high-sun'
  | 'deep-night'
  | 'high-altitude'
  | 'no-basins'
  | 'zero-viewport';

export interface ValleyInversionPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: ValleyInversionSkipReason;
  lastTwilightStrength: number;
  usedF16: boolean;
}

export type ValleyInversionHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultValleyInversionHeightSampler(
  ring: RingSpec,
  sM: number,
  uM: number,
): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackValleyInversionOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackValleyInversionResult {
  readonly skipReason: ValleyInversionSkipReason;
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly probesThisFrame: number;
  readonly twilightStrength: number;
}

interface CachedBasinAnchor {
  absS: number;
  absU: number;
  fogZ: number;
  halfSpanS: number;
  halfSpanU: number;
  yawRad: number;
  intensity: number;
  phase01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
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
  return 0x73c1a5e9;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/**
 * True when circumferential coordinate `absSM` (or either span edge `absSM +- halfSpanM`) falls
 * inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isValleyInversionInOneillWindow(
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
 * airless, wrecked, arid (`desert-dunes-v1` / `mesa-buttes-v1`), bright midday (`> 0.34 rad`),
 * deep night (`< -0.06 rad`), or above `2,400 m` altitude.
 */
export function valleyInversionSkipReason(
  ring: RingSpec | null | undefined,
  sunElevRad: number,
  camH: number,
  active = true,
): ValleyInversionSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= VALLEY_INVERSION_MIN_DENSITY) return 'vacuum';
  if (ARID_GENERATORS.has(ring.generator ?? '')) return 'arid';
  if (!Number.isFinite(sunElevRad)) return 'deep-night';
  if (sunElevRad > VALLEY_INVERSION_MAX_SUN_ELEV_RAD) return 'high-sun';
  if (sunElevRad < VALLEY_INVERSION_MIN_SUN_ELEV_RAD) return 'deep-night';
  if (!Number.isFinite(camH) || camH > VALLEY_INVERSION_MAX_ALTITUDE_M) return 'high-altitude';
  return 'ok';
}

/** Smooth dawn/dusk radiation-fog prominence peaking near `sunElev = +4..+10 deg`. */
export function valleyInversionTwilightStrength(sunElevRad: number): number {
  if (!Number.isFinite(sunElevRad)) return 0;
  const rise = smoothstep(VALLEY_INVERSION_MIN_SUN_ELEV_RAD, 0.05, sunElevRad);
  const burnOff = 1 - smoothstep(0.18, VALLEY_INVERSION_MAX_SUN_ELEV_RAD, sunElevRad);
  return clamp(rise * burnOff, 0, 1);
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

function prepBasinCellsTs(
  views: ValleyInversionWasmViews,
  overrideTotalCellsS?: number,
  overrideCenterCellS?: number,
  overrideCenterCellU?: number,
): number {
  const {
    cfgI32,
    cfgF64,
    candIsWrap,
    candIu,
    anchorAbsS,
    anchorAbsU,
    anchorHalfSpanS,
    anchorHalfSpanU,
    anchorCosYaw,
    anchorSinYaw,
  } = views;
  const totalCellsS = overrideTotalCellsS ?? cfgI32[VI_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = overrideCenterCellS ?? cfgI32[VI_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = overrideCenterCellU ?? cfgI32[VI_I32_CENTER_CELL_U] ?? 0;
  const seedLo = cfgI32[VI_I32_SEED_LO] ?? 0;
  const bands = cfgI32[VI_I32_BANDS] ?? 0;
  const gridRadius = cfgI32[VI_I32_GRID_RADIUS] ?? 0;
  const cellSizeM = cfgF64[VI_F64_CELL_SIZE_M] ?? 0;
  const circ = cfgF64[VI_F64_CIRC] ?? 0;
  const halfWidth = cfgF64[VI_F64_HALF_WIDTH] ?? 0;
  const probeStepM = cfgF64[VI_F64_PROBE_STEP_M] ?? 0;
  const spawnChance = cfgF64[VI_F64_SPAWN_CHANCE] ?? 0;

  if (
    totalCellsS <= 0 ||
    gridRadius < 0 ||
    gridRadius > VALLEY_INVERSION_WASM_MAX_GRID_RADIUS ||
    !Number.isFinite(cellSizeM) ||
    !(cellSizeM > 0) ||
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(halfWidth) ||
    !Number.isFinite(probeStepM) ||
    !Number.isFinite(spawnChance)
  ) {
    return 0;
  }

  let candCount = 0;
  for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
    const iu = (centerCellU + duCell) | 0;
    const cellCenterU = (iu + 0.5) * cellSizeM;
    if (Math.abs(cellCenterU) > halfWidth) continue;

    for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
      if (candCount >= VALLEY_INVERSION_WASM_MAX_CELLS) continue;
      const isWrap = Math.trunc(floorMod(centerCellS + dsCell, totalCellsS));
      const cellCenterS = (isWrap + 0.5) * cellSizeM;

      if (bands > 0 && isInOneillWindowRaw(circ, bands, cellCenterS, 0)) continue;
      if (hashCell(seedLo, isWrap, iu, 0x1e4a9b23) > spawnChance) continue;

      const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c6d1f87);
      const rSpanU = hashCell(seedLo, isWrap, iu, 0x3b8e4a19);
      const halfSpanS = 72 + rSpanS * 34;
      const halfSpanU = 72 + rSpanU * 34;

      const jitS = (hashCell(seedLo, isWrap, iu, 0x4d92b731) - 0.5) * cellSizeM * 0.55;
      const jitU = (hashCell(seedLo, isWrap, iu, 0x5f18c645) - 0.5) * cellSizeM * 0.55;
      const absS = floorMod(cellCenterS + jitS, circ);
      const absU = cellCenterU + jitU;
      if (Math.abs(absU) > halfWidth) continue;

      if (bands > 0 && isInOneillWindowRaw(circ, bands, absS, halfSpanS)) continue;

      candIsWrap[candCount] = isWrap;
      candIu[candCount] = iu;
      anchorAbsS[candCount] = absS;
      anchorAbsU[candCount] = absU;
      anchorHalfSpanS[candCount] = halfSpanS;
      anchorHalfSpanU[candCount] = halfSpanU;
      anchorCosYaw[candCount] = floorMod(absS + probeStepM, circ);
      anchorSinYaw[candCount] = floorMod(absS - probeStepM, circ);
      candCount++;
    }
  }

  return candCount;
}

function evalBasinCellTs(
  views: ValleyInversionWasmViews,
  candIdx: number,
  h: number,
  hSp: number,
  hSm: number,
  hUp: number,
  hUm: number,
  anchorCount: number,
): number {
  let aIdx = Math.max(anchorCount, 0);
  if (aIdx >= VALLEY_INVERSION_WASM_MAX_CELLS) return VALLEY_INVERSION_WASM_MAX_CELLS;
  if (candIdx < 0 || candIdx >= VALLEY_INVERSION_WASM_MAX_CELLS || aIdx > candIdx) return aIdx;
  if (!Number.isFinite(h) || h < VALLEY_INVERSION_MIN_FLOOR_M || h > VALLEY_INVERSION_MAX_FLOOR_M) {
    return aIdx;
  }
  if (
    !Number.isFinite(hSp) ||
    !Number.isFinite(hSm) ||
    !Number.isFinite(hUp) ||
    !Number.isFinite(hUm)
  ) {
    return aIdx;
  }

  const maxNeighborH = Math.max(hSp, hSm, hUp, hUm);
  const relief = maxNeighborH - h;
  if (relief < VALLEY_INVERSION_MIN_RELIEF_M) return aIdx;
  const raisedSides =
    (hSp - h >= 18 ? 1 : 0) +
    (hSm - h >= 18 ? 1 : 0) +
    (hUp - h >= 18 ? 1 : 0) +
    (hUm - h >= 18 ? 1 : 0);
  if (raisedSides < 2) return aIdx;

  const {
    cfgI32,
    candIsWrap,
    candIu,
    anchorAbsS,
    anchorAbsU,
    anchorHalfSpanS,
    anchorHalfSpanU,
    anchorCosYaw,
    anchorSinYaw,
    anchorFogZ,
    anchorIntensity,
    anchorPhase01,
    anchorYawRad,
  } = views;

  const seedLo = cfgI32[VI_I32_SEED_LO] ?? 0;
  const isWrap = candIsWrap[candIdx] ?? 0;
  const iu = candIu[candIdx] ?? 0;
  const absS = anchorAbsS[candIdx] ?? 0;
  const absU = anchorAbsU[candIdx] ?? 0;
  const halfSpanS = anchorHalfSpanS[candIdx] ?? 0;
  const halfSpanU = anchorHalfSpanU[candIdx] ?? 0;

  const yawRad = hashCell(seedLo, isWrap, iu, 0x6a3c8e51) * Math.PI * 2;
  const phase01 = hashCell(seedLo, isWrap, iu, 0x7c5e2d93);
  const reliefGain = clamp((relief - VALLEY_INVERSION_MIN_RELIEF_M) / 90, 0.35, 1.0);
  const [cosYaw, sinYaw] = sinCosPoly(yawRad);

  anchorAbsS[aIdx] = absS;
  anchorAbsU[aIdx] = absU;
  anchorHalfSpanS[aIdx] = halfSpanS;
  anchorHalfSpanU[aIdx] = halfSpanU;
  anchorCosYaw[aIdx] = cosYaw;
  anchorSinYaw[aIdx] = sinYaw;
  anchorFogZ[aIdx] = h + clamp(relief * 0.38, 14, 56);
  anchorIntensity[aIdx] = 0.58 + 0.42 * reliefGain;
  anchorPhase01[aIdx] = phase01;
  anchorYawRad[aIdx] = yawRad;

  aIdx += 1;
  return aIdx;
}

function packBasinInstancesTs(
  views: ValleyInversionWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  maxDistSq: number,
  maxDistM: number,
  twilightStrength: number,
  outTarget: Float32Array,
): number {
  if (anchorCount <= 0 || maxInstances <= 0) return 0;
  const clampedAnchors = Math.min(anchorCount, VALLEY_INVERSION_WASM_MAX_CELLS);
  const clampedMax = Math.min(
    maxInstances,
    Math.floor(outTarget.length / VALLEY_INVERSION_INSTANCE_FLOATS),
    VALLEY_INVERSION_WASM_MAX_INSTANCES,
  );
  if (
    !Number.isFinite(circ) ||
    !(circ > 0) ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(maxDistSq) ||
    !Number.isFinite(maxDistM) ||
    !Number.isFinite(twilightStrength)
  ) {
    return 0;
  }

  const {
    anchorAbsS,
    anchorAbsU,
    anchorFogZ,
    anchorIntensity,
    anchorHalfSpanS,
    anchorHalfSpanU,
    anchorCosYaw,
    anchorSinYaw,
    anchorPhase01,
  } = views;

  let visible = 0;
  for (let i = 0; i < clampedAnchors && visible < clampedMax; i++) {
    const ds = wrapDeltaS(anchorAbsS[i] ?? 0, camS, circ);
    const du = (anchorAbsU[i] ?? 0) - camU;
    if (ds * ds + du * du > maxDistSq) continue;

    const base = visible * VALLEY_INVERSION_INSTANCE_FLOATS;
    outTarget[base] = ds;
    outTarget[base + 1] = du;
    outTarget[base + 2] = anchorFogZ[i] ?? 0;
    outTarget[base + 3] = (anchorIntensity[i] ?? 0) * twilightStrength;
    outTarget[base + 4] = anchorHalfSpanS[i] ?? 0;
    outTarget[base + 5] = anchorHalfSpanU[i] ?? 0;
    outTarget[base + 6] = anchorCosYaw[i] ?? 1;
    outTarget[base + 7] = anchorSinYaw[i] ?? 0;
    outTarget[base + 8] = anchorPhase01[i] ?? 0;
    outTarget[base + 9] = maxDistM;
    outTarget[base + 10] = 0;
    outTarget[base + 11] = 0;
    visible++;
  }
  return visible;
}

function syncBasinsPool(
  pool: CachedBasinAnchor[],
  anchors: CachedBasinAnchor[],
  views: ValleyInversionWasmViews,
  count: number,
): void {
  const {
    anchorAbsS,
    anchorAbsU,
    anchorFogZ,
    anchorHalfSpanS,
    anchorHalfSpanU,
    anchorYawRad,
    anchorIntensity,
    anchorPhase01,
  } = views;
  anchors.length = 0;
  for (let i = 0; i < count; i++) {
    let slot = pool[i];
    if (!slot) {
      slot = {
        absS: 0,
        absU: 0,
        fogZ: 0,
        halfSpanS: 0,
        halfSpanU: 0,
        yawRad: 0,
        intensity: 0,
        phase01: 0,
      };
      pool.push(slot);
    }
    slot.absS = anchorAbsS[i] ?? 0;
    slot.absU = anchorAbsU[i] ?? 0;
    slot.fogZ = anchorFogZ[i] ?? 0;
    slot.halfSpanS = anchorHalfSpanS[i] ?? 0;
    slot.halfSpanU = anchorHalfSpanU[i] ?? 0;
    slot.yawRad = anchorYawRad[i] ?? 0;
    slot.intensity = anchorIntensity[i] ?? 0;
    slot.phase01 = anchorPhase01[i] ?? 0;
    anchors.push(slot);
  }
}

/** Warm-frame 0-probe cache storing discovered inland valley-inversion basins. */
export class ValleyInversionCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: ValleyInversionHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  #anchorCount = 0;
  #usingLinearAnchors = true;
  readonly #anchorPool: CachedBasinAnchor[] = [];
  readonly wasmViews: ValleyInversionWasmViews = createValleyInversionWasmViews();
  readonly anchors: CachedBasinAnchor[] = [];
  readonly #syncResult = { cacheHit: false, probes: 0 };
  readonly #packResult: {
    skipReason: ValleyInversionSkipReason;
    visibleCount: number;
    cacheHit: boolean;
    probesThisFrame: number;
    twilightStrength: number;
  } = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    twilightStrength: 0,
  };

  get anchorCount(): number {
    return this.#anchorCount;
  }

  get usingLinearAnchors(): boolean {
    return this.#usingLinearAnchors;
  }

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.#anchorCount = 0;
    this.#usingLinearAnchors = true;
    this.wasmViews.cfgI32[VI_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;
  }

  writePackResult(
    skipReason: ValleyInversionSkipReason,
    visibleCount: number,
    cacheHit: boolean,
    probesThisFrame: number,
    twilightStrength: number,
  ): PackValleyInversionResult {
    this.#packResult.skipReason = skipReason;
    this.#packResult.visibleCount = visibleCount;
    this.#packResult.cacheHit = cacheHit;
    this.#packResult.probesThisFrame = probesThisFrame;
    this.#packResult.twilightStrength = twilightStrength;
    return this.#packResult;
  }

  sync(
    ring: RingSpec,
    sampler: ValleyInversionHeightSampler,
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
      this.#syncResult.cacheHit = true;
      this.#syncResult.probes = 0;
      return this.#syncResult;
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
    this.wasmViews.cfgI32[VI_I32_ANCHOR_COUNT] = 0;
    this.anchors.length = 0;

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    const bands = windowBandPairCount(ring);
    const canUseInt32Grid =
      totalCellsS <= 0x70000000 &&
      Math.abs(centerCellS) <= 0x70000000 &&
      Math.abs(centerCellU) <= 0x70000000;
    const fitsLinear =
      canUseInt32Grid && gridRadius >= 0 && gridRadius <= VALLEY_INVERSION_WASM_MAX_GRID_RADIUS;

    if (fitsLinear) {
      this.#usingLinearAnchors = true;
      const useWasm =
        !isValleyInversionTsFallbackForced() &&
        this.wasmViews.hasWasm &&
        this.wasmViews.prepBasinCells !== null &&
        this.wasmViews.evalBasinCell !== null;

      const { cfgI32, cfgF64, anchorAbsS, anchorAbsU, anchorCosYaw, anchorSinYaw } = this.wasmViews;
      cfgI32[VI_I32_TOTAL_CELLS_S] = totalCellsS;
      cfgI32[VI_I32_CENTER_CELL_S] = centerCellS;
      cfgI32[VI_I32_CENTER_CELL_U] = centerCellU;
      cfgI32[VI_I32_SEED_LO] = seedLo | 0;
      cfgI32[VI_I32_BANDS] = bands;
      cfgI32[VI_I32_GRID_RADIUS] = gridRadius;
      cfgF64[VI_F64_CELL_SIZE_M] = cellSizeM;
      cfgF64[VI_F64_CIRC] = circ;
      cfgF64[VI_F64_HALF_WIDTH] = halfWidth;
      cfgF64[VI_F64_PROBE_STEP_M] = probeStepM;
      cfgF64[VI_F64_SPAWN_CHANCE] = spawnChance;

      const candCount =
        useWasm && this.wasmViews.prepBasinCells
          ? this.wasmViews.prepBasinCells()
          : prepBasinCellsTs(this.wasmViews, totalCellsS, centerCellS, centerCellU);

      let probes = 0;
      let count = 0;
      for (let c = 0; c < candCount; c++) {
        const s = anchorAbsS[c] ?? 0;
        const u = anchorAbsU[c] ?? 0;
        const h = sampler(ring, s, u);
        probes++;
        if (
          !Number.isFinite(h) ||
          h < VALLEY_INVERSION_MIN_FLOOR_M ||
          h > VALLEY_INVERSION_MAX_FLOOR_M
        ) {
          continue;
        }
        const hSp = sampler(ring, anchorCosYaw[c] ?? 0, u);
        const hSm = sampler(ring, anchorSinYaw[c] ?? 0, u);
        const hUp = sampler(ring, s, u + probeStepM);
        const hUm = sampler(ring, s, u - probeStepM);
        probes += 4;
        count =
          useWasm && this.wasmViews.evalBasinCell
            ? this.wasmViews.evalBasinCell(c, h, hSp, hSm, hUp, hUm, count)
            : evalBasinCellTs(this.wasmViews, c, h, hSp, hSm, hUp, hUm, count);
      }

      this.#anchorCount = count;
      cfgI32[VI_I32_ANCHOR_COUNT] = count;
      syncBasinsPool(this.#anchorPool, this.anchors, this.wasmViews, count);
      this.#syncResult.cacheHit = false;
      this.#syncResult.probes = probes;
      return this.#syncResult;
    }

    // Large grid fallback (> 12 radius or astronomical ring circumference): stays cleanly in JS.
    this.#usingLinearAnchors = false;
    let probes = 0;
    for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
      const iu = centerCellU + duCell;
      const cellCenterU = (iu + 0.5) * cellSizeM;
      if (Math.abs(cellCenterU) > halfWidth) continue;

      for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
        const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
        const cellCenterS = (isWrap + 0.5) * cellSizeM;
        if (isValleyInversionInOneillWindow(ring, cellCenterS, 0)) continue;
        if (hashCell(seedLo, isWrap, iu, 0x1e4a9b23) > spawnChance) continue;

        const rSpanS = hashCell(seedLo, isWrap, iu, 0x2c6d1f87);
        const rSpanU = hashCell(seedLo, isWrap, iu, 0x3b8e4a19);
        const halfSpanS = 72 + rSpanS * 34;
        const halfSpanU = 72 + rSpanU * 34;
        const jitS = (hashCell(seedLo, isWrap, iu, 0x4d92b731) - 0.5) * cellSizeM * 0.55;
        const jitU = (hashCell(seedLo, isWrap, iu, 0x5f18c645) - 0.5) * cellSizeM * 0.55;
        const absS = floorMod(cellCenterS + jitS, circ);
        const absU = cellCenterU + jitU;
        if (Math.abs(absU) > halfWidth) continue;
        if (isValleyInversionInOneillWindow(ring, absS, halfSpanS)) continue;

        const h = sampler(ring, absS, absU);
        probes++;
        if (
          !Number.isFinite(h) ||
          h < VALLEY_INVERSION_MIN_FLOOR_M ||
          h > VALLEY_INVERSION_MAX_FLOOR_M
        ) {
          continue;
        }
        const hSp = sampler(ring, floorMod(absS + probeStepM, circ), absU);
        const hSm = sampler(ring, floorMod(absS - probeStepM, circ), absU);
        const hUp = sampler(ring, absS, absU + probeStepM);
        const hUm = sampler(ring, absS, absU - probeStepM);
        probes += 4;
        if (
          !Number.isFinite(hSp) ||
          !Number.isFinite(hSm) ||
          !Number.isFinite(hUp) ||
          !Number.isFinite(hUm)
        ) {
          continue;
        }
        const maxNeighborH = Math.max(hSp, hSm, hUp, hUm);
        const relief = maxNeighborH - h;
        if (relief < VALLEY_INVERSION_MIN_RELIEF_M) continue;
        const raisedSides =
          (hSp - h >= 18 ? 1 : 0) +
          (hSm - h >= 18 ? 1 : 0) +
          (hUp - h >= 18 ? 1 : 0) +
          (hUm - h >= 18 ? 1 : 0);
        if (raisedSides < 2) continue;

        const yawRad = hashCell(seedLo, isWrap, iu, 0x6a3c8e51) * Math.PI * 2;
        const phase01 = hashCell(seedLo, isWrap, iu, 0x7c5e2d93);
        const reliefGain = clamp((relief - VALLEY_INVERSION_MIN_RELIEF_M) / 90, 0.35, 1.0);
        this.anchors.push({
          absS,
          absU,
          fogZ: h + clamp(relief * 0.38, 14, 56),
          halfSpanS,
          halfSpanU,
          yawRad,
          intensity: 0.58 + 0.42 * reliefGain,
          phase01,
        });
      }
    }

    this.#anchorCount = this.anchors.length;
    this.#syncResult.cacheHit = false;
    this.#syncResult.probes = probes;
    return this.#syncResult;
  }
}

/**
 * Packs visible valley-inversion fog-sea deck instances into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames.
 */
export function packValleyInversionInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  sunElevRad: number,
  active: boolean,
  sampler: ValleyInversionHeightSampler,
  cache: ValleyInversionCellCache,
  out: Float32Array,
  opts?: PackValleyInversionOptions,
): PackValleyInversionResult {
  const skip = valleyInversionSkipReason(ring, sunElevRad, camH, active);
  if (skip !== 'ok' || !ring) {
    return cache.writePackResult(skip, 0, false, 0, 0);
  }

  const twilightStrength = valleyInversionTwilightStrength(sunElevRad);
  if (twilightStrength <= 0.005) {
    return cache.writePackResult(sunElevRad > 0.14 ? 'high-sun' : 'deep-night', 0, false, 0, 0);
  }

  const cellSizeM = opts?.cellSizeM ?? VALLEY_INVERSION_CELL_SIZE_M;
  const gridRadius = opts?.gridRadius ?? VALLEY_INVERSION_GRID_RADIUS;
  const probeStepM = opts?.probeStepM ?? 140;
  const spawnChance = opts?.spawnChance ?? 0.9;
  const maxByBuf = Math.floor(out.length / VALLEY_INVERSION_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts?.maxInstances ?? VALLEY_INVERSION_MAX_INSTANCES,
    VALLEY_INVERSION_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    return cache.writePackResult('uninitialized', 0, false, 0, 0);
  }

  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(camS / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const synced = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    probeStepM,
    spawnChance,
  );

  const maxDistM = (gridRadius + 0.5) * cellSizeM;
  const maxDistSq = maxDistM * maxDistM;
  let visible = 0;

  if (cache.usingLinearAnchors) {
    const wasmViews = cache.wasmViews;
    const anchorCount = cache.anchorCount;
    const useWasm =
      !isValleyInversionTsFallbackForced() &&
      wasmViews.hasWasm &&
      wasmViews.packBasinInstances !== null &&
      maxInstances <= VALLEY_INVERSION_WASM_MAX_INSTANCES;
    if (useWasm && wasmViews.packBasinInstances) {
      visible = wasmViews.packBasinInstances(
        anchorCount,
        maxInstances,
        camS,
        camU,
        circ,
        maxDistSq,
        maxDistM,
        twilightStrength,
      );
      const copyCount = visible * VALLEY_INVERSION_INSTANCE_FLOATS;
      const src = wasmViews.instances;
      for (let k = 0; k < copyCount; k++) {
        out[k] = src[k] ?? 0;
      }
    } else {
      visible = packBasinInstancesTs(
        wasmViews,
        anchorCount,
        maxInstances,
        camS,
        camU,
        circ,
        maxDistSq,
        maxDistM,
        twilightStrength,
        out,
      );
    }
  } else {
    const anchors = cache.anchors;
    for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
      const a = anchors[i];
      if (!a) continue;
      const ds = wrapDeltaS(a.absS, camS, circ);
      const du = a.absU - camU;
      const d2 = ds * ds + du * du;
      if (d2 > maxDistSq) continue;

      const [cosYaw, sinYaw] = sinCosPoly(a.yawRad);
      const base = visible * VALLEY_INVERSION_INSTANCE_FLOATS;
      out[base] = ds;
      out[base + 1] = du;
      out[base + 2] = a.fogZ;
      out[base + 3] = a.intensity * twilightStrength;
      out[base + 4] = a.halfSpanS;
      out[base + 5] = a.halfSpanU;
      out[base + 6] = cosYaw;
      out[base + 7] = sinYaw;
      out[base + 8] = a.phase01;
      out[base + 9] = maxDistM;
      out[base + 10] = 0;
      out[base + 11] = 0;
      visible++;
    }
  }

  if (visible === 0) {
    return cache.writePackResult('no-basins', 0, synced.cacheHit, synced.probes, twilightStrength);
  }

  return cache.writePackResult('ok', visible, synced.cacheHit, synced.probes, twilightStrength);
}
