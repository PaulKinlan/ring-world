// Deterministic concentric summit probe, warm-frame 0-probe cache, live wind alignment,
// O'Neill Option B window-strip exclusion, and zero-allocation instance packing for `?flags=banner-clouds`.
import { floorMod, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  BANNER_CLOUDS_CELL_SIZE_M,
  BANNER_CLOUDS_GRID_RADIUS,
  BANNER_CLOUDS_INSTANCE_FLOATS,
  BANNER_CLOUDS_MAX_INSTANCES,
  BANNER_CLOUDS_MIN_PROMINENCE_M,
  BANNER_CLOUDS_MIN_SUMMIT_M,
  BANNER_CLOUDS_MIN_WIND_MPS,
  BANNER_CLOUDS_VACUUM_DENSITY,
  type BannerCloudsHeightSampler,
  type BannerCloudsPackOptions,
  type BannerCloudsSkipReason,
} from './types.ts';
import {
  BANNER_CLOUDS_MAX_CACHE_ENTRIES,
  BANNER_CLOUDS_MAX_OFFSET_PAIRS,
  BANNER_CLOUDS_MAX_SUMMIT_RECS,
  BANNER_CLOUDS_WASM_INSTANCES,
  type BannerCloudsWasmViews,
  createBannerCloudsWasmViews,
  getBannerCloudsWasmGeneration,
  isBannerCloudsWasmDisabledForTest,
} from './wasm/runtime.ts';

const WINDOW_STRIP_MARGIN = 0.015;
const TWO_PI = Math.PI * 2;

export function defaultBannerCloudsHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

function finiteOr(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : fallback;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function isWreckedRing(ring: RingSpec): boolean {
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return cond === 'wrecked';
}

function hashCell01(seedLo: number, ci: number, cj: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ci, 374761393) ^ Math.imul(cj, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h = (h ^ (h >>> 16)) >>> 0;
  return h / 4294967296;
}

export interface BannerWindVector {
  speedMps: number;
  dirS: number;
  dirU: number;
  dirRad: number;
}

/** Writes deterministic high-altitude wind vector into `out` with zero allocations. */
export function resolveBannerWindInto(
  ring: RingSpec,
  out: BannerWindVector,
  overrideSpeedMps?: number,
  overrideDirRad?: number,
): BannerWindVector {
  const density = finiteOr(ring.atmosphere?.density, 1);
  const seedLo = Number(BigInt.asUintN(32, ring.seed));
  const baseDirRad =
    overrideDirRad !== undefined && Number.isFinite(overrideDirRad)
      ? overrideDirRad
      : ((seedLo & 0xffff) / 0x10000) * TWO_PI * 0.35 + 0.18;
  const defaultSpeedMps = clamp(7.5 + 5.5 * Math.min(1.4, density), 3.0, 18.0);
  const speedMps =
    overrideSpeedMps !== undefined && Number.isFinite(overrideSpeedMps)
      ? Math.max(0, overrideSpeedMps)
      : defaultSpeedMps;
  out.speedMps = speedMps;
  out.dirS = Math.cos(baseDirRad);
  out.dirU = Math.sin(baseDirRad);
  out.dirRad = baseDirRad;
  return out;
}

/** Deterministic high-altitude rim/orographic wind vector derived from RingSpec (with optional debug override). */
export function resolveBannerWind(
  ring: RingSpec,
  overrideSpeedMps?: number,
  overrideDirRad?: number,
): BannerWindVector {
  return resolveBannerWindInto(
    ring,
    { speedMps: 0, dirS: 1, dirU: 0, dirRad: 0 },
    overrideSpeedMps,
    overrideDirRad,
  );
}

/**
 * Pure O'Neill Option B glass window-strip check (normalizing both even `bands = 6` and odd `bands = 3`).
 * Checks BOTH the summit peak anchor AND the downwind plume tip with `1.5%` strip margin so banner
 * clouds never float across transparent Option B glass window strips.
 */
export function isBannerCloudInOneillWindow(
  ring: RingSpec,
  sPeakM: number,
  sTipM: number,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs < 1) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || !(circM > 0)) return false;
  const invC = 1 / circM;
  const eps = WINDOW_STRIP_MARGIN / pairs;

  const s1 = floorMod(sPeakM * invC, 1);
  const s2 = floorMod(sTipM * invC, 1);
  const sMid = floorMod((sPeakM + sTipM) * 0.5 * invC, 1);
  return (
    isOneillWindowStrip(ring, s1) ||
    isOneillWindowStrip(ring, s1 - eps) ||
    isOneillWindowStrip(ring, s1 + eps) ||
    isOneillWindowStrip(ring, sMid) ||
    isOneillWindowStrip(ring, s2) ||
    isOneillWindowStrip(ring, s2 - eps) ||
    isOneillWindowStrip(ring, s2 + eps)
  );
}

