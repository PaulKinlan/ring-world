// Deterministic concentric summit probe, warm-frame 0-probe cache, live wind alignment,
// O'Neill Option B window-strip exclusion, and zero-allocation instance packing for `?flags=banner-clouds`.
import { floorMod, type RingSpec, TILE_BASE_M, type ViewState } from '@arcward/core';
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
  if ((ring as RingSpec & { wrecked?: unknown }).wrecked === true) return true;
  const cond = (ring as RingSpec & { condition?: unknown }).condition;
  return typeof cond === 'string' && cond.trim().toLowerCase() === 'wrecked';
}

function seedLow32(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') return Number(BigInt.asUintN(32, seed)) >>> 0;
  if (typeof seed === 'number' && Number.isFinite(seed)) return Math.trunc(seed) >>> 0;
  return 0x6a09e667;
}

/** Overflow-safe wrapped circumferential position in `[0, circumferenceM)` (`-0 -> 0`). */
export function wrapBannerCloudsAbsS(
  view: Readonly<Pick<ViewState, 'ts0' | 's'>> | null | undefined,
  circumferenceM: number,
): number {
  if (!view || !Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = Number.isFinite(view.ts0) ? view.ts0 : 0;
  const s = Number.isFinite(view.s) ? view.s : 0;
  const tileMod = floorMod(TILE_BASE_M, circumferenceM);
  const ts0Mod = floorMod(ts0, circumferenceM);
  const sMod = floorMod(s, circumferenceM);
  const wrapped = floorMod(ts0Mod * tileMod + sMod, circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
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
  const seedLo = seedLow32(ring.seed);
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
  if (!ring || !Number.isFinite(sPeakM) || !Number.isFinite(sTipM)) return false;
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
    isOneillWindowStrip(ring, floorMod(s1 - eps, 1)) ||
    isOneillWindowStrip(ring, floorMod(s1 + eps, 1)) ||
    isOneillWindowStrip(ring, sMid) ||
    isOneillWindowStrip(ring, s2) ||
    isOneillWindowStrip(ring, floorMod(s2 - eps, 1)) ||
    isOneillWindowStrip(ring, floorMod(s2 + eps, 1))
  );
}

/** Shortest signed wrap-safe distance `(targetS - camS)` around a ring of circumference `circM`. */
export function shortestDeltaS(targetS: number, camS: number, circM: number): number {
  if (!Number.isFinite(targetS) || !Number.isFinite(camS)) return 0;
  let d = targetS - camS;
  if (Number.isFinite(circM) && circM > 0) {
    const half = circM * 0.5;
    d = floorMod(d + half, circM) - half;
  }
  return d === 0 ? 0 : d;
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
  #seed: bigint | number = 0n;
  #generator = '';
  #ends = 'rim';
  #bands = 0;
  #cellSize = 0;
  #minSummit = 0;
  #minProm = 0;
  #windBucket = 0;
  #customOffsetsRadius = -1;
  #customOffsets: Int16Array | null = null;
  #maxEntries = 2048;

  #winValid = false;
  #winRing: RingSpec | null = null;
  #winSampler: BannerCloudsHeightSampler | null = null;
  #winCamCellI = 0;
  #winCamCellJ = 0;
  #winGridRadius = -1;
  #winProbeStep = 0;
  #winCircM = 0;
  #winHalfW = 0;
  #winWindDirS = 0;
  readonly #winPlumes: CachedSummitPlume[] = [];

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

  syncContext(ringKey: string): void {
    if (this.#ringIdentity !== ringKey) {
      this.#ringIdentity = ringKey;
      this.#hasScalarContext = false;
      this.#map.clear();
      this.#winValid = false;
    }
  }

  syncParams(
    seed: bigint | number,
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
      this.#generator = generator;
      this.#ends = ends;
      this.#bands = bands;
      this.#cellSize = cellSize;
      this.#minSummit = minSummitM;
      this.#minProm = minProminenceM;
      this.#windBucket = windBucket;
      this.#ringIdentity = '';
      this.#map.clear();
      this.#winValid = false;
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

  matchesWindow(
    ring: RingSpec,
    sampler: BannerCloudsHeightSampler,
    camCellI: number,
    camCellJ: number,
    gridRadius: number,
    probeStep: number,
    circM: number,
    halfW: number,
    windDirS: number,
  ): boolean {
    return (
      this.#winValid &&
      this.#winRing === ring &&
      this.#winSampler === sampler &&
      this.#winCamCellI === camCellI &&
      this.#winCamCellJ === camCellJ &&
      this.#winGridRadius === gridRadius &&
      this.#winProbeStep === probeStep &&
      this.#winCircM === circM &&
      this.#winHalfW === halfW &&
      this.#winWindDirS === windDirS
    );
  }

  beginWindow(): void {
    this.#winValid = false;
    this.#winPlumes.length = 0;
  }

  addWindowPlume(plume: CachedSummitPlume): void {
    this.#winPlumes.push(plume);
  }

  finishWindow(
    ring: RingSpec,
    sampler: BannerCloudsHeightSampler,
    camCellI: number,
    camCellJ: number,
    gridRadius: number,
    probeStep: number,
    circM: number,
    halfW: number,
    windDirS: number,
  ): void {
    this.#winValid = true;
    this.#winRing = ring;
    this.#winSampler = sampler;
    this.#winCamCellI = camCellI;
    this.#winCamCellJ = camCellJ;
    this.#winGridRadius = gridRadius;
    this.#winProbeStep = probeStep;
    this.#winCircM = circM;
    this.#winHalfW = halfW;
    this.#winWindDirS = windDirS;
  }

  get windowPlumes(): readonly CachedSummitPlume[] {
    return this.#winPlumes;
  }

  get(key: number): CachedSummitPlume | undefined {
    return this.#map.get(key);
  }

  set(key: number, value: CachedSummitPlume): void {
    if (this.#map.size >= this.#maxEntries) {
      this.#map.clear();
    }
    this.#map.set(key, value);
  }

  clear(): void {
    this.#map.clear();
    this.#ringIdentity = '';
    this.#hasScalarContext = false;
    this.#winValid = false;
    this.#winPlumes.length = 0;
  }

  get size(): number {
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

  const rawCell = opts.cellSizeM;
  const cellSize =
    typeof rawCell === 'number' && Number.isFinite(rawCell) && rawCell >= 16
      ? rawCell
      : BANNER_CLOUDS_CELL_SIZE_M;
  const rawRadius = opts.gridRadius;
  const gridRadius =
    typeof rawRadius === 'number' && Number.isFinite(rawRadius)
      ? Math.max(1, Math.min(20, Math.floor(rawRadius)))
      : BANNER_CLOUDS_GRID_RADIUS;
  const outCapacity = Math.floor(out.length / BANNER_CLOUDS_INSTANCE_FLOATS);
  const rawMax = opts.maxInstances;
  const reqMax =
    typeof rawMax === 'number' && Number.isFinite(rawMax)
      ? Math.max(0, Math.floor(rawMax))
      : BANNER_CLOUDS_MAX_INSTANCES;
  const maxInstances = Math.min(reqMax, outCapacity);
  if (maxInstances <= 0) {
    return writeBannerCloudsResult(
      cache.result,
      'no-summits',
      0,
      false,
      0,
      wind.speedMps,
      wind.dirS,
      wind.dirU,
    );
  }
  const rawProbe = opts.probeStepM;
  const probeStep =
    typeof rawProbe === 'number' && Number.isFinite(rawProbe) && rawProbe > 0
      ? rawProbe
      : Math.max(24, cellSize * 0.34);
  const minSummitM = finiteOr(opts.minSummitM, BANNER_CLOUDS_MIN_SUMMIT_M);
  const minProminenceM = finiteOr(opts.minProminenceM, BANNER_CLOUDS_MIN_PROMINENCE_M);
  const offsets = cache.getOffsets(gridRadius);

  const circM = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const circCells = Math.max(1, Math.round(circM / cellSize));
  const seedLo = seedLow32(ring.seed);
  const windBucket = Math.round(wind.dirRad * 100);
  cache.syncParams(
    ring.seed ?? 0n,
    ring.generator ?? '',
    ring.ends ?? 'rim',
    ring.bands ?? 0,
    cellSize,
    minSummitM,
    minProminenceM,
    windBucket,
  );

  const camCellI = Math.floor(floorMod(camAbsS, circM) / cellSize);
  const camCellJ = Math.floor(camU / cellSize);
  const maxDistM = cellSize * (gridRadius + 1.2);
  const airFactor = clamp((density - BANNER_CLOUDS_VACUUM_DENSITY) / 0.98, 0.25, 1.0);
  const windScale = clamp((wind.speedMps - BANNER_CLOUDS_MIN_WIND_MPS) / 10.0, 0.2, 1.4);

  if (
    cache.matchesWindow(
      ring,
      sampler,
      camCellI,
      camCellJ,
      gridRadius,
      probeStep,
      circM,
      halfW,
      wind.dirS,
    )
  ) {
    const plumes = cache.windowPlumes;
    let visibleCount = 0;
    const maxDist2 = maxDistM * maxDistM;
    for (let i = 0; i < plumes.length && visibleCount < maxInstances; i++) {
      const entry = plumes[i];
      if (!entry) continue;
      const ds = shortestDeltaS(entry.sPeak, camAbsS, circM);
      const du = entry.uPeak - camU;
      if (ds * ds + du * du > maxDist2) continue;

      const base = visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS;
      const scaledLength = entry.lengthM * clamp(0.7 + windScale * 0.35, 0.75, 1.35);
      const finalOpacity = clamp(entry.opacity * airFactor * strength, 0, 1);

      out[base + 0] = ds;
      out[base + 1] = du;
      out[base + 2] = entry.hPeak - 5.0;
      out[base + 3] = finalOpacity;
      out[base + 4] = wind.dirS;
      out[base + 5] = wind.dirU;
      out[base + 6] = scaledLength;
      out[base + 7] = entry.heightM;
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
      true,
      0,
      wind.speedMps,
      wind.dirS,
      wind.dirU,
    );
  }

  let visibleCount = 0;
  let probesThisFrame = 0;
  let allHits = true;
  let stoppedEarly = false;
  cache.beginWindow();

  const pairCount = offsets.length >> 1;
  for (let idx = 0; idx < pairCount; idx++) {
    if (visibleCount >= maxInstances) {
      stoppedEarly = true;
      break;
    }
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
    cache.addWindowPlume(entry);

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

  if (!stoppedEarly) {
    cache.finishWindow(
      ring,
      sampler,
      camCellI,
      camCellJ,
      gridRadius,
      probeStep,
      circM,
      halfW,
      wind.dirS,
    );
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
