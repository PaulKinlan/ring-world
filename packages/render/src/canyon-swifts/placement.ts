// Deterministic wheeling cliff, karst-spire & canyon swift flock placement
// (`?flags=canyon-swifts`, order 376 = PASS_ORDER.clouds + 66).
// Wrap-safe 48 m steep-cliff grid (`~380 m` radius) with warm-frame `0`-probe cache, zero
// per-frame heap allocations, sheer cliff detection (`h >= 12 m`, `slope >= 0.42`, celebrating
// `karst-towers-v1`, `canyon-rift-v1`, `mesa-buttes-v1`, `basalt-columns-v1`, and steep
// Ringworld/O'Neill mountain walls), strict O'Neill Option B glass window-strip exclusion
// (`bands >= 2`, even & odd counts, `1.5%` margin checked at both cell center & bird anchor),
// and strict `0`-draw fast-skips on inactive, night, frozen-biome (`glacial-icecap-v1` or
// `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, high-altitude (`AGL > 260 m`),
// no-cliffs, or zero-viewport.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';
import {
  CANYON_SWIFTS_WASM_F64_STRIDE,
  CANYON_SWIFTS_WASM_MAX_OUT,
  CANYON_SWIFTS_WASM_MAX_RECORDS,
  type CanyonSwiftsWasmKernel,
  getCanyonSwiftsWasmKernel,
} from './wasm/index.ts';

/** Feature flag gating wheeling cliff, karst-spire & canyon swift flocks. */
export const CANYON_SWIFTS_FLAG = 'canyon-swifts';

/** Pass order (376): strictly after endcap-veil (375), well before post (400). */
export const CANYON_SWIFTS_PASS_ORDER = PASS_ORDER.clouds + 66;

/** Maximum concurrent instanced canyon swifts drawn in 1 single instanced draw call. */
export const CANYON_SWIFTS_MAX_INSTANCES = 144;

/** Quality-tier instance caps (`low` / `high`). */
export const CANYON_SWIFTS_CAPS = {
  low: 64,
  high: CANYON_SWIFTS_MAX_INSTANCES,
} as const;

/** Packed f32 elements per instance (3 × vec4<f32> = 48 B). */
export const CANYON_SWIFTS_INSTANCE_FLOATS = 12;

/** Packed byte stride per instance. */
export const CANYON_SWIFTS_INSTANCE_BYTES = CANYON_SWIFTS_INSTANCE_FLOATS * 4;

/** Wrap-safe steep-cliff probe cell size (metres). */
export const CANYON_SWIFTS_CELL_M = 48;

/** Half-width of local cell window around camera (`±8` cells = `~384 m` radius). */
export const CANYON_SWIFTS_CELL_RADIUS = 8;

/** Maximum horizontal radius from camera for visible swift flocks (metres). */
export const CANYON_SWIFTS_MAX_RADIUS_M = 380;

/** Minimum sheer cliff elevation (metres above sea level) to exclude flat lowlands & open ocean. */
export const CANYON_SWIFTS_MIN_H_M = 12.0;

/** Minimum cliff face slope (rise/run) required to host wheeling swift circuits. */
export const CANYON_SWIFTS_MIN_SLOPE = 0.42;

/** Maximum camera height above ground level (AGL, metres) before pass fast-skips with 0 draws. */
export const CANYON_SWIFTS_MAX_AGL_M = 260;

/** Minimum atmosphere density below which pass fast-skips with 0 draws (airless worlds). */
export const CANYON_SWIFTS_MIN_AIR_DENSITY = 0.02;

/** Minimum star luminosity (solar units) below which frigid worlds fast-skip with 0 draws. */
export const CANYON_SWIFTS_MIN_LUMINOSITY_SUN = 0.25;

/** Fixed simulation timestamp (s) used when `prefers-reduced-motion` is active. */
export const CANYON_SWIFTS_FROZEN_TIME_S = 14.6;

/** WCAG-calm HDR per-channel ceiling (`<= 0.45`). */
export const CANYON_SWIFTS_HDR_CAP = 0.45;

/** Extra mullion margin on O'Neill Option B window strips (fraction of circumferential period). */
const ONEILL_WINDOW_MARGIN_FRAC = 0.015;

