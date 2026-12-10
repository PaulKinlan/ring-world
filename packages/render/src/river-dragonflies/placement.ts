// Deterministic sunlit wetland & riverbank iridescent dragonfly darter placement
// (`?flags=river-dragonflies`, order 386 = PASS_ORDER.clouds + 76).
// Wrap-safe 16 m riverbank grid (`~105 m` radius) with warm-frame `0`-probe cell & AGL caches,
// zero per-frame heap allocations, shoreline/wetland margin detection (`-2.5 m <= h <= +3.5 m`
// with adjacent water & emergent bank, hovering `0.3-4.5 m` above sunlit shallows & reeds),
// celebrating `braided-delta-v1`, `karst-towers-v1`, `cloud-forest-v1`, `terraced-garden-v1`,
// and lush Ringworld/O'Neill river margins; strictly excluding deep open ocean, dry uplands
// (`h > 3.5 m`), barren/arid/glacial biomes (`glacial-icecap-v1`, `desert-dunes-v1`,
// `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`), frigid stars (`luminositySun < 0.25`),
// night (`sunElevRad < 0.08`), airless (`<= 0.02`), wrecked, high altitude (`AGL > 38 m`), and
// O'Neill Option B glass window strips (even `6` & odd `3` bands, `1.5%` margin checked at cell
// center, dragonfly anchor & dart excursion).
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating sunlit wetland & riverbank iridescent dragonfly darters. */
export const RIVER_DRAGONFLIES_FLAG = 'river-dragonflies';

/** Pass order (386): strictly after sea-smoke (385), well before post (400). */
export const RIVER_DRAGONFLIES_PASS_ORDER = PASS_ORDER.clouds + 76;

/** Maximum concurrent instanced river dragonflies drawn in 1 single instanced draw call. */
export const RIVER_DRAGONFLIES_MAX_INSTANCES = 144;

