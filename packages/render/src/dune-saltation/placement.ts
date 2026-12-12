// Deterministic wrap-safe dune-crest saltation finder & zero-allocation streamer packing for
// Wind-Blown Golden Desert Dune-Crest Sand Saltation & Ridge Streamers (`?flags=dune-saltation`,
// order 370 = PASS_ORDER.clouds + 60).
//
// Features:
// - Generator-aware gating: lush on `desert-dunes-v1` & `mesa-buttes-v1`, selective arid sandy
//   crests elsewhere, strict `0`-draw `'non-arid'` skip on `glacial-icecap-v1`, `coral-atoll-v1`,
//   `alpine-fjord-v1`, and `braided-delta-v1`.
// - Wrap-safe concentric outward shell grid with warm-frame `0`-probe cache & zero per-frame allocs.
// - Low-lying golden-ochre streamers skimming `0.5–14 m` off dune crests along Coriolis wind vector.
// - Strict O'Neill Option B glass window-strip exclusion (even `6` & odd `3` bands, `1.5%` margin
//   checked at both crest center AND downwind streamer tip).
// - Strict `0`-draw / `0`-writeBuffer skips: `inactive`, `vacuum` (`<= 0.02`), `wrecked`,
//   `non-arid`, `night`, `high-altitude` (`> 320 m AGL`), `no-dunes`, `zero-viewport`.
// - WCAG-calm premultiplied alpha HDR cap (`<= 0.34`) & exact `0`-byte `reducedMotion` freeze.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating desert dune-crest sand saltation streamers (`?flags=dune-saltation`). */
export const DUNE_SALTATION_FLAG = 'dune-saltation';

/**
 * Unused pass order: `PASS_ORDER.clouds + 60` (`370`), strictly after `river-rapids` (`369`)
 * and well before `PASS_ORDER.resolve` (`800`).
 */
export const DUNE_SALTATION_PASS_ORDER = PASS_ORDER.clouds + 60; // 370

/** Grid cell spacing (metres) around camera for dune-crest detection. */
export const DUNE_SALTATION_CELL_M = 48;
/** Concentric outward shell count (`±8` cells = `±384 m` visibility radius). */
export const DUNE_SALTATION_GRID_RADIUS = 8;
export const DUNE_SALTATION_MAX_RANGE_M = DUNE_SALTATION_CELL_M * DUNE_SALTATION_GRID_RADIUS; // 384 m

/** Minimum atmospheric density required for aeolian sand saltation. */
export const DUNE_SALTATION_MIN_AIR_DENSITY = 0.02;
/** Maximum camera altitude above ground level (metres AGL) before `high-altitude` fast-skip. */
export const DUNE_SALTATION_MAX_AGL_M = 320;
/** Minimum lift above dune crest (metres). */
export const DUNE_SALTATION_MIN_LIFT_M = 0.5;
/** Maximum saltation veil top height above dune crest (metres). */
export const DUNE_SALTATION_MAX_HEIGHT_M = 14.0;
/** WCAG-calm premultiplied alpha / HDR ceiling. */
export const DUNE_SALTATION_HDR_CAP = 0.34;
/** Deterministic frozen animation timestamp (seconds) under `reducedMotion`. */
export const DUNE_SALTATION_REDUCED_MOTION_TIME_S = 14.5;

/** Maximum streamers drawn in 1 instanced draw (`draw(6, visible)`) on `high` quality. */
export const DUNE_SALTATION_MAX_STREAMERS = 96;
/** Reduced streamer cap on `low` quality preset. */
export const DUNE_SALTATION_LOW_MAX_STREAMERS = 48;

/** Uniform block: 4 x vec4<f32> = 64 bytes. */
export const DUNE_SALTATION_UNIFORM_FLOATS = 16;
export const DUNE_SALTATION_UNIFORM_BYTES = DUNE_SALTATION_UNIFORM_FLOATS * 4;
/** Per-streamer instance: 3 x vec4<f32> = 48 bytes. */
export const DUNE_SALTATION_INSTANCE_FLOATS = 12;
export const DUNE_SALTATION_INSTANCE_BYTES = DUNE_SALTATION_INSTANCE_FLOATS * 4;
export const DUNE_SALTATION_STORAGE_FLOATS =
  DUNE_SALTATION_MAX_STREAMERS * DUNE_SALTATION_INSTANCE_FLOATS;
