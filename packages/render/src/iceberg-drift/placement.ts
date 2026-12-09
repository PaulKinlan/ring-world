// Deterministic floating tabular icebergs, sea-ice floes & turquoise underwater ice shelves
// placement (`?flags=iceberg-drift`, order 287 = PASS_ORDER.water + 7).
// Wrap-safe 192 m ocean-basin grid with warm-frame 0-probe per-cell cache, injectable signed
// bathymetry sampler (`bedH <= -4.0 m`), strict O'Neill Option B window-strip exclusion, and
// zero per-frame heap allocations.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  getIcebergDriftWasmKernel,
  ICEBERG_WASM_CAND_F64_STRIDE,
  ICEBERG_WASM_SLOT_F64_STRIDE,
  type IcebergDriftWasmKernel,
} from './wasm/index.ts';

/** Feature flag gating floating tabular icebergs & sea-ice floes (`?flags=iceberg-drift`). */
export const ICEBERG_DRIFT_FLAG = 'iceberg-drift';

/**
 * Pass order: unused slot `PASS_ORDER.water + 7 = 287` (cleanly between `sea-traffic` `286`
 * and `shore-glow` `290`, strictly before `PASS_ORDER.resolve` `800`).
 */
export const ICEBERG_DRIFT_PASS_ORDER = PASS_ORDER.water + 7; // 287

/** Wrap-safe ocean-basin probe cell spacing (metres). */
export const ICEBERG_DRIFT_CELL_M = 192;
/** Search radius in grid cells (`±6` cells ≈ `1,152 m` around camera). */
export const ICEBERG_DRIFT_GRID_RADIUS = 6;
/** Maximum floating icebergs & sea-ice floes rendered in 1 single instanced draw call. */
export const ICEBERG_DRIFT_MAX_COUNT = 64;
/** 8-sided sculpted iceberg: 8 shelf quads (48) + 8 cliff flank quads (48) + 8 snow cap tris (24) = 120 verts. */
export const ICEBERG_DRIFT_SIDES = 8;
export const ICEBERG_DRIFT_VERTS_PER_INSTANCE = ICEBERG_DRIFT_SIDES * (6 + 6 + 3); // 120
/** 3 x vec4<f32> = 48 bytes per packed iceberg instance. */
export const ICEBERG_DRIFT_INSTANCE_FLOATS = 12;
export const ICEBERG_DRIFT_INSTANCE_BYTES = ICEBERG_DRIFT_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const ICEBERG_DRIFT_UNIFORM_FLOATS = 20;
export const ICEBERG_DRIFT_UNIFORM_BYTES = ICEBERG_DRIFT_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no liquid-ocean sea ice can exist. */
export const ICEBERG_DRIFT_MIN_DENSITY = 0.02;
/** Minimum ocean fraction below which the ring is treated as a dry world (`0` draws). */
export const ICEBERG_DRIFT_MIN_OCEAN_FRACTION = 0.01;
/** Required signed water depth (`bedH <= -4.0 m`) to float an iceberg clear of beaches/land. */
export const ICEBERG_DRIFT_MAX_BED_H_M = -4.0;

export type IcebergDriftSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'dry-world'
  | 'no-icebergs'
  | 'zero-viewport';

export interface IcebergDriftPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: IcebergDriftSkipReason;
  usedF16: boolean;
  cacheHit: boolean;
  probesThisFrame: number;
}

/** Injectable signed bathymetry height sampler (`< 0` underwater, `>= 0` land). */
export type IcebergHeightSampler = (ring: RingSpec, absSCoord: number, uM: number) => number;

/** Default signed bathymetry sampler backed by `@arcward/render`'s synthetic heightfield. */
export function defaultIcebergHeightSampler(ring: RingSpec, absSCoord: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(absSCoord, circM) : absSCoord;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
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
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x6a09e667;
}

