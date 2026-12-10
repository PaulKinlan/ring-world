// Deterministic daytime lowland meadow & cloud-forest fluttering butterfly swarm placement
// (`?flags=meadow-butterflies`, order 383 = PASS_ORDER.clouds + 73).
// Daytime walking-altitude companion to nocturnal `meadow-fireflies` (308): wrap-safe 14 m
// meadow grid (`~95 m` radius) with warm-frame `0`-probe cell & AGL caches, zero per-frame
// heap allocations, gentle meadow terrain detection (`h in [4 m, 240 m]`, `slope <= 0.35`,
// hovering `0.8-9.0 m` above grass & flowers), vivid saffron-gold, azure-morpho & monarch
// species, strict exclusion of ocean, snow/ice (`glacial-icecap-v1`), arid/volcanic flats
// (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`), frigid stars
// (`luminositySun < 0.25`), night (`sunElevRad < 0.08`), airless (`<= 0.02`), wrecked, high
// altitude (`AGL > 45 m`), and O'Neill Option B glass window strips (even `6` & odd `3` bands,
// `1.5%` margin checked at both cell center & butterfly anchor + wander radius).
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating daytime lowland meadow & cloud-forest fluttering butterfly swarms. */
export const MEADOW_BUTTERFLIES_FLAG = 'meadow-butterflies';

/** Pass order (383): strictly after galactic-rift (382), well before post (400). */
export const MEADOW_BUTTERFLIES_PASS_ORDER = PASS_ORDER.clouds + 73;

/** Maximum concurrent instanced meadow butterflies drawn in 1 single instanced draw call. */
export const MEADOW_BUTTERFLIES_MAX_INSTANCES = 144;

/** Quality-tier instance caps (`low` / `high`). */
export const MEADOW_BUTTERFLIES_CAPS = {
  low: 64,
  high: MEADOW_BUTTERFLIES_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const MEADOW_BUTTERFLIES_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const MEADOW_BUTTERFLIES_INSTANCE_BYTES = MEADOW_BUTTERFLIES_INSTANCE_FLOATS * 4;

/** Wrap-safe meadow probe cell size (metres). */
export const MEADOW_BUTTERFLIES_CELL_M = 14;

/** Half-width of local cell window around camera (`±7` cells = `~98 m` radius). */
export const MEADOW_BUTTERFLIES_CELL_RADIUS = 7;

/** Maximum horizontal radius from camera for visible meadow butterflies (metres). */
export const MEADOW_BUTTERFLIES_MAX_RADIUS_M = 95;

/** Lowland meadow & cloud-forest elevation band (metres above sea level). */
export const MEADOW_BUTTERFLIES_MIN_H_M = 4.0;
export const MEADOW_BUTTERFLIES_MAX_H_M = 240.0;

/** Maximum terrain slope (rise/run) for gentle sunlit meadows & clearings. */
export const MEADOW_BUTTERFLIES_MAX_SLOPE = 0.35;

/** Maximum camera height above ground level (AGL, metres) before fast-skip with 0 draws. */
export const MEADOW_BUTTERFLIES_MAX_AGL_M = 45;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const MEADOW_BUTTERFLIES_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const MEADOW_BUTTERFLIES_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const MEADOW_BUTTERFLIES_FROZEN_TIME_S = 18.2;

/** WCAG-calm HDR luminance ceiling (hue-preserving, <= 0.55). */
export const MEADOW_BUTTERFLIES_HDR_CAP = 0.55;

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

/** Lush meadow & cloud-forest generators celebrated with fuller butterfly swarms. */
const LUSH_MEADOW_GENERATORS = new Set<string>([
  'terraced-garden-v1',
  'cloud-forest-v1',
  'oneill-banded-v1',
  'ring-v1',
]);

export type MeadowButterfliesSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'barren-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-meadow'
  | 'zero-viewport';

export interface MeadowButterfliesPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: MeadowButterfliesSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type MeadowButterfliesHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default terrain height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultMeadowButterfliesHeightSampler(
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

function normalizeGeneratorId(generator: string | undefined): string {
  return (generator ?? '').trim().toLowerCase();
}

/**
 * Resolves the active O'Neill Option B land/window band-pair count for `ring`.
 * Matches `windowBandPairCount` for explicit even (`6` -> `3`) and odd (`3` -> `3`) `bands >= 2`
 * (capped at `12`), normalizes defaulted capped `oneill-banded-v1` (omitted/non-finite `bands` -> `3`),
 * and returns `0` for Option A (`bands <= 1`) or open `'rim'` worlds.
 */
export function meadowButterfliesOneillBandPairCount(ring: RingSpec): number {
  if (ring?.ends !== 'caps') return 0;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    const n = Math.floor(rawBands);
    if (n < 2) return 0;
    return Math.min(12, Math.max(1, n % 2 === 0 ? n / 2 : n));
  }
  return normalizeGeneratorId(ring.generator) === 'oneill-banded-v1' ? 3 : 0;
}

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Returns true if circumferential position `absSM` lies inside (or within the mullion margin of)
 * a transparent O'Neill Option B glass window strip (`ends === 'caps'` with explicit `bands >= 2`
 * or defaulted `oneill-banded-v1`).
 */