export const DUNE_SALTATION_STORAGE_BYTES = DUNE_SALTATION_STORAGE_FLOATS * 4;

export type DuneHeightSampler = (
  ring: RingSpec,
  ts0: number,
  sOffsetM: number,
  uM: number,
) => number;

export type DuneGeneratorMode = 'arid-rich' | 'selective' | 'non-arid';

export type DuneSaltationSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport'
  | 'vacuum'
  | 'wrecked'
  | 'non-arid'
  | 'night'
  | 'high-altitude'
  | 'no-dunes';

export interface DuneSaltationViewInput extends RingPos {
  readonly yaw: number;
  readonly pitch: number;
  readonly fovRad: number;
}

export interface DuneSaltationDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly sunColor?: readonly [number, number, number] | null;
  readonly windBoost?: number | null;
}

interface CachedDuneStreamer {
  worldS: number;
  worldU: number;
  baseH: number;
  windS: number;
  windU: number;
  lengthM: number;
  heightM: number;
  density: number;
  phase01: number;
  speedScale: number;
  warmth: number;
}

export interface DuneSaltationScratch {
  readonly uniforms: Float32Array;
  readonly instances: Float32Array;
  readonly light: ReturnType<typeof createLightSample>;
  readonly streamers: CachedDuneStreamer[];
  readonly dist2: Float64Array;
  readonly cellMap: BoundedCellCache<CachedDuneStreamer>;
  streamerCount: number;
  cachedCamGroundH: number;
  cachedRing: Readonly<RingSpec> | null;
  cachedRingSeed: bigint;
  cachedRingCirc: number;
  cachedRingWidth: number;
  cachedRingBands: number;
  cachedRingGen: string;
  cachedSampler: DuneHeightSampler | null;
  cachedCellS: number;
  cachedCellU: number;
  cachedMaxStreamers: number;
  hasCache: boolean;
}

export interface DuneSaltationPackResult {
  skip: boolean;
  reason: DuneSaltationSkipReason;
  streamerCount: number;
  cacheHit: boolean;
  probes: number;
  generatorMode: DuneGeneratorMode;
  camAglM: number;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return v < lo ? lo : Math.min(v, hi);
}

function clamp01(v: number): number {
  return clamp(v, 0, 1);
}

function smoothstep(e0: number, e1: number, x: number): number {
  if (!Number.isFinite(e0) || !Number.isFinite(e1) || !Number.isFinite(x)) return 0;
  const span = e1 - e0;
  if (!(span > 0)) return x >= e1 ? 1 : 0;
  const t = clamp01((x - e0) / span);
  return t * t * (3 - 2 * t);
}

function mixHashU32(a: number, b: number, c: number, salt: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^
      Math.imul(b | 0, 0x85ebca77) ^
      Math.imul(c | 0, 0xc2b2ae3d) ^
      Math.imul(salt | 0, 0x27d4eb2f)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function ringSeedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x517cc1b7;
}

function ringSeedBigInt(ring: RingSpec): bigint {
  const s = ring.seed;
  if (typeof s === 'bigint') return s;
  if (typeof s === 'number' && Number.isFinite(s)) return BigInt(Math.trunc(s));
  return 0n;
}

function mulModFinite(a: number, b: number, mod: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(mod) || mod <= 0) return 0;
  const aMod = floorMod(a, mod);
  const bMod = floorMod(b, mod);
  const direct = aMod * bMod;
  if (Number.isFinite(direct)) {
    const out = floorMod(direct, mod);
    return out === 0 ? 0 : out;
  }
  const hi = Math.floor(aMod / 65536);
  const lo = aMod - hi * 65536;
  const partHi = floorMod(floorMod(hi * bMod, mod) * 65536, mod);
  const partLo = floorMod(lo * bMod, mod);
  const out = floorMod(partHi + partLo, mod);
  return out === 0 ? 0 : out;
}

/** Overflow-safe circumferential coordinate in `[0, circumferenceM)` even at `ts0 = 1e305`. */
export function wrapDuneSaltationAbsS(
  pos: Readonly<Pick<RingPos, 'ts0' | 's'>>,
  circumferenceM: number,
): number {
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) return 0;
  const ts0 = typeof pos.ts0 === 'number' && Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const s = typeof pos.s === 'number' && Number.isFinite(pos.s) ? pos.s : 0;
  const tileS = mulModFinite(ts0, TILE_BASE_M, circumferenceM);
  const wrapped = floorMod(tileS + floorMod(s, circumferenceM), circumferenceM);
  return wrapped === 0 ? 0 : wrapped;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d === 0 ? 0 : d;
}

