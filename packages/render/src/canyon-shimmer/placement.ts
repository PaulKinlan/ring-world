// Deterministic wrap-safe arid canyon / desert cell grid & zero-allocation instance packing
// for Sunlit Badlands & Desert Red-Rock Thermal Heat-Haze Shimmer (`?flags=canyon-shimmer`,
// unused order 327 = PASS_ORDER.clouds + 17, per #4440 avoiding occupied 325 & lagoon-turtles 326). Generator-gated
// (`'arid-rich'` on `badlands-hoodoos-v1`/`mesa-buttes-v1`/`canyon-rift-v1`/`desert-dunes-v1`/
// `salt-flats-v1`, strict 0-draw `'non-arid'` skip elsewhere), midday/afternoon solar heating
// gate (`sunElevRad >= 0.22`), warm-frame 0-probe cell cache + dedicated 0-probe AGL cache
// (`AGL > 260 m` steady frames take 0 probes), strict pre-probe O'Neill Option B glass
// window-strip exclusion (even `6` & odd `3` bands, 1.5% + halfWidthM margin), WCAG-calm
// 0.28 HDR cap, and exact 0-byte `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  CANYON_SHIMMER_F64_STRIDE,
  CANYON_SHIMMER_MAX_WASM_CELLS,
  type CanyonShimmerWasmKernel,
  getCanyonShimmerWasmKernel,
} from './wasm/index.ts';

/**
 * Overflow-safe wrapped along-ring coordinate in `[0, circM)` for `CanyonShimmerPass`.
 * Uses the exact `ts0 * TILE_BASE_M + s` fast path when finite and falls back to modular
 * `TILE_BASE_M` reduction so extreme tile indices (`ts0 = 1e305`) stay finite without NaN/Inf.
 */
export function wrapCanyonShimmerAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || circM <= 0) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  const tilePart =
    Number.isFinite(tilesPerCirc) && tilesPerCirc > 0
      ? floorMod(ts0, tilesPerCirc) * TILE_BASE_M
      : floorMod(ts0, circM) * floorMod(TILE_BASE_M, circM);
  const wrapped = floorMod(tilePart + floorMod(s, circM), circM);
  return wrapped === 0 ? 0 : wrapped;
}

/** Feature flag enabling badlands & desert thermal heat-haze shimmer (`?flags=canyon-shimmer`). */
export const CANYON_SHIMMER_FLAG = 'canyon-shimmer';

/** Unused post-cloud pass order (`327`, verified unused on `origin/main` per `#4440`). */
export const CANYON_SHIMMER_PASS_ORDER = PASS_ORDER.clouds + 17;

export const CANYON_SHIMMER_CELL_M = 72;
export const CANYON_SHIMMER_GRID_RADIUS = 8; // 17x17 cells => +-576 m range
export const CANYON_SHIMMER_MAX_RANGE_M = CANYON_SHIMMER_CELL_M * CANYON_SHIMMER_GRID_RADIUS; // 576 m
export const CANYON_SHIMMER_MAX_HIGH = 64;
export const CANYON_SHIMMER_MAX_LOW = 32;
export const CANYON_SHIMMER_MIN_GROUND_H_M = 2.0;
export const CANYON_SHIMMER_MAX_AGL_M = 260;
export const CANYON_SHIMMER_MIN_SUN_ELEV_RAD = 0.22;
export const CANYON_SHIMMER_MIN_AIR_DENSITY = 0.02;
export const CANYON_SHIMMER_MAX_HDR_CAP = 0.28;
export const CANYON_SHIMMER_ONEILL_MARGIN_FRAC = 0.015;

/** Uniform buffer size: 4 x vec4<f32> = 16 floats = 64 bytes (16-byte aligned). */
export const CANYON_SHIMMER_UNIFORM_FLOATS = 16;
export const CANYON_SHIMMER_UNIFORM_BYTES = CANYON_SHIMMER_UNIFORM_FLOATS * 4;

