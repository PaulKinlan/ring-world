// Deterministic dynamic-soaring pelagic albatross placement
// (`?flags=ocean-albatross`, order 393 = PASS_ORDER.clouds + 83).
// High-aspect-ratio white-and-slate pelagic seabirds dynamic-soaring smoothly `4-42 m` above
// open-ring ocean swells, fjords, lagoons & coastal archipelagos. Concentric outward
// wrap-safe `96 m` open-ocean grid (`h <= -2.0 m`, `~660 m` radius) with warm-frame `0`-probe
// cell & AGL caches, zero per-frame heap allocations, strict O'Neill Option B glass window-strip
// exclusion (explicit even/odd `bands >= 2` or defaulted `ends: 'caps'` + `oneill-banded-v1`,
// `1.5%` margin checked at cell center, orbit center & `±glideSpanM` so recessed `-8 m` glass
// strips never spawn seabirds), and strict `0`-draw / `0`-`writeBuffer` skips on inactive,
// night (`sunElevRad < 0.08`), arid/volcanic (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
// `volcanic-caldera-v1`, or `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, high-altitude
// (`AGL > 320 m`), no-ocean, or zero-viewport.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating dynamic-soaring pelagic albatross. */
export const OCEAN_ALBATROSS_FLAG = 'ocean-albatross';

/** Pass order (393): strictly after caldera-glow (392), well before post (400). */
export const OCEAN_ALBATROSS_PASS_ORDER = PASS_ORDER.clouds + 83;

/** Maximum concurrent instanced pelagic albatross drawn in 1 single instanced draw call. */
export const OCEAN_ALBATROSS_MAX_INSTANCES = 80;

/** Quality-tier instance caps (`low` / `high`). */
export const OCEAN_ALBATROSS_CAPS = {
  low: 36,
  high: OCEAN_ALBATROSS_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const OCEAN_ALBATROSS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const OCEAN_ALBATROSS_INSTANCE_BYTES = OCEAN_ALBATROSS_INSTANCE_FLOATS * 4;

/** Wrap-safe open-ocean probe cell size (metres). */
export const OCEAN_ALBATROSS_CELL_M = 96;

/** Half-width of local cell window around camera (`±7` cells = `~672 m` radius). */
export const OCEAN_ALBATROSS_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible pelagic albatross (metres). */
export const OCEAN_ALBATROSS_MAX_RADIUS_M = 660;

/** Maximum seafloor height (metres) for open ocean swells, fjords & lagoons (`h <= -2.0 m`). */
export const OCEAN_ALBATROSS_MAX_SEAFLOOR_H_M = -2.0;

/** Maximum camera height above ground/sea level (AGL, metres) before fast-skip with 0 draws. */
export const OCEAN_ALBATROSS_MAX_AGL_M = 320;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const OCEAN_ALBATROSS_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const OCEAN_ALBATROSS_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const OCEAN_ALBATROSS_FROZEN_TIME_S = 19.6;

/** WCAG-calm HDR linear radiance ceiling (`OA_HDR_CAP <= 0.48`). */
export const OCEAN_ALBATROSS_HDR_CAP = 0.48;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Arid & volcanic generators strictly excluded with 0 draws. */
const ARID_VOLCANIC_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'volcanic-caldera-v1',
]);

/** Pelagic & coastal-swell generators celebrated with fuller albatross flights. */
const PELAGIC_RICH_GENERATORS = new Set<string>([
  'ring-v1',
  'coral-atoll-v1',
  'alpine-fjord-v1',
  'bioluminescent-fjords-v1',
  'glacial-lagoons-v1',
  'braided-delta-v1',
  'archipelago-v1',
]);

export type OceanAlbatrossSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'arid-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-ocean'
  | 'zero-viewport';