/** Quality-tier instance caps (`low` / `high`). */
export const RIVER_DRAGONFLIES_CAPS = {
  low: 64,
  high: RIVER_DRAGONFLIES_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const RIVER_DRAGONFLIES_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const RIVER_DRAGONFLIES_INSTANCE_BYTES = RIVER_DRAGONFLIES_INSTANCE_FLOATS * 4;

/** Wrap-safe riverbank probe cell size (metres). */
export const RIVER_DRAGONFLIES_CELL_M = 16;

/** Half-width of local cell window around camera (`±7` cells = `~112 m` radius). */
export const RIVER_DRAGONFLIES_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible dragonfly darters (metres). */
export const RIVER_DRAGONFLIES_MAX_RADIUS_M = 105;

/** Shallow shoreline & emergent riverbank elevation band (metres relative to sea level). */
export const RIVER_DRAGONFLIES_MIN_H_M = -2.5;
export const RIVER_DRAGONFLIES_MAX_H_M = 3.5;

/** Maximum camera height above ground/water level (AGL, metres) before fast-skip with 0 draws. */
export const RIVER_DRAGONFLIES_MAX_AGL_M = 38;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const RIVER_DRAGONFLIES_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const RIVER_DRAGONFLIES_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const RIVER_DRAGONFLIES_FROZEN_TIME_S = 12.4;

/** WCAG-calm HDR per-channel ceiling (`<= 0.55`). */
export const RIVER_DRAGONFLIES_HDR_CAP = 0.55;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Barren, frozen, arid, or volcanic generators strictly excluded with 0 draws. */
const BARREN_BIOME_GENERATORS = new Set<string>([
  'glacial-icecap-v1',
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

/** Wetland & riverbank generators celebrated with denser dragonfly darter patrols. */
const WETLAND_RICH_GENERATORS = new Set<string>([
  'braided-delta-v1',
  'karst-towers-v1',
  'cloud-forest-v1',
  'terraced-garden-v1',
  'oneill-banded-v1',
  'ring-v1',
]);

export type RiverDragonfliesSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'barren-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-riverbanks'
  | 'zero-viewport';

export interface RiverDragonfliesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: RiverDragonfliesSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type RiverDragonfliesHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default terrain/water height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultRiverDragonfliesHeightSampler(
  ring: RingSpec,
  absS: number,
  u: number,
): number {
  const ts0 = Math.floor(absS / TILE_BASE_M);
  const sOff = absS - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOff, u, 0);
}

const MASK64 = (1n << 64n) - 1n;

function mix64(x: bigint): bigint {
  let z = (x + 0x9e3779b97f4a7c15n) & MASK64;
  z = ((z ^ (z >> 30n)) * 0xbf58476d1ce4e5b9n) & MASK64;
  z = ((z ^ (z >> 27n)) * 0x94d049bb133111ebn) & MASK64;
  return (z ^ (z >> 31n)) & MASK64;
}

function u01(h: bigint): number {
  return Number((h >> 11n) & 0x1fffffffffffffn) / 9007199254740992;
}

function wrapDeltaS(fromS: number, toS: number, circumferenceM: number): number {
  let d = floorMod(toS - fromS, circumferenceM);
  if (d > 0.5 * circumferenceM) d -= circumferenceM;
  return d;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * Returns the number of O'Neill Option B alternating `(land + window)` strip pairs for `ring`:
 * explicit `bands >= 2` (even or odd) via `windowBandPairCount`, or `3` for defaulted capped
 * `oneill-banded-v1` cylinders with omitted/non-finite `bands`; `0` for Option A (`bands <= 1`)
 * or open rings.
 */
export function riverDragonfliesOneillBandPairCount(ring: RingSpec): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const gen = (ring.generator ?? '').trim().toLowerCase();
  if (gen === 'oneill-banded-v1' && (ring.bands === undefined || !Number.isFinite(ring.bands))) {
    return 3;
  }
  return 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  const f = floorMod(sNorm, 1);
  return floorMod(f * pairs, 1) >= 0.5;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps'` with explicit `bands >= 2`
 * or defaulted `oneill-banded-v1`).
 */
export function isRiverDragonfliesInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = riverDragonfliesOneillBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(absSM)) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isWindowStripPhase(sNorm, pairs) ||
    isWindowStripPhase(floorMod(sNorm - margin, 1), pairs) ||
    isWindowStripPhase(floorMod(sNorm + margin, 1), pairs)
  );
}

/**
 * Zero-allocation multi-tile wrapper around `isRiverDragonfliesInOneillWindow` accepting any
 * `RingPos`-like `{ ts0, s }` coordinate.
 */
export function isRiverDragonfliesPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = riverDragonfliesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const rawAbsS = safeTs0 * TILE_BASE_M + safeS;
  if (!Number.isFinite(rawAbsS)) return false;
  return isRiverDragonfliesInOneillWindow(ring, rawAbsS);
}

/**
 * Evaluates static world-level skip reason before any terrain sampling or GPU buffer work.
 */
export function riverDragonfliesStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): RiverDragonfliesSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (!Number.isFinite(airDensity) || airDensity <= RIVER_DRAGONFLIES_MIN_AIR_DENSITY) {
    return 'airless';
  }
  const generatorId = (ring.generator ?? '').trim().toLowerCase();
  if (BARREN_BIOME_GENERATORS.has(generatorId)) return 'barren-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (!Number.isFinite(lum) || lum < RIVER_DRAGONFLIES_MIN_LUMINOSITY_SUN) return 'barren-biome';
  return 'none';
}

export interface RiverDragonflyRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Hover elevation above sea level (m, strictly 0.3..4.5 m above local bank/water). */
  hoverHM: number;
  /** Piecewise dart span distance along riverbank (m). */
  dartSpanM: number;
  /** Unit dart direction along the sunlit shoreline/channel. */
  dartDirS: number;
  dartDirU: number;
  /** Dragonfly wingspan (m). */
  wingspanM: number;
  /** Normalized cycle phase [0, 1). */
  phase: number;
  /** Hover-and-dart cycle frequency (Hz, ~0.26..0.42 Hz). */
  dartFreqHz: number;
  /** Iridescent palette blend: 0 = metallic emerald-teal, 1 = electric cobalt-blue. */
  paletteMix: number;
}