/** Per-veil storage stride: 2 x vec4<f32> = 8 floats = 32 bytes. */
export const CANYON_SHIMMER_INSTANCE_FLOATS = 8;
export const CANYON_SHIMMER_INSTANCE_BYTES = CANYON_SHIMMER_INSTANCE_FLOATS * 4;
export const CANYON_SHIMMER_STORAGE_FLOATS =
  CANYON_SHIMMER_MAX_HIGH * CANYON_SHIMMER_INSTANCE_FLOATS;
export const CANYON_SHIMMER_STORAGE_BYTES = CANYON_SHIMMER_STORAGE_FLOATS * 4;

export type CanyonShimmerBiomeMode = 'arid-rich' | 'non-arid';

export type CanyonShimmerSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'non-arid'
  | 'cool-sun'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-ground'
  | 'zero-viewport';

export type CanyonShimmerHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface CanyonShimmerViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CanyonShimmerDebugOverride {
  /** Override solar elevation (rad); `< 0.22` triggers `cool-sun` skip. */
  readonly sunElevRad?: number;
  /** Override overall heat-shimmer intensity `[0, 1]`. */
  readonly shimmerGain?: number;
  /** Override generator biome classification for deterministic tests. */
  readonly biomeMode?: CanyonShimmerBiomeMode;
}

export interface CanyonShimmerPackResult {
  active: boolean;
  reason: CanyonShimmerSkipReason;
  biomeMode: CanyonShimmerBiomeMode;
  veilCount: number;
  shimmerGain: number;
  sunElevRad: number;
  camAglM: number;
  cacheHit: boolean;
  probes: number;
}

interface CachedVeil {
  worldS: number;
  worldU: number;
  baseH: number;
  halfWidthM: number;
  heightM: number;
  warmthBias: number;
  phase: number;
  riseRate: number;
}

export interface CanyonShimmerScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly veils: CachedVeil[];
  readonly result: CanyonShimmerPackResult;
  veilCount: number;
  // Dedicated AGL cache so steady high-altitude (> 260 m) frames take 0 probes.
  cachedGroundH: number;
  cachedAglRingSeed: bigint;
  cachedAglCirc: number;
  cachedAglGenerator: string;
  cachedAglSampler: CanyonShimmerHeightSampler | null;
  cachedAglCellS: number;
  cachedAglCellU: number;
  hasAglCache: boolean;
  // Concentric arid-terrain cell cache.
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedBiomeMode: CanyonShimmerBiomeMode;
  cachedCap: number;
  cachedSampler: CanyonShimmerHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

const ARID_RICH_GENERATORS = new Set<string>([
  'badlands-hoodoos-v1',
  'mesa-buttes-v1',
  'canyon-rift-v1',
  'desert-dunes-v1',
  'salt-flats-v1',
]);

interface CellOffset {
  readonly ds: number;
  readonly du: number;
}