/** Steep vertical-terrain generators celebrated with fuller cliff-swift flocks. */
const CLIFF_RICH_GENERATORS = new Set<string>([
  'karst-towers-v1',
  'canyon-rift-v1',
  'mesa-buttes-v1',
  'basalt-columns-v1',
  'alpine-fjord-v1',
]);

export type CanyonSwiftsSkipReason =
  | 'none'
  | 'inactive'
  | 'night'
  | 'frozen-biome'
  | 'airless'
  | 'wrecked'
  | 'high-altitude'
  | 'no-cliffs'
  | 'zero-viewport';

export interface CanyonSwiftsPassStats {
  lastVisibleCount: number;
  lastDrawCalls: number;
  lastCoalesced: boolean;
  lastCacheHit: boolean;
  lastSkippedReason: CanyonSwiftsSkipReason;
  lastBindGroupRebuilds: number;
  lastUsedF16: boolean;
  lastUploadedBytes: number;
}

/** Injectable terrain height sampler `(ring, absS, u) -> signedHeightM`. */
export type CanyonSwiftsHeightSampler = (ring: RingSpec, absS: number, u: number) => number;

/** Default terrain height sampler delegating to `@arcward/render`'s `syntheticHeightRaw`. */
export function defaultCanyonSwiftsHeightSampler(ring: RingSpec, absS: number, u: number): number {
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
export function canyonSwiftsOneillBandPairCount(ring: RingSpec): number {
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
export function isCanyonSwiftsInOneillWindow(ring: RingSpec, absSM: number): boolean {
  const pairs = canyonSwiftsOneillBandPairCount(ring);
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
 * Zero-allocation multi-tile wrapper around `isCanyonSwiftsInOneillWindow` accepting any
 * `RingPos`-like `{ ts0, s }` coordinate.
 */
export function isCanyonSwiftsPosInOneillWindow(
  ring: RingSpec,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = canyonSwiftsOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) return false;
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  const rawAbsS = safeTs0 * TILE_BASE_M + safeS;
  if (!Number.isFinite(rawAbsS)) return false;
  return isCanyonSwiftsInOneillWindow(ring, rawAbsS);
}

/**
 * Evaluates static world-level skip reason before any terrain sampling or GPU buffer work.
 * (`night`, `high-altitude`, `zero-viewport`, and `no-cliffs` are checked dynamically per frame.)
 */
export function canyonSwiftsStaticSkipReason(
  ring: RingSpec,
  enabled: boolean,
): CanyonSwiftsSkipReason {
  if (!enabled) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const airDensity = ring.atmosphere?.density ?? 1;
  if (!Number.isFinite(airDensity) || airDensity <= CANYON_SWIFTS_MIN_AIR_DENSITY) {
    return 'airless';
  }
  const generatorId = (ring.generator ?? '').trim().toLowerCase();
  if (generatorId === 'glacial-icecap-v1') return 'frozen-biome';
  const lum = ring.star?.luminositySun ?? 1;
  if (!Number.isFinite(lum) || lum < CANYON_SWIFTS_MIN_LUMINOSITY_SUN) return 'frozen-biome';
  return 'none';
}

export interface CanyonSwiftRecord {
  /** Absolute circumferential coordinate (m). */
  absS: number;
  /** Cross-ring coordinate (m). */
  u: number;
  /** Circuit center altitude above sea level (m). */
  altHM: number;
  /** Horizontal circuit radius (m). */
  orbitRadiusM: number;
  /** Unit tangent S component parallel to the cliff face. */
  wallTanS: number;
  /** Unit tangent U component parallel to the cliff face. */
  wallTanU: number;
  /** Swift wingspan (m). */
  wingspanM: number;
  /** Normalized circuit phase [0, 1). */
  phase: number;
  /** Circuit style blend: 0 = sweeping cliff ellipse, 1 = crisp figure-8 circuit. */
  circuitMode: number;
  /** Signed angular velocity (rad/s). */
  speedDir: number;
  /** Plumage & wingbeat-cadence variant [0, 1). */
  variant: number;
}

const MAX_CACHED_SWIFTS = CANYON_SWIFTS_MAX_INSTANCES * 2;

export interface PackCanyonSwiftsResult {
  visibleCount: number;
  cacheHit: boolean;
  skipReason: CanyonSwiftsSkipReason;
}

export interface CanyonSwiftsScratch {
  /** Preallocated packed instance buffer (`MAX_INSTANCES * 12` floats). */
  readonly packed: Float32Array;
  /** Preallocated cached swift records for warm-frame 0-probe packing. */
  readonly records: CanyonSwiftRecord[];
  /** Number of valid cached swift records in `records`. */
  recordCount: number;
  /** Preallocated scalar ring fingerprint fields for zero-alloc cache invalidation. */
  cacheRingValid: boolean;
  cacheRingSeed: bigint;
  cacheRingCircumferenceM: number;
  cacheRingWidthM: number;
  cacheRingEnds: string;
  cacheRingBands: number;
  cacheRingGenerator: string;
  cacheRingCondition: string;
  /** Last cached camera cell indices. */
  cacheCellS: number;
  cacheCellU: number;
  /** Last cached camera ground height (m) for warm-frame 0-probe AGL checks. */
  cacheCamGroundS: number;
  cacheCamGroundU: number;
  cacheCamGroundH: number;
  cacheCamGroundValid: boolean;
  /** Whether the local steep-cliff cell window cache is valid. */
  cacheValid: boolean;
  /** Preallocated result slot mutated cleanly per call (0 per-frame heap allocations). */
  readonly result: PackCanyonSwiftsResult;
  /** Preallocated index array for deterministic distance-ordered selection (no per-frame allocs). */
  readonly sortIdx: Int32Array;
  readonly sortDistSq: Float32Array;
}

export function createCanyonSwiftsScratch(): CanyonSwiftsScratch {
  const records: CanyonSwiftRecord[] = new Array(MAX_CACHED_SWIFTS);
  for (let i = 0; i < MAX_CACHED_SWIFTS; i++) {
    records[i] = {
      absS: 0,
      u: 0,
      altHM: 0,
      orbitRadiusM: 18,
      wallTanS: 1,
      wallTanU: 0,
      wingspanM: 0.72,
      phase: 0,
      circuitMode: 0,
      speedDir: 0.5,
      variant: 0,
    };
  }
  return {
    packed: new Float32Array(CANYON_SWIFTS_MAX_INSTANCES * CANYON_SWIFTS_INSTANCE_FLOATS),
    records,
    recordCount: 0,
    cacheRingValid: false,
    cacheRingSeed: 0n,
    cacheRingCircumferenceM: 0,
    cacheRingWidthM: 0,
    cacheRingEnds: '',
    cacheRingBands: 0,
    cacheRingGenerator: '',
    cacheRingCondition: '',
    cacheCellS: Number.NaN,
    cacheCellU: Number.NaN,
    cacheCamGroundS: Number.NaN,
    cacheCamGroundU: Number.NaN,
    cacheCamGroundH: 0,
    cacheCamGroundValid: false,
    cacheValid: false,
    result: { visibleCount: 0, cacheHit: false, skipReason: 'inactive' },
    sortIdx: new Int32Array(MAX_CACHED_SWIFTS),
    sortDistSq: new Float32Array(MAX_CACHED_SWIFTS),
  };
}

function setPackResult(
  scratch: CanyonSwiftsScratch,
  visibleCount: number,
  cacheHit: boolean,
  skipReason: CanyonSwiftsSkipReason,
): PackCanyonSwiftsResult {
  scratch.result.visibleCount = visibleCount;
  scratch.result.cacheHit = cacheHit;
  scratch.result.skipReason = skipReason;
  return scratch.result;
}

function syncRingFingerprint(scratch: CanyonSwiftsScratch, ring: RingSpec): void {
  const ends = ring.ends ?? '';
  const bands = canyonSwiftsOneillBandPairCount(ring);
  const generator = (ring.generator ?? '').trim().toLowerCase();
  const condition = ring.condition ?? '';
  if (
    scratch.cacheRingValid &&
    scratch.cacheRingSeed === ring.seed &&
    scratch.cacheRingCircumferenceM === ring.circumferenceM &&
    scratch.cacheRingWidthM === ring.widthM &&
    scratch.cacheRingEnds === ends &&
    scratch.cacheRingBands === bands &&
    scratch.cacheRingGenerator === generator &&
    scratch.cacheRingCondition === condition
  ) {
    return;
  }
  scratch.cacheRingValid = true;
  scratch.cacheRingSeed = ring.seed;
  scratch.cacheRingCircumferenceM = ring.circumferenceM;
  scratch.cacheRingWidthM = ring.widthM;
  scratch.cacheRingEnds = ends;
  scratch.cacheRingBands = bands;
  scratch.cacheRingGenerator = generator;
  scratch.cacheRingCondition = condition;
  scratch.cacheCamGroundValid = false;
  scratch.cacheValid = false;
}

/**
 * Resolves camera AGL (metres above local ground/sea level) with a warm-frame `0`-probe cache
 * (re-probing only when the camera moves `> 8 m` horizontally or ring changes).
 */
export function resolveCanyonSwiftsAglM(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  scratch: CanyonSwiftsScratch,
  heightSampler: CanyonSwiftsHeightSampler = defaultCanyonSwiftsHeightSampler,
): number {
  if (!Number.isFinite(camAbsS) || !Number.isFinite(camU) || !Number.isFinite(camHM)) {
    return Number.POSITIVE_INFINITY;
  }
  syncRingFingerprint(scratch, ring);
  const circumferenceM = ring.circumferenceM;
  let needsGroundProbe = !scratch.cacheCamGroundValid;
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
    scratch.cacheCamGroundValid = true;
  }
  return camHM - scratch.cacheCamGroundH;
}

interface SwiftWasmBacking {
  snapshotF64: Float64Array;
  recordCount: number;
  dirty: boolean;
}

const swiftBackings = new WeakMap<CanyonSwiftsScratch, SwiftWasmBacking>();
let activeSwiftOwner: CanyonSwiftsScratch | null = null;
let activeSwiftKernel: CanyonSwiftsWasmKernel | null = null;

function getSwiftBacking(scratch: CanyonSwiftsScratch): SwiftWasmBacking {
  let b = swiftBackings.get(scratch);
  if (!b) {
    b = {
      snapshotF64: new Float64Array(MAX_CACHED_SWIFTS * CANYON_SWIFTS_WASM_F64_STRIDE),
      recordCount: 0,
      dirty: true,
    };
    swiftBackings.set(scratch, b);
  }
  return b;
}

function markSwiftsDirty(scratch: CanyonSwiftsScratch, count: number): void {
  const b = getSwiftBacking(scratch);
  b.recordCount = count;
  b.dirty = true;
}

function snapshotSwiftsToFlat(
  scratch: CanyonSwiftsScratch,
  count: number,
  dst: Float64Array,
): void {
  for (let i = 0; i < count; i++) {
    const rec = scratch.records[i];
    if (!rec) break;
    const base = i * CANYON_SWIFTS_WASM_F64_STRIDE;
    dst[base + 0] = rec.absS;
    dst[base + 1] = rec.u;
    dst[base + 2] = rec.altHM;
    dst[base + 3] = rec.orbitRadiusM;
    dst[base + 4] = rec.wallTanS;
    dst[base + 5] = rec.wallTanU;
    dst[base + 6] = rec.wingspanM;
    dst[base + 7] = rec.phase;
    dst[base + 8] = rec.circuitMode;
    dst[base + 9] = rec.speedDir;
    dst[base + 10] = rec.variant;
    dst[base + 11] = 0;
  }
}

function ensureSwiftsResidentInWasm(
  scratch: CanyonSwiftsScratch,
  count: number,
  k: CanyonSwiftsWasmKernel,
): void {
  const b = getSwiftBacking(scratch);
  if (
    activeSwiftOwner === scratch &&
    activeSwiftKernel === k &&
    !b.dirty &&
    b.recordCount === count
  ) {
    return;
  }
  if (b.dirty || b.recordCount !== count) {
    snapshotSwiftsToFlat(scratch, count, b.snapshotF64);
    b.recordCount = count;
    b.dirty = false;
  }
  const srcSlice = b.snapshotF64.subarray(0, count * CANYON_SWIFTS_WASM_F64_STRIDE);
  k.recordsF64.set(srcSlice);
  activeSwiftOwner = scratch;
  activeSwiftKernel = k;
}

/**
 * Probes steep cliff faces (`h >= 12 m`, `slope >= 0.42`) in the wrap-safe local cell window,
 * caches wheeling swift flock records, and packs up to `cap` visible instances into
 * `scratch.packed` with zero per-frame heap allocations.
 */
export function packCanyonSwiftsInto(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: CanyonSwiftsScratch,
  heightSampler: CanyonSwiftsHeightSampler = defaultCanyonSwiftsHeightSampler,
): PackCanyonSwiftsResult {
  return packCanyonSwiftsImpl(
    ring,
    camAbsS,
    camU,
    camHM,
    quality,
    enabled,
    scratch,
    heightSampler,
    true,
  );
}

/**
 * Pure TypeScript reference implementation of `packCanyonSwiftsInto` for parity tests
 * and automatic runtime fallback when WebAssembly is unavailable.
 */
export function packCanyonSwiftsIntoTs(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: CanyonSwiftsScratch,
  heightSampler: CanyonSwiftsHeightSampler = defaultCanyonSwiftsHeightSampler,
): PackCanyonSwiftsResult {
  return packCanyonSwiftsImpl(
    ring,
    camAbsS,
    camU,
    camHM,
    quality,
    enabled,
    scratch,
    heightSampler,
    false,
  );
}

function packCanyonSwiftsImpl(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  camHM: number,
  quality: 'low' | 'high',
  enabled: boolean,
  scratch: CanyonSwiftsScratch,
  heightSampler: CanyonSwiftsHeightSampler,
  allowWasm: boolean,
): PackCanyonSwiftsResult {
  const staticSkip = canyonSwiftsStaticSkipReason(ring, enabled);
  if (staticSkip !== 'none') {
    return setPackResult(scratch, 0, false, staticSkip);
  }

  const aglM = resolveCanyonSwiftsAglM(ring, camAbsS, camU, camHM, scratch, heightSampler);
  if (!Number.isFinite(aglM) || aglM > CANYON_SWIFTS_MAX_AGL_M) {
    return setPackResult(scratch, 0, true, 'high-altitude');
  }

  const circumferenceM = ring.circumferenceM;
  if (
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0
  ) {
    return setPackResult(scratch, 0, false, 'no-cliffs');
  }

  const cellsAround = Math.max(1, Math.round(circumferenceM / CANYON_SWIFTS_CELL_M));
  const actualCellS = circumferenceM / cellsAround;
  const wrappedCamS = floorMod(camAbsS, circumferenceM);
  const camCellS = Math.floor(wrappedCamS / actualCellS);
  const camCellU = Math.floor(camU / CANYON_SWIFTS_CELL_M);

  const cacheHit =
    scratch.cacheValid && scratch.cacheCellS === camCellS && scratch.cacheCellU === camCellU;

  if (!cacheHit) {
    scratch.cacheCellS = camCellS;
    scratch.cacheCellU = camCellU;
    scratch.cacheValid = true;
    scratch.recordCount = 0;

    const halfWidthM = ring.widthM * 0.5;
    const uLimit = Math.max(0, halfWidthM - 60);
    const seedBig = (BigInt.asUintN(64, ring.seed) * 0x517cc1b727220a95n) & MASK64;
    const probeStep = 14;
    const invTwoStep = 1 / (2 * probeStep);
    const isCliffRich = CLIFF_RICH_GENERATORS.has((ring.generator ?? '').trim().toLowerCase());
    const spawnThreshold = isCliffRich ? 0.8 : 0.62;
    const maxFlockSize = isCliffRich ? 6 : 4;

    const r = CANYON_SWIFTS_CELL_RADIUS;
    for (let dcu = -r; dcu <= r && scratch.recordCount < MAX_CACHED_SWIFTS; dcu++) {
      const cu = camCellU + dcu;
      const cellCenterU = (cu + 0.5) * CANYON_SWIFTS_CELL_M;
      if (Math.abs(cellCenterU) > uLimit) continue;

      for (let dcs = -r; dcs <= r && scratch.recordCount < MAX_CACHED_SWIFTS; dcs++) {
        if (dcs * dcs + dcu * dcu > (r + 1) * (r + 1)) continue;
        const cs = floorMod(camCellS + dcs, cellsAround);
        const cellCenterS = (cs + 0.5) * actualCellS;

        // Strictly exclude O'Neill Option B glass window strips at the cell center.
        if (isCanyonSwiftsInOneillWindow(ring, cellCenterS)) continue;

        const hCell = mix64(
          seedBig ^
            (BigInt(cs) * 0x9e3779b185ebca87n) ^
            (BigInt(cu + 0x400000) * 0xc2b2ae3d27d4eb4fn),
        );
        if (u01(hCell) > spawnThreshold) continue;

        const jS = (u01(mix64(hCell ^ 0x11n)) - 0.5) * actualCellS * 0.65;
        const jU = (u01(mix64(hCell ^ 0x22n)) - 0.5) * CANYON_SWIFTS_CELL_M * 0.65;
        const cliffS = floorMod(cellCenterS + jS, circumferenceM);
        const cliffU = cellCenterU + jU;
        if (Math.abs(cliffU) > uLimit) continue;
        if (isCanyonSwiftsInOneillWindow(ring, cliffS)) continue;

        const hC = heightSampler(ring, cliffS, cliffU);
        if (!Number.isFinite(hC) || hC < CANYON_SWIFTS_MIN_H_M) continue;

        const hSP = heightSampler(ring, floorMod(cliffS + probeStep, circumferenceM), cliffU);
        const hSM = heightSampler(ring, floorMod(cliffS - probeStep, circumferenceM), cliffU);
        const hUP = heightSampler(ring, cliffS, cliffU + probeStep);
        const hUM = heightSampler(ring, cliffS, cliffU - probeStep);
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
        if (slope < CANYON_SWIFTS_MIN_SLOPE) continue;

        // Outward normal points away from the cliff rock face into open canyon air;
        // tangent runs horizontally along the cliff face for sweeping circuits.
        const outS = -gradS / slope;
        const outU = -gradU / slope;
        const wallTanS = -outU;
        const wallTanU = outS;

        const baseOutDist = 12 + u01(mix64(hCell ^ 0x33n)) * 22; // 12..34 m off face
        const baseLiftM = 8 + u01(mix64(hCell ^ 0x44n)) * 26; // 8..34 m above cliff probe
        const flockOrbitR = 14 + u01(mix64(hCell ^ 0x55n)) * 18; // 14..32 m circuit radius
        const flockCircuitMode = u01(mix64(hCell ^ 0x66n)) > 0.45 ? 1.0 : 0.0;
        const flockDir = u01(mix64(hCell ^ 0x77n)) > 0.5 ? 1.0 : -1.0;
        const flockSpeed = (0.42 + u01(mix64(hCell ^ 0x88n)) * 0.24) * flockDir;
        const flockCount = 3 + Math.floor(u01(mix64(hCell ^ 0x99n)) * (maxFlockSize - 2));

        const anchorCenterS = floorMod(cliffS + outS * baseOutDist, circumferenceM);
        const anchorCenterU = cliffU + outU * baseOutDist;
        if (Math.abs(anchorCenterU) > uLimit) continue;

        // Keep entire wheeling flock circuit strictly clear of O'Neill Option B glass window strips.
        if (
          isCanyonSwiftsInOneillWindow(ring, anchorCenterS) ||
          isCanyonSwiftsInOneillWindow(
            ring,
            floorMod(anchorCenterS + flockOrbitR, circumferenceM),
          ) ||
          isCanyonSwiftsInOneillWindow(ring, floorMod(anchorCenterS - flockOrbitR, circumferenceM))
        ) {
          continue;
        }

        const basePhase = u01(mix64(hCell ^ 0xaan));

        for (let b = 0; b < flockCount && scratch.recordCount < MAX_CACHED_SWIFTS; b++) {
          const hBird = mix64(hCell ^ (BigInt(b + 1) * 0x94d049bb133111ebn));
          const spreadOut = (u01(mix64(hBird ^ 0x01n)) - 0.5) * 10;
          const spreadTan = (u01(mix64(hBird ^ 0x02n)) - 0.5) * 14;
          const spreadAlt = (u01(mix64(hBird ^ 0x03n)) - 0.5) * 12;

          const birdS = floorMod(
            anchorCenterS + outS * spreadOut + wallTanS * spreadTan,
            circumferenceM,
          );
          const birdU = anchorCenterU + outU * spreadOut + wallTanU * spreadTan;
          if (Math.abs(birdU) > uLimit) continue;
          if (isCanyonSwiftsInOneillWindow(ring, birdS)) continue;

          // Keep bird altitude strictly in 6..55 m clearance off the sunlit cliff face.
          const offsetAlt = Math.min(55, Math.max(6, baseLiftM + spreadAlt));
          const rec = scratch.records[scratch.recordCount++];
          if (!rec) break;
          rec.absS = birdS;
          rec.u = birdU;
          rec.altHM = hC + offsetAlt;
          rec.orbitRadiusM = flockOrbitR * (0.86 + u01(mix64(hBird ^ 0x04n)) * 0.28);
          rec.wallTanS = wallTanS;
          rec.wallTanU = wallTanU;
          rec.wingspanM = 1.65 + u01(mix64(hBird ^ 0x05n)) * 0.85;
          rec.phase = (basePhase + b / flockCount + u01(mix64(hBird ^ 0x06n)) * 0.08) % 1;
          rec.circuitMode = clamp01(
            flockCircuitMode * (0.75 + u01(mix64(hBird ^ 0x07n)) * 0.25) +
              (1 - flockCircuitMode) * u01(mix64(hBird ^ 0x08n)) * 0.22,
          );
          rec.speedDir = flockSpeed * (0.92 + u01(mix64(hBird ^ 0x09n)) * 0.16);
          rec.variant = u01(mix64(hBird ^ 0x0an));
        }
      }
    }
    markSwiftsDirty(scratch, scratch.recordCount);
  }

  if (scratch.recordCount === 0) {
    return setPackResult(scratch, 0, cacheHit, 'no-cliffs');
  }

  const maxR = CANYON_SWIFTS_MAX_RADIUS_M;
  const cap = CANYON_SWIFTS_CAPS[quality];
  const k =
    allowWasm &&
    scratch.recordCount <= CANYON_SWIFTS_WASM_MAX_RECORDS &&
    cap <= CANYON_SWIFTS_WASM_MAX_OUT
      ? getCanyonSwiftsWasmKernel()
      : null;

  if (k) {
    ensureSwiftsResidentInWasm(scratch, scratch.recordCount, k);
    const visibleCount = k.exports.filterAndPackSwifts(
      scratch.recordCount,
      camAbsS,
      camU,
      circumferenceM,
      maxR,
      cap,
    );
    if (visibleCount === 0) {
      return setPackResult(scratch, 0, cacheHit, 'no-cliffs');
    }
    const slice = k.outSlices[visibleCount];
    if (slice) {
      scratch.packed.set(slice, 0);
    }
    return setPackResult(scratch, visibleCount, cacheHit, 'none');
  }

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
    return setPackResult(scratch, 0, cacheHit, 'no-cliffs');
  }

  const visibleCount = Math.min(candidateCount, cap);

  // Partial selection sort for top `visibleCount` nearest swifts (zero heap allocations).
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
    // Smooth near-camera & far-horizon distance fade so swifts never pop in or clip the lens.
    const nearFade = smoothstep(5.0, 18.0, dist);
    const farFade = 1.0 - smoothstep(maxR * 0.68, maxR, dist);
    const distFade = nearFade * farFade;

    const base = i * CANYON_SWIFTS_INSTANCE_FLOATS;
    // vec4 anchor: ds, du, altHM, orbitRadiusM
    packed[base] = ds;
    packed[base + 1] = du;
    packed[base + 2] = rec.altHM;
    packed[base + 3] = rec.orbitRadiusM;
    // vec4 tangentWing: wallTanS, wallTanU, wingspanM, phase
    packed[base + 4] = rec.wallTanS;
    packed[base + 5] = rec.wallTanU;
    packed[base + 6] = rec.wingspanM;
    packed[base + 7] = rec.phase;
    // vec4 flightStyle: circuitMode, speedDir, distFade, variant
    packed[base + 8] = rec.circuitMode;
    packed[base + 9] = rec.speedDir;
    packed[base + 10] = distFade;
    packed[base + 11] = rec.variant;
  }

  return setPackResult(scratch, visibleCount, cacheHit, 'none');
}