function probeAt(
  sampler: DuneHeightSampler,
  ring: RingSpec,
  worldS: number,
  worldU: number,
): number {
  const circM = ring.circumferenceM;
  const wrappedS = circM > 0 ? floorMod(worldS, circM) : worldS;
  const ts0 = Math.floor(wrappedS / TILE_BASE_M);
  const sOff = wrappedS - ts0 * TILE_BASE_M;
  const h = sampler(ring, ts0, sOff, worldU);
  return Number.isFinite(h) ? h : -100;
}

/** Allocates reusable zero-allocation scratch buffers for `DuneSaltationPass`. */
export function createDuneSaltationScratch(): DuneSaltationScratch {
  const streamers: CachedDuneStreamer[] = [];
  for (let i = 0; i < DUNE_SALTATION_MAX_STREAMERS; i++) {
    streamers.push({
      worldS: 0,
      worldU: 0,
      baseH: 0,
      windS: 1,
      windU: 0,
      lengthM: 28,
      heightM: 5,
      density: 0.7,
      phase01: 0,
      speedScale: 1,
      warmth: 0.5,
    });
  }
  return {
    uniforms: new Float32Array(DUNE_SALTATION_UNIFORM_FLOATS),
    instances: new Float32Array(DUNE_SALTATION_STORAGE_FLOATS),
    light: createLightSample(),
    streamers,
    dist2: new Float64Array(DUNE_SALTATION_MAX_STREAMERS),
    cellMap: new BoundedCellCache<CachedDuneStreamer>(),
    streamerCount: 0,
    cachedCamGroundH: 0,
    cachedRing: null,
    cachedRingSeed: 0n,
    cachedRingCirc: 0,
    cachedRingWidth: 0,
    cachedRingBands: 0,
    cachedRingGen: '',
    cachedSampler: null,
    cachedCellS: 0,
    cachedCellU: 0,
    cachedMaxStreamers: 0,
    hasCache: false,
  };
}

/**
 * Classifies generator aridity mode without switching on `ringClass`:
 * - `'non-arid'` (`0`-draw skip): `glacial-icecap-v1`, `coral-atoll-v1`, `alpine-fjord-v1`, `braided-delta-v1`.
 * - `'arid-rich'`: `desert-dunes-v1`, `mesa-buttes-v1`, or low-ocean arid worlds (`oceanFraction <= 0.18`).
 * - `'selective'`: selective sandy crests on general temperate / habitat rings.
 */
export function classifyDuneSaltationGenerator(
  ring: Pick<RingSpec, 'generator' | 'oceanFraction'>,
): DuneGeneratorMode {
  const gen = typeof ring.generator === 'string' ? ring.generator.toLowerCase() : '';
  if (
    gen === 'glacial-icecap-v1' ||
    gen === 'coral-atoll-v1' ||
    gen === 'alpine-fjord-v1' ||
    gen === 'braided-delta-v1' ||
    gen.includes('glacial') ||
    gen.includes('icecap') ||
    gen.includes('coral-atoll') ||
    gen.includes('alpine-fjord') ||
    gen.includes('braided-delta')
  ) {
    return 'non-arid';
  }
  if (
    gen === 'desert-dunes-v1' ||
    gen === 'mesa-buttes-v1' ||
    gen.includes('desert') ||
    gen.includes('dune') ||
    gen.includes('mesa') ||
    gen.includes('arid') ||
    (Number.isFinite(ring.oceanFraction) && ring.oceanFraction <= 0.18)
  ) {
    return 'arid-rich';
  }
  return 'selective';
}

/**
 * Computes the deterministic ring-scale Coriolis wind unit vector `(windS, windU)` at `worldU`.
 * Trade winds blow predominantly along the ring spin (`+s`) with Coriolis cross-ring deflection.
 */
