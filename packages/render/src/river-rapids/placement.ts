// Deterministic shallow river-rapids & braided-delta whitewater foam placement
// (`?flags=river-rapids`, unused order 369 = PASS_ORDER.clouds + 59).
// Wrap-safe 56 m channel grid with warm-frame 0-probe per-cell cache, zero per-frame allocations,
// flanking land-bank channel detection (-4.5 m <= h <= +1.2 m, rejecting wide open oceans and
// dry uplands), O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands checked at
// both cell center and jittered anchor), and strict 0-draw fast-skips.
import { floorMod, PASS_ORDER, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  createRiverRapidsWasmViews,
  isRiverRapidsTsFallbackForced,
  RIVER_RAPIDS_WASM_MAX_CELLS,
  RIVER_RAPIDS_WASM_MAX_INSTANCES,
  RIVER_RAPIDS_WASM_STATIC_F32S,
  type RiverRapidsWasmViews,
  RR_F64_CELL_SIZE_M,
  RR_F64_CIRC,
  RR_F64_HALF_WIDTH,
  RR_F64_SPAWN_CHANCE,
  RR_I32_BAND_PAIRS,
  RR_I32_CENTER_CELL_S,
  RR_I32_CENTER_CELL_U,
  RR_I32_GRID_RADIUS,
  RR_I32_SEED_LO,
  RR_I32_TOTAL_CELLS_S,
} from './wasm/runtime.ts';

/** Feature flag gating sunlit whitewater river-rapids foam & braided-delta streaks (`?flags=river-rapids`). */
export const RIVER_RAPIDS_FLAG = 'river-rapids';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 59 = 369` (strictly after `lagoon-manta` `368`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const RIVER_RAPIDS_PASS_ORDER = PASS_ORDER.clouds + 59; // 369

/** Single instanced quad per rapid streak (`draw(6, visible)`). */
export const RIVER_RAPIDS_VERTS_PER_INSTANCE = 6;
/** Maximum visible river-rapid foam streaks per frame (`low: 56`, `high: 128`). */
export const RIVER_RAPIDS_MAX_INSTANCES = 128;
export const RIVER_RAPIDS_LOW_INSTANCES = 56;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const RIVER_RAPIDS_INSTANCE_FLOATS = 12;
export const RIVER_RAPIDS_INSTANCE_BYTES = RIVER_RAPIDS_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const RIVER_RAPIDS_UNIFORM_FLOATS = 16;
export const RIVER_RAPIDS_UNIFORM_BYTES = RIVER_RAPIDS_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which liquid surface rivers do not exist. */
export const RIVER_RAPIDS_MIN_DENSITY = 0.02;
/** Camera altitude ceiling above which river foam streaks fast-skip with 0 draws. */
export const RIVER_RAPIDS_MAX_ALTITUDE_M = 1400;
/** Channel height band (metres relative to sea level). */
export const RIVER_RAPIDS_MIN_HEIGHT_M = -4.5;
export const RIVER_RAPIDS_MAX_HEIGHT_M = 1.2;
/** Minimum flanking bank height (m) required to distinguish channels from wide open ocean. */
export const RIVER_RAPIDS_MIN_BANK_HEIGHT_M = 1.4;
/** WCAG-calm premultiplied HDR cap. */
export const RIVER_RAPIDS_HDR_CAP = 0.34;
/** Default channel-grid cell size (m) and search radius in cells (`+-12` -> 432 m). */
export const RIVER_RAPIDS_CELL_SIZE_M = 36;
export const RIVER_RAPIDS_GRID_RADIUS = 12;

const WINDOW_STRIP_MARGIN = 0.015;

export type RiverRapidsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-channels'
  | 'zero-viewport';

export interface RiverRapidsPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: RiverRapidsSkipReason;
  usedF16: boolean;
}

export type RiverRapidsHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultRiverRapidsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackRiverRapidsOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly probeStepM?: number;
  readonly spawnChance?: number;
}

export interface PackRiverRapidsResult {
  skipReason: RiverRapidsSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

export interface RiverRapidsSyncStats {
  cacheHit: boolean;
  probes: number;
}

interface CachedRapidAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly waterZ: number;
  readonly dirS: number;
  readonly dirU: number;
  readonly lengthM: number;
  readonly widthM: number;
  readonly speedMps: number;
  readonly intensity: number;
  readonly phase01: number;
}

interface MutableRapidAnchor {
  absS: number;
  absU: number;
  waterZ: number;
  dirS: number;
  dirU: number;
  lengthM: number;
  widthM: number;
  speedMps: number;
  intensity: number;
  phase01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (v < lo) return lo;
  if (v > hi) return hi;
  return v === 0 ? 0 : v;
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
  return 0x51a7c3d1;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[ -C/2, +C/2 )`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorModWasm(absS - camS + half, circumferenceM) - half;
}

