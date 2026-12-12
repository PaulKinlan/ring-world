// Deterministic wrap-safe woodland cell grid & zero-allocation instance packing for
// Sunlit Woodland Golden Pollen & Dusk Forest Spores (`?flags=canopy-spores`, order 399 =
// PASS_ORDER.clouds + 89). Generator-gated (`'lush-rich'` on `cloud-forest-v1`/
// `terraced-garden-v1`/`karst-towers-v1`/`braided-delta-v1`, `'woodland'` on `ring-v1`/
// `oneill-banded-v1`/`archipelago-v1`/`alpine-fjord-v1`, strict 0-draw `'barren-skip'` on
// `desert-dunes-v1`/`salt-flats-v1`/`glacial-icecap-v1`/`volcanic-caldera-v1`), warm-frame
// 0-probe cell & AGL cache, strict pre-probe O'Neill Option B glass window-strip exclusion
// (even `6` & odd `3` bands, 1.5% margin), WCAG-calm 0.38 HDR cap, and exact 0-byte
// `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  CANOPY_SPORES_F64_STRIDE,
  CANOPY_SPORES_MAX_WASM_CELLS,
  type CanopySporesWasmKernel,
  getCanopySporesWasmKernel,
} from './wasm/index.ts';

/** Feature flag enabling woodland golden pollen & dusk forest spores (`?flags=canopy-spores`). */
export const CANOPY_SPORES_FLAG = 'canopy-spores';

/** Unused post-cloud pass order (`399`, strictly before `post` `400`). */
export const CANOPY_SPORES_PASS_ORDER = PASS_ORDER.clouds + 89;

export const CANOPY_SPORES_CELL_M = 48;
export const CANOPY_SPORES_GRID_RADIUS = 7; // 15x15 cells => +-336 m range
export const CANOPY_SPORES_MAX_RANGE_M = CANOPY_SPORES_CELL_M * CANOPY_SPORES_GRID_RADIUS; // 336 m
export const CANOPY_SPORES_MAX_HIGH = 128;
export const CANOPY_SPORES_MAX_LOW = 64;
export const CANOPY_SPORES_MIN_WOODLAND_H_M = 5;
export const CANOPY_SPORES_MAX_WOODLAND_H_M = 360;
export const CANOPY_SPORES_MAX_AGL_M = 120;
export const CANOPY_SPORES_MIN_SUN_ELEV_RAD = -0.18;
export const CANOPY_SPORES_MIN_AIR_DENSITY = 0.02;
export const CANOPY_SPORES_MAX_HDR_CAP = 0.38;
export const CANOPY_SPORES_ONEILL_MARGIN_FRAC = 0.015;

/** Uniform buffer size: 5 x vec4<f32> = 20 floats = 80 bytes (16-byte aligned). */
export const CANOPY_SPORES_UNIFORM_FLOATS = 20;
export const CANOPY_SPORES_UNIFORM_BYTES = CANOPY_SPORES_UNIFORM_FLOATS * 4;

/** Per-spore storage stride: 2 x vec4<f32> = 8 floats = 32 bytes. */
export const CANOPY_SPORES_INSTANCE_FLOATS = 8;
export const CANOPY_SPORES_INSTANCE_BYTES = CANOPY_SPORES_INSTANCE_FLOATS * 4;
export const CANOPY_SPORES_STORAGE_FLOATS = CANOPY_SPORES_MAX_HIGH * CANOPY_SPORES_INSTANCE_FLOATS;
export const CANOPY_SPORES_STORAGE_BYTES = CANOPY_SPORES_STORAGE_FLOATS * 4;

export type CanopySporesBiomeMode = 'lush-rich' | 'woodland' | 'barren-skip';

export type CanopySporesSkipReason =
  | 'active'
  | 'uninitialized'
  | 'disabled'
  | 'barren-skip'
  | 'deep-night'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-woodland'
  | 'zero-viewport';