export function isMeadowButterfliesInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = meadowButterfliesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(absSM)) return false;
  const sNorm = floorMod(absSM, C) / C;
  const margin = ONEILL_WINDOW_MARGIN_FRAC / pairs;
  return (
    isWindowStripPhase(sNorm, pairs) ||
    isWindowStripPhase(sNorm - margin, pairs) ||
    isWindowStripPhase(sNorm + margin, pairs)
  );
}

/**
 * Multi-tile-safe zero-alloc O'Neill Option B window-strip check for a `RingPos` (`ts0`, `s`).
 */
export function isMeadowButterfliesPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = meadowButterfliesOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (
    !Number.isFinite(C) ||
    C <= 0 ||
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s)
  ) {
    return false;
  }
  const tiles = C / TILE_BASE_M;
  const tileS = floorMod(pos.ts0, tiles) * TILE_BASE_M;
  const absSM = floorMod(tileS + floorMod(pos.s, C), C);
  return isMeadowButterfliesInOneillWindow(ring, absSM);
}

/**
 * Evaluates static world-level skip reason before any terrain sampling or GPU buffer work.
 */
export function meadowButterfliesStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): MeadowButterfliesSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const rawDensity = ring.atmosphere?.density;
  const airDensity = rawDensity === undefined ? 1 : Number.isFinite(rawDensity) ? rawDensity : 0;
  if (airDensity <= MEADOW_BUTTERFLIES_MIN_AIR_DENSITY) return 'airless';
  const generatorId = normalizeGeneratorId(ring.generator);
  if (BARREN_BIOME_GENERATORS.has(generatorId)) return 'barren-biome';
  const rawLum = ring.star?.luminositySun;
  const lum = rawLum === undefined ? 1 : Number.isFinite(rawLum) ? rawLum : 0;
  if (lum < MEADOW_BUTTERFLIES_MIN_LUMINOSITY_SUN) return 'barren-biome';
  return 'none';
}

export interface MeadowButterflyRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Hover center elevation above sea level (m, strictly 0.8..8.6 m above local meadow). */
  hoverHM: number;
  /** Lazy horizontal wandering radius (m). */
  wanderRadiusM: number;
  /** Butterfly wingspan (m). */
  wingspanM: number;
  /** Normalized flutter/meander phase [0, 1). */
  phase: number;
  /** Wing-beat frequency (rad/s). */
  flapSpeed: number;
  /** Species palette index: 0 = saffron-gold, 1 = azure-morpho, 2 = monarch-amber. */
  species: number;
  /** Horizontal wander direction angle (rad). */
  headingRad: number;
  /** Signed meander angular velocity (rad/s). */
  meanderSpeed: number;
}

const MAX_CACHED_BUTTERFLIES = MEADOW_BUTTERFLIES_MAX_INSTANCES * 2;

export interface PackMeadowButterfliesResult {
  readonly visibleCount: number;
  readonly cacheHit: boolean;
  readonly skipReason: MeadowButterfliesSkipReason;
}

export interface MutablePackMeadowButterfliesResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: MeadowButterfliesSkipReason;
}