export interface OceanAlbatrossPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: OceanAlbatrossSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable signed bathymetry/terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type OceanAlbatrossHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default ocean/terrain height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultOceanAlbatrossHeightSampler(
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
 * Returns the number of alternating `(land, window)` band pairs on an O'Neill Option B cylinder:
 * - Open rings (`ends !== 'caps'`) and Option A (`bands <= 1`) return `0`.
 * - Explicit even `bands` (`6 -> 3`, `4 -> 2`, `2 -> 1`) and odd `bands` (`3 -> 3`) normalize cleanly.
 * - Defaulted Option B (`ends === 'caps'` with omitted/non-finite `bands` and
 *   `generator === 'oneill-banded-v1'`) returns `3` (`3L + 3W`).
 */
export function oceanAlbatrossOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  if (typeof ring.bands === 'number' && Number.isFinite(ring.bands)) {
    const rounded = Math.round(ring.bands);
    if (rounded <= 1) return 0;
    return rounded % 2 === 0 ? rounded / 2 : rounded;
  }
  return (ring.generator ?? '').trim().toLowerCase() === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`bands >= 2` or defaulted `oneill-banded-v1`).
 */
export function isOceanAlbatrossInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
): boolean {
  const pairs = oceanAlbatrossOneillBandPairCount(ring);
  if (pairs <= 0 || !ring) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  const isStrip = (sn: number): boolean => floorMod(floorMod(sn, 1) * pairs, 1) >= 0.5;
  return isStrip(sNorm) || isStrip(sNorm - margin) || isStrip(sNorm + margin);
}

/**
 * Multi-tile overload checking whether a `RingPos` (`ts0 * TILE_BASE_M + s`) falls in an O'Neill
 * Option B glass window strip.
 */
export function isOceanAlbatrossPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  const rawAbsS = absS(pos);
  if (!Number.isFinite(rawAbsS)) return false;
  return isOceanAlbatrossInOneillWindow(ring, rawAbsS);
}

/**
 * Evaluates static world-level skip reason before any ocean sampling or GPU buffer work.
 */
export function oceanAlbatrossStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): OceanAlbatrossSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = Number.isFinite(ring.atmosphere?.density) ? ring.atmosphere.density : 1;
  if (airDensity <= OCEAN_ALBATROSS_MIN_AIR_DENSITY) return 'airless';
  const generatorId = (ring.generator ?? '').trim().toLowerCase();
  if (ARID_VOLCANIC_GENERATORS.has(generatorId)) return 'arid-biome';
  const lum = Number.isFinite(ring.star?.luminositySun) ? ring.star.luminositySun : 1;
  if (lum < OCEAN_ALBATROSS_MIN_LUMINOSITY_SUN) return 'arid-biome';
  const oceanFrac = Number.isFinite(ring.oceanFraction) ? ring.oceanFraction : 0;
  if (oceanFrac <= 0.005) return 'no-ocean';
  return 'none';
}

export interface OceanAlbatrossRecord {
  /** S-curve soaring center absolute circumferential coordinate (m). */
  absS: number;
  /** S-curve soaring center cross-ring coordinate (m). */
  u: number;
  /** Mean dynamic-soaring altitude above sea level (m, 10..32 m). */
  meanAltHM: number;
  /** Sweeping S-curve horizontal glide span (m, 36..78 m). */
  glideSpanM: number;
  /** Vertical dynamic-soaring swell-skim climb/dip amplitude (m, 4..10 m -> strictly 4..42 m). */
  diveAmpM: number;
  /** High-aspect-ratio slender albatross wingspan (m, 2.6..3.6 m). */
  wingspanM: number;
  /** Normalized soaring phase [0, 1). */
  phase: number;
  /** Signed soaring angular speed (rad/s, ±0.20..0.34). */
  soarSpeed: number;
  /** Unit wind-axis alignment S/U along the S-curve trajectory. */
  axisS: number;
  axisU: number;
  /** Plumage variant [0, 1) (0 = snowy wandering albatross, 1 = dark-mantled black-browed). */
  variant: number;
}

const MAX_CACHED_ALBATROSS = OCEAN_ALBATROSS_MAX_INSTANCES * 2;