/** Shortest signed wrap-safe distance `(targetS - camS)` around a ring of circumference `circM`. */
export function shortestDeltaS(targetS: number, camS: number, circM: number): number {
  let d = targetS - camS;
  if (Number.isFinite(circM) && circM > 0) {
    const half = circM * 0.5;
    d = floorMod(d + half, circM) - half;
  }
  return d;
}

interface CachedSummitPlume {
  readonly present: boolean;
  readonly sPeak: number;
  readonly uPeak: number;
  readonly hPeak: number;
  readonly lengthM: number;
  readonly heightM: number;
  readonly opacity: number;
  readonly phase01: number;
  readonly curlAmp: number;
}

const EMPTY_CELL: CachedSummitPlume = {
  present: false,
  sPeak: 0,
  uPeak: 0,
  hPeak: 0,
  lengthM: 0,
  heightM: 0,
  opacity: 0,
  phase01: 0,
  curlAmp: 0,
};

/** Concentric outward `(di, dj)` shell lookup precomputed once to avoid per-frame sorting or allocs. */
function buildConcentricOffsets(radius: number): Int16Array {
  const list: Array<{ di: number; dj: number; d2: number }> = [];
  const r2 = radius * radius;
  for (let dj = -radius; dj <= radius; dj++) {
    for (let di = -radius; di <= radius; di++) {
      const d2 = di * di + dj * dj;
      if (d2 <= r2) list.push({ di, dj, d2 });
    }
  }
  list.sort((a, b) => a.d2 - b.d2 || a.di - b.di || a.dj - b.dj);
  const packed = new Int16Array(list.length * 2);
  for (let i = 0; i < list.length; i++) {
    const item = list[i];
    if (!item) continue;
    packed[i * 2] = item.di;
    packed[i * 2 + 1] = item.dj;
  }
  return packed;
}

const DEFAULT_OFFSETS = buildConcentricOffsets(BANNER_CLOUDS_GRID_RADIUS);

export interface PackBannerCloudsResult {
  skipReason: BannerCloudsSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  windSpeedMps: number;
  windDirS: number;
  windDirU: number;
}

function writeBannerCloudsResult(
  out: PackBannerCloudsResult,
  skipReason: BannerCloudsSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
  windSpeedMps: number,
  windDirS: number,
  windDirU: number,
): PackBannerCloudsResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  out.windSpeedMps = windSpeedMps;
  out.windDirS = windDirS;
  out.windDirU = windDirU;
  return out;
}

/** Bounded LRU-free warm-frame 0-probe summit cell cache keyed by wrapped cell coordinates. */
export class BannerCloudsCellCache {
  readonly #map = new Map<number, CachedSummitPlume>();
  #ringIdentity = '';
  #hasScalarContext = false;
  #seed = 0n;
  #seedLo = 0;
  #generator = '';
  #ends = 'rim';
  #bands = 0;
  #cellSize = 0;
  #minSummit = 0;
  #minProm = 0;
  #windBucket = 0;
  #customOffsetsRadius = -1;
  #customOffsets: Int16Array | null = null;
  #maxEntries = BANNER_CLOUDS_MAX_CACHE_ENTRIES;
  #wasm: BannerCloudsWasmViews | null = null;
  #loadedOffsetsRadius = -1;
  #lastModeWasm = false;
  #manualMapEntries = false;