function isWindowStripByPairs(pairsF: number, sNorm: number): boolean {
  const f = floorModWasm(sNorm, 1.0);
  const p = floorModWasm(f * pairsF, 1.0);
  return p >= 0.5;
}

function isInOneillWindowRaw(circ: number, pairs: number, absSM: number): boolean {
  if (pairs <= 0 || !Number.isFinite(circ) || circ <= 0) return false;
  const sNorm = floorModWasm(absSM, circ) / circ;
  return (
    isWindowStripByPairs(pairs, sNorm) ||
    isWindowStripByPairs(pairs, floorModWasm(sNorm + WINDOW_STRIP_MARGIN, 1.0)) ||
    isWindowStripByPairs(pairs, floorModWasm(sNorm - WINDOW_STRIP_MARGIN, 1.0))
  );
}

/**
 * True when circumferential coordinate `absSM` falls inside (or within `1.5%` margin of) an
 * O'Neill Option B glass window strip. Handles both even (`6`) and odd (`3`) band counts cleanly.
 */
export function isRiverRapidsInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (!ring || pairs <= 0) return false;
  return isInOneillWindowRaw(ring.circumferenceM, pairs, absSM);
}

function prepRiverRapidsCellsTs(views: RiverRapidsWasmViews): number {
  const totalCellsS = views.cfgI32[RR_I32_TOTAL_CELLS_S] ?? 0;
  const centerCellS = views.cfgI32[RR_I32_CENTER_CELL_S] ?? 0;
  const centerCellU = views.cfgI32[RR_I32_CENTER_CELL_U] ?? 0;
  const seedLo = views.cfgI32[RR_I32_SEED_LO] ?? 0;
  const bandPairs = views.cfgI32[RR_I32_BAND_PAIRS] ?? 0;
  const gridRadius = views.cfgI32[RR_I32_GRID_RADIUS] ?? 0;
  if (totalCellsS <= 0 || gridRadius < 0 || gridRadius > 16) return 0;

  const cellSizeM = views.cfgF64[RR_F64_CELL_SIZE_M] ?? 0;
  const circ = views.cfgF64[RR_F64_CIRC] ?? 0;
  const halfWidth = views.cfgF64[RR_F64_HALF_WIDTH] ?? 0;
  const spawnChance = views.cfgF64[RR_F64_SPAWN_CHANCE] ?? 0;
  if (
    !Number.isFinite(cellSizeM) ||
    cellSizeM <= 0 ||
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(halfWidth) ||
    halfWidth < 0 ||
    !Number.isFinite(spawnChance)
  ) {
    return 0;
  }

  let candCount = 0;
  for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
    const iu = centerCellU + duCell;
    const cellCenterU = (iu + 0.5) * cellSizeM;
    if (Math.abs(cellCenterU) > halfWidth) continue;

    for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
      let isWrap = (centerCellS + dsCell) % totalCellsS;
      if (isWrap < 0) isWrap += totalCellsS;
      const cellCenterS = (isWrap + 0.5) * cellSizeM;
      if (bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, cellCenterS)) continue;

      const rSpawn = hashCell(seedLo, isWrap, iu, 0x13579bdf);
      if (rSpawn > spawnChance) continue;

      const jitS = (hashCell(seedLo, isWrap, iu, 0x2468ace0) - 0.5) * cellSizeM * 0.65;
      const jitU = (hashCell(seedLo, isWrap, iu, 0x369cf258) - 0.5) * cellSizeM * 0.65;
      const absS = floorModWasm(cellCenterS + jitS, circ);
      const absU = cellCenterU + jitU;
      if (Math.abs(absU) > halfWidth) continue;
      if (bandPairs > 0 && isInOneillWindowRaw(circ, bandPairs, absS)) continue;
      if (candCount >= RIVER_RAPIDS_WASM_MAX_CELLS) continue;

      views.candIsWrap[candCount] = isWrap;
      views.candIU[candCount] = iu;
      views.candAbsS[candCount] = absS;
      views.candAbsU[candCount] = absU;
      candCount++;
    }
  }
  return candCount;
}