function roundPos(x: number): number {
  const f = Math.floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function detIsOneillWindowStrip(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * pairs, 1);
  return p >= 0.5;
}

function detIsIcebergInWindow(
  pairs: number,
  circM: number,
  absSCoord: number,
  radiusM: number,
): boolean {
  if (pairs <= 0) return false;
  const sNorm = detFloorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + (Math.max(0, radiusM) * 1.4) / circM;
  if (detIsOneillWindowStrip(pairs, sNorm)) return true;
  if (detIsOneillWindowStrip(pairs, sNorm - marginNorm)) return true;
  return detIsOneillWindowStrip(pairs, sNorm + marginNorm);
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = detFloorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` (including iceberg shelf footprint `radiusM` plus a `1.5%`
 * angular safety margin) overlaps a transparent glass window strip on a banded O'Neill Option B
 * cylinder (`ends === 'caps'`, `bands >= 2`). Always `false` on open rings and Option A cylinders.
 */
export function isIcebergInOneillWindow(ring: RingSpec, absSCoord: number, radiusM = 20): boolean {
  if (!isCappedCylinder(ring)) return false;
  const bands = ring.bands;
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + Math.max(0, radiusM * 1.4) / circM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - marginNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm + marginNorm)) return true;
  return false;
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless worlds (`density <= 0.02`),
 * wrecked habitats, dry worlds (`oceanFraction <= 0.01`), or inactive pass state.
 */
export function icebergDriftSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
): IcebergDriftSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= ICEBERG_DRIFT_MIN_DENSITY) return 'vacuum';
  const oceanFrac = ring.oceanFraction ?? 0;
  if (!Number.isFinite(oceanFrac) || oceanFrac <= ICEBERG_DRIFT_MIN_OCEAN_FRACTION) {
    return 'dry-world';
  }
  return 'ok';
}

interface CachedIcebergSlot {
  worldAbsS: number;
  worldU: number;
  radiusM: number;
  freeboardM: number;
  yawRad: number;
  shelfDepthM: number;
  phase01: number;
  ridgeSeed: number;
  isTabular: number;
}

/** Reusable zero-allocation per-cell cache eliminating terrain probes on warm frames. */
export class IcebergDriftCellCache {
  ring: RingSpec | null = null;
  sampler: IcebergHeightSampler | null = null;
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly slots: CachedIcebergSlot[];

  constructor() {
    this.slots = Array.from({ length: ICEBERG_DRIFT_MAX_COUNT }, () => ({
      worldAbsS: 0,
      worldU: 0,
      radiusM: 0,
      freeboardM: 0,
      yawRad: 0,
      shelfDepthM: 0,
      phase01: 0,
      ridgeSeed: 0,
      isTabular: 0,
    }));
  }

  invalidate(): void {
    this.ring = null;
    this.sampler = null;
    this.camCellS = Number.NaN;
    this.camCellU = Number.NaN;
    this.spawnChance = -1;
    this.count = 0;
  }
}

export interface PackIcebergDriftOptions {
  /** Override per-cell spawn probability in `[0.05, 0.98]` (defaults to climate-aware `0.42`). */
  readonly spawnChance?: number;
}

export interface PackIcebergDriftResult {
  count: number;
  cacheHit: boolean;
  probes: number;
}

const cacheWasmRev = new WeakMap<IcebergDriftCellCache, number>();
let activeWasmCache: IcebergDriftCellCache | null = null;
let activeWasmRev = 0;

function syncCacheFromWasm(
  kernel: IcebergDriftWasmKernel,
  cache: IcebergDriftCellCache,
  count: number,
): void {
  const { slotF64 } = kernel;
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    const b = i * ICEBERG_WASM_SLOT_F64_STRIDE;
    slot.worldAbsS = slotF64[b] ?? 0;
    slot.worldU = slotF64[b + 1] ?? 0;
    slot.radiusM = slotF64[b + 2] ?? 0;
    slot.freeboardM = slotF64[b + 3] ?? 0;
    slot.yawRad = slotF64[b + 4] ?? 0;
    slot.shelfDepthM = slotF64[b + 5] ?? 0;
    slot.phase01 = slotF64[b + 6] ?? 0;
    slot.ridgeSeed = slotF64[b + 7] ?? 0;
    slot.isTabular = slotF64[b + 8] ?? 0;
  }
}

function uploadCacheToWasm(kernel: IcebergDriftWasmKernel, cache: IcebergDriftCellCache): void {
  const { slotF64 } = kernel;
  const count = Math.min(cache.count, cache.slots.length);
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    const b = i * ICEBERG_WASM_SLOT_F64_STRIDE;
    slotF64[b] = slot.worldAbsS;
    slotF64[b + 1] = slot.worldU;
    slotF64[b + 2] = slot.radiusM;
    slotF64[b + 3] = slot.freeboardM;
    slotF64[b + 4] = slot.yawRad;
    slotF64[b + 5] = slot.shelfDepthM;
    slotF64[b + 6] = slot.phase01;
    slotF64[b + 7] = slot.ridgeSeed;
    slotF64[b + 8] = slot.isTabular;
  }
}

/**
 * Pure TypeScript reference and fallback implementation of `packIcebergDriftInto` used when
 * WebAssembly is unavailable and for direct 0-ULP parity testing against the WAT kernel.
 */
export function packIcebergDriftIntoTs(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: IcebergHeightSampler,
  cache: IcebergDriftCellCache,
  out: Float32Array,
  resultOut: PackIcebergDriftResult,
  opts: PackIcebergDriftOptions = {},
): number {
  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    ICEBERG_DRIFT_MAX_COUNT,
    Math.floor(out.length / ICEBERG_DRIFT_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || icebergDriftSkipReason(ring, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(widthM) || widthM <= 0) {
    return 0;
  }

  const cellsAround = Math.max(8, roundPos(circM / ICEBERG_DRIFT_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = ICEBERG_DRIFT_CELL_M;

  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);

  const lum = ring.star?.luminositySun ?? 1;
  const coldBoost = clamp(1.25 - 0.35 * lum, 0.25, 0.85);
  const spawnChance = clamp(opts.spawnChance ?? 0.32 + 0.28 * coldBoost, 0.05, 0.98);

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const halfW = widthM * 0.5;
    const uLimit = isCappedCylinder(ring) ? halfW * 0.84 : halfW * 0.94;
    const bandPairs = windowBandPairCount(ring);
    const radiusCells = Math.min(ICEBERG_DRIFT_GRID_RADIUS, Math.floor(cellsAround * 0.5));
    let count = 0;

    for (let ringIdx = 0; ringIdx <= radiusCells && count < maxOut; ringIdx++) {
      for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
        for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
          if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
            continue;
          }

          const cS = detFloorMod(camCellS + dsCell, cellsAround);
          const cU = camCellU + duCell;
          const h0 = hashU32(seed ^ 0x3c6ef372, cS, cU);
          if (hashUnit(h0) > spawnChance) continue;

          const h1 = hashU32(seed ^ 0xa54ff53a, cS * 17 + 9, cU * 31 + 5);
          const h2 = hashU32(seed ^ 0x510e527f, cS * 29 + 3, cU * 13 + 11);

          const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 101))) * cellS;
          const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 211))) * cellU;
          const worldAbsS = detFloorMod(cS * cellS + jitterS, circM);
          const worldU = cU * cellU + jitterU;

          if (Math.abs(worldU) > uLimit) continue;

          // 55% tall sculpted tabular icebergs (radius 8..18 m, freeboard 4..14 m),
          // 45% wide low sea-ice floes (radius 4..14 m, freeboard 2..3.6 m).
          const isTabular = hashUnit(h1) > 0.45 ? 1 : 0;
          const radiusU = hashUnit(mixHashU32(h1, 307));
          const freeboardU = hashUnit(mixHashU32(h1, 409));
          const radiusM = isTabular
            ? 8 + radiusU * 10 // diameter 16..36 m
            : 4 + radiusU * 10; // diameter 8..28 m
          const freeboardM = isTabular
            ? 4.0 + freeboardU * 10.0 // 4..14 m sculpted tabular cliff
            : 2.0 + freeboardU * 1.8; // 2..3.8 m sea-ice floe

          // Strictly exclude O'Neill Option B glass window strips before touching heightfield.
          if (detIsIcebergInWindow(bandPairs, circM, worldAbsS, radiusM)) continue;

          // Center + 2 perimeter signed bathymetry probes: require bedH <= -4.0 m clear of land/beaches.
          const bedCenter = sampler(ring, worldAbsS, worldU);
          probes++;
          if (!Number.isFinite(bedCenter) || bedCenter > ICEBERG_DRIFT_MAX_BED_H_M) continue;

          const bedS = sampler(ring, detFloorMod(worldAbsS + radiusM * 1.2, circM), worldU);
          const bedU = sampler(ring, worldAbsS, worldU + radiusM * 1.2);
          probes += 2;
          if (
            !Number.isFinite(bedS) ||
            bedS > ICEBERG_DRIFT_MAX_BED_H_M ||
            !Number.isFinite(bedU) ||
            bedU > ICEBERG_DRIFT_MAX_BED_H_M
          ) {
            continue;
          }

          const slot = cache.slots[count];
          if (!slot) break;
          slot.worldAbsS = worldAbsS;
          slot.worldU = worldU;
          slot.radiusM = radiusM;
          slot.freeboardM = freeboardM;
          slot.yawRad = hashUnit(h2) * Math.PI * 2;
          const shelfU = hashUnit(mixHashU32(h2, 503));
          slot.shelfDepthM = isTabular ? 1.8 + shelfU * 1.2 : 0.9 + shelfU * 0.7;
          slot.phase01 = hashUnit(mixHashU32(h2, 607));
          slot.ridgeSeed = hashUnit(mixHashU32(h0, 709));
          slot.isTabular = isTabular;
          count++;
        }
      }
    }

    cache.ring = ring;
    cache.sampler = sampler;
    cache.camCellS = camCellS;
    cache.camCellU = camCellU;
    cache.spawnChance = spawnChance;
    cache.count = count;
    cacheWasmRev.delete(cache);
    if (activeWasmCache === cache) {
      activeWasmCache = null;
    }
  }

  const count = Math.min(cache.count, maxOut);
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    const o = i * ICEBERG_DRIFT_INSTANCE_FLOATS;
    // posAndSize: (ds, du, radiusM, freeboardM)
    out[o] = wrapDeltaS(slot.worldAbsS, camAbsS, circM);
    out[o + 1] = slot.worldU - camU;
    out[o + 2] = slot.radiusM;
    out[o + 3] = slot.freeboardM;
    // shapeAndPhase: (yawRad, shelfDepthM, phase01, ridgeSeed)
    out[o + 4] = slot.yawRad;
    out[o + 5] = slot.shelfDepthM;
    out[o + 6] = slot.phase01;
    out[o + 7] = slot.ridgeSeed;
    // style: (isTabular, 0, 0, 0)
    out[o + 8] = slot.isTabular;
    out[o + 9] = 0;
    out[o + 10] = 0;
    out[o + 11] = 0;
  }

  resultOut.count = count;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return count;
}

/**
 * Deterministically packs up to `ICEBERG_DRIFT_MAX_COUNT` floating tabular icebergs & sea-ice
 * floes around `view` into `out` (zero per-frame heap allocations; `0` height probes on warm
 * cache hits). Uses the zero-import static-memory WASM kernel when available and falls back to
 * the exact TS reference implementation otherwise.
 */
export function packIcebergDriftInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: IcebergHeightSampler,
  cache: IcebergDriftCellCache,
  out: Float32Array,
  resultOut: PackIcebergDriftResult,
  opts: PackIcebergDriftOptions = {},
): number {
  const kernel = getIcebergDriftWasmKernel();
  if (!kernel) {
    return packIcebergDriftIntoTs(ring, view, sampler, cache, out, resultOut, opts);
  }

  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    ICEBERG_DRIFT_MAX_COUNT,
    Math.floor(out.length / ICEBERG_DRIFT_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || icebergDriftSkipReason(ring, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(widthM) || widthM <= 0) {
    return 0;
  }

  const cellsAround = Math.max(8, roundPos(circM / ICEBERG_DRIFT_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = ICEBERG_DRIFT_CELL_M;

  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);

  const lum = ring.star?.luminositySun ?? 1;
  const coldBoost = clamp(1.25 - 0.35 * lum, 0.25, 0.85);
  const spawnChance = clamp(opts.spawnChance ?? 0.32 + 0.28 * coldBoost, 0.05, 0.98);

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const isCyl = isCappedCylinder(ring) ? 1 : 0;
    const bandPairs = windowBandPairCount(ring);
    const candCount = kernel.collectIcebergCells(
      circM,
      widthM,
      camCellS,
      camCellU,
      seed,
      spawnChance,
      isCyl,
      bandPairs,
    );

    const { candF64, acceptF64 } = kernel;
    let accepted = 0;
    let usedCells = candCount;
    for (let i = 0; i < candCount; i++) {
      const b = i * ICEBERG_WASM_CAND_F64_STRIDE;
      const worldAbsS = candF64[b] ?? 0;
      const worldU = candF64[b + 1] ?? 0;
      const bedCenter = sampler(ring, worldAbsS, worldU);
      probes++;
      if (!Number.isFinite(bedCenter) || bedCenter > ICEBERG_DRIFT_MAX_BED_H_M) {
        acceptF64[i] = 0;
        continue;
      }
      const bedS = sampler(ring, candF64[b + 2] ?? 0, worldU);
      const bedU = sampler(ring, worldAbsS, candF64[b + 3] ?? 0);
      probes += 2;
      if (
        !Number.isFinite(bedS) ||
        bedS > ICEBERG_DRIFT_MAX_BED_H_M ||
        !Number.isFinite(bedU) ||
        bedU > ICEBERG_DRIFT_MAX_BED_H_M
      ) {
        acceptF64[i] = 0;
        continue;
      }
      acceptF64[i] = 1;
      accepted++;
      if (accepted >= maxOut) {
        usedCells = i + 1;
        break;
      }
    }

    const count = kernel.buildIcebergCache(usedCells, maxOut);
    syncCacheFromWasm(kernel, cache, count);
    cache.ring = ring;
    cache.sampler = sampler;
    cache.camCellS = camCellS;
    cache.camCellU = camCellU;
    cache.spawnChance = spawnChance;
    cache.count = count;
    const rev = kernel.nextRevision();
    cacheWasmRev.set(cache, rev);
    activeWasmCache = cache;
    activeWasmRev = rev;
  } else if (activeWasmCache !== cache || cacheWasmRev.get(cache) !== activeWasmRev) {
    uploadCacheToWasm(kernel, cache);
    const rev = kernel.nextRevision();
    cacheWasmRev.set(cache, rev);
    activeWasmCache = cache;
    activeWasmRev = rev;
  }

  const count = kernel.packIcebergFrame(cache.count, circM, camAbsS, camU, maxOut);
  const nFloats = count * ICEBERG_DRIFT_INSTANCE_FLOATS;
  const { outF32 } = kernel;
  for (let i = 0; i < nFloats; i++) {
    out[i] = outF32[i] ?? 0;
  }

  resultOut.count = count;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return count;
}