  readonly wind: BannerWindVector = { speedMps: 0, dirS: 1, dirU: 0, dirRad: 0 };
  readonly result: PackBannerCloudsResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    windSpeedMps: 0,
    windDirS: 1,
    windDirU: 0,
  };

  #clearWasmCache(): void {
    const v = this.#wasm;
    if (!v) return;
    if (v.cfgI32[10] === 0 && v.cfgI32[11] === 0) return;
    if (v.clearCache) {
      v.clearCache();
    } else {
      v.cfgI32[10] = 0;
      v.cfgI32[11] = 0;
      v.bucketHead.fill(-1);
    }
  }

  #ensureWasmViews(): BannerCloudsWasmViews {
    const gen = getBannerCloudsWasmGeneration();
    if (!this.#wasm || this.#wasm.generation !== gen) {
      if (this.#wasm && this.#lastModeWasm && !this.#manualMapEntries) {
        this.#copyWasmToMap(this.#wasm);
      }
      this.#wasm = createBannerCloudsWasmViews();
      this.#loadedOffsetsRadius = -1;
      this.#lastModeWasm = false;
    }
    return this.#wasm;
  }

  #copyWasmToMap(v: BannerCloudsWasmViews): void {
    this.#map.clear();
    const ec = v.cfgI32[10] ?? 0;
    const { entryI, entryJ, entryVal } = v;
    for (let s = 0; s < ec; s++) {
      const wrappedI = entryI[s] ?? 0;
      const cj = entryJ[s] ?? 0;
      const val = entryVal[s] ?? -1;
      const key = wrappedI * 65536 + (cj + 32768);
      if (val < 0) {
        this.#map.set(key, EMPTY_CELL);
      } else {
        this.#map.set(key, {
          present: true,
          sPeak: v.recSPeak[val] ?? 0,
          uPeak: v.recUPeak[val] ?? 0,
          hPeak: v.recHPeak[val] ?? 0,
          lengthM: v.recLength[val] ?? 0,
          heightM: v.recHeight[val] ?? 0,
          opacity: v.recOpacity[val] ?? 0,
          phase01: v.recPhase[val] ?? 0,
          curlAmp: v.recCurl[val] ?? 0,
        });
      }
    }
  }

  #copyMapToWasm(v: BannerCloudsWasmViews): boolean {
    if (v.clearCache) {
      v.clearCache();
    } else {
      v.cfgI32[10] = 0;
      v.cfgI32[11] = 0;
      v.bucketHead.fill(-1);
    }
    if (this.#map.size >= BANNER_CLOUDS_MAX_CACHE_ENTRIES) return false;
    let ec = 0;
    let rc = 0;
    for (const [key, entry] of this.#map) {
      if (ec >= BANNER_CLOUDS_MAX_CACHE_ENTRIES) {
        v.clearCache?.();
        return false;
      }
      const cjBias = floorMod(key, 65536);
      const cj = cjBias - 32768;
      const wrappedI = (key - cjBias) / 65536;
      if (!Number.isInteger(wrappedI) || wrappedI < 0 || wrappedI >= 0x3fffffff) {
        return false;
      }
      let val = -1;
      if (entry.present) {
        if (rc >= BANNER_CLOUDS_MAX_SUMMIT_RECS) {
          v.clearCache?.();
          return false;
        }
        val = rc;
        v.recSPeak[rc] = entry.sPeak;
        v.recUPeak[rc] = entry.uPeak;
        v.recHPeak[rc] = entry.hPeak;
        v.recLength[rc] = entry.lengthM;
        v.recHeight[rc] = entry.heightM;
        v.recOpacity[rc] = entry.opacity;
        v.recPhase[rc] = entry.phase01;
        v.recCurl[rc] = entry.curlAmp;
        rc++;
      }
      let b = (Math.imul(wrappedI, 0x9e3779b1 | 0) ^ Math.imul(cj, 0x85ebca6b | 0)) | 0;
      b = (b ^ (b >>> 15)) & 4095;
      while ((v.bucketHead[b] ?? -1) >= 0) {
        b = (b + 1) & 4095;
      }
      v.bucketHead[b] = ec;
      v.entryI[ec] = wrappedI;
      v.entryJ[ec] = cj;
      v.entryVal[ec] = val;
      ec++;
    }
    v.cfgI32[10] = ec;
    v.cfgI32[11] = rc;
    this.#map.clear();
    return true;
  }

  /** @internal */
  acquireWasmMode(
    allowWasm: boolean,
    gridRadius: number,
    offsets: Int16Array,
  ): BannerCloudsWasmViews | null {
    const v = this.#ensureWasmViews();
    const canWasm =
      allowWasm &&
      v.isWasm &&
      v.beginScan !== null &&
      v.commitBatch !== null &&
      !this.#manualMapEntries;

    if (!canWasm) {
      if (this.#lastModeWasm) {
        this.#copyWasmToMap(v);
        this.#lastModeWasm = false;
      }
      return null;
    }

    if (this.#loadedOffsetsRadius !== gridRadius) {
      v.offsets.set(offsets.subarray(0, Math.min(offsets.length, v.offsets.length)));
      this.#loadedOffsetsRadius = gridRadius;
    }

    if (!this.#lastModeWasm && this.#map.size > 0) {
      if (!this.#copyMapToWasm(v)) {
        return null;
      }
    }
    this.#lastModeWasm = true;
    return v;
  }

  /** @internal */
  getSeedLo(): number {
    return this.#seedLo;
  }

  syncContext(ringKey: string): void {
    if (this.#ringIdentity !== ringKey) {
      this.#ringIdentity = ringKey;
      this.#hasScalarContext = false;
      this.#manualMapEntries = false;
      this.#lastModeWasm = false;
      this.#map.clear();
      this.#clearWasmCache();
    }
  }

  syncParams(
    seed: bigint,
    generator: string,
    ends: string,
    bands: number,
    cellSize: number,
    minSummitM: number,
    minProminenceM: number,
    windBucket: number,
  ): void {
    if (
      !this.#hasScalarContext ||
      this.#seed !== seed ||
      this.#generator !== generator ||
      this.#ends !== ends ||
      this.#bands !== bands ||
      this.#cellSize !== cellSize ||
      this.#minSummit !== minSummitM ||
      this.#minProm !== minProminenceM ||
      this.#windBucket !== windBucket
    ) {
      this.#hasScalarContext = true;
      this.#seed = seed;
      this.#seedLo = Number(BigInt.asUintN(32, seed));
      this.#generator = generator;
      this.#ends = ends;
      this.#bands = bands;
      this.#cellSize = cellSize;
      this.#minSummit = minSummitM;
      this.#minProm = minProminenceM;
      this.#windBucket = windBucket;
      this.#ringIdentity = '';
      this.#manualMapEntries = false;
      this.#lastModeWasm = false;
      this.#map.clear();
      this.#clearWasmCache();
    }
  }

  getOffsets(gridRadius: number): Int16Array {
    if (gridRadius === BANNER_CLOUDS_GRID_RADIUS) return DEFAULT_OFFSETS;
    if (this.#customOffsetsRadius !== gridRadius || !this.#customOffsets) {
      this.#customOffsetsRadius = gridRadius;
      this.#customOffsets = buildConcentricOffsets(gridRadius);
    }
    return this.#customOffsets;
  }

  get(key: number): CachedSummitPlume | undefined {
    if (this.#lastModeWasm && !this.#manualMapEntries && this.#wasm) {
      this.#copyWasmToMap(this.#wasm);
      this.#lastModeWasm = false;
    }
    return this.#map.get(key);
  }

  set(key: number, value: CachedSummitPlume): void {
    this.#manualMapEntries = true;
    this.#lastModeWasm = false;
    if (this.#map.size >= this.#maxEntries) {
      this.#map.clear();
    }
    this.#map.set(key, value);
  }

  clear(): void {
    this.#map.clear();
    this.#clearWasmCache();
    this.#ringIdentity = '';
    this.#hasScalarContext = false;
    this.#manualMapEntries = false;
    this.#lastModeWasm = false;
  }

  get size(): number {
    if (this.#lastModeWasm && !this.#manualMapEntries && this.#wasm) {
      return this.#wasm.cfgI32[10] ?? 0;
    }
    return this.#map.size;
  }
}