export interface MeadowButterfliesScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached butterfly records for warm-frame 0-probe packing. */
  readonly records: MeadowButterflyRecord[];
  /** Number of valid cached butterfly records. */
  recordCount: number;
  /** Last cached cell ring scalars for zero-alloc invalidation. */
  cacheCellSeed: bigint | number | null;
  cacheCellCircM: number;
  cacheCellWidthM: number;
  cacheCellEnds: string;
  cacheCellBands: number;
  cacheCellGenerator: string;
  cacheCellCondition: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Last cached ground ring scalars for zero-alloc AGL invalidation. */
  cacheGroundSeed: bigint | number | null;
  cacheGroundCircM: number;
  cacheGroundWidthM: number;
  cacheGroundEnds: string;
  cacheGroundBands: number;
  cacheGroundGenerator: string;
  cacheGroundCondition: string;
  /** Last cached camera ground height (m) for warm-frame 0-probe AGL checks. */
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local meadow cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated index arrays for zero-alloc distance selection. */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
  /** Preallocated pack result struct mutated in-place (0 per-frame allocs). */
  readonly result: MutablePackMeadowButterfliesResult;
}

export function createMeadowButterfliesScratch(): MeadowButterfliesScratch {
  const records: MeadowButterflyRecord[] = new Array(MAX_CACHED_BUTTERFLIES);
  for (let i = 0; i < MAX_CACHED_BUTTERFLIES; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      hoverHM: 0,
      wanderRadiusM: 2.2,
      wingspanM: 0.24,
      phase: 0,
      flapSpeed: 6.2,
      species: 0,
      headingRad: 0,
      meanderSpeed: 0.45,
    };
  }
  return {
    packed: new Float32Array(MEADOW_BUTTERFLIES_MAX_INSTANCES * MEADOW_BUTTERFLIES_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheCellSeed: null,
    cacheCellCircM: Number.NaN,
    cacheCellWidthM: Number.NaN,
    cacheCellEnds: '',
    cacheCellBands: 0,
    cacheCellGenerator: '',
    cacheCellCondition: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheGroundSeed: null,
    cacheGroundCircM: Number.NaN,
    cacheGroundWidthM: Number.NaN,
    cacheGroundEnds: '',
    cacheGroundBands: 0,
    cacheGroundGenerator: '',
    cacheGroundCondition: '',
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    sortIdx: new Int32Array(MAX_CACHED_BUTTERFLIES),
    sortDistSq: new Float32Array(MAX_CACHED_BUTTERFLIES),
    result: {
      visibleCount: 0,
      cacheHit: false,
      skipReason: 'none',
    },
  };
}

function writeMbPackResult(
  out: MutablePackMeadowButterfliesResult,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: MeadowButterfliesSkipReason,
): PackMeadowButterfliesResult {
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.skipReason = skipReason;
  return out;
}

function sameGroundRing(scratch: MeadowButterfliesScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheGroundSeed === ring.seed &&
    scratch.cacheGroundCircM === ring.circumferenceM &&
    scratch.cacheGroundWidthM === ring.widthM &&
    scratch.cacheGroundEnds === (ring.ends ?? '') &&
    scratch.cacheGroundBands === meadowButterfliesOneillBandPairCount(ring) &&
    scratch.cacheGroundGenerator === normalizeGeneratorId(ring.generator) &&
    scratch.cacheGroundCondition === (ring.condition ?? '')
  );
}

function sameCellRing(scratch: MeadowButterfliesScratch, ring: RingSpec): boolean {
  return (
    scratch.cacheCellSeed === ring.seed &&
    scratch.cacheCellCircM === ring.circumferenceM &&
    scratch.cacheCellWidthM === ring.widthM &&
    scratch.cacheCellEnds === (ring.ends ?? '') &&
    scratch.cacheCellBands === meadowButterfliesOneillBandPairCount(ring) &&
    scratch.cacheCellGenerator === normalizeGeneratorId(ring.generator) &&
    scratch.cacheCellCondition === (ring.condition ?? '')
  );
}

/**
 * Resolves camera AGL (metres above local meadow/sea level) with a warm-frame `0`-probe cache
 * (re-probing only when camera moves `> 4 m` horizontally or ring changes).
 */
export function resolveMeadowButterfliesAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: MeadowButterfliesScratch,
  heightSampler: MeadowButterfliesHeightSampler = defaultMeadowButterfliesHeightSampler,
): number {
  if (!Number.isFinite(camAbsS) || !Number.isFinite(camU) || !Number.isFinite(camHM)) {
    return Number.POSITIVE_INFINITY;
  }
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid || !sameGroundRing(scratch, ring);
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
    scratch.cacheGroundSeed = ring.seed;
    scratch.cacheGroundCircM = ring.circumferenceM;
    scratch.cacheGroundWidthM = ring.widthM;
    scratch.cacheGroundEnds = ring.ends ?? '';
    scratch.cacheGroundBands = meadowButterfliesOneillBandPairCount(ring);
    scratch.cacheGroundGenerator = normalizeGeneratorId(ring.generator);
    scratch.cacheGroundCondition = ring.condition ?? '';
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

/**
 * Probes gentle sunlit lowland meadows (`h in [4 m, 240 m]`, `slope <= 0.35`) in the wrap-safe
 * `14 m` local cell window, caches fluttering butterfly records, and packs up to `cap` visible
 * instances into `scratch.packed` with zero per-frame heap allocations.
 */
export function packMeadowButterfliesInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: MeadowButterfliesScratch,
  heightSampler: MeadowButterfliesHeightSampler = defaultMeadowButterfliesHeightSampler,
  resultOut: MutablePackMeadowButterfliesResult = scratch.result,
): PackMeadowButterfliesResult {
  const staticSkip = meadowButterfliesStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return writeMbPackResult(resultOut, 0, false, staticSkip);
  }

  const aglM = resolveMeadowButterfliesAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > MEADOW_BUTTERFLIES_MAX_AGL_M) {
    return writeMbPackResult(resultOut, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return writeMbPackResult(resultOut, 0, false, 'no-meadow');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / MEADOW_BUTTERFLIES_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / MEADOW_BUTTERFLIES_CELL_M);

  const cacheHit =
    scratch.cacheValid &&
    sameCellRing(scratch, ring) &&
    scratch.cacheCellS === camCellS &&
    scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    const genId = normalizeGeneratorId(ring.generator);
    scratch.cacheCellSeed = ring.seed;
    scratch.cacheCellCircM = ring.circumferenceM;
    scratch.cacheCellWidthM = ring.widthM;
    scratch.cacheCellEnds = ring.ends ?? '';
    scratch.cacheCellBands = meadowButterfliesOneillBandPairCount(ring);
    scratch.cacheCellGenerator = genId;
    scratch.cacheCellCondition = ring.condition ?? '';
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 24);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x2545f4914f6cdd1dn) & MASK64;
    const probeStep = 4.0;
    const invTwoStep = 1 / (2 * probeStep);
    const isLush = LUSH_MEADOW_GENERATORS.has(genId) || genId === '';
    const spawnThreshold = isLush ? 0.78 : 0.62;
    const maxPerCell = isLush ? 4 : 3;

    const r = MEADOW_BUTTERFLIES_CELL_RADIUS;
    for (
      let ringDist = 0;
      ringDist <= r && scratch.recordCount < MAX_CACHED_BUTTERFLIES;
      ringDist++
    ) {
      for (
        let dcu = -ringDist;
        dcu <= ringDist && scratch.recordCount < MAX_CACHED_BUTTERFLIES;
        dcu++
      ) {
        for (
          let dcs = -ringDist;
          dcs <= ringDist && scratch.recordCount < MAX_CACHED_BUTTERFLIES;
          dcs++
        ) {
          if (Math.max(Math.abs(dcs), Math.abs(dcu)) !== ringDist) continue;
          if (dcs * dcs + dcu * dcu > (r + 0.5) * (r + 0.5)) continue;

          const cu = camCellU + dcu;
          const cellCenterU = (cu + 0.5) * MEADOW_BUTTERFLIES_CELL_M;
          if (Math.abs(cellCenterU) > uLimit) continue;

          const cs = floorMod(camCellS + dcs, cellsAround);
          const cellCenterS = (cs + 0.5) * actualCellS;
          if (isMeadowButterfliesInOneillWindow(ring, cellCenterS)) continue;

          const hCell = mix64(
            seedBig ^
              (BigInt(cs) * 0x9e3779b185ebca87n) ^
              (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
          );
          if (u01(hCell) > spawnThreshold) continue;

          const hC = heightSampler(ring, cellCenterS, cellCenterU);
          if (
            !Number.isFinite(hC) ||
            hC < MEADOW_BUTTERFLIES_MIN_H_M ||
            hC > MEADOW_BUTTERFLIES_MAX_H_M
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

          const gradS = (hSP - hSM) * invTwoStep;
          const gradU = (hUP - hUM) * invTwoStep;
          const slope = Math.hypot(gradS, gradU);
          if (slope > MEADOW_BUTTERFLIES_MAX_SLOPE) continue;

          const cellSpecies = Math.floor(u01(mix64(hCell ^ 0x31n)) * 3) % 3;
          const countInCell = 2 + Math.floor(u01(mix64(hCell ^ 0x42n)) * (maxPerCell - 1));

          for (let b = 0; b < countInCell && scratch.recordCount < MAX_CACHED_BUTTERFLIES; b++) {
            const hB = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
            const offS = (u01(mix64(hB ^ 0x01n)) - 0.5) * actualCellS * 0.82;
            const offU = (u01(mix64(hB ^ 0x02n)) - 0.5) * MEADOW_BUTTERFLIES_CELL_M * 0.82;
            const birdS = floorMod(cellCenterS + offS, circumferenceM);
            const birdU = cellCenterU + offU;
            if (Math.abs(birdU) > uLimit) continue;

            const wanderR = 1.6 + u01(mix64(hB ^ 0x03n)) * 2.6; // 1.6..4.2 m lazy meander
            // Keep anchor AND full wandering envelope clear of O'Neill Option B glass window strips.
            if (
              isMeadowButterfliesInOneillWindow(ring, birdS) ||
              isMeadowButterfliesInOneillWindow(ring, floorMod(birdS + wanderR, circumferenceM)) ||
              isMeadowButterfliesInOneillWindow(ring, floorMod(birdS - wanderR, circumferenceM))
            ) {
              continue;
            }

            // Hover strictly 0.8..8.6 m above local sunlit meadow (+-0.4 m bobbing -> 0.8..9.0 m)
            const localGround = hC + gradS * offS + gradU * offU;
            const liftAboveGrass = 1.2 + u01(mix64(hB ^ 0x04n)) * 7.4;

            const rec = scratch.records[scratch.recordCount++];
            if (!rec) break;
            rec.absS = birdS;
            rec.u = birdU;
            rec.hoverHM = localGround + liftAboveGrass;
            rec.wanderRadiusM = wanderR;
            rec.wingspanM = 0.22 + u01(mix64(hB ^ 0x05n)) * 0.16; // 0.22..0.38 m readable walking-scale wingspan
            rec.phase = u01(mix64(hB ^ 0x06n));
            rec.flapSpeed = 5.4 + u01(mix64(hB ^ 0x07n)) * 2.8;
            // Mostly cohesive species patches with occasional vivid visitor
            const speciesMix = u01(mix64(hB ^ 0x08n));
            rec.species = speciesMix < 0.72 ? cellSpecies : Math.floor(speciesMix * 9) % 3;
            rec.headingRad = u01(mix64(hB ^ 0x09n)) * Math.PI * 2;
            const dir = u01(mix64(hB ^ 0x0an)) > 0.5 ? 1 : -1;
            rec.meanderSpeed = (0.34 + u01(mix64(hB ^ 0x0bn)) * 0.28) * dir;
          }
        }
      }
    }
  }

  if (scratch.recordCount === 0) {
    return writeMbPackResult(resultOut, 0, cacheHit, 'no-meadow');
  }

  const maxR = MEADOW_BUTTERFLIES_MAX_RADIUS_M;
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
    return writeMbPackResult(resultOut, 0, cacheHit, 'no-meadow');
  }

  const cap = MEADOW_BUTTERFLIES_CAPS[quality];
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
    const nearFade = smoothstep(1.2, 4.5, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.65, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * MEADOW_BUTTERFLIES_INSTANCE_FLOATS;
    // vec4 posWander: ds, du, hoverHM, wanderRadiusM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.hoverHM;
    packed[base + 3] = rec.wanderRadiusM;
    // vec4 wingMotion: wingspanM, phase, flapSpeed, meanderSpeed
    packed[base + 4] = rec.wingspanM;
    packed[base + 5] = rec.phase;
    packed[base + 6] = rec.flapSpeed;
    packed[base + 7] = rec.meanderSpeed;
    // vec4 style: species (0/1/2), headingRad, distFade, unused
    packed[base + 8] = rec.species;
    packed[base + 9] = rec.headingRad;
    packed[base + 10] = distFade;
    packed[base + 11] = 0;
  }

  return writeMbPackResult(resultOut, visibleCount, cacheHit, 'none');
}