function evalRiverRapidsCellsTs(views: RiverRapidsWasmViews, candCount: number): number {
  if (candCount <= 0 || candCount > RIVER_RAPIDS_WASM_MAX_CELLS) return 0;
  const seedLo = views.cfgI32[RR_I32_SEED_LO] ?? 0;
  let aCount = 0;

  for (let c = 0; c < candCount; c++) {
    const h = views.probeH[c] ?? Number.NaN;
    if (!Number.isFinite(h) || h < RIVER_RAPIDS_MIN_HEIGHT_M || h > RIVER_RAPIDS_MAX_HEIGHT_M) {
      continue;
    }
    const hSp = views.probeSp[c] ?? Number.NaN;
    const hSm = views.probeSm[c] ?? Number.NaN;
    const hUp = views.probeUp[c] ?? Number.NaN;
    const hUm = views.probeUm[c] ?? Number.NaN;
    if (
      !Number.isFinite(hSp) ||
      !Number.isFinite(hSm) ||
      !Number.isFinite(hUp) ||
      !Number.isFinite(hUm)
    ) {
      continue;
    }

    const maxBankH = Math.max(hSp, hSm, hUp, hUm);
    if (maxBankH < RIVER_RAPIDS_MIN_BANK_HEIGHT_M) continue;

    const banksS = (hSp >= 0.8 ? 1 : 0) + (hSm >= 0.8 ? 1 : 0);
    const banksU = (hUp >= 0.8 ? 1 : 0) + (hUm >= 0.8 ? 1 : 0);
    if (banksS + banksU < 2) continue;

    const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
    if (minNeighborH > 2.5) continue;

    const confineU = hUp + hUm - 2.0 * h;
    const confineS = hSp + hSm - 2.0 * h;
    let flowS: number;
    let flowU: number;
    if (confineU >= confineS) {
      flowS = hSp <= hSm ? 1.0 : -1.0;
      flowU = clamp((hUm - hUp) * 0.08, -0.35, 0.35);
    } else {
      flowS = clamp((hSm - hSp) * 0.08, -0.35, 0.35);
      flowU = hUp <= hUm ? 1.0 : -1.0;
    }
    const fLen = Math.sqrt(flowS * flowS + flowU * flowU);
    const dirS = fLen > 1e-4 ? flowS / fLen : 1.0;
    const dirU = fLen > 1e-4 ? flowU / fLen : 0.0;

    const isWrap = views.candIsWrap[c] ?? 0;
    const iu = views.candIU[c] ?? 0;
    const bankContrast = clamp((maxBankH - h) / 6.0, 0.35, 1.0);

    views.anchorAbsS[aCount] = views.candAbsS[c] ?? 0;
    views.anchorAbsU[aCount] = views.candAbsU[c] ?? 0;
    const sOff = aCount * RIVER_RAPIDS_WASM_STATIC_F32S;
    views.anchorStaticF32[sOff] = Math.max(0.08, h + 0.14);
    views.anchorStaticF32[sOff + 1] = 0.58 + 0.42 * bankContrast;
    views.anchorStaticF32[sOff + 2] = dirS;
    views.anchorStaticF32[sOff + 3] = dirU;
    views.anchorStaticF32[sOff + 4] = 26.0 + hashCell(seedLo, isWrap, iu, 0x48c1e7a3) * 24.0;
    views.anchorStaticF32[sOff + 5] = 9.0 + hashCell(seedLo, isWrap, iu, 0x5a7e9b2d) * 11.0;
    views.anchorStaticF32[sOff + 6] = 2.2 + hashCell(seedLo, isWrap, iu, 0x6f2d8c41) * 2.6;
    views.anchorStaticF32[sOff + 7] = hashCell(seedLo, isWrap, iu, 0x7b3a19e5);
    aCount++;
  }
  return aCount;
}