export interface OceanAlbatrossScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached seabird records for warm-frame 0-probe packing. */
  readonly records: OceanAlbatrossRecord[];
  /** Number of valid cached seabird records. */
  recordCount: number;
  /** Scalar ring fingerprint for warm-frame 0-probe cell cache validation. */
  cacheSeed: bigint;
  cacheCircM: number;
  cacheWidthM: number;
  cacheEnds: string;
  cacheBands: number;
  cacheGen: string;
  cacheCond: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Scalar ring fingerprint & camera surface height (m) for warm-frame 0-probe AGL checks. */
  cacheGroundSeed: bigint;
  cacheGroundCircM: number;
  cacheGroundWidthM: number;
  cacheGroundEnds: string;
  cacheGroundBands: number;
  cacheGroundGen: string;
  cacheGroundCond: string;
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local ocean cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** Preallocated return object reused across frames (zero per-frame heap allocs). */
  readonly result: PackOceanAlbatrossResult;
}

export function createOceanAlbatrossScratch(): OceanAlbatrossScratch {
  const records: OceanAlbatrossRecord[] = new Array(MAX_CACHED_ALBATROSS);
  for (let i = 0; i < MAX_CACHED_ALBATROSS; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      meanAltHM: 18,
      glideSpanM: 52,
      diveAmpM: 7,
      wingspanM: 3.1,
      phase: 0,
      soarSpeed: 0.25,
      axisS: 1,
      axisU: 0,
      variant: 0,
    };
  }
  return {
    packed: new Float32Array(OCEAN_ALBATROSS_MAX_INSTANCES * OCEAN_ALBATROSS_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheSeed: 0n,
    cacheCircM: Number.NaN,
    cacheWidthM: Number.NaN,
    cacheEnds: '',
    cacheBands: 0,
    cacheGen: '',
    cacheCond: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheGroundSeed: 0n,
    cacheGroundCircM: Number.NaN,
    cacheGroundWidthM: Number.NaN,
    cacheGroundEnds: '',
    cacheGroundBands: 0,
    cacheGroundGen: '',
    cacheGroundCond: '',
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: new Int32Array(MAX_CACHED_ALBATROSS),
    sortDistSq: new Float32Array(MAX_CACHED_ALBATROSS),
    result: { visibleCount: 0, cacheHit: false, skipReason: 'no-ocean' },
  };
}

export interface PackOceanAlbatrossResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: OceanAlbatrossSkipReason;
}

function writeOceanAlbatrossResult(
  out: PackOceanAlbatrossResult,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: OceanAlbatrossSkipReason,
): PackOceanAlbatrossResult {
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.skipReason = skipReason;
  return out;
}

function matchesCellCacheRing(scratch: OceanAlbatrossScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheSeed === ring.seed &&
    scratch.cacheCircM === ring.circumferenceM &&
    scratch.cacheWidthM === ring.widthM &&
    scratch.cacheEnds === (ring.ends ?? '') &&
    scratch.cacheBands === oceanAlbatrossOneillBandPairCount(ring) &&
    scratch.cacheGen === (ring.generator ?? '') &&
    scratch.cacheCond === (ring.condition ?? '')
  );
}

function matchesGroundCacheRing(scratch: OceanAlbatrossScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheGroundSeed === ring.seed &&
    scratch.cacheGroundCircM === ring.circumferenceM &&
    scratch.cacheGroundWidthM === ring.widthM &&
    scratch.cacheGroundEnds === (ring.ends ?? '') &&
    scratch.cacheGroundBands === oceanAlbatrossOneillBandPairCount(ring) &&
    scratch.cacheGroundGen === (ring.generator ?? '') &&
    scratch.cacheGroundCond === (ring.condition ?? '')
  );
}

/**
 * Resolves camera AGL (metres above local sea/ground surface) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 8 m` horizontally or ring changes).
 */
export function resolveOceanAlbatrossAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: OceanAlbatrossScratch,
  heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler,
): number {
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || !matchesGroundCacheRing(scratch, ring);
  if (!needsGroundProbe && Number.isFinite(circumferenceM) && circumferenceM > 0) {
    const ds = wrapDeltaS(scratch.cacheCamGroundS, camAbsS, circumferenceM);
    const du = camU - scratch.cacheCamGroundU;
    if (ds * ds + du * du > 64) {
      needsGroundProbe = true;
    }
  }
  if (needsGroundProbe) {
    const rawH = heightSampler(ring, camAbsS, camU);
    scratch.cacheCamGroundH = Number.isFinite(rawH) ? Math.max(0, rawH) : 0;
    scratch.cacheCamGroundS = camAbsS;
    scratch.cacheCamGroundU = camU;
    scratch.cacheGroundSeed = ring.seed;
    scratch.cacheGroundCircM = ring.circumferenceM;
    scratch.cacheGroundWidthM = ring.widthM;
    scratch.cacheGroundEnds = ring.ends ?? '';
    scratch.cacheGroundBands = oceanAlbatrossOneillBandPairCount(ring);
    scratch.cacheGroundGen = ring.generator ?? '';
    scratch.cacheGroundCond = ring.condition ?? '';
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes open-ocean swells, fjords & lagoons (`h <= -2.0 m`) in the concentric outward wrap-safe
 * `96 m` local cell window, caches dynamic-soaring albatross records, and packs up to `cap`
 * visible instances into `scratch.packed` with zero per-frame allocations.
 */
export function packOceanAlbatrossInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: OceanAlbatrossScratch,
  heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler,
): PackOceanAlbatrossResult {
  const staticSkip = oceanAlbatrossStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writeOceanAlbatrossResult(scratch.result, 0, false, staticSkip);
  }

  const safeCamAbsS = Number.isFinite(camAbsS) ? camAbsS : 0;
  const safeCamU = Number.isFinite(camU) ? camU : 0;
  const aglM = resolveOceanAlbatrossAglM(
    ring,
    safeCamAbsS,
    safeCamU,
    camHM,
    scratch,
    heightSampler,
  );
  if (!Number.isFinite(aglM) || aglM > OCEAN_ALBATROSS_MAX_AGL_M) {
    return writeOceanAlbatrossResult(scratch.result, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, false, 'no-ocean');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / OCEAN_ALBATROSS_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(safeCamAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(safeCamU / OCEAN_ALBATROSS_CELL_M);

  const cacheHit =
    scratch.cacheValid &&
    matchesCellCacheRing(scratch, ring) &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    scratch.cacheSeed = ring.seed;
    scratch.cacheCircM = ring.circumferenceM;
    scratch.cacheWidthM = ring.widthM;
    scratch.cacheEnds = ring.ends ?? '';
    scratch.cacheBands = oceanAlbatrossOneillBandPairCount(ring);
    scratch.cacheGen = ring.generator ?? '';
    scratch.cacheCond = ring.condition ?? '';
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 90);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x9e3779b97f4a7c15n) & MASK64;
    const probeStep = 18.0;
    const genId = (ring.generator ?? 'ring-v1').trim().toLowerCase();
    const isPelagicRich = PELAGIC_RICH_GENERATORS.has(genId) || genId === '';
    const spawnThreshold = isPelagicRich ? 0.68 : 0.5;
    const maxPerCell = isPelagicRich ? 3 : 2;

    const r = OCEAN_ALBATROSS_CELL_RADIUS;
    for (
      let ringDist = 0;
      ringDist <= r && scratch.recordCount < MAX_CACHED_ALBATROSS;
      ringDist++
    ) {
      for (
        let dcu = -ringDist;
        dcu <= ringDist && scratch.recordCount < MAX_CACHED_ALBATROSS;
        dcu++
      ) {
        for (
          let dcs = -ringDist;
          dcs <= ringDist && scratch.recordCount < MAX_CACHED_ALBATROSS;
          dcs++
        ) {
          if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
          if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;

          const cu = camCellU + dcu;
          const cellCenterU = (cu + 0.5) * OCEAN_ALBATROSS_CELL_M;
          if (Math.abs(cellCenterU) > uLimit) continue;

          const cs = floorMod(camCellS + dcs, cellsAround);
          const cellCenterS = (cs + 0.5) * actualCellS;
          // Exclude O'Neill Option B glass window strips BEFORE probing recessed -8 m glass!
          if (isOceanAlbatrossInOneillWindow(ring, cellCenterS)) continue;

          const hCell = mix64(
            seedBig ^
              (BigInt(cs) * 0x9e3779b185ebca87n) ^
              (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
          );
          if (u01(hCell) > spawnThreshold) continue;

          const jS = (u01(mix64(hCell ^ 0x11n)) - 0.5) * actualCellS * 0.62;
          const jU = (u01(mix64(hCell ^ 0x22n)) - 0.5) * OCEAN_ALBATROSS_CELL_M * 0.62;
          const orbitS = floorMod(cellCenterS + jS, circumferenceM);
          const orbitU = cellCenterU + jU;
          if (Math.abs(orbitU) > uLimit) continue;
          if (isOceanAlbatrossInOneillWindow(ring, orbitS)) continue;

          const hC = heightSampler(ring, orbitS, orbitU);
          if (!Number.isFinite(hC) || hC > OCEAN_ALBATROSS_MAX_SEAFLOOR_H_M) continue;

          // Verify surrounding open water so seabirds soar over true swells/lagoons/fjords.
          const hSP = heightSampler(ring, floorMod(orbitS + probeStep, circumferenceM), orbitU);
          const hSM = heightSampler(ring, floorMod(orbitS - probeStep, circumferenceM), orbitU);
          const hUP = heightSampler(ring, orbitS, orbitU + probeStep);
          const hUM = heightSampler(ring, orbitS, orbitU - probeStep);
          let waterNeighbors = 0;
          if (Number.isFinite(hSP) && hSP <= -1.5) waterNeighbors++;
          if (Number.isFinite(hSM) && hSM <= -1.5) waterNeighbors++;
          if (Number.isFinite(hUP) && hUP <= -1.5) waterNeighbors++;
          if (Number.isFinite(hUM) && hUM <= -1.5) waterNeighbors++;
          if (waterNeighbors < 3) continue;

          const baseGlideSpan = 36 + u01(mix64(hCell ^ 0x33n)) * 42; // 36..78 m S-curve span
          // Keep full ±glideSpanM strictly clear of O'Neill Option B glass window strips.
          if (
            isOceanAlbatrossInOneillWindow(
              ring,
              floorMod(orbitS + baseGlideSpan, circumferenceM),
            ) ||
            isOceanAlbatrossInOneillWindow(ring, floorMod(orbitS - baseGlideSpan, circumferenceM))
          ) {
            continue;
          }

          const cellAngle = u01(mix64(hCell ^ 0x44n)) * Math.PI * 2;
          const baseAxisS = Math.cos(cellAngle);
          const baseAxisU = Math.sin(cellAngle);
          const countInCell = 1 + Math.floor(u01(mix64(hCell ^ 0x55n)) * maxPerCell);
          const basePhase = u01(mix64(hCell ^ 0x66n));
          const baseDir = u01(mix64(hCell ^ 0x77n)) > 0.5 ? 1 : -1;

          for (let b = 0; b < countInCell && scratch.recordCount < MAX_CACHED_ALBATROSS; b++) {
            const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
            const birdGlideSpan = Math.min(
              78,
              Math.max(36, baseGlideSpan * (0.88 + u01(mix64(hB ^ 0x01n)) * 0.24)),
            );
            const birdS = floorMod(orbitS + (u01(mix64(hB ^ 0x02n)) - 0.5) * 28, circumferenceM);
            const birdU = orbitU + (u01(mix64(hB ^ 0x03n)) - 0.5) * 28;
            if (Math.abs(birdU) > uLimit) continue;
            if (
              isOceanAlbatrossInOneillWindow(ring, birdS) ||
              isOceanAlbatrossInOneillWindow(
                ring,
                floorMod(birdS + birdGlideSpan, circumferenceM),
              ) ||
              isOceanAlbatrossInOneillWindow(ring, floorMod(birdS - birdGlideSpan, circumferenceM))
            ) {
              continue;
            }

            // Strictly 4..42 m above sea surface (meanAltHM in 10..32 m, diveAmpM in 4..10 m)
            const diveAmp = 4.0 + u01(mix64(hB ^ 0x04n)) * 6.0;
            const minMean = 4.0 + diveAmp;
            const maxMean = 42.0 - diveAmp;
            const meanAlt = minMean + u01(mix64(hB ^ 0x05n)) * (maxMean - minMean);

            const rec = scratch.records[scratch.recordCount++];
            if (!rec) break;
            rec.absS = birdS;
            rec.u = birdU;
            rec.meanAltHM = meanAlt;
            rec.glideSpanM = birdGlideSpan;
            rec.diveAmpM = diveAmp;
            rec.wingspanM = 2.6 + u01(mix64(hB ^ 0x06n)) * 1.0; // 2.6..3.6 m pelagic wingspan
            rec.phase = (basePhase + b / countInCell + u01(mix64(hB ^ 0x07n)) * 0.14) % 1;
            rec.soarSpeed = (0.2 + u01(mix64(hB ^ 0x08n)) * 0.14) * baseDir;
            rec.axisS = baseAxisS;
            rec.axisU = baseAxisU;
            rec.variant = u01(mix64(hB ^ 0x09n));
          }
        }
      }
    }
  }

  if (scratch.recordCount === 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, cacheHit, 'no-ocean');
  }

  const maxR = OCEAN_ALBATROSS_MAX_RADIUS_M;
  const maxRSq = maxR * maxR;
  let candidateCount = 0;

  for (let i = 0; i < scratch.recordCount; i++) {
    const rec = scratch.records[i];
    if (!rec) continue;
    const ds = wrapDeltaS(safeCamAbsS, rec.absS, circumferenceM);
    const du = rec.u - safeCamU;
    const dSq = ds * ds + du * du;
    if (dSq > maxRSq) continue;
    scratch.sortIdx[candidateCount] = i;
    scratch.sortDistSq[candidateCount] = dSq;
    candidateCount++;
  }

  if (candidateCount === 0) {
    return writeOceanAlbatrossResult(scratch.result, 0, cacheHit, 'no-ocean');
  }

  const cap = OCEAN_ALBATROSS_CAPS[quality];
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
    const ds = wrapDeltaS(safeCamAbsS, rec.absS, circumferenceM);
    const du = rec.u - safeCamU;
    const dist = Math.sqrt(scratch.sortDistSq[i] ?? ds * ds + du * du);
    const nearFade = smoothstep(8.0, 22.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.68, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * OCEAN_ALBATROSS_INSTANCE_FLOATS;
    // vec4 posGlide: ds, du, meanAltHM, glideSpanM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.meanAltHM;
    packed[base + 3] = rec.glideSpanM;
    // vec4 wingSoar: diveAmpM, wingspanM, phase, soarSpeed
    packed[base + 4] = rec.diveAmpM;
    packed[base + 5] = rec.wingspanM;
    packed[base + 6] = rec.phase;
    packed[base + 7] = rec.soarSpeed;
    // vec4 axisStyle: axisS, axisU, variant, distFade
    packed[base + 8] = rec.axisS;
    packed[base + 9] = rec.axisU;
    packed[base + 10] = rec.variant;
    packed[base + 11] = distFade;
  }

  return writeOceanAlbatrossResult(scratch.result, visibleCount, cacheHit, 'none');
}