export function computeCoriolisWindDir(
  ring: Pick<RingSpec, 'widthM' | 'seed'>,
  worldU: number,
  out: [number, number],
): [number, number] {
  const halfW = Math.max(1000, (Number.isFinite(ring.widthM) ? ring.widthM : 100_000) * 0.5);
  const latFrac = clamp(worldU / halfW, -1, 1);
  const seedAngle = (hashUnit(ringSeedLow32(ring as RingSpec) ^ 0x57494e44) - 0.5) * 0.55;
  const coriolisAngle = seedAngle + latFrac * 0.62;
  const ws = Math.cos(coriolisAngle);
  const wu = Math.sin(coriolisAngle);
  const len = Math.hypot(ws, wu) || 1;
  out[0] = ws / len;
  out[1] = wu / len;
  return out;
}

/** Returns Option B window/land band-pair count (capped `<= 12`, defaulting `'oneill-banded-v1'` to `3`). */
export function duneSaltationOneillBandPairCount(
  ring: Readonly<Pick<RingSpec, 'ends' | 'bands' | 'generator'>>,
): number {
  if (!isCappedCylinder(ring as RingSpec)) return 0;
  const base = windowBandPairCount(ring as RingSpec);
  if (Number.isFinite(base) && base > 0) {
    return Math.min(12, Math.floor(base));
  }
  const bands = ring.bands;
  if (typeof bands === 'number' && Number.isFinite(bands) && bands >= 2) {
    const pairs = bands >= 4 && bands % 2 === 0 ? bands / 2 : bands;
    return Math.min(12, Math.max(1, Math.floor(pairs)));
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (bands === undefined && gen === 'oneill-banded-v1') {
    return 3;
  }
  return 0;
}

function isDuneOneillWindowAtNorm(
  ring: Readonly<Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM' | 'generator'>>,
  sNorm: number,
  pairs: number,
  useCanonical: boolean,
): boolean {
  if (useCanonical) return isOneillWindowStrip(ring, sNorm);
  return floorMod(sNorm * pairs, 1) >= 0.5;
}

/**
 * Returns `true` when EITHER the dune crest anchor `worldS` OR the downwind streamer tip
 * `worldS + windS * lengthM` (including `1.5%` angular safety margin) lies inside a glass
 * window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`, `bands >= 2`,
 * supporting even `6`, odd `3`, and defaulted `'oneill-banded-v1'`).
 */
export function isDuneSaltationInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'circumferenceM'> & { readonly generator?: string },
  worldS: number,
  tipWorldS: number,
): boolean {
  const pairs = duneSaltationOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;
  const marginNorm = 0.015 / (2 * pairs);
  const useCanonical = windowBandPairCount(ring) > 0;
  const sCenterNorm = floorMod(worldS / circM, 1);
  const sTipNorm = floorMod(tipWorldS / circM, 1);
  return (
    isDuneOneillWindowAtNorm(ring, sCenterNorm, pairs, useCanonical) ||
    isDuneOneillWindowAtNorm(ring, sCenterNorm - marginNorm, pairs, useCanonical) ||
    isDuneOneillWindowAtNorm(ring, sCenterNorm + marginNorm, pairs, useCanonical) ||
    isDuneOneillWindowAtNorm(ring, sTipNorm, pairs, useCanonical) ||
    isDuneOneillWindowAtNorm(ring, sTipNorm - marginNorm, pairs, useCanonical) ||
    isDuneOneillWindowAtNorm(ring, sTipNorm + marginNorm, pairs, useCanonical)
  );
}

const windScratch: [number, number] = [1, 0];

/**
 * Evaluates fast-skips, updates the warm-frame `0`-probe dune-crest cache, and packs
 * uniform (`64 B`) + streamer instances (`48 B` each) into `scratch` with zero heap allocations.
 */