const MAX_CACHED_DRAGONFLIES = RIVER_DRAGONFLIES_MAX_INSTANCES * 2;

export interface RiverDragonfliesScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached dragonfly records for warm-frame 0-probe packing. */
  readonly records: RiverDragonflyRecord[];
  /** Number of valid cached dragonfly records. */
  recordCount: number;
  /** Last ring/world fingerprint for cache invalidation. */
  cacheKey: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Last cached camera ground/water height (m) for warm-frame 0-probe AGL checks. */
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local riverbank cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** Preallocated return slot so packRiverDragonfliesInto performs 0 heap allocations. */
  readonly result: PackRiverDragonfliesResult;
  cacheSeed: bigint | number;
  cacheCirc: number;
  cacheWidth: number;
  cacheEnds: string;
  cacheBands: number;
  cacheGen: string;
  cacheCond: string;
  cacheGroundSeed: bigint | number;
  cacheGroundCirc: number;
  cacheGroundWidth: number;
  cacheGroundEnds: string;
  cacheGroundBands: number;
  cacheGroundGen: string;
  cacheGroundCond: string;
}

export function createRiverDragonfliesScratch(): RiverDragonfliesScratch {
  const records: RiverDragonflyRecord[] = new Array(MAX_CACHED_DRAGONFLIES);
  for (let i = 0; i < MAX_CACHED_DRAGONFLIES; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      hoverHM: 1.5,
      dartSpanM: 3.2,
      dartDirS: 1,
      dartDirU: 0,
      wingspanM: 0.28,
      phase: 0,
      dartFreqHz: 0.32,
      paletteMix: 0,
    };
  }
  return {
    packed: new Float32Array(RIVER_DRAGONFLIES_MAX_INSTANCES * RIVER_DRAGONFLIES_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheKey: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: new Int32Array(MAX_CACHED_DRAGONFLIES),
    sortDistSq: new Float32Array(MAX_CACHED_DRAGONFLIES),
    result: { visibleCount: 0, cacheHit: false, skipReason: 'none' },
    cacheSeed: 0,
    cacheCirc: Number.NaN,
    cacheWidth: Number.NaN,
    cacheEnds: '',
    cacheBands: 0,
    cacheGen: '',
    cacheCond: '',
    cacheGroundSeed: 0,
    cacheGroundCirc: Number.NaN,
    cacheGroundWidth: Number.NaN,
    cacheGroundEnds: '',
    cacheGroundBands: 0,
    cacheGroundGen: '',
    cacheGroundCond: '',
  };
}

export interface PackRiverDragonfliesResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: RiverDragonfliesSkipReason;
}

function matchesRingCellCache(scratch: RiverDragonfliesScratch, ring: RingSpec): boolean {
  const bandPairs = riverDragonfliesOneillBandPairCount(ring);
  const normGen = (ring.generator ?? '').trim().toLowerCase();
  return (
    scratch.cacheSeed === ring.seed &&
    scratch.cacheCirc === ring.circumferenceM &&
    scratch.cacheWidth === ring.widthM &&
    scratch.cacheEnds === (ring.ends ?? '') &&
    scratch.cacheBands === bandPairs &&
    scratch.cacheGen === normGen &&
    scratch.cacheCond === (ring.condition ?? '')
  );
}

function matchesRingGroundCache(scratch: RiverDragonfliesScratch, ring: RingSpec): boolean {
  const bandPairs = riverDragonfliesOneillBandPairCount(ring);
  const normGen = (ring.generator ?? '').trim().toLowerCase();
  return (
    scratch.cacheGroundSeed === ring.seed &&
    scratch.cacheGroundCirc === ring.circumferenceM &&
    scratch.cacheGroundWidth === ring.widthM &&
    scratch.cacheGroundEnds === (ring.ends ?? '') &&
    scratch.cacheGroundBands === bandPairs &&
    scratch.cacheGroundGen === normGen &&
    scratch.cacheGroundCond === (ring.condition ?? '')
  );
}