export type CanopySporesHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export interface CanopySporesViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface CanopySporesDebugOverride {
  /** Override solar elevation (rad); `< -0.18` triggers `deep-night` skip. */
  readonly sunElevRad?: number;
  /** Override overall glow/density multiplier `[0, 1]`. */
  readonly glowGain?: number;
  /** Override generator biome classification for deterministic tests. */
  readonly biomeMode?: CanopySporesBiomeMode;
}

export interface CanopySporesPackResult {
  active: boolean;
  reason: CanopySporesSkipReason;
  biomeMode: CanopySporesBiomeMode;
  sporeCount: number;
  duskBlend: number;
  sunElevRad: number;
  camAglM: number;
  cacheHit: boolean;
  probes: number;
}

interface CachedSpore {
  worldS: number;
  worldU: number;
  baseH: number;
  radiusM: number;
  driftAmpM: number;
  phase: number;
  driftHz: number;
  speciesMix: number;
}

export interface CanopySporesScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly spores: CachedSpore[];
  readonly result: CanopySporesPackResult;
  sporeCount: number;
  cachedGroundH: number;
  cachedAglRingSeed: bigint;
  cachedAglCirc: number;
  cachedAglGenerator: string;
  cachedAglSampler: CanopySporesHeightSampler | null;
  cachedAglCellS: number;
  cachedAglCellU: number;
  hasAglCache: boolean;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedGenerator: string;
  cachedBiomeMode: CanopySporesBiomeMode;
  cachedCap: number;
  cachedSampler: CanopySporesHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  hasCache: boolean;
}

const LUSH_RICH_GENERATORS = new Set<string>([
  'cloud-forest-v1',
  'terraced-garden-v1',
  'karst-towers-v1',
  'braided-delta-v1',
]);

const BARREN_SKIP_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'salt-flats-v1',
  'glacial-icecap-v1',
  'volcanic-caldera-v1',
]);

interface CellOffset {
  readonly ds: number;
  readonly du: number;
}

const CONCENTRIC_OFFSETS: readonly CellOffset[] = (() => {
  const list: Array<CellOffset & { readonly r2: number }> = [];
  for (let du = -CANOPY_SPORES_GRID_RADIUS; du <= CANOPY_SPORES_GRID_RADIUS; du++) {
    for (let ds = -CANOPY_SPORES_GRID_RADIUS; ds <= CANOPY_SPORES_GRID_RADIUS; ds++) {
      const r2 = ds * ds + du * du;
      if (r2 <= CANOPY_SPORES_GRID_RADIUS * CANOPY_SPORES_GRID_RADIUS + 1) {
        list.push({ ds, du, r2 });
      }
    }
  }
  list.sort((a, b) => a.r2 - b.r2 || a.ds - b.ds || a.du - b.du);
  return list.map(({ ds, du }) => ({ ds, du }));
})();