export function packDuneSaltationInto(
  scratch: DuneSaltationScratch,
  ring: RingSpec | null,
  view: DuneSaltationViewInput,
  timeS: number,
  width: number,
  height: number,
  active: boolean,
  reducedMotion: boolean,
  quality: 'low' | 'high',
  sampler: DuneHeightSampler | undefined,
  override: DuneSaltationDebugOverride | null,
  out: DuneSaltationPackResult,
  cylinderSources: boolean,
): DuneSaltationPackResult {
  out.skip = true;
  out.reason = 'uninitialized';
  out.streamerCount = 0;
  out.cacheHit = false;
  out.probes = 0;
  out.generatorMode = 'selective';
  out.camAglM = 0;

  if (!ring) return out;
  if (!active) {
    out.reason = 'inactive';
    return out;
  }
  if (!(width > 0 && height > 0)) {
    out.reason = 'zero-viewport';
    return out;
  }
  const cond = typeof ring.condition === 'string' ? ring.condition.trim().toLowerCase() : '';
  if (cond === 'wrecked') {
    out.reason = 'wrecked';
    return out;
  }
  const density = ring.atmosphere?.density;
  if (!Number.isFinite(density) || density <= DUNE_SALTATION_MIN_AIR_DENSITY) {
    out.reason = 'vacuum';
    return out;
  }

  const genMode = classifyDuneSaltationGenerator(ring);
  out.generatorMode = genMode;
  if (genMode === 'non-arid') {
    out.reason = 'non-arid';
    return out;
  }

  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return out;
  const camS = wrapDuneSaltationAbsS(view, circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camH = Number.isFinite(view.h) ? view.h : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  // Lighting & sunlit check (skip cleanly at night with 0 terrain probes & 0 draws).
  let sx: number;
  let sy: number;
  let sz: number;
  let sunVis: number;
  let skyLight: number;
  let sunR: number;
  let sunG: number;
  let sunB: number;

  if (override?.sunDir) {
    const ox = override.sunDir[0];
    const oy = override.sunDir[1];
    const oz = override.sunDir[2];
    const len = Math.hypot(ox, oy, oz) || 1;
    sx = ox / len;
    sy = oy / len;
    sz = oz / len;
    sunVis = clamp01(override.sunVisible ?? (sz > 0.04 ? 1 : 0));
    skyLight = clamp01(override.skyLight ?? Math.max(0.15, sunVis));
    sunR = override.sunColor?.[0] ?? 1.0;
    sunG = override.sunColor?.[1] ?? 0.92;
    sunB = override.sunColor?.[2] ?? 0.78;
  } else {
    frameLightAtInto(ring, camS, camU, safeTime, scratch.light, cylinderSources);
    const lx = scratch.light.sunDirLocal[0];
    const ly = scratch.light.sunDirLocal[1];
    const lz = scratch.light.sunDirLocal[2];
    const len = Math.hypot(lx, ly, lz) || 1;
    sx = lx / len;
    sy = ly / len;
    sz = lz / len;
    sunVis =
      override?.sunVisible !== undefined && override.sunVisible !== null
        ? clamp01(override.sunVisible)
        : clamp01(scratch.light.sunVisible);
    skyLight =
      override?.skyLight !== undefined && override.skyLight !== null
        ? clamp01(override.skyLight)
        : clamp01(scratch.light.skyLight);
    sunR = override?.sunColor?.[0] ?? ring.star?.colorRGB?.[0] ?? 1.0;
    sunG = override?.sunColor?.[1] ?? ring.star?.colorRGB?.[1] ?? 0.92;
    sunB = override?.sunColor?.[2] ?? ring.star?.colorRGB?.[2] ?? 0.78;
  }

  if (skyLight < 0.08 && sunVis < 0.05) {
    out.reason = 'night';
    return out;
  }

  const heightFn = sampler ?? syntheticHeightRaw;
  const maxStreamersBase =
    quality === 'low' ? DUNE_SALTATION_LOW_MAX_STREAMERS : DUNE_SALTATION_MAX_STREAMERS;
  const maxStreamers =
    genMode === 'arid-rich' ? maxStreamersBase : Math.max(16, Math.floor(maxStreamersBase * 0.67));

  const camCellS = Math.floor(floorMod(camS, circM) / DUNE_SALTATION_CELL_M);
  const camCellU = Math.floor(camU / DUNE_SALTATION_CELL_M);
  const ringSeed = ringSeedBigInt(ring);
  const ringBands = duneSaltationOneillBandPairCount(ring);
  const ringGen = typeof ring.generator === 'string' ? ring.generator : '';

  const cacheHit =
    scratch.hasCache &&
    scratch.cachedRing === ring &&
    scratch.cachedRingSeed === ringSeed &&
    scratch.cachedRingCirc === circM &&
    scratch.cachedRingWidth === ring.widthM &&
    scratch.cachedRingBands === ringBands &&
    scratch.cachedRingGen === ringGen &&
    scratch.cachedSampler === heightFn &&
    scratch.cachedCellS === camCellS &&
    scratch.cachedCellU === camCellU &&
    scratch.cachedMaxStreamers === maxStreamers;

  let probes = 0;

  if (cacheHit) {
    const camAglM = camH - scratch.cachedCamGroundH;
    out.camAglM = camAglM;
    out.cacheHit = true;
    if (camAglM > DUNE_SALTATION_MAX_AGL_M) {
      out.reason = 'high-altitude';
      return out;
    }
  } else {
    const camGroundRaw = probeAt(heightFn, ring, camS, camU);
    probes++;
    const camGroundH = Math.max(0, camGroundRaw);
    const camAglM = camH - camGroundH;
    out.camAglM = camAglM;

    if (camAglM > DUNE_SALTATION_MAX_AGL_M) {
      out.reason = 'high-altitude';
      out.probes = probes;
      return out;
    }

    const seedLo = ringSeedLow32(ring);
    const cellsAround = Math.max(1, Math.round(circM / DUNE_SALTATION_CELL_M));
    const halfWidthLimit = Math.max(DUNE_SALTATION_CELL_M, ring.widthM * 0.5 - 120);
    const maxRange2 = DUNE_SALTATION_MAX_RANGE_M * DUNE_SALTATION_MAX_RANGE_M;

    const minCrestH = genMode === 'arid-rich' ? 1.5 : 8.0;
    const minProminence = genMode === 'arid-rich' ? 0.15 : 0.85;
    const maxSlope = 1.35;
    const spawnProb = genMode === 'arid-rich' ? 0.24 : 0.48;

    scratch.cellMap.ensureScope(
      ring,
      ringSeed,
      circM,
      ring.widthM,
      ring.ends ?? '',
      ringBands,
      ringGen,
      heightFn,
      DUNE_SALTATION_CELL_M,
      genMode === 'arid-rich' ? 1 : 0,
      0,
      camCellS,
      camCellU,
      cellsAround,
    );

    const evaluateCell = (
      gS: number,
      gU: number,
      worldS: number,
      worldU: number,
    ): CachedDuneStreamer | null => {
      const [windS, windU] = computeCoriolisWindDir(ring, worldU, windScratch);
      const hLen = mixHashU32(gS, gU, seedLo, 0x6b2f1d93);
      const lengthM = 18.0 + hashUnit(hLen) * 38.0; // 18..56 m wind-blown streamer
      const tipWorldS = floorMod(worldS + windS * lengthM, circM);

      // Strict O'Neill Option B exclusion BEFORE terrain probes (both crest center & tip).
      if (isDuneSaltationInOneillWindow(ring, worldS, tipWorldS)) {
        return null;
      }

      // Probe crest elevation + upwind/downwind profile along wind to find dune/ridge crests.
      const centerH = probeAt(heightFn, ring, worldS, worldU);
      probes++;
      if (centerH < minCrestH) return null;

      const probeStep = 14.0;
      const hDown = probeAt(heightFn, ring, worldS + windS * probeStep, worldU + windU * probeStep);
      const hUp = probeAt(heightFn, ring, worldS - windS * probeStep, worldU - windU * probeStep);
      probes += 2;

      // Reject underwater shorelines or steep cliff walls.
      if (hDown < 0.0 || hUp < 0.0) return null;
      const slope = Math.abs(hDown - hUp) / (2.0 * probeStep);
      if (slope > maxSlope) return null;

      // Detect dune crest / ridge lip: center sits above leeward slip-face or average neighbors.
      const avgNeighbor = 0.5 * (hDown + hUp);
      const crestDrop = centerH - Math.min(hDown, avgNeighbor);
      if (crestDrop < minProminence && slope < 0.06) return null;

      // Streamer skims 0.5..14 m above the dune crest (independent salted hashes for full [0, 1) spread).
      const hLift = mixHashU32(gS, gU, seedLo, 0x7c3e9a15);
      const hHeight = mixHashU32(gS, gU, seedLo, 0x8f41c2b7);
      const hPhase = mixHashU32(gS, gU, seedLo, 0xa153d4e9);
      const hSpeed = mixHashU32(gS, gU, seedLo, 0xb265e71b);
      const hWarmth = mixHashU32(gS, gU, seedLo, 0xc377f94d);
      const liftM = DUNE_SALTATION_MIN_LIFT_M + hashUnit(hLift) * 1.5; // 0.5..2.0 m
      const heightM = clamp(
        2.8 + hashUnit(hHeight) * 8.2,
        2.5,
        DUNE_SALTATION_MAX_HEIGHT_M - liftM,
      ); // base+height strictly <= 14.0 m AGL
      const crestStrength = clamp01(0.45 + crestDrop * 0.22 + slope * 0.35);
      const streamerDensity = (genMode === 'arid-rich' ? 0.65 : 0.48) + 0.35 * crestStrength;
      const phase01 = hashUnit(hPhase);
      const speedScale = 0.8 + hashUnit(hSpeed) * 0.65;
      const warmth = clamp01(0.35 + hashUnit(hWarmth) * 0.65);

      return {
        worldS,
        worldU,
        baseH: centerH + liftM,
        windS,
        windU,
        lengthM,
        heightM,
        density: clamp01(streamerDensity),
        phase01,
        speedScale,
        warmth,
      };
    };

    let count = 0;

    // Concentric outward shells so nearest sunlit dune crests around the camera always fill first.
    for (let shell = 0; shell <= DUNE_SALTATION_GRID_RADIUS; shell++) {
      for (let duIdx = -shell; duIdx <= shell; duIdx++) {
        const minOffU = Math.max(0, Math.abs(duIdx) - 1) * DUNE_SALTATION_CELL_M;
        const minOffU2 = minOffU * minOffU;
        if (minOffU2 > maxRange2) continue;
        for (let dsIdx = -shell; dsIdx <= shell; dsIdx++) {
          if (shell > 0 && Math.abs(dsIdx) !== shell && Math.abs(duIdx) !== shell) continue;
          const minOffS = Math.max(0, Math.abs(dsIdx) - 1) * DUNE_SALTATION_CELL_M;
          if (minOffS * minOffS + minOffU2 > maxRange2) continue;

          const gS = floorMod(camCellS + dsIdx, cellsAround);
          const gU = camCellU + duIdx;

          const key = scratch.cellMap.keyFor(gS, gU, cellsAround);
          let evaluated = key !== null ? scratch.cellMap.get(key) : undefined;
          if (evaluated === undefined) {
            const hSpawn = mixHashU32(gS, gU, seedLo, 0x44554e45);
            if (hashUnit(hSpawn) < spawnProb) {
              evaluated = null;
            } else {
              const hJitS = mixHashU32(gS, gU, seedLo, 0x297a2d39);
              const hJitU = mixHashU32(gS, gU, seedLo, 0x517cc1b7);
              const jitterS = (hashUnit(hJitS) - 0.5) * 0.68 * DUNE_SALTATION_CELL_M;
              const jitterU = (hashUnit(hJitU) - 0.5) * 0.68 * DUNE_SALTATION_CELL_M;

              const worldS = floorMod((gS + 0.5) * DUNE_SALTATION_CELL_M + jitterS, circM);
              const worldU = (gU + 0.5) * DUNE_SALTATION_CELL_M + jitterU;
              evaluated =
                Math.abs(worldU) > halfWidthLimit ? null : evaluateCell(gS, gU, worldS, worldU);
            }
            if (key !== null) scratch.cellMap.set(key, evaluated);
          }
          if (evaluated === null) continue;

          const ds = wrapDeltaS(evaluated.worldS, camS, circM);
          const du = evaluated.worldU - camU;
          const dist2 = ds * ds + du * du;
          if (dist2 > maxRange2 || dist2 < 25) continue;

          let slot = count;
          if (count < maxStreamers) {
            count++;
          } else {
            let worstIdx = -1;
            let worstD2 = dist2;
            for (let i = 0; i < maxStreamers; i++) {
              const d2i = scratch.dist2[i] ?? 0;
              if (d2i > worstD2) {
                worstD2 = d2i;
                worstIdx = i;
              }
            }
            if (worstIdx < 0) continue;
            slot = worstIdx;
          }

          const dst = scratch.streamers[slot];
          if (!dst) continue;
          dst.worldS = evaluated.worldS;
          dst.worldU = evaluated.worldU;
          dst.baseH = evaluated.baseH;
          dst.windS = evaluated.windS;
          dst.windU = evaluated.windU;
          dst.lengthM = evaluated.lengthM;
          dst.heightM = evaluated.heightM;
          dst.density = evaluated.density;
          dst.phase01 = evaluated.phase01;
          dst.speedScale = evaluated.speedScale;
          dst.warmth = evaluated.warmth;
          scratch.dist2[slot] = dist2;
        }
      }
    }

    scratch.streamerCount = count;
    scratch.cachedCamGroundH = camGroundH;
    scratch.cachedRing = ring;
    scratch.cachedRingSeed = ringSeed;
    scratch.cachedRingCirc = circM;
    scratch.cachedRingWidth = ring.widthM;
    scratch.cachedRingBands = ringBands;
    scratch.cachedRingGen = ringGen;
    scratch.cachedSampler = heightFn;
    scratch.cachedCellS = camCellS;
    scratch.cachedCellU = camCellU;
    scratch.cachedMaxStreamers = maxStreamers;
    scratch.hasCache = true;
  }

  const streamerCount = scratch.streamerCount;
  if (streamerCount <= 0) {
    out.skip = true;
    out.reason = 'no-dunes';
    out.streamerCount = 0;
    out.cacheHit = cacheHit;
    out.probes = probes;
    return out;
  }

  // Pack uniforms (4 x vec4f = 64 bytes).
  const wrappedAnimTime = floorMod(safeTime, 3600);
  const animTimeS = reducedMotion
    ? DUNE_SALTATION_REDUCED_MOTION_TIME_S
    : wrappedAnimTime === 0
      ? 0
      : wrappedAnimTime;
  const windBoost =
    override?.windBoost !== undefined &&
    override.windBoost !== null &&
    Number.isFinite(override.windBoost)
      ? clamp(override.windBoost, 0.25, 2.0)
      : 1.0;
  const altFade = 1.0 - smoothstep(220, DUNE_SALTATION_MAX_AGL_M, out.camAglM);

  const u = scratch.uniforms;
  // params: (animTimeS, hdrCap, sunVis * altFade * windBoost, skyLight * altFade)
  u[0] = animTimeS;
  u[1] = DUNE_SALTATION_HDR_CAP;
  u[2] = clamp(sunVis * altFade * windBoost, 0, 1.5);
  u[3] = clamp(skyLight * altFade, 0, 1.0);
  // sunDir: (sx, sy, sz, mieG = 0.58)
  u[4] = sx;
  u[5] = sy;
  u[6] = sz;
  u[7] = 0.58;
  // litColor: sunlit golden-amber sand saltation sheen modulated by star RGB
  u[8] = clamp(1.0 * (0.65 + 0.35 * sunR), 0.3, 1.2);
  u[9] = clamp(0.79 * (0.65 + 0.35 * sunG), 0.25, 1.05);
  u[10] = clamp(0.42 * (0.65 + 0.35 * sunB), 0.12, 0.78);
  u[11] = 0.0;
  // shadeColor: warm desert-ochre sandstone shadow tint
  u[12] = 0.72;
  u[13] = 0.55;
  u[14] = 0.34;
  u[15] = 0.0;

  // Pack streamer instances relative to live camera position (zero heap allocations).
  const inst = scratch.instances;
  for (let i = 0; i < streamerCount; i++) {
    const s = scratch.streamers[i];
    if (!s) continue;
    const ds = wrapDeltaS(s.worldS, camS, circM);
    const du = s.worldU - camU;
    const distM = Math.hypot(ds, du);
    const nearFade = smoothstep(4.0, 16.0, distM);
    const farFade =
      1.0 - smoothstep(DUNE_SALTATION_MAX_RANGE_M * 0.68, DUNE_SALTATION_MAX_RANGE_M, distM);
    const distFade = clamp01(nearFade * Math.max(farFade, 0.08));

    const off = i * DUNE_SALTATION_INSTANCE_FLOATS;
    // anchorAndLen: (ds, du, baseH, lengthM)
    inst[off] = ds;
    inst[off + 1] = du;
    inst[off + 2] = s.baseH;
    inst[off + 3] = s.lengthM;
    // windAndShape: (windS, windU, heightM, density * distFade)
    inst[off + 4] = s.windS;
    inst[off + 5] = s.windU;
    inst[off + 6] = s.heightM;
    inst[off + 7] = s.density * distFade;
    // phaseAndMeta: (phase01, speedScale, warmth, distFade)
    inst[off + 8] = s.phase01;
    inst[off + 9] = s.speedScale;
    inst[off + 10] = s.warmth;
    inst[off + 11] = distFade;
  }

  out.skip = false;
  out.reason = 'ok';
  out.streamerCount = streamerCount;
  out.cacheHit = cacheHit;
  out.probes = probes;
  return out;
}