function packRiverRapidsInstancesTs(
  views: RiverRapidsWasmViews,
  anchorCount: number,
  maxInstances: number,
  camS: number,
  camU: number,
  circ: number,
  maxDistM: number,
  out: Float32Array,
): number {
  if (anchorCount <= 0 || anchorCount > RIVER_RAPIDS_WASM_MAX_CELLS) return 0;
  if (maxInstances <= 0 || maxInstances > RIVER_RAPIDS_WASM_MAX_INSTANCES) return 0;
  if (
    !Number.isFinite(camS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(circ) ||
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0
  ) {
    return 0;
  }

  const maxDistSq = maxDistM * maxDistM;
  const maxDistMF32 = Math.fround(maxDistM);
  const sf32 = views.anchorStaticF32;
  let visible = 0;

  for (let i = 0; i < anchorCount && visible < maxInstances; i++) {
    const absS = views.anchorAbsS[i] ?? 0;
    const absU = views.anchorAbsU[i] ?? 0;
    const ds = wrapDeltaS(absS, camS, circ);
    const du = absU - camU;
    if (ds * ds + du * du > maxDistSq) continue;

    const sOff = i * RIVER_RAPIDS_WASM_STATIC_F32S;
    const base = visible * RIVER_RAPIDS_INSTANCE_FLOATS;
    out[base] = ds;
    out[base + 1] = du;
    out[base + 2] = sf32[sOff] ?? 0;
    out[base + 3] = sf32[sOff + 1] ?? 0;
    out[base + 4] = sf32[sOff + 2] ?? 0;
    out[base + 5] = sf32[sOff + 3] ?? 0;
    out[base + 6] = sf32[sOff + 4] ?? 0;
    out[base + 7] = sf32[sOff + 5] ?? 0;
    out[base + 8] = sf32[sOff + 6] ?? 0;
    out[base + 9] = sf32[sOff + 7] ?? 0;
    out[base + 10] = maxDistMF32;
    out[base + 11] = 0;
    visible++;
  }
  return visible;
}

function syncAnchorPool(
  anchors: CachedRapidAnchor[],
  pool: MutableRapidAnchor[],
  views: RiverRapidsWasmViews,
  anchorCount: number,
): void {
  const sf32 = views.anchorStaticF32;
  for (let i = 0; i < anchorCount; i++) {
    const sOff = i * RIVER_RAPIDS_WASM_STATIC_F32S;
    let slot = pool[i];
    if (!slot) {
      slot = {
        absS: 0,
        absU: 0,
        waterZ: 0,
        dirS: 1,
        dirU: 0,
        lengthM: 26,
        widthM: 9,
        speedMps: 2.2,
        intensity: 0.58,
        phase01: 0,
      };
      pool.push(slot);
    }
    slot.absS = views.anchorAbsS[i] ?? 0;
    slot.absU = views.anchorAbsU[i] ?? 0;
    slot.waterZ = sf32[sOff] ?? 0;
    slot.intensity = sf32[sOff + 1] ?? 0;
    slot.dirS = sf32[sOff + 2] ?? 1;
    slot.dirU = sf32[sOff + 3] ?? 0;
    slot.lengthM = sf32[sOff + 4] ?? 26;
    slot.widthM = sf32[sOff + 5] ?? 9;
    slot.speedMps = sf32[sOff + 6] ?? 2.2;
    slot.phase01 = sf32[sOff + 7] ?? 0;
    anchors[i] = slot;
  }
  anchors.length = anchorCount;
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * airless, wrecked, above `1,400 m` altitude, or zero viewport.
 */
export function riverRapidsSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): RiverRapidsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= RIVER_RAPIDS_MIN_DENSITY) return 'vacuum';
  if (!Number.isFinite(camH) || camH > RIVER_RAPIDS_MAX_ALTITUDE_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered river-channel anchors for the active grid window. */
export class RiverRapidsCellCache {
  #ringRef: RingSpec | null = null;
  #samplerRef: RiverRapidsHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #probeStepM = 0;
  #spawnChance = 0;
  anchorCount = 0;
  linearMemReady = false;
  readonly wasmViews: RiverRapidsWasmViews = createRiverRapidsWasmViews();
  readonly #anchorPool: MutableRapidAnchor[] = [];
  readonly #anchors: CachedRapidAnchor[] = [];
  #anchorsSynced = true;
  readonly #syncStats: RiverRapidsSyncStats = { cacheHit: false, probes: 0 };
  readonly result: PackRiverRapidsResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };

  get anchors(): readonly CachedRapidAnchor[] {
    if (!this.#anchorsSynced && this.linearMemReady) {
      syncAnchorPool(this.#anchors, this.#anchorPool, this.wasmViews, this.anchorCount);
      this.#anchorsSynced = true;
    }
    return this.#anchors;
  }

  clear(): void {
    this.#ringRef = null;
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchorCount = 0;
    this.linearMemReady = false;
    this.#anchors.length = 0;
    this.#anchorsSynced = true;
  }

  /**
   * Mutates and returns pre-allocated sync stats (0 allocations on warm-frame cache hit);
   * otherwise populates `this.anchors` for the grid surrounding `(centerCellS, centerCellU)`.
   */
  sync(
    ring: RingSpec,
    sampler: RiverRapidsHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    probeStepM: number,
    spawnChance: number,
  ): RiverRapidsSyncStats {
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
      this.#syncStats.cacheHit = true;
      this.#syncStats.probes = 0;
      return this.#syncStats;
    }

    this.#ringRef = ring;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#probeStepM = probeStepM;
    this.#spawnChance = spawnChance;
    this.anchorCount = 0;
    this.#anchors.length = 0;
    this.#anchorsSynced = false;

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    let probes = 0;

    const maxCellsSide = gridRadius * 2 + 1;
    if (
      gridRadius >= 0 &&
      gridRadius <= 16 &&
      maxCellsSide * maxCellsSide <= RIVER_RAPIDS_WASM_MAX_CELLS
    ) {
      this.linearMemReady = true;
      const views = this.wasmViews;
      views.cfgI32[RR_I32_TOTAL_CELLS_S] = totalCellsS;
      views.cfgI32[RR_I32_CENTER_CELL_S] = centerCellS;
      views.cfgI32[RR_I32_CENTER_CELL_U] = centerCellU;
      views.cfgI32[RR_I32_SEED_LO] = seedLo;
      views.cfgI32[RR_I32_BAND_PAIRS] = windowBandPairCount(ring);
      views.cfgI32[RR_I32_GRID_RADIUS] = gridRadius;

      views.cfgF64[RR_F64_CELL_SIZE_M] = cellSizeM;
      views.cfgF64[RR_F64_CIRC] = circ;
      views.cfgF64[RR_F64_HALF_WIDTH] = halfWidth;
      views.cfgF64[RR_F64_SPAWN_CHANCE] = spawnChance;

      const useWasm =
        views.hasWasm &&
        !isRiverRapidsTsFallbackForced() &&
        views.prepRiverRapidsCells !== null &&
        views.evalRiverRapidsCells !== null;
      const candCount =
        useWasm && views.prepRiverRapidsCells
          ? views.prepRiverRapidsCells()
          : prepRiverRapidsCellsTs(views);

      for (let c = 0; c < candCount; c++) {
        const absS = views.candAbsS[c] ?? 0;
        const absU = views.candAbsU[c] ?? 0;
        const h = sampler(ring, absS, absU);
        probes++;
        views.probeH[c] = h;
        if (!Number.isFinite(h) || h < RIVER_RAPIDS_MIN_HEIGHT_M || h > RIVER_RAPIDS_MAX_HEIGHT_M) {
          continue;
        }
        const spS = absS + probeStepM;
        const smS = absS - probeStepM;
        views.probeSp[c] = sampler(ring, spS >= 0 && spS < circ ? spS : floorMod(spS, circ), absU);
        views.probeSm[c] = sampler(ring, smS >= 0 && smS < circ ? smS : floorMod(smS, circ), absU);
        views.probeUp[c] = sampler(ring, absS, absU + probeStepM);
        views.probeUm[c] = sampler(ring, absS, absU - probeStepM);
        probes += 4;
      }

      this.anchorCount =
        useWasm && views.evalRiverRapidsCells
          ? views.evalRiverRapidsCells(candCount)
          : evalRiverRapidsCellsTs(views, candCount);
    } else {
      this.linearMemReady = false;
      this.#anchorsSynced = true;
      for (let duCell = -gridRadius; duCell <= gridRadius; duCell++) {
        const iu = centerCellU + duCell;
        const cellCenterU = (iu + 0.5) * cellSizeM;
        if (Math.abs(cellCenterU) > halfWidth) continue;

        for (let dsCell = -gridRadius; dsCell <= gridRadius; dsCell++) {
          const isWrap = floorMod(centerCellS + dsCell, totalCellsS);
          const cellCenterS = (isWrap + 0.5) * cellSizeM;
          if (isRiverRapidsInOneillWindow(ring, cellCenterS)) continue;

          const rSpawn = hashCell(seedLo, isWrap, iu, 0x13579bdf);
          if (rSpawn > spawnChance) continue;

          const jitS = (hashCell(seedLo, isWrap, iu, 0x2468ace0) - 0.5) * cellSizeM * 0.65;
          const jitU = (hashCell(seedLo, isWrap, iu, 0x369cf258) - 0.5) * cellSizeM * 0.65;
          const absS = floorMod(cellCenterS + jitS, circ);
          const absU = cellCenterU + jitU;
          if (Math.abs(absU) > halfWidth) continue;
          if (isRiverRapidsInOneillWindow(ring, absS)) continue;

          const h = sampler(ring, absS, absU);
          probes++;
          if (
            !Number.isFinite(h) ||
            h < RIVER_RAPIDS_MIN_HEIGHT_M ||
            h > RIVER_RAPIDS_MAX_HEIGHT_M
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

          const maxBankH = Math.max(hSp, hSm, hUp, hUm);
          if (maxBankH < RIVER_RAPIDS_MIN_BANK_HEIGHT_M) continue;

          const banksS = (hSp >= 0.8 ? 1 : 0) + (hSm >= 0.8 ? 1 : 0);
          const banksU = (hUp >= 0.8 ? 1 : 0) + (hUm >= 0.8 ? 1 : 0);
          if (banksS + banksU < 2) continue;

          const minNeighborH = Math.min(hSp, hSm, hUp, hUm);
          if (minNeighborH > 2.5) continue;

          const confineU = hUp + hUm - 2 * h;
          const confineS = hSp + hSm - 2 * h;
          let flowS: number;
          let flowU: number;
          if (confineU >= confineS) {
            flowS = hSp <= hSm ? 1 : -1;
            flowU = clamp((hUm - hUp) * 0.08, -0.35, 0.35);
          } else {
            flowS = clamp((hSm - hSp) * 0.08, -0.35, 0.35);
            flowU = hUp <= hUm ? 1 : -1;
          }
          const fLen = Math.hypot(flowS, flowU);
          const dirS = fLen > 1e-4 ? flowS / fLen : 1;
          const dirU = fLen > 1e-4 ? flowU / fLen : 0;

          const waterZ = Math.max(0.08, h + 0.14);
          const rLen = hashCell(seedLo, isWrap, iu, 0x48c1e7a3);
          const rWid = hashCell(seedLo, isWrap, iu, 0x5a7e9b2d);
          const rSpd = hashCell(seedLo, isWrap, iu, 0x6f2d8c41);
          const phase01 = hashCell(seedLo, isWrap, iu, 0x7b3a19e5);
          const bankContrast = clamp((maxBankH - h) / 6.0, 0.35, 1.0);
          this.#anchors.push({
            absS,
            absU,
            waterZ,
            dirS,
            dirU,
            lengthM: 26 + rLen * 24,
            widthM: 9 + rWid * 11,
            speedMps: 2.2 + rSpd * 2.6,
            intensity: 0.58 + 0.42 * bankContrast,
            phase01,
          });
        }
      }
      this.anchorCount = this.#anchors.length;
    }

    this.#syncStats.cacheHit = false;
    this.#syncStats.probes = probes;
    return this.#syncStats;
  }
}