const CONCENTRIC_OFFSETS: readonly CellOffset[] = (() => {
  const list: Array<CellOffset & { readonly r2: number }> = [];
  for (let du = -CANYON_SHIMMER_GRID_RADIUS; du <= CANYON_SHIMMER_GRID_RADIUS; du++) {
    for (let ds = -CANYON_SHIMMER_GRID_RADIUS; ds <= CANYON_SHIMMER_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= CANYON_SHIMMER_GRID_RADIUS * CANYON_SHIMMER_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

export function createCanyonShimmerScratch(): CanyonShimmerScratch {
  const veils: CachedVeil[] = [];
  for (let i = 0; i < CANYON_SHIMMER_MAX_HIGH; i++) {
    veils.push({
      worldS: 0,
      worldU: 0,
      baseH: 10,
      halfWidthM: 20,
      heightM: 14,
      warmthBias: 0.5,
      phase: 0,
      riseRate: 0.25,
    });
  }
  return {
    uniforms: new Float32Array(CANYON_SHIMMER_UNIFORM_FLOATS),
    instances: new Float32Array(CANYON_SHIMMER_STORAGE_FLOATS),
    light: createLightSample(),
    veils,
    result: {
      active: false,
      reason: 'uninitialized',
      biomeMode: 'non-arid',
      veilCount: 0,
      shimmerGain: 0,
      sunElevRad: 0,
      camAglM: 0,
      cacheHit: false,
      probes: 0,
    },
    veilCount: 0,
    cachedGroundH: 0,
    cachedAglRingSeed: 0n,
    cachedAglCirc: 0,
    cachedAglGenerator: '',
    cachedAglSampler: null,
    cachedAglCellS: Number.NaN,
    cachedAglCellU: Number.NaN,
    hasAglCache: false,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedGenerator: '',
    cachedBiomeMode: 'non-arid',
    cachedCap: 0,
    cachedSampler: null,
    cachedCellS: Number.NaN,
    cachedCellU: Number.NaN,
    hasCache: false,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  if (v <= lo) return lo;
  if (v >= hi) return hi;
  return v === 0 ? 0 : v;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hash2u(ix: number, iy: number, seedLow: number): number {
  let h = Math.imul(ix, 374761393) ^ Math.imul(iy, 668265263) ^ Math.imul(seedLow, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function wrapDeltaS(fromS: number, toS: number, circM: number): number {
  let d = toS - fromS;
  if (circM > 0) {
    d = floorMod(d + circM * 0.5, circM) - circM * 0.5;
  }
  return d;
}

function isWreckedRing(ring: Readonly<RingSpec>): boolean {
  const rec = ring as Readonly<RingSpec> & {
    readonly condition?: unknown;
    readonly wrecked?: unknown;
  };
  return (
    (typeof rec.condition === 'string' && rec.condition.trim().toLowerCase() === 'wrecked') ||
    rec.wrecked === true
  );
}

export function resolveCanyonShimmerGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as Readonly<RingSpec> & {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string') {
    const trimmed = rec.generator.trim().toLowerCase();
    if (trimmed.length > 0) return trimmed;
  }
  if (typeof rec.terrain?.generator === 'string') {
    const trimmed = rec.terrain.generator.trim().toLowerCase();
    if (trimmed.length > 0) return trimmed;
  }
  return 'ring-v1';
}

/**
 * Classifies badlands & desert heat-shimmer eligibility from the ring's active world generator:
 * - `'arid-rich'` on `badlands-hoodoos-v1`, `mesa-buttes-v1`, `canyon-rift-v1`,
 *   `desert-dunes-v1`, and `salt-flats-v1`
 * - `'non-arid'` (strict 0-draw skip) on all polar, lush, ocean, volcanic, and temperate generators.
 */
export function classifyCanyonShimmerBiome(ring: Readonly<RingSpec>): CanyonShimmerBiomeMode {
  const gen = resolveCanyonShimmerGeneratorId(ring);
  return ARID_RICH_GENERATORS.has(gen) ? 'arid-rich' : 'non-arid';
}

/**
 * Strict O'Neill Option B glass window-strip exclusion normalizing even (`6`) & odd (`3`) bands
 * via `windowBandPairCount(ring)` and checking center + `±halfWidthM` edges with a `1.5%` strip margin.
 */
export function isCanyonShimmerInOneillWindow(
  ring: Readonly<RingSpec>,
  worldSM: number,
  halfWidthM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0 || !(ring.circumferenceM > 0)) return false;
  const circ = ring.circumferenceM;
  const marginM = (CANYON_SHIMMER_ONEILL_MARGIN_FRAC / pairs) * circ;
  const padM = Math.max(0, halfWidthM) + marginM;

  const sCenter = floorMod(worldSM / circ, 1);
  if (isOneillWindowStrip(ring, sCenter)) return true;
  const sMinus = floorMod((worldSM - padM) / circ, 1);
  if (isOneillWindowStrip(ring, sMinus)) return true;
  const sPlus = floorMod((worldSM + padM) / circ, 1);
  if (isOneillWindowStrip(ring, sPlus)) return true;
  return false;
}

function probeHeight(
  sampler: CanyonShimmerHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circ = ring.circumferenceM > 0 ? ring.circumferenceM : 1;
  const wrappedS = floorMod(worldS, circ);
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOffsetM = wrappedS - ts0 * TILE_BASE_M;
  return sampler(ring, ts0, sOffsetM, worldU);
}

interface VeilWasmBacking {
  veilsSnapshotF64: Float64Array;
  veilCount: number;
  veilsDirty: boolean;
  tsVeilsStale: boolean;
}

const veilBacking = new WeakMap<CanyonShimmerScratch, VeilWasmBacking>();
let activeVeilOwner: CanyonShimmerScratch | null = null;
let activeVeilKernel: CanyonShimmerWasmKernel | null = null;

function getVeilBacking(scratch: CanyonShimmerScratch): VeilWasmBacking {
  let b = veilBacking.get(scratch);
  if (!b) {
    b = {
      veilsSnapshotF64: new Float64Array(CANYON_SHIMMER_MAX_HIGH * CANYON_SHIMMER_F64_STRIDE),
      veilCount: 0,
      veilsDirty: true,
      tsVeilsStale: false,
    };
    veilBacking.set(scratch, b);
  }
  return b;
}

function snapshotVeilsToFlat(
  scratch: CanyonShimmerScratch,
  count: number,
  dst: Float64Array,
): void {
  for (let i = 0; i < count; i++) {
    const v = scratch.veils[i];
    if (!v) break;
    const base = i * CANYON_SHIMMER_F64_STRIDE;
    dst[base + 0] = v.worldS;
    dst[base + 1] = v.worldU;
    dst[base + 2] = v.baseH;
    dst[base + 3] = v.halfWidthM;
    dst[base + 4] = v.heightM;
    dst[base + 5] = v.warmthBias;
    dst[base + 6] = v.phase;
    dst[base + 7] = v.riseRate;
  }
}

function syncVeilsObjectsFromFlat(
  scratch: CanyonShimmerScratch,
  count: number,
  src: Float64Array,
): void {
  for (let i = 0; i < count; i++) {
    const v = scratch.veils[i];
    if (!v) break;
    const base = i * CANYON_SHIMMER_F64_STRIDE;
    v.worldS = src[base + 0] ?? 0;
    v.worldU = src[base + 1] ?? 0;
    v.baseH = src[base + 2] ?? 0;
    v.halfWidthM = src[base + 3] ?? 0;
    v.heightM = src[base + 4] ?? 0;
    v.warmthBias = src[base + 5] ?? 0;
    v.phase = src[base + 6] ?? 0;
    v.riseRate = src[base + 7] ?? 0;
  }
}

function ensureVeilResidentInWasm(
  scratch: CanyonShimmerScratch,
  count: number,
  k: CanyonShimmerWasmKernel,
): void {
  if (activeVeilOwner === scratch && activeVeilKernel === k) {
    return;
  }
  const b = getVeilBacking(scratch);
  const floatsNeeded = count * CANYON_SHIMMER_F64_STRIDE;
  if (b.veilsDirty || b.veilCount !== count) {
    snapshotVeilsToFlat(scratch, count, b.veilsSnapshotF64);
    b.veilCount = count;
    b.veilsDirty = false;
  }
  k.veilsF64.set(b.veilsSnapshotF64.subarray(0, floatsNeeded));
  activeVeilOwner = scratch;
  activeVeilKernel = k;
}

/**
 * Pure TypeScript reference implementation of `packCanyonShimmerInto` for parity tests
 * and fallback verification.
 */
export function packCanyonShimmerIntoTs(
  ring: Readonly<RingSpec>,
  view: CanyonShimmerViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanyonShimmerHeightSampler | null,
  override: CanyonShimmerDebugOverride | null,
  scratch: CanyonShimmerScratch,
  cylinderSources: boolean,
): CanyonShimmerPackResult {
  return packCanyonShimmerIntoImpl(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    heightSampler,
    override,
    scratch,
    true,
    cylinderSources,
  );
}

/**
 * Packs sunlit badlands & desert thermal heat-haze shimmer uniforms + visible veil instances
 * into `scratch.uniforms` and `scratch.instances` with zero per-frame heap allocations.
 */
export function packCanyonShimmerInto(
  ring: Readonly<RingSpec>,
  view: CanyonShimmerViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanyonShimmerHeightSampler | null,
  override: CanyonShimmerDebugOverride | null,
  scratch: CanyonShimmerScratch,
  cylinderSources: boolean,
): CanyonShimmerPackResult {
  return packCanyonShimmerIntoImpl(
    ring,
    view,
    timeS,
    viewportW,
    viewportH,
    activeFlag,
    reducedMotion,
    qualityHigh,
    heightSampler,
    override,
    scratch,
    false,
    cylinderSources,
  );
}

function packCanyonShimmerIntoImpl(
  ring: Readonly<RingSpec>,
  view: CanyonShimmerViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanyonShimmerHeightSampler | null,
  override: CanyonShimmerDebugOverride | null,
  scratch: CanyonShimmerScratch,
  forceTs: boolean,
  cylinderSources: boolean,
): CanyonShimmerPackResult {
  const res = scratch.result;
  res.active = false;
  res.veilCount = 0;
  res.shimmerGain = 0;
  res.sunElevRad = 0;
  res.camAglM = 0;
  res.cacheHit = false;
  res.probes = 0;

  const genId = ring ? resolveCanyonShimmerGeneratorId(ring) : 'ring-v1';
  const biomeMode = override?.biomeMode ?? (ring ? classifyCanyonShimmerBiome(ring) : 'non-arid');
  res.biomeMode = biomeMode;

  if (!activeFlag) {
    res.reason = 'disabled';
    return res;
  }
  if (
    !(viewportW >= 1 && viewportH >= 1 && Number.isFinite(viewportW) && Number.isFinite(viewportH))
  ) {
    res.reason = 'zero-viewport';
    return res;
  }
  if (
    !ring ||
    !(ring.radiusM > 0) ||
    !(ring.circumferenceM > 0) ||
    !(ring.widthM > 0) ||
    !Number.isFinite(view.ts0) ||
    !Number.isFinite(view.s) ||
    !Number.isFinite(view.u) ||
    !Number.isFinite(view.h) ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    res.reason = 'uninitialized';
    return res;
  }
  if (isWreckedRing(ring)) {
    res.reason = 'wrecked';
    return res;
  }
  const airDensity = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(airDensity) || airDensity <= CANYON_SHIMMER_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }
  if (biomeMode === 'non-arid') {
    res.reason = 'non-arid';
    return res;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = wrapCanyonShimmerAbsS(view, ring.circumferenceM);

  // Midday / afternoon solar heating gate: strictly skip below 0.22 rad (~12.6 deg).
  let sunElevRad = 0.55;
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  } else {
    frameLightAtInto(ring, camS, view.u, safeTime, scratch.light, cylinderSources);
    sunElevRad = Math.asin(clamp(scratch.light.sunDirLocal[2], -1, 1));
  }
  res.sunElevRad = sunElevRad;

  if (sunElevRad < CANYON_SHIMMER_MIN_SUN_ELEV_RAD) {
    res.reason = 'cool-sun';
    return res;
  }

  const sampler = heightSampler ?? syntheticHeightAt;
  const cap = qualityHigh ? CANYON_SHIMMER_MAX_HIGH : CANYON_SHIMMER_MAX_LOW;
  const bands = windowBandPairCount(ring);
  const cellS = Math.floor(camS / CANYON_SHIMMER_CELL_M);
  const cellU = Math.floor(view.u / CANYON_SHIMMER_CELL_M);
  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / CANYON_SHIMMER_CELL_M));
  const halfW = Math.max(CANYON_SHIMMER_CELL_M, ring.widthM * 0.5 - CANYON_SHIMMER_CELL_M);
  const ringSeed = ring.seed ?? 0n;
  const seedLow =
    typeof ring.seed === 'bigint'
      ? Number(ring.seed & 0xffffffffn)
      : typeof ring.seed === 'number' && Number.isFinite(ring.seed)
        ? Math.floor(ring.seed) >>> 0
        : 0x74c21a93;

  // Dedicated warm-frame 0-probe AGL cache so steady high-altitude frames take 0 probes.
  const canReuseAglCache =
    scratch.hasAglCache &&
    scratch.cachedAglRingSeed === ringSeed &&
    scratch.cachedAglCirc === circ &&
    scratch.cachedAglGenerator === genId &&
    scratch.cachedAglSampler === sampler &&
    scratch.cachedAglCellS === cellS &&
    scratch.cachedAglCellU === cellU;

  let probes = 0;
  let groundH = scratch.cachedGroundH;
  if (!canReuseAglCache) {
    groundH = probeHeight(sampler, ring as RingSpec, camS, view.u);
    probes++;
    if (!Number.isFinite(groundH)) groundH = 0;
    scratch.cachedGroundH = groundH;
    scratch.cachedAglRingSeed = ringSeed;
    scratch.cachedAglCirc = circ;
    scratch.cachedAglGenerator = genId;
    scratch.cachedAglSampler = sampler;
    scratch.cachedAglCellS = cellS;
    scratch.cachedAglCellU = cellU;
    scratch.hasAglCache = true;
  }

  const camAglM = view.h - Math.max(0, groundH);
  res.camAglM = camAglM;
  if (camAglM > CANYON_SHIMMER_MAX_AGL_M) {
    res.cacheHit = canReuseAglCache;
    res.probes = probes;
    res.reason = 'high-altitude';
    return res;
  }

  const canReuseCache =
    scratch.hasCache &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circ &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === bands &&
    scratch.cachedGenerator === genId &&
    scratch.cachedBiomeMode === biomeMode &&
    scratch.cachedCap === cap &&
    scratch.cachedSampler === sampler &&
    scratch.cachedCellS === cellS &&
    scratch.cachedCellU === cellU;

  const k = forceTs ? null : getCanyonShimmerWasmKernel();
  const useWasm =
    k !== null &&
    totalCellsS <= 1e14 &&
    Math.abs(cellS) <= 1e14 &&
    Math.abs(cellU) < 0x3fffffff &&
    CONCENTRIC_OFFSETS.length <= CANYON_SHIMMER_MAX_WASM_CELLS;

  if (canReuseCache) {
    res.cacheHit = true;
  } else {
    let count = 0;
    const selectChance = 0.56;
    const mutableRing = ring as RingSpec;
    const maxVeils = Math.min(cap, scratch.veils.length, CANYON_SHIMMER_MAX_WASM_CELLS);

    if (useWasm && k) {
      if (!k.offsetsLoaded) {
        const offsets = k.offsetsI32;
        for (let i = 0; i < CONCENTRIC_OFFSETS.length; i++) {
          const off = CONCENTRIC_OFFSETS[i];
          const base = i * 2;
          offsets[base] = off?.ds ?? 0;
          offsets[base + 1] = off?.du ?? 0;
        }
        k.offsetsLoaded = true;
      }

      const candTs0 = k.candTs0;
      const candSOff = k.candSOff;
      const candU = k.candU;
      const candH = k.candH;
      const nextOffI32 = k.nextOffI32;
      const totalOffsets = CONCENTRIC_OFFSETS.length;
      let offCursor = 0;
      let probed = 0;
      let valid = 0;

      while (
        valid < maxVeils &&
        offCursor < totalOffsets &&
        probed < CANYON_SHIMMER_MAX_WASM_CELLS
      ) {
        const needed = Math.min(maxVeils - valid, CANYON_SHIMMER_MAX_WASM_CELLS - probed);
        const batchCount = k.exports.prepCanyonCells(
          offCursor,
          totalOffsets,
          probed,
          needed,
          cellS,
          cellU,
          totalCellsS,
          halfW,
          circ,
          seedLow,
          selectChance,
          bands,
          TILE_BASE_M,
        );
        offCursor = nextOffI32[0] ?? totalOffsets;
        const batchEnd = probed + batchCount;
        for (; probed < batchEnd && valid < maxVeils; probed++) {
          const hC = sampler(
            mutableRing,
            candTs0[probed] ?? 0,
            candSOff[probed] ?? 0,
            candU[probed] ?? 0,
          );
          candH[probed] = hC;
          probes++;
          if (Number.isFinite(hC) && hC >= CANYON_SHIMMER_MIN_GROUND_H_M) {
            valid++;
          }
        }
      }

      count = k.exports.evalCanyonVeils(probed, maxVeils, seedLow);
      const b = getVeilBacking(scratch);
      if (count > 0) {
        const srcSlice = k.veilSlices[count];
        if (srcSlice) {
          b.veilsSnapshotF64.set(srcSlice);
        }
      }
      b.veilCount = count;
      b.veilsDirty = false;
      b.tsVeilsStale = count > 0;
      activeVeilOwner = scratch;
      activeVeilKernel = k;
    } else {
      for (let i = 0; i < CONCENTRIC_OFFSETS.length && count < maxVeils; i++) {
        const off = CONCENTRIC_OFFSETS[i];
        if (!off) continue;
        const gS = floorMod(cellS + off.ds, totalCellsS);
        const gU = cellU + off.du;

        const uCenter = (gU + 0.5) * CANYON_SHIMMER_CELL_M;
        if (Math.abs(uCenter) > halfW) continue;

        const h0 = hash2u(gS, gU, seedLow);
        if (h0 > selectChance) continue;

        const jS = (hash2u(gS + 19, gU - 37, seedLow ^ 0x9e3779b9) - 0.5) * 0.74;
        const jU = (hash2u(gS - 41, gU + 23, seedLow ^ 0x7f4a7c15) - 0.5) * 0.74;
        const worldS = floorMod((gS + 0.5 + jS) * CANYON_SHIMMER_CELL_M, circ);
        const worldU = clamp(uCenter + jU * CANYON_SHIMMER_CELL_M, -halfW, halfW);

        const sizeHash = hash2u(gS + 67, gU + 29, seedLow ^ 0x243f6a88);
        const halfWidthM = 12 + sizeHash * 16; // 24..56 m baked canyon-floor heat veil

        // Strict pre-probe O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands, 1.5% + halfWidthM margin).
        if (bands > 0 && isCanyonShimmerInOneillWindow(ring, worldS, halfWidthM)) {
          continue;
        }

        const hC = probeHeight(sampler, mutableRing, worldS, worldU);
        probes++;
        if (!Number.isFinite(hC) || hC < CANYON_SHIMMER_MIN_GROUND_H_M) continue;

        const v = scratch.veils[count];
        if (!v) break;
        const hPhase = hash2u(gS - 13, gU + 53, seedLow ^ 0x85ebca6b);
        const hWarm = hash2u(gS + 83, gU - 47, seedLow ^ 0xc2b2ae35);
        v.worldS = worldS;
        v.worldU = worldU;
        v.baseH = hC + 0.4;
        v.halfWidthM = halfWidthM;
        v.heightM = 10 + sizeHash * 14; // 10..24 m rising convective shimmer veil
        v.warmthBias = hWarm;
        v.phase = hPhase * Math.PI * 2;
        // Calm heat-shimmer rise cadence (0.18..0.34 Hz).
        v.riseRate = 0.18 + hWarm * 0.16;
        count++;
      }

      const b = veilBacking.get(scratch);
      if (b) {
        b.veilsDirty = true;
        b.tsVeilsStale = false;
      }
      if (activeVeilOwner === scratch) {
        activeVeilOwner = null;
      }
    }

    scratch.veilCount = count;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circ;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = bands;
    scratch.cachedGenerator = genId;
    scratch.cachedBiomeMode = biomeMode;
    scratch.cachedCap = cap;
    scratch.cachedSampler = sampler;
    scratch.cachedCellS = cellS;
    scratch.cachedCellU = cellU;
    scratch.hasCache = true;
  }

  res.probes = probes;
  if (scratch.veilCount <= 0) {
    res.reason = 'no-ground';
    return res;
  }

  const sunHeat = smoothstep(CANYON_SHIMMER_MIN_SUN_ELEV_RAD, 0.58, sunElevRad);
  const airFactor = smoothstep(CANYON_SHIMMER_MIN_AIR_DENSITY, 0.45, airDensity);
  const aglFade = 1 - smoothstep(140, CANYON_SHIMMER_MAX_AGL_M, Math.max(0, camAglM));
  const shimmerGain =
    override?.shimmerGain !== undefined && Number.isFinite(override.shimmerGain)
      ? clamp(override.shimmerGain, 0, 1)
      : clamp((0.3 + 0.7 * sunHeat) * airFactor * aglFade, 0, 1);
  res.shimmerGain = shimmerGain;
  if (shimmerGain <= 1e-4) {
    res.reason = 'cool-sun';
    return res;
  }

  // Left-handed Arcward camera horizontal right vector: (-sin(yaw), cos(yaw), 0).
  const camRightX = -Math.sin(view.yaw);
  const camRightY = Math.cos(view.yaw);
  const animTimeRaw = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const animTimeS = animTimeRaw === 0 ? 0 : animTimeRaw;
  const motionScale = reducedMotion ? 0 : 1;

  // Slightly cooler salt-gold tint on salt-flats-v1 vs deep red-rock ochre on badlands/mesas/canyons.
  const isSalt = genId === 'salt-flats-v1';
  const tintR = isSalt ? 1.0 : 1.0;
  const tintG = isSalt ? 0.92 : 0.72;
  const tintB = isSalt ? 0.72 : 0.36;

  const u = scratch.uniforms;
  // vec4 0: camRight.xy, animTimeS, motionScale
  u[0] = camRightX;
  u[1] = camRightY;
  u[2] = animTimeS;
  u[3] = motionScale;
  // vec4 1: shimmerGain, maxHdr, maxRangeM, sunHeat
  u[4] = shimmerGain;
  u[5] = CANYON_SHIMMER_MAX_HDR_CAP;
  u[6] = CANYON_SHIMMER_MAX_RANGE_M;
  u[7] = sunHeat;
  // vec4 2: camH, radiusM, sunElevRad, veilCount
  u[8] = view.h;
  u[9] = ring.radiusM;
  u[10] = sunElevRad;
  u[11] = scratch.veilCount;
  // vec4 3: heatTint.rgb, reserved
  u[12] = tintR;
  u[13] = tintG;
  u[14] = tintB;
  u[15] = 0;

  const inst = scratch.instances;
  const count = scratch.veilCount;
  if (!forceTs && k && count <= CANYON_SHIMMER_MAX_WASM_CELLS) {
    ensureVeilResidentInWasm(scratch, count, k);
    k.exports.packCanyonVeils(count, camS, view.u, circ);
    const slice = k.outSlices[count];
    if (slice) {
      inst.set(slice);
    }
  } else {
    const bFallback = veilBacking.get(scratch);
    if (bFallback?.tsVeilsStale) {
      syncVeilsObjectsFromFlat(scratch, count, bFallback.veilsSnapshotF64);
      bFallback.tsVeilsStale = false;
    }
    for (let i = 0; i < count; i++) {
      const v = scratch.veils[i];
      if (!v) continue;
      const base = i * CANYON_SHIMMER_INSTANCE_FLOATS;
      inst[base + 0] = wrapDeltaS(camS, v.worldS, circ);
      inst[base + 1] = v.worldU - view.u;
      inst[base + 2] = v.baseH;
      inst[base + 3] = v.halfWidthM;
      inst[base + 4] = v.heightM;
      inst[base + 5] = v.warmthBias;
      inst[base + 6] = v.phase;
      inst[base + 7] = v.riseRate;
    }
  }

  res.active = true;
  res.reason = 'active';
  res.veilCount = count;
  return res;
}