function writePackResult(
  scratch: RiverDragonfliesScratch,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: RiverDragonfliesSkipReason,
): PackRiverDragonfliesResult {
  scratch.result.visibleCount = visibleCount;
  scratch.result.cacheHit = cacheHit;
  scratch.result.skipReason = skipReason;
  return scratch.result;
}

/**
 * Resolves camera AGL (metres above local water/bank level) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 4 m` horizontally or ring changes).
 */
export function resolveRiverDragonfliesAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: RiverDragonfliesScratch,
  heightSampler: RiverDragonfliesHeightSampler = defaultRiverDragonfliesHeightSampler,
): number {
  if (!Number.isFinite(camAbsS) || !Number.isFinite(camU) || !Number.isFinite(camHM)) {
    return Number.POSITIVE_INFINITY;
  }
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || !matchesRingGroundCache(scratch, ring);
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 16) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheCamGroundValid = true;
    scratch.cacheGroundSeed = ring.seed;
    scratch.cacheGroundCirc = ring.circumferenceM;
    scratch.cacheGroundWidth = ring.widthM;
    scratch.cacheGroundEnds = ring.ends ?? '';
    scratch.cacheGroundBands = riverDragonfliesOneillBandPairCount(ring);
    scratch.cacheGroundGen = (ring.generator ?? '').trim().toLowerCase();
    scratch.cacheGroundCond = ring.condition ?? '';
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes sunlit shallow shorelines & riverbanks (`-2.5 m <= h <= +3.5 m` with adjacent water and
 * emergent land margin) in the wrap-safe `16 m` local cell window, caches dragonfly darter records,
 * and packs up to `cap` visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packRiverDragonfliesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: RiverDragonfliesScratch,
  heightSampler: RiverDragonfliesHeightSampler = defaultRiverDragonfliesHeightSampler,
): PackRiverDragonfliesResult {
  const staticSkip = riverDragonfliesStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writePackResult(scratch, 0, false, staticSkip);
  }

  const aglM = resolveRiverDragonfliesAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > RIVER_DRAGONFLIES_MAX_AGL_M) {
    return writePackResult(scratch, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return writePackResult(scratch, 0, false, 'no-riverbanks');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / RIVER_DRAGONFLIES_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / RIVER_DRAGONFLIES_CELL_M);

  const cacheHit =
    scratch.cacheValid &&
    matchesRingCellCache(scratch, ring) &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    const normGen = (ring.generator ?? '').trim().toLowerCase();
    scratch.cacheSeed = ring.seed;
    scratch.cacheCirc = ring.circumferenceM;
    scratch.cacheWidth = ring.widthM;
    scratch.cacheEnds = ring.ends ?? '';
    scratch.cacheBands = riverDragonfliesOneillBandPairCount(ring);
    scratch.cacheGen = normGen;
    scratch.cacheCond = ring.condition ?? '';
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 24);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x5851f42d4c957f2dn) & MASK64;
    const probeStep = 12.0;
    const invTwoStep = 1 / (2 * probeStep);
    const isWetlandRich = WETLAND_RICH_GENERATORS.has(normGen) || normGen === '';
    const spawnThreshold = isWetlandRich ? 0.82 : 0.66;
    const maxPerCell = isWetlandRich ? 4 : 3;

    const r = RIVER_DRAGONFLIES_CELL_RADIUS;
    for (
      let ringDist = 0;
      ringDist <= r && scratch.recordCount < MAX_CACHED_DRAGONFLIES;
      ringDist++
    ) {
      for (
        let dcu = -ringDist;
        dcu <= ringDist && scratch.recordCount < MAX_CACHED_DRAGONFLIES;
        dcu++
      ) {
        for (
          let dcs = -ringDist;
          dcs <= ringDist && scratch.recordCount < MAX_CACHED_DRAGONFLIES;
          dcs++
        ) {
          if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
          if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;

          const cu = camCellU + dcu;
          const cellCenterU = (cu + 0.5) * RIVER_DRAGONFLIES_CELL_M;
          if (Math.abs(cellCenterU) > uLimit) continue;

          const cs = floorMod(camCellS + dcs, cellsAround);
          const cellCenterS = (cs + 0.5) * actualCellS;
          if (isRiverDragonfliesInOneillWindow(ring, cellCenterS)) continue;

          const hCell = mix64(
            seedBig ^
              (BigInt(cs) * 0x9e3779b185ebca87n) ^
              (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
          );
          if (u01(hCell) > spawnThreshold) continue;

          const hC = heightSampler(ring, cellCenterS, cellCenterU);
          if (
            !Number.isFinite(hC) ||
            hC < RIVER_DRAGONFLIES_MIN_H_M ||
            hC > RIVER_DRAGONFLIES_MAX_H_M
          ) {
            continue;
          }

          const hSP = heightSampler(
            ring,
            floorMod(cellCenterS + probeStep, circumferenceM),
            cellCenterU,
          );
          const hSM = heightSampler(
            ring,
            floorMod(cellCenterS - probeStep, circumferenceM),
            cellCenterU,
          );
          const hUP = heightSampler(ring, cellCenterS, cellCenterU + probeStep);
          const hUM = heightSampler(ring, cellCenterS, cellCenterU - probeStep);
          if (
            !Number.isFinite(hSP) ||
            !Number.isFinite(hSM) ||
            !Number.isFinite(hUP) ||
            !Number.isFinite(hUM)
          ) {
            continue;
          }

          // Require genuine shoreline / wetland margin: adjacent water AND emergent bank.
          const minH = Math.min(hC, hSP, hSM, hUP, hUM);
          const maxH = Math.max(hC, hSP, hSM, hUP, hUM);
          if (minH > 0.35 || maxH < 0.0) continue;

          // Align dart direction tangent to the local shoreline contour.
          const gradS = (hSP - hSM) * invTwoStep;
          const gradU = (hUP - hUM) * invTwoStep;
          const gradLen = Math.hypot(gradS, gradU);
          const baseTanS = gradLen > 1e-4 ? -gradU / gradLen : 1;
          const baseTanU = gradLen > 1e-4 ? gradS / gradLen : 0;

          const countInCell = 2 + Math.floor(u01(mix64(hCell ^ 0x41n)) * (maxPerCell - 1));
          const surfaceBase = Math.max(0, hC);

          for (let b = 0; b < countInCell && scratch.recordCount < MAX_CACHED_DRAGONFLIES; b++) {
            const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
            const offS = (u01(mix64(hB ^ 0x01n)) - 0.5) * actualCellS * 0.78;
            const offU = (u01(mix64(hB ^ 0x02n)) - 0.5) * RIVER_DRAGONFLIES_CELL_M * 0.78;
            const bugS = floorMod(cellCenterS + offS, circumferenceM);
            const bugU = cellCenterU + offU;
            if (Math.abs(bugU) > uLimit) continue;

            const dartSpan = 2.0 + u01(mix64(hB ^ 0x03n)) * 3.2; // 2.0..5.2 m sharp dart span
            // Keep anchor AND darting patrol span strictly clear of O'Neill Option B glass strips.
            if (
              isRiverDragonfliesInOneillWindow(ring, bugS) ||
              isRiverDragonfliesInOneillWindow(ring, floorMod(bugS + dartSpan, circumferenceM)) ||
              isRiverDragonfliesInOneillWindow(ring, floorMod(bugS - dartSpan, circumferenceM))
            ) {
              continue;
            }

            // Slight angle variation around shoreline tangent
            const jitterAng = (u01(mix64(hB ^ 0x04n)) - 0.5) * 0.9;
            const ca = Math.cos(jitterAng);
            const sa = Math.sin(jitterAng);
            const dirS = baseTanS * ca - baseTanU * sa;
            const dirU = baseTanS * sa + baseTanU * ca;

            // Hover strictly 0.45..4.20 m above water/bank (+-0.15 m poise -> 0.3..4.5 m)
            const liftM = 0.45 + u01(mix64(hB ^ 0x05n)) * 3.75;

            const rec = scratch.records[scratch.recordCount++];
            if (!rec) break;
            rec.absS = bugS;
            rec.u = bugU;
            rec.hoverHM = surfaceBase + liftM;
            rec.dartSpanM = dartSpan;
            rec.dartDirS = dirS;
            rec.dartDirU = dirU;
            rec.wingspanM = 0.24 + u01(mix64(hB ^ 0x06n)) * 0.14;
            rec.phase = u01(mix64(hB ^ 0x07n));
            rec.dartFreqHz = 0.26 + u01(mix64(hB ^ 0x08n)) * 0.16;
            rec.paletteMix = u01(mix64(hB ^ 0x09n));
          }
        }
      }
    }
  }

  if (scratch.recordCount === 0) {
    return writePackResult(scratch, 0, cacheHit, 'no-riverbanks');
  }

  const maxR = RIVER_DRAGONFLIES_MAX_RADIUS_M;
  const maxRSq = maxR * maxR;
  let candidateCount = 0;

  for (let i = 0; i < scratch.recordCount; i++) {
    const rec = scratch.records[i];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dSq = ds * ds + du * du;
    if (dSq > maxRSq) continue;
    scratch.sortIdx[candidateCount] = i;
    scratch.sortDistSq[candidateCount] = dSq;
    candidateCount++;
  }

  if (candidateCount === 0) {
    return writePackResult(scratch, 0, cacheHit, 'no-riverbanks');
  }

  const cap = RIVER_DRAGONFLIES_CAPS[quality];
  const visibleCount = Math.min(candidateCount, cap);

  if (candidateCount > cap) {
    for (let i = 0; i < visibleCount; i++) {
      let best = i;
      let bestD = scratch.sortDistSq[i] ?? Number.POSITIVE_INFINITY;
      for (let j = i + 1; j < candidateCount; j++) {
        const d = scratch.sortDistSq[j] ?? Number.POSITIVE_INFINITY;
        if (d < bestD) {
          bestD = d;
          best = j;
        }
      }
      if (best !== i) {
        const ti = scratch.sortIdx[i] ?? 0;
        scratch.sortIdx[i] = scratch.sortIdx[best] ?? 0;
        scratch.sortIdx[best] = ti;
        const td = scratch.sortDistSq[i] ?? 0;
        scratch.sortDistSq[i] = bestD;
        scratch.sortDistSq[best] = td;
      }
    }
  }

  const packed = scratch.packed;
  for (let i = 0; i < visibleCount; i++) {
    const idx = scratch.sortIdx[i] ?? 0;
    const rec = scratch.records[idx];
    if (!rec) continue;
    const ds = wrapDeltaS(camAbsS, rec.absS, circumferenceM);
    const du = rec.u - camU;
    const dist = Math.sqrt(scratch.sortDistSq[i] ?? ds * ds + du * du);
    const nearFade = smoothstep(1.0, 4.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.65, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * RIVER_DRAGONFLIES_INSTANCE_FLOATS;
    // vec4 posSpan: ds, du, hoverHM, dartSpanM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.hoverHM;
    packed[base + 3] = rec.dartSpanM;
    // vec4 dirWing: dartDirS, dartDirU, wingspanM, phase
    packed[base + 4] = rec.dartDirS;
    packed[base + 5] = rec.dartDirU;
    packed[base + 6] = rec.wingspanM;
    packed[base + 7] = rec.phase;
    // vec4 style: dartFreqHz, paletteMix, distFade, unused
    packed[base + 8] = rec.dartFreqHz;
    packed[base + 9] = rec.paletteMix;
    packed[base + 10] = distFade;
    packed[base + 11] = 0;
  }

  return writePackResult(scratch, visibleCount, cacheHit, 'none');
}