const DEFAULT_PACK_OPTS: PackRiverRapidsOptions = {};

/**
 * Packs visible river-rapid whitewater streak instances into `out` (12 floats / 48 bytes per
 * instance) with zero per-frame allocations on warm frames (mutating `outResult ?? cache.result`).
 */
export function packRiverRapidsInto(
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camH: number,
  active: boolean,
  sampler: RiverRapidsHeightSampler,
  cache: RiverRapidsCellCache,
  out: Float32Array,
  opts: PackRiverRapidsOptions = DEFAULT_PACK_OPTS,
  outResult: PackRiverRapidsResult = cache.result,
): PackRiverRapidsResult {
  const skip = riverRapidsSkipReason(ring, camH, active);
  if (skip !== 'ok' || !ring) {
    outResult.skipReason = skip;
    outResult.visibleCount = 0;
    outResult.cacheHit = false;
    outResult.probesThisFrame = 0;
    return outResult;
  }

  const cellSizeM = opts.cellSizeM ?? RIVER_RAPIDS_CELL_SIZE_M;
  const gridRadius = opts.gridRadius ?? RIVER_RAPIDS_GRID_RADIUS;
  const probeStepM = opts.probeStepM ?? 36;
  const spawnChance = opts.spawnChance ?? 0.92;
  const maxByBuf = Math.floor(out.length / RIVER_RAPIDS_INSTANCE_FLOATS);
  const maxInstances = Math.min(
    maxByBuf,
    opts.maxInstances ?? RIVER_RAPIDS_MAX_INSTANCES,
    RIVER_RAPIDS_MAX_INSTANCES,
  );
  if (maxInstances <= 0) {
    outResult.skipReason = 'uninitialized';
    outResult.visibleCount = 0;
    outResult.cacheHit = false;
    outResult.probesThisFrame = 0;
    return outResult;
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
  let visible = 0;

  if (cache.linearMemReady && maxInstances <= RIVER_RAPIDS_WASM_MAX_INSTANCES) {
    const views = cache.wasmViews;
    const canUseWasm =
      !isRiverRapidsTsFallbackForced() && views.hasWasm && views.packRiverRapidsInstances !== null;
    if (canUseWasm && views.packRiverRapidsInstances) {
      visible = views.packRiverRapidsInstances(
        cache.anchorCount,
        maxInstances,
        camS,
        camU,
        circ,
        maxDistM,
      );
      const copyCount = visible * RIVER_RAPIDS_INSTANCE_FLOATS;
      const src = views.instances;
      for (let k = 0; k < copyCount; k++) {
        out[k] = src[k] ?? 0;
      }
    } else {
      visible = packRiverRapidsInstancesTs(
        views,
        cache.anchorCount,
        maxInstances,
        camS,
        camU,
        circ,
        maxDistM,
        out,
      );
    }
  } else {
    const anchors = cache.anchors;
    const maxDistSq = maxDistM * maxDistM;
    for (let i = 0; i < anchors.length && visible < maxInstances; i++) {
      const a = anchors[i];
      if (!a) continue;
      const ds = wrapDeltaS(a.absS, camS, circ);
      const du = a.absU - camU;
      const d2 = ds * ds + du * du;
      if (d2 > maxDistSq) continue;

      const base = visible * RIVER_RAPIDS_INSTANCE_FLOATS;
      // vec4[0]: ds, du, waterZ, intensity
      out[base] = ds;
      out[base + 1] = du;
      out[base + 2] = a.waterZ;
      out[base + 3] = a.intensity;
      // vec4[1]: dirS, dirU, lengthM, widthM
      out[base + 4] = a.dirS;
      out[base + 5] = a.dirU;
      out[base + 6] = a.lengthM;
      out[base + 7] = a.widthM;
      // vec4[2]: speedMps, phase01, distFade (computed in shader), reserved
      out[base + 8] = a.speedMps;
      out[base + 9] = a.phase01;
      out[base + 10] = maxDistM;
      out[base + 11] = 0;
      visible++;
    }
  }

  outResult.skipReason = visible === 0 ? 'no-channels' : 'ok';
  outResult.visibleCount = visible;
  outResult.cacheHit = synced.cacheHit;
  outResult.probesThisFrame = synced.probes;
  return outResult;
}