/**
 * Pure zero-allocation summit banner cloud probe & GPU instance buffer packer.
 * Writes `visibleCount * 12` floats into `out` (3 x vec4<f32> per instance):
 *   - vec4[0]: `(ds, du, anchorZ, opacity)`
 *   - vec4[1]: `(windDirS, windDirU, lengthM, heightM)`
 *   - vec4[2]: `(windSpeedMps, phase01, maxDistM, curlAmp)`
 */
export function packBannerCloudsInto(
  ring: RingSpec | null | undefined,
  camAbsS: number,
  camU: number,
  camH: number,
  widthPx: number,
  heightPx: number,
  active: boolean,
  strength: number,
  overrideWindSpeedMps: number | undefined,
  overrideWindDirRad: number | undefined,
  sampler: BannerCloudsHeightSampler,
  cache: BannerCloudsCellCache,
  out: Float32Array,
  opts: BannerCloudsPackOptions = {},
): PackBannerCloudsResult {
  if (!ring || typeof ring !== 'object') {
    return writeBannerCloudsResult(cache.result, 'uninitialized', 0, false, 0, 0, 1, 0);
  }
  if (!active || !(strength > 1e-4)) {
    return writeBannerCloudsResult(cache.result, 'disabled', 0, false, 0, 0, 1, 0);
  }
  if (isWreckedRing(ring)) {
    return writeBannerCloudsResult(cache.result, 'wrecked', 0, false, 0, 0, 1, 0);
  }
  const density = finiteOr(ring.atmosphere?.density, 1);
  if (density <= BANNER_CLOUDS_VACUUM_DENSITY) {
    return writeBannerCloudsResult(cache.result, 'vacuum', 0, false, 0, 0, 1, 0);
  }
  if (
    !(widthPx > 0) ||
    !(heightPx > 0) ||
    !Number.isFinite(widthPx) ||
    !Number.isFinite(heightPx)
  ) {
    return writeBannerCloudsResult(cache.result, 'zero-viewport', 0, false, 0, 0, 1, 0);
  }
  if (
    !Number.isFinite(camAbsS) ||
    !Number.isFinite(camU) ||
    !Number.isFinite(camH) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0) ||
    !(ring.radiusM > 0)
  ) {
    return writeBannerCloudsResult(cache.result, 'invalid-view', 0, false, 0, 0, 1, 0);
  }

  const wind = resolveBannerWindInto(ring, cache.wind, overrideWindSpeedMps, overrideWindDirRad);
  if (wind.speedMps < BANNER_CLOUDS_MIN_WIND_MPS) {
    return writeBannerCloudsResult(
      cache.result,
      'calm-wind',
      0,
      false,
      0,
      wind.speedMps,
      wind.dirS,
      wind.dirU,
    );
  }

  const cellSize = opts.cellSizeM ?? BANNER_CLOUDS_CELL_SIZE_M;
  const gridRadius = opts.gridRadius ?? BANNER_CLOUDS_GRID_RADIUS;
  const maxInstances = Math.min(
    opts.maxInstances ?? BANNER_CLOUDS_MAX_INSTANCES,
    Math.floor(out.length / BANNER_CLOUDS_INSTANCE_FLOATS),
  );
  const probeStep = opts.probeStepM ?? Math.max(24, cellSize * 0.34);
  const minSummitM = opts.minSummitM ?? BANNER_CLOUDS_MIN_SUMMIT_M;
  const minProminenceM = opts.minProminenceM ?? BANNER_CLOUDS_MIN_PROMINENCE_M;
  const offsets = cache.getOffsets(gridRadius);

  const circM = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const circCells = Math.max(1, Math.round(circM / cellSize));
  const windBucket = Math.round(wind.dirRad * 100);
  cache.syncParams(
    ring.seed,
    ring.generator ?? '',
    ring.ends ?? 'rim',
    ring.bands ?? 0,
    cellSize,
    minSummitM,
    minProminenceM,
    windBucket,
  );
  const seedLo = cache.getSeedLo();

  const camCellI = Math.floor(floorMod(camAbsS, circM) / cellSize);
  const camCellJ = Math.floor(camU / cellSize);
  const maxDistM = cellSize * (gridRadius + 1.2);
  const airFactor = clamp((density - BANNER_CLOUDS_VACUUM_DENSITY) / 0.98, 0.25, 1.0);
  const windScale = clamp((wind.speedMps - BANNER_CLOUDS_MIN_WIND_MPS) / 10.0, 0.2, 1.4);
  const pairCount = offsets.length >> 1;

  const canUseWasm =
    !isBannerCloudsWasmDisabledForTest() &&
    gridRadius >= 0 &&
    Number.isInteger(gridRadius) &&
    pairCount <= BANNER_CLOUDS_MAX_OFFSET_PAIRS &&
    maxInstances >= 0 &&
    maxInstances <= BANNER_CLOUDS_WASM_INSTANCES &&
    Number.isFinite(cellSize) &&
    cellSize > 0 &&
    Number.isFinite(probeStep) &&
    circCells > 0 &&
    circCells < 0x3fffffff &&
    Math.abs(camCellJ) < 0x3fff0000;

  const wasm = cache.acquireWasmMode(canUseWasm, gridRadius, offsets);
  if (wasm?.beginScan && wasm.commitBatch) {
    const pairs = windowBandPairCount(ring);
    const {
      cfgF64,
      cfgI32,
      missMode,
      missS0,
      missU0,
      missH0,
      missHPosS,
      missHNegS,
      missHPosU,
      missHNegU,
      outPacked,
    } = wasm;
    cfgF64[0] = circM;
    cfgF64[1] = halfW;
    cfgF64[2] = cellSize;
    cfgF64[3] = 1 / circM;
    cfgF64[4] = pairs >= 1 ? WINDOW_STRIP_MARGIN / pairs : 0;
    cfgF64[5] = pairs;
    cfgF64[6] = camAbsS;
    cfgF64[7] = camU;
    cfgF64[8] = maxDistM;
    cfgF64[9] = maxDistM * maxDistM;
    cfgF64[10] = wind.dirS;
    cfgF64[11] = wind.dirU;
    cfgF64[12] = wind.speedMps;
    cfgF64[13] = clamp(0.7 + windScale * 0.35, 0.75, 1.35);
    cfgF64[14] = airFactor;
    cfgF64[15] = strength;
    cfgF64[16] = probeStep;
    cfgF64[17] = minSummitM;
    cfgF64[18] = minProminenceM;
    cfgF64[26] = halfW - cellSize * 0.5;
    cfgF64[27] = -halfW + 32;
    cfgF64[28] = halfW - 32;

    cfgI32[0] = pairCount;
    cfgI32[1] = maxInstances;
    cfgI32[2] = camCellI;
    cfgI32[3] = camCellJ;
    cfgI32[4] = circCells;
    cfgI32[5] = seedLo;
    cfgI32[6] = pairs;
    cfgI32[13] = circCells > gridRadius * 2 + 1 ? 1 : 0;

    let probesThisFrame = 0;
    let missCount = wasm.beginScan();
    while (missCount > 0) {
      for (let k = 0; k < missCount; k++) {
        const s0 = missS0[k] as number;
        const u0 = missU0[k] as number;
        probesThisFrame++;
        const h0 = sampler(ring, s0, u0);
        if (!Number.isFinite(h0) || h0 < minSummitM - 35) {
          missMode[k] = 0;
          continue;
        }
        probesThisFrame += 4;
        missMode[k] = 1;
        missH0[k] = h0;
        missHPosS[k] = sampler(ring, s0 + probeStep, u0);
        missHNegS[k] = sampler(ring, s0 - probeStep, u0);
        missHPosU[k] = sampler(ring, s0, u0 + probeStep);
        missHNegU[k] = sampler(ring, s0, u0 - probeStep);
      }
      missCount = wasm.commitBatch(missCount);
    }

    const visibleCount = cfgI32[8] ?? 0;
    const allHits = cfgI32[9] === 1;
    const outFloats = visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS;
    for (let k = 0; k < outFloats; k++) {
      out[k] = outPacked[k] as number;
    }

    return writeBannerCloudsResult(
      cache.result,
      visibleCount > 0 ? 'ok' : 'no-summits',
      visibleCount,
      allHits && probesThisFrame === 0,
      probesThisFrame,
      wind.speedMps,
      wind.dirS,
      wind.dirU,
    );
  }

  let visibleCount = 0;
  let probesThisFrame = 0;
  let allHits = true;

  for (let idx = 0; idx < pairCount && visibleCount < maxInstances; idx++) {
    const di = offsets[idx * 2] ?? 0;
    const dj = offsets[idx * 2 + 1] ?? 0;
    const wrappedI = floorMod(camCellI + di, circCells);
    const cj = camCellJ + dj;
    const cellCenterU = (cj + 0.5) * cellSize;
    if (Math.abs(cellCenterU) > halfW - cellSize * 0.5) continue;

    // Pack wrappedI (0..circCells) and signed cj into a safe integer Map key.
    const cacheKey = wrappedI * 65536 + (cj + 32768);
    let entry = cache.get(cacheKey);
    if (!entry) {
      allHits = false;
      const cellCenterS = (wrappedI + 0.5) * cellSize;
      const jx = (hashCell01(seedLo, wrappedI, cj, 17) - 0.5) * cellSize * 0.45;
      const ju = (hashCell01(seedLo, wrappedI, cj, 53) - 0.5) * cellSize * 0.45;
      const s0 = floorMod(cellCenterS + jx, circM);
      const u0 = clamp(cellCenterU + ju, -halfW + 32, halfW - 32);

      // Fast pre-probe Option B window check so we never waste terrain probes on glass strips.
      if (isBannerCloudInOneillWindow(ring, s0, s0 + wind.dirS * 240)) {
        entry = EMPTY_CELL;
        cache.set(cacheKey, entry);
        continue;
      }

      probesThisFrame++;
      const h0 = sampler(ring, s0, u0);
      if (!Number.isFinite(h0) || h0 < minSummitM - 35) {
        entry = EMPTY_CELL;
        cache.set(cacheKey, entry);
        continue;
      }

      // 4-point cross peak-snap + prominence check (rejects flat high mesas/plateaus unless true summit crest).
      probesThisFrame += 4;
      const hPosS = sampler(ring, s0 + probeStep, u0);
      const hNegS = sampler(ring, s0 - probeStep, u0);
      const hPosU = sampler(ring, s0, u0 + probeStep);
      const hNegU = sampler(ring, s0, u0 - probeStep);

      let sPeak = s0;
      let uPeak = u0;
      let hPeak = h0;
      if (hPosS > hPeak) {
        hPeak = hPosS;
        sPeak = floorMod(s0 + probeStep, circM);
        uPeak = u0;
      }
      if (hNegS > hPeak) {
        hPeak = hNegS;
        sPeak = floorMod(s0 - probeStep, circM);
        uPeak = u0;
      }
      if (hPosU > hPeak) {
        hPeak = hPosU;
        sPeak = s0;
        uPeak = clamp(u0 + probeStep, -halfW + 32, halfW - 32);
      }
      if (hNegU > hPeak) {
        hPeak = hNegU;
        sPeak = s0;
        uPeak = clamp(u0 - probeStep, -halfW + 32, halfW - 32);
      }

      const avgNeighbor = (hPosS + hNegS + hPosU + hNegU) * 0.25;
      const prominence = hPeak - avgNeighbor;

      if (hPeak < minSummitM || prominence < minProminenceM) {
        entry = EMPTY_CELL;
        cache.set(cacheKey, entry);
        continue;
      }

      const randLen = hashCell01(seedLo, wrappedI, cj, 97);
      const randPhase = hashCell01(seedLo, wrappedI, cj, 149);
      const randCurl = hashCell01(seedLo, wrappedI, cj, 211);
      const lengthM = (190 + randLen * 190) * clamp(0.75 + prominence * 0.008, 0.75, 1.35);
      const heightM = (38 + randLen * 38) * clamp(0.8 + prominence * 0.004, 0.8, 1.3);

      // Post-snap Option B glass window-strip check covering both summit peak and downwind tip!
      if (isBannerCloudInOneillWindow(ring, sPeak, sPeak + wind.dirS * lengthM)) {
        entry = EMPTY_CELL;
        cache.set(cacheKey, entry);
        continue;
      }

      const opacity = clamp(0.45 + prominence * 0.009, 0.45, 0.92);
      entry = {
        present: true,
        sPeak,
        uPeak,
        hPeak,
        lengthM,
        heightM,
        opacity,
        phase01: randPhase,
        curlAmp: 0.7 + randCurl * 0.6,
      };
      cache.set(cacheKey, entry);
    }

    if (!entry.present) continue;

    const ds = shortestDeltaS(entry.sPeak, camAbsS, circM);
    const du = entry.uPeak - camU;
    const dist2 = ds * ds + du * du;
    if (dist2 > maxDistM * maxDistM) continue;

    const base = visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS;
    const scaledLength = entry.lengthM * clamp(0.7 + windScale * 0.35, 0.75, 1.35);
    const finalOpacity = clamp(entry.opacity * airFactor * strength, 0, 1);

    // vec4[0]: ds, du, anchorZ (tucked just below summit leeward crest), opacity
    out[base + 0] = ds;
    out[base + 1] = du;
    out[base + 2] = entry.hPeak - 5.0;
    out[base + 3] = finalOpacity;
    // vec4[1]: windDirS, windDirU, lengthM, heightM
    out[base + 4] = wind.dirS;
    out[base + 5] = wind.dirU;
    out[base + 6] = scaledLength;
    out[base + 7] = entry.heightM;
    // vec4[2]: windSpeedMps, phase01, maxDistM, curlAmp
    out[base + 8] = wind.speedMps;
    out[base + 9] = entry.phase01;
    out[base + 10] = maxDistM;
    out[base + 11] = entry.curlAmp;

    visibleCount++;
  }

  return writeBannerCloudsResult(
    cache.result,
    visibleCount > 0 ? 'ok' : 'no-summits',
    visibleCount,
    allHits && probesThisFrame === 0,
    probesThisFrame,
    wind.speedMps,
    wind.dirS,
    wind.dirU,
  );
}