export function createCanopySporesScratch(): CanopySporesScratch {
  const spores: CachedSpore[] = [];
  for (let i = 0; i < CANOPY_SPORES_MAX_HIGH; i++) {
    spores.push({
      worldS: 0,
      worldU: 0,
      baseH: 10,
      radiusM: 0.45,
      driftAmpM: 2.0,
      phase: 0,
      driftHz: 0.14,
      speciesMix: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(CANOPY_SPORES_UNIFORM_FLOATS),
    instances: new Float32Array(CANOPY_SPORES_STORAGE_FLOATS),
    light: createLightSample(),
    spores,
    result: {
      active: false,
      reason: 'uninitialized',
      biomeMode: 'barren-skip',
      sporeCount: 0,
      duskBlend: 0,
      sunElevRad: 0,
      camAglM: 0,
      cacheHit: false,
      probes: 0,
    },
    sporeCount: 0,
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
    cachedBiomeMode: 'barren-skip',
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

/**
 * Overflow-safe wrapped circumferential position `floorMod(ts0 * TILE_BASE_M + s, circM)`.
 * Preserves exact IEEE-754 parity on finite ranges (including 1 AU rings) while staying
 * finite when `ts0 * TILE_BASE_M` would overflow `float64` (e.g. `ts0 = 1e305`).
 */
export function wrapCanopySporesAbsS(pos: Pick<RingPos, 'ts0' | 's'>, circM: number): number {
  if (!Number.isFinite(circM) || !(circM > 0)) return 0;
  const ts0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = Number.isFinite(pos.s) ? pos.s : 0;
  const raw = ts0 * TILE_BASE_M + s;
  if (Number.isFinite(raw)) {
    const wrapped = floorMod(raw, circM);
    return wrapped === 0 ? 0 : wrapped;
  }
  const tileRem = floorMod(TILE_BASE_M, circM);
  const ts0Rem = floorMod(ts0, circM);
  const sRem = floorMod(s, circM);
  const wrapped = floorMod(ts0Rem * tileRem + sRem, circM);
  return Number.isFinite(wrapped) ? (wrapped === 0 ? 0 : wrapped) : 0;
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

export function resolveCanopySporesGeneratorId(ring: Readonly<RingSpec>): string {
  const rec = ring as Readonly<RingSpec> & {
    readonly generator?: unknown;
    readonly terrain?: { readonly generator?: unknown };
  };
  if (typeof rec.generator === 'string') {
    const norm = rec.generator.trim().toLowerCase();
    if (norm.length > 0) return norm;
  }
  if (typeof rec.terrain?.generator === 'string') {
    const norm = rec.terrain.generator.trim().toLowerCase();
    if (norm.length > 0) return norm;
  }
  return 'ring-v1';
}

/**
 * Classifies woodland canopy pollen/spore eligibility from the ring's active world generator:
 * - `'lush-rich'` on `cloud-forest-v1`, `terraced-garden-v1`, `karst-towers-v1`, `braided-delta-v1`
 * - `'barren-skip'` (strict 0-draw skip) on `desert-dunes-v1`, `salt-flats-v1`,
 *   `glacial-icecap-v1`, `volcanic-caldera-v1`
 * - `'woodland'` on `ring-v1`, `oneill-banded-v1`, `archipelago-v1`, `alpine-fjord-v1`, etc.
 */
export function classifyCanopySporesBiome(ring: Readonly<RingSpec>): CanopySporesBiomeMode {
  const gen = resolveCanopySporesGeneratorId(ring);
  if (LUSH_RICH_GENERATORS.has(gen)) return 'lush-rich';
  if (BARREN_SKIP_GENERATORS.has(gen)) return 'barren-skip';
  return 'woodland';
}

/**
 * Strict O'Neill Option B glass window-strip exclusion normalizing even (`6`) & odd (`3`) bands
 * via `windowBandPairCount(ring)` and checking center + `±padM` edges with a `1.5%` strip margin.
 */
export function isCanopySporesInOneillWindow(
  ring: Readonly<RingSpec>,
  worldSM: number,
  driftMarginM = 0,
): boolean {
  const pairs = windowBandPairCount(ring);
  const circ = ring.circumferenceM;
  if (pairs <= 0 || !Number.isFinite(circ) || !(circ > 0) || !Number.isFinite(worldSM)) {
    return false;
  }
  const marginM = (CANOPY_SPORES_ONEILL_MARGIN_FRAC / pairs) * circ;
  const safeDrift = Number.isFinite(driftMarginM) && driftMarginM > 0 ? driftMarginM : 0;
  const padM = safeDrift + marginM;

  const sCenter = floorMod(worldSM / circ, 1);
  if (isOneillWindowStrip(ring, sCenter)) return true;
  const sMinus = floorMod((worldSM - padM) / circ, 1);
  if (isOneillWindowStrip(ring, sMinus)) return true;
  const sPlus = floorMod((worldSM + padM) / circ, 1);
  if (isOneillWindowStrip(ring, sPlus)) return true;
  return false;
}

function probeHeight(
  sampler: CanopySporesHeightSampler,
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

interface SporeWasmBacking {
  flatSpores: Float64Array | null;
  hasSnapshot: boolean;
  residentKernel: CanopySporesWasmKernel | null;
  sporesDirty: boolean;
}

const sporeBackings = new WeakMap<CanopySporesScratch, SporeWasmBacking>();
let activeSporeOwner: CanopySporesScratch | null = null;
let activeSporeKernel: CanopySporesWasmKernel | null = null;

function getSporeBacking(scratch: CanopySporesScratch): SporeWasmBacking {
  let b = sporeBackings.get(scratch);
  if (b === undefined) {
    b = { flatSpores: null, hasSnapshot: false, residentKernel: null, sporesDirty: false };
    sporeBackings.set(scratch, b);
  }
  return b;
}

function snapshotSporeBacking(
  scratch: CanopySporesScratch,
  b: SporeWasmBacking,
  k: CanopySporesWasmKernel,
): void {
  if (b.hasSnapshot || scratch.sporeCount <= 0) {
    b.hasSnapshot = true;
    return;
  }
  const len = scratch.sporeCount * CANOPY_SPORES_F64_STRIDE;
  if (b.flatSpores === null || b.flatSpores.length < len) {
    b.flatSpores = new Float64Array(CANOPY_SPORES_MAX_WASM_CELLS * CANOPY_SPORES_F64_STRIDE);
  }
  b.flatSpores.set(k.sporesF64.subarray(0, len));
  b.hasSnapshot = true;
}

function syncSporesObjectsFromFlat(scratch: CanopySporesScratch, src: Float64Array): void {
  const count = scratch.sporeCount;
  for (let i = 0; i < count; i++) {
    const sp = scratch.spores[i];
    if (!sp) break;
    const off = i * CANOPY_SPORES_F64_STRIDE;
    sp.worldS = src[off + 0] as number;
    sp.worldU = src[off + 1] as number;
    sp.baseH = src[off + 2] as number;
    sp.radiusM = src[off + 3] as number;
    sp.driftAmpM = src[off + 4] as number;
    sp.phase = src[off + 5] as number;
    sp.driftHz = src[off + 6] as number;
    sp.speciesMix = src[off + 7] as number;
  }
}

function ensureSporeResidentInWasm(
  k: CanopySporesWasmKernel,
  scratch: CanopySporesScratch,
  b: SporeWasmBacking,
): boolean {
  if (scratch.sporeCount > CANOPY_SPORES_MAX_WASM_CELLS) return false;
  if (activeSporeOwner === scratch && activeSporeKernel === k) return true;
  if (activeSporeOwner !== null && activeSporeOwner !== scratch && activeSporeKernel === k) {
    snapshotSporeBacking(activeSporeOwner, getSporeBacking(activeSporeOwner), k);
  }
  const count = scratch.sporeCount;
  if (count > 0) {
    const len = count * CANOPY_SPORES_F64_STRIDE;
    if (b.hasSnapshot && b.flatSpores !== null) {
      k.sporesF64.set(b.flatSpores.subarray(0, len));
    } else if (b.residentKernel !== null) {
      snapshotSporeBacking(scratch, b, b.residentKernel);
      if (b.flatSpores !== null) {
        k.sporesF64.set(b.flatSpores.subarray(0, len));
      }
    } else if (!b.sporesDirty) {
      const dst = k.sporesF64;
      for (let i = 0; i < count; i++) {
        const sp = scratch.spores[i];
        if (!sp) break;
        const off = i * CANOPY_SPORES_F64_STRIDE;
        dst[off + 0] = sp.worldS;
        dst[off + 1] = sp.worldU;
        dst[off + 2] = sp.baseH;
        dst[off + 3] = sp.radiusM;
        dst[off + 4] = sp.driftAmpM;
        dst[off + 5] = sp.phase;
        dst[off + 6] = sp.driftHz;
        dst[off + 7] = sp.speciesMix;
      }
    } else {
      return false;
    }
  }
  b.residentKernel = k;
  activeSporeOwner = scratch;
  activeSporeKernel = k;
  return true;
}

/** Pure TypeScript reference implementation of `packCanopySporesInto` (fallback & parity testing). */
export function packCanopySporesIntoTs(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  cylinderSources: boolean,
): CanopySporesPackResult {
  return packCanopySporesImpl(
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
 * Packs sunlit woodland golden pollen & dusk forest spore uniforms + visible mote instances
 * into `scratch.uniforms` and `scratch.instances` with zero per-frame heap allocations.
 */
export function packCanopySporesInto(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  cylinderSources: boolean,
): CanopySporesPackResult {
  return packCanopySporesImpl(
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

function packCanopySporesImpl(
  ring: Readonly<RingSpec>,
  view: CanopySporesViewInput,
  timeS: number,
  viewportW: number,
  viewportH: number,
  activeFlag: boolean,
  reducedMotion: boolean,
  qualityHigh: boolean,
  heightSampler: CanopySporesHeightSampler | null,
  override: CanopySporesDebugOverride | null,
  scratch: CanopySporesScratch,
  forceTs: boolean,
  cylinderSources: boolean,
): CanopySporesPackResult {
  const res = scratch.result;
  res.active = false;
  res.sporeCount = 0;
  res.duskBlend = 0;
  res.sunElevRad = 0;
  res.camAglM = 0;
  res.cacheHit = false;
  res.probes = 0;

  const genId = ring ? resolveCanopySporesGeneratorId(ring) : 'ring-v1';
  const biomeMode = override?.biomeMode ?? (ring ? classifyCanopySporesBiome(ring) : 'barren-skip');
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
  if (!Number.isFinite(airDensity) || airDensity <= CANOPY_SPORES_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }
  if (biomeMode === 'barren-skip') {
    res.reason = 'barren-skip';
    return res;
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const camS = wrapCanopySporesAbsS(view, ring.circumferenceM);

  // Evaluate solar elevation: deep night (< -0.18 rad) skips cleanly; dusk (-0.18..+0.12)
  // shifts golden sunlit pollen smoothly into luminous emerald-amber forest spores.
  let sunElevRad = 0.35;
  if (override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)) {
    sunElevRad = clamp(override.sunElevRad, -Math.PI * 0.5, Math.PI * 0.5);
  } else {
    frameLightAtInto(ring, camS, view.u, safeTime, scratch.light, cylinderSources);
    sunElevRad = Math.asin(clamp(scratch.light.sunDirLocal[2], -1, 1));
  }
  res.sunElevRad = sunElevRad;

  if (sunElevRad < CANOPY_SPORES_MIN_SUN_ELEV_RAD) {
    res.reason = 'deep-night';
    return res;
  }

  const sampler = heightSampler ?? syntheticHeightAt;
  const cap = qualityHigh ? CANOPY_SPORES_MAX_HIGH : CANOPY_SPORES_MAX_LOW;
  const bands = windowBandPairCount(ring);
  const cellS = Math.floor(camS / CANOPY_SPORES_CELL_M);
  const cellU = Math.floor(view.u / CANOPY_SPORES_CELL_M);
  const circ = ring.circumferenceM;
  const totalCellsS = Math.max(1, Math.round(circ / CANOPY_SPORES_CELL_M));
  const halfW = Math.max(CANOPY_SPORES_CELL_M, ring.widthM * 0.5 - CANOPY_SPORES_CELL_M);
  const seedLow =
    typeof ring.seed === 'bigint'
      ? Number(ring.seed & 0xffffffffn)
      : typeof ring.seed === 'number' && Number.isFinite(ring.seed)
        ? Math.floor(ring.seed) >>> 0
        : 0x62a19d47;

  const ringSeed = ring.seed ?? 0n;
  const canReuseAglCache =
    scratch.hasAglCache &&
    scratch.cachedAglRingSeed === ringSeed &&
    scratch.cachedAglCirc === circ &&
    scratch.cachedAglGenerator === genId &&
    scratch.cachedAglSampler === sampler &&
    scratch.cachedAglCellS === cellS &&
    scratch.cachedAglCellU === cellU;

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
  if (camAglM > CANOPY_SPORES_MAX_AGL_M) {
    res.cacheHit = canReuseAglCache;
    res.probes = probes;
    res.reason = 'high-altitude';
    return res;
  }

  const k = forceTs ? null : getCanopySporesWasmKernel();
  const useWasm =
    k !== null &&
    circ > 0 &&
    circ <= 1e15 &&
    cap <= CANOPY_SPORES_MAX_WASM_CELLS &&
    CONCENTRIC_OFFSETS.length <= CANOPY_SPORES_MAX_WASM_CELLS;

  if (canReuseCache) {
    res.cacheHit = true;
  } else {
    const perCellMax = biomeMode === 'lush-rich' ? 3 : 2;
    const selectChance = biomeMode === 'lush-rich' ? 0.68 : 0.48;
    const mutableRing = ring as RingSpec;

    if (useWasm && k !== null) {
      const b = getSporeBacking(scratch);
      if (activeSporeOwner !== null && activeSporeOwner !== scratch && activeSporeKernel === k) {
        snapshotSporeBacking(activeSporeOwner, getSporeBacking(activeSporeOwner), k);
      }
      if (!k.offsetsLoaded) {
        const off = k.offsetsI32;
        for (let i = 0; i < CONCENTRIC_OFFSETS.length; i++) {
          const cell = CONCENTRIC_OFFSETS[i];
          if (!cell) continue;
          off[i * 2] = cell.ds;
          off[i * 2 + 1] = cell.du;
        }
        k.offsetsLoaded = true;
      }
      const candCount = k.exports.prepCanopyCells(
        CONCENTRIC_OFFSETS.length,
        cellS,
        cellU,
        totalCellsS,
        halfW,
        circ,
        seedLow,
        selectChance,
        perCellMax,
        bands,
        TILE_BASE_M,
      );
      const { candU, candTs0, candSOff, candH, candMotes } = k;
      let probedCount = 0;
      let estSpores = 0;
      for (let idx = 0; idx < candCount && estSpores < cap; idx++) {
        const hC = sampler(
          mutableRing,
          candTs0[idx] as number,
          candSOff[idx] as number,
          candU[idx] as number,
        );
        probes++;
        probedCount++;
        candH[idx] = hC;
        if (
          Number.isFinite(hC) &&
          hC >= CANOPY_SPORES_MIN_WOODLAND_H_M &&
          hC <= CANOPY_SPORES_MAX_WOODLAND_H_M
        ) {
          estSpores += candMotes[idx] as number;
        }
      }
      const count = k.exports.evalCanopySpores(
        probedCount,
        cap,
        seedLow,
        perCellMax,
        halfW,
        circ,
        bands,
      );
      scratch.sporeCount = count;
      b.hasSnapshot = false;
      b.residentKernel = k;
      b.sporesDirty = true;
      activeSporeOwner = scratch;
      activeSporeKernel = k;
    } else {
      let count = 0;
      for (let i = 0; i < CONCENTRIC_OFFSETS.length && count < cap; i++) {
        const off = CONCENTRIC_OFFSETS[i];
        if (!off) continue;
        const gS = floorMod(cellS + off.ds, totalCellsS);
        const gU = cellU + off.du;

        const uCenter = (gU + 0.5) * CANOPY_SPORES_CELL_M;
        if (Math.abs(uCenter) > halfW) continue;

        const h0 = hash2u(gS, gU, seedLow);
        if (h0 > selectChance) continue;

        const cellWorldS = floorMod((gS + 0.5) * CANOPY_SPORES_CELL_M, circ);
        const driftPadM = 20;

        // Strict pre-probe O'Neill Option B glass window-strip exclusion (even 6 & odd 3 bands, 1.5% margin).
        if (bands > 0 && isCanopySporesInOneillWindow(ring, cellWorldS, driftPadM)) {
          continue;
        }

        const hC = probeHeight(sampler, mutableRing, cellWorldS, uCenter);
        probes++;
        if (
          !Number.isFinite(hC) ||
          hC < CANOPY_SPORES_MIN_WOODLAND_H_M ||
          hC > CANOPY_SPORES_MAX_WOODLAND_H_M
        ) {
          continue;
        }

        const nMotes = 1 + Math.floor(hash2u(gS + 13, gU - 27, seedLow ^ 0x9e3779b9) * perCellMax);
        for (let m = 0; m < nMotes && count < cap; m++) {
          const jS = (hash2u(gS + m * 31 + 7, gU - m * 17 + 3, seedLow ^ 0x7f4a7c15) - 0.5) * 0.84;
          const jU = (hash2u(gS - m * 19 + 11, gU + m * 29 + 5, seedLow ^ 0x243f6a88) - 0.5) * 0.84;
          const worldS = floorMod((gS + 0.5 + jS) * CANOPY_SPORES_CELL_M, circ);
          const worldU = clamp(uCenter + jU * CANOPY_SPORES_CELL_M, -halfW, halfW);

          if (bands > 0 && isCanopySporesInOneillWindow(ring, worldS, 4)) {
            continue;
          }

          const sp = scratch.spores[count];
          if (!sp) break;
          const hLift = hash2u(gS + m * 43, gU + m * 61, seedLow ^ 0x85ebca6b);
          const hSize = hash2u(gS - m * 53, gU - m * 37, seedLow ^ 0xc2b2ae35);
          sp.worldS = worldS;
          sp.worldU = worldU;
          // Hover 0.8..24 m above woodland meadows & forest canopies.
          sp.baseH = hC + 0.8 + hLift * 23.2;
          sp.radiusM = 0.28 + hSize * 0.42;
          sp.driftAmpM = 1.2 + hSize * 2.4;
          sp.phase = hash2u(gS + m * 79, gU - m * 83, seedLow ^ 0x517cc1b7) * Math.PI * 2;
          sp.driftHz = 0.08 + hLift * 0.14;
          sp.speciesMix = hSize;
          count++;
        }
      }
      scratch.sporeCount = count;
      const b = sporeBackings.get(scratch);
      if (b !== undefined) {
        b.hasSnapshot = false;
        b.residentKernel = null;
        b.sporesDirty = false;
      }
      if (activeSporeOwner === scratch) {
        activeSporeOwner = null;
      }
    }

    scratch.cachedRingSeed = ring.seed ?? 0n;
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
  if (scratch.sporeCount <= 0) {
    res.reason = 'no-woodland';
    return res;
  }

  // Exact left-handed Arcward camera billboard basis matching frame/camera.ts.
  const cy = Math.cos(view.yaw);
  const sy = Math.sin(view.yaw);
  const cp = Math.cos(view.pitch);
  const sp = Math.sin(view.pitch);
  const camRightX = -sy;
  const camRightY = cy;
  const camUpX = -sp * cy;
  const camUpY = -sp * sy;
  const camUpZ = cp;

  // Dusk transition: 0 in bright daylight (> +0.14 rad), smoothly 1 in twilight/dusk (<= -0.02 rad).
  const duskBlend = 1 - smoothstep(-0.02, 0.14, sunElevRad);
  res.duskBlend = duskBlend;

  const nightEdgeFade = smoothstep(CANOPY_SPORES_MIN_SUN_ELEV_RAD, -0.06, sunElevRad);
  const airFactor = smoothstep(CANOPY_SPORES_MIN_AIR_DENSITY, 0.45, airDensity);
  const aglFade = 1 - smoothstep(75, CANOPY_SPORES_MAX_AGL_M, Math.max(0, camAglM));
  const biomeScale = biomeMode === 'lush-rich' ? 1.0 : 0.8;
  const glowGain =
    override?.glowGain !== undefined && Number.isFinite(override.glowGain)
      ? clamp(override.glowGain, 0, 1)
      : clamp(nightEdgeFade * airFactor * aglFade * biomeScale, 0, 1);

  const animTimeS = reducedMotion ? 0 : floorMod(safeTime, 3600);
  const motionScale = reducedMotion ? 0 : 1;

  const u = scratch.uniforms;
  // vec4 0: camRight.xy, animTimeS, motionScale
  u[0] = camRightX;
  u[1] = camRightY;
  u[2] = animTimeS;
  u[3] = motionScale;
  // vec4 1: camUp.xyz, glowGain
  u[4] = camUpX;
  u[5] = camUpY;
  u[6] = camUpZ;
  u[7] = glowGain;
  // vec4 2: maxHdr, maxRangeM, duskBlend, sporeCount
  u[8] = CANOPY_SPORES_MAX_HDR_CAP;
  u[9] = CANOPY_SPORES_MAX_RANGE_M;
  u[10] = duskBlend;
  u[11] = scratch.sporeCount;
  // vec4 3: camH, radiusM, sunElevRad, reserved
  u[12] = view.h;
  u[13] = ring.radiusM;
  u[14] = sunElevRad;
  u[15] = 0;
  // vec4 4: pollenDayTint.rgb, reserved
  u[16] = 1.0;
  u[17] = 0.86;
  u[18] = 0.44;
  u[19] = 0;

  const inst = scratch.instances;
  const count = scratch.sporeCount;

  if (useWasm && k !== null) {
    const b = getSporeBacking(scratch);
    if (ensureSporeResidentInWasm(k, scratch, b)) {
      k.exports.packCanopySpores(count, camS, view.u, circ);
      inst.set(
        count < k.outSlices.length
          ? (k.outSlices[count] as Float32Array)
          : k.outF32.subarray(0, count * CANOPY_SPORES_F64_STRIDE),
      );
      res.active = true;
      res.reason = 'active';
      res.sporeCount = count;
      return res;
    }
  }

  const bFallback = sporeBackings.get(scratch);
  if (bFallback?.sporesDirty) {
    if (activeSporeOwner === scratch && activeSporeKernel !== null && !bFallback.hasSnapshot) {
      syncSporesObjectsFromFlat(scratch, activeSporeKernel.sporesF64);
    } else if (bFallback.hasSnapshot && bFallback.flatSpores !== null) {
      syncSporesObjectsFromFlat(scratch, bFallback.flatSpores);
    } else if (bFallback.residentKernel !== null) {
      snapshotSporeBacking(scratch, bFallback, bFallback.residentKernel);
      if (bFallback.flatSpores !== null) {
        syncSporesObjectsFromFlat(scratch, bFallback.flatSpores);
      }
    }
    bFallback.sporesDirty = false;
  }

  for (let i = 0; i < count; i++) {
    const s = scratch.spores[i];
    if (!s) continue;
    const base = i * CANOPY_SPORES_INSTANCE_FLOATS;
    inst[base + 0] = wrapDeltaS(camS, s.worldS, circ);
    inst[base + 1] = s.worldU - view.u;
    inst[base + 2] = s.baseH;
    inst[base + 3] = s.radiusM;
    inst[base + 4] = s.driftAmpM;
    inst[base + 5] = s.phase;
    inst[base + 6] = s.driftHz;
    inst[base + 7] = s.speciesMix;
  }

  res.active = true;
  res.reason = 'active';
  res.sporeCount = count;
  return res;
}
