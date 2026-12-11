// Deterministic open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps placement
// (`?flags=langmuir-foam`, unused order 391 = PASS_ORDER.clouds + 81).
// Wrap-safe 84 m concentric outward open-ocean grid (`h <= -2.5 m`) with warm-frame 0-probe
// cell cache, zero per-frame allocations, deterministic wind alignment, strict arid-biome
// skip (`salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`), strict O'Neill Option B glass
// window-strip exclusion (even 6, odd 3, and defaulted capped `oneill-banded-v1` bands,
// 1.5% + half-span margin pre-probe so recessed `-8 m` Option B structural glass never receives
// ocean foam), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating open-ocean Langmuir foam lanes & whitecaps (`?flags=langmuir-foam`). */
export const LANGMUIR_FOAM_FLAG = 'langmuir-foam';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 81 = 391` (strictly after `cirrus-wisps` `390`
 * and strictly before `PASS_ORDER.resolve` `800`).
 */
export const LANGMUIR_FOAM_PASS_ORDER = PASS_ORDER.clouds + 81; // 391

/** Single instanced wind-aligned horizontal foam ribbon quad (`draw(6, visible)`). */
export const LANGMUIR_FOAM_VERTS_PER_INSTANCE = 6;
/** Maximum visible Langmuir foam windrows per frame (`low: 48`, `high: 96`). */
export const LANGMUIR_FOAM_MAX_INSTANCES = 96;
export const LANGMUIR_FOAM_LOW_INSTANCES = 48;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const LANGMUIR_FOAM_INSTANCE_FLOATS = 12;
export const LANGMUIR_FOAM_INSTANCE_BYTES = LANGMUIR_FOAM_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const LANGMUIR_FOAM_UNIFORM_FLOATS = 16;
export const LANGMUIR_FOAM_UNIFORM_BYTES = LANGMUIR_FOAM_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which surface wind waves & foam do not form. */
export const LANGMUIR_FOAM_MIN_DENSITY = 0.02;
/** Minimum surface wind speed (m/s) required to sustain Langmuir circulation windrows. */
export const LANGMUIR_FOAM_MIN_WIND_MPS = 3.5;
/** Maximum open-water elevation (m) — excludes dry land & shallow shoreline surf (`h <= -2.5 m`). */
export const LANGMUIR_FOAM_MAX_WATER_H_M = -2.5;
/** Maximum camera altitude (m) above which surface ocean foam fast-skips cleanly. */
export const LANGMUIR_FOAM_MAX_ALT_M = 2200;
/** WCAG-calm premultiplied HDR cap (`<= 0.36`). */
export const LANGMUIR_FOAM_HDR_CAP = 0.36;
/** Default open-ocean grid cell size (84 m) and search radius (`+-12` -> 1,008 m). */
export const LANGMUIR_FOAM_CELL_SIZE_M = 84;
export const LANGMUIR_FOAM_GRID_RADIUS = 12;
export const LANGMUIR_FOAM_FAR_FADE_M = 1008;

const WINDOW_STRIP_MARGIN = 0.015;
const DEFAULT_ONEILL_BAND_PAIRS = 3;

const ARID_NO_OCEAN_GENERATORS = new Set<string>([
  'salt-flats-v1',
  'desert-dunes-v1',
  'mesa-buttes-v1',
]);

export type LangmuirFoamSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'disabled'
  | 'wrecked'
  | 'vacuum'
  | 'calm-wind'
  | 'arid-biome'
  | 'high-altitude'
  | 'no-open-water'
  | 'zero-viewport';

export interface LangmuirFoamPassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: LangmuirFoamSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export interface LangmuirWindSample {
  readonly dirS: number;
  readonly dirU: number;
  readonly speedMps: number;
}

export type LangmuirFoamHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultLangmuirFoamHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackLangmuirFoamOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackLangmuirFoamResult {
  skipReason: LangmuirFoamSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

function writeLangmuirFoamResult(
  out: PackLangmuirFoamResult,
  skipReason: LangmuirFoamSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackLangmuirFoamResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  return out;
}

interface CachedLangmuirAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly halfLenM: number;
  readonly halfWidthM: number;
  readonly yawJitterRad: number;
  readonly streakFreq: number;
  readonly intensity: number;
  readonly phase01: number;
  readonly depthWeight: number;
  readonly seed01: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashCell(seedLo: number, ix: number, iy: number, salt: number): number {
  let h = (seedLo ^ Math.imul(ix | 0, 374761393) ^ Math.imul(iy | 0, 668265263) ^ salt) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

function seedLowBits(seed: bigint | number | undefined): number {
  if (typeof seed === 'bigint') {
    return Number(BigInt.asUintN(32, seed ^ (seed >> 17n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x6b2f4d93;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

function normaliseGenerator(generator: string | undefined): string {
  return typeof generator === 'string' ? generator.trim().toLowerCase() : '';
}

/** True for arid/salt-flat/desert/mesa generators that do not host open-ocean Langmuir lanes. */
export function isLangmuirFoamAridBiome(ring: RingSpec | null | undefined): boolean {
  const gen = normaliseGenerator(ring?.generator);
  return ARID_NO_OCEAN_GENERATORS.has(gen);
}

/**
 * Deterministic open-ocean synoptic wind vector & speed (`m/s`) from ring seed, latitude `u`,
 * and atmospheric density. Zero allocations when writing into an optional target or returning
 * a lightweight sample; call with optional overrides in tests/debug hooks.
 */
export function resolveLangmuirWindInto(
  out: { dirS: number; dirU: number; speedMps: number },
  ring: RingSpec,
  camU: number,
  speedOverride?: number | null,
  angleOverrideRad?: number | null,
): void {
  const seedLo = seedLowBits(ring.seed);
  const rawDensity = ring.atmosphere?.density;
  const density = clamp(Number.isFinite(rawDensity) ? (rawDensity ?? 1) : 1, 0, 2);
  const halfW = Math.max(1000, Number.isFinite(ring.widthM) ? ring.widthM * 0.5 : 1000);
  const safeCamU = Number.isFinite(camU) ? camU : 0;
  const latNorm = clamp(safeCamU / halfW, -1, 1);

  const baseAngle =
    angleOverrideRad !== null && angleOverrideRad !== undefined && Number.isFinite(angleOverrideRad)
      ? angleOverrideRad
      : (hashCell(seedLo, 11, 29, 0x31f7) - 0.5) * 0.9 + 0.25 * Math.sin(latNorm * Math.PI);

  const rawSpeed =
    speedOverride !== null && speedOverride !== undefined && Number.isFinite(speedOverride)
      ? Math.max(0, speedOverride)
      : (6.8 + 5.2 * hashCell(seedLo, 37, 53, 0x57c3) + 1.8 * Math.abs(latNorm)) *
        clamp(density, 0.25, 1.35);

  out.dirS = Math.cos(baseAngle);
  out.dirU = Math.sin(baseAngle);
  out.speedMps = rawSpeed;
}

/**
 * Resolves the effective O'Neill Option B land/window band-pair count for Langmuir foam placement:
 * - Open rings (`ends !== 'caps'`) -> `0`
 * - Explicit finite `bands <= 1` (Option A solid cylinder) -> `0`
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`)
 * - Omitted or non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` -> `3` (`3L+3W`)
 */
export function langmuirFoamOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = ring.bands;
  if (typeof rawBands === 'number' && Number.isFinite(rawBands)) {
    return 0;
  }
  return normaliseGenerator(ring.generator) === 'oneill-banded-v1' ? DEFAULT_ONEILL_BAND_PAIRS : 0;
}

/**
 * True when circumferential coordinate `absSM` (or either windrow span edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles even (`6`), odd (`3`), and defaulted capped `oneill-banded-v1` band counts cleanly so
 * recessed `-8 m` Option B structural glass NEVER receives open-ocean foam.
 */
export function isLangmuirFoamInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  if (!ring) return false;
  const pairCount = langmuirFoamOneillBandPairCount(ring);
  if (pairCount <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0 || !Number.isFinite(absSM)) return false;
  const effectiveRing = windowBandPairCount(ring) > 0 ? ring : { ...ring, bands: pairCount * 2 };
  const spanNorm = Math.max(0, Number.isFinite(halfSpanM) ? halfSpanM : 0) / circ;
  const margin = WINDOW_STRIP_MARGIN + spanNorm;
  const sNorm = floorMod(absSM, circ) / circ;
  if (isOneillWindowStrip(effectiveRing, sNorm)) return true;
  if (isOneillWindowStrip(effectiveRing, floorMod(sNorm + margin, 1))) return true;
  if (isOneillWindowStrip(effectiveRing, floorMod(sNorm - margin, 1))) return true;
  return false;
}

/**
 * Multi-tile-safe helper checking whether a `RingPos` position `(ts0, s)` lies inside an O'Neill
 * Option B glass window strip.
 */
export function isLangmuirFoamPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  halfSpanM = 0,
): boolean {
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  return isLangmuirFoamInOneillWindow(ring, safeTs0 * TILE_BASE_M + safeS, halfSpanM);
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when disabled,
 * wrecked, airless (`density <= 0.02`), arid (`salt-flats-v1`, `desert-dunes-v1`, `mesa-buttes-v1`),
 * calm wind (`< 3.5 m/s`), or above `2,200 m` altitude.
 */
export function langmuirFoamSkipReason(
  ring: RingSpec | null | undefined,
  windSpeedMps: number,
  camAltM: number,
  active = true,
): LangmuirFoamSkipReason {
  if (!active || !ring) return 'disabled';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= LANGMUIR_FOAM_MIN_DENSITY) return 'vacuum';
  if (isLangmuirFoamAridBiome(ring)) return 'arid-biome';
  if (!Number.isFinite(windSpeedMps) || windSpeedMps < LANGMUIR_FOAM_MIN_WIND_MPS) {
    return 'calm-wind';
  }
  if (!Number.isFinite(camAltM) || camAltM > LANGMUIR_FOAM_MAX_ALT_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered open-ocean Langmuir foam lane anchors. */
export class LangmuirFoamCellCache {
  #ringRef: RingSpec | null = null;
  #ringSeed: bigint | number | undefined = undefined;
  #ringCircM = 0;
  #ringWidthM = 0;
  #ringEnds = '';
  #ringBandPairs = 0;
  #ringGen = '';
  #samplerRef: LangmuirFoamHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  readonly anchors: CachedLangmuirAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedLangmuirAnchor>();
  readonly syncStats = { cacheHit: false, probes: 0 };
  readonly result: PackLangmuirFoamResult = {
    skipReason: 'disabled',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };

  clear(): void {
    this.#ringRef = null;
    this.#ringSeed = undefined;
    this.#ringCircM = 0;
    this.#ringWidthM = 0;
    this.#ringEnds = '';
    this.#ringBandPairs = 0;
    this.#ringGen = '';
    this.#samplerRef = null;
    this.#centerCellS = Number.NaN;
    this.#centerCellU = Number.NaN;
    this.anchors.length = 0;
    this.#cellMap.clear();
    this.syncStats.cacheHit = false;
    this.syncStats.probes = 0;
  }

  sync(
    ring: RingSpec,
    sampler: LangmuirFoamHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
  ): { cacheHit: boolean; probes: number } {
    const bandPairs = langmuirFoamOneillBandPairCount(ring);
    const ends = ring.ends ?? '';
    const gen = normaliseGenerator(ring.generator);
    if (
      this.#ringRef === ring &&
      this.#ringSeed === ring.seed &&
      this.#ringCircM === ring.circumferenceM &&
      this.#ringWidthM === ring.widthM &&
      this.#ringEnds === ends &&
      this.#ringBandPairs === bandPairs &&
      this.#ringGen === gen &&
      this.#samplerRef === sampler &&
      this.#centerCellS === centerCellS &&
      this.#centerCellU === centerCellU &&
      this.#cellSizeM === cellSizeM &&
      this.#gridRadius === gridRadius &&
      this.#spawnChance === spawnChance
    ) {
      this.syncStats.cacheHit = true;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    this.#ringRef = ring;
    this.#ringSeed = ring.seed;
    this.#ringCircM = ring.circumferenceM;
    this.#ringWidthM = ring.widthM;
    this.#ringEnds = ends;
    this.#ringBandPairs = bandPairs;
    this.#ringGen = gen;
    this.#samplerRef = sampler;
    this.#centerCellS = centerCellS;
    this.#centerCellU = centerCellU;
    this.#cellSizeM = cellSizeM;
    this.#gridRadius = gridRadius;
    this.#spawnChance = spawnChance;
    this.anchors.length = 0;

    if (isLangmuirFoamAridBiome(ring)) {
      this.syncStats.cacheHit = false;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    const circ = ring.circumferenceM;
    const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
    const halfWidth = ring.widthM * 0.5 - cellSizeM;
    const seedLo = seedLowBits(ring.seed);
    let probes = 0;

    this.#cellMap.ensureScope(
      ring,
      ring.seed,
      circ,
      ring.widthM,
      ends,
      bandPairs,
      gen,
      sampler,
      cellSizeM,
      0,
      spawnChance,
      centerCellS,
      centerCellU,
      totalCellsS,
    );

    const evaluateCell = (cellS: number, cellU: number): CachedLangmuirAnchor | null => {
      const roll = hashCell(seedLo, cellS, cellU, 0x17b3);
      if (roll > spawnChance) return null;

      const jS = hashCell(seedLo, cellS, cellU, 0x2d49);
      const jU = hashCell(seedLo, cellS, cellU, 0x43a1);
      const absS = floorMod((cellS + 0.14 + 0.72 * jS) * cellSizeM, circ);
      const absU = (cellU + 0.14 + 0.72 * jU) * cellSizeM;
      if (Math.abs(absU) > halfWidth) return null;

      const rLen = hashCell(seedLo, cellS, cellU, 0x5c87);
      const halfLenM = 28 + rLen * 44; // 56..144 m wind-aligned foam streak length
      const rWid = hashCell(seedLo, cellS, cellU, 0x71e3);
      const halfWidthM = 6 + rWid * 9; // 12..30 m cross-wind convergence lane width

      // Exclude O'Neill Option B glass window strips BEFORE probing height so recessed `-8 m`
      // structural glass never receives ocean foam.
      const maxExtentS = Math.max(halfLenM, halfWidthM);
      if (isLangmuirFoamInOneillWindow(ring, absS, maxExtentS)) return null;

      const h = sampler(ring, absS, absU);
      probes += 1;
      if (!Number.isFinite(h) || h > LANGMUIR_FOAM_MAX_WATER_H_M) return null;

      const rYaw = hashCell(seedLo, cellS, cellU, 0x892d);
      const rFreq = hashCell(seedLo, cellS, cellU, 0x9e51);
      const rPhase = hashCell(seedLo, cellS, cellU, 0xb379);
      const rSeed = hashCell(seedLo, cellS, cellU, 0xc8a3);

      // Soft shoreline fade across -2.5..-9.0 m so open-ocean Langmuir lanes stay clear of beaches.
      const depthWeight = clamp(0.28 + 0.72 * smoothstep(-2.5, -9.0, h), 0.25, 1);
      const baseZ = 0.08 + 0.14 * rSeed; // +0.08..+0.22 m above z = 0 sea surface
      const yawJitterRad = (rYaw - 0.5) * 0.16; // +-4.6 deg organic windrow convergence meander
      const streakFreq = 0.85 + 0.55 * rFreq;
      const intensity = clamp(depthWeight * (0.68 + 0.32 * rLen), 0.25, 1);

      return {
        absS,
        absU,
        baseZ,
        halfLenM,
        halfWidthM,
        yawJitterRad,
        streakFreq,
        intensity,
        phase01: rPhase,
        depthWeight,
        seed01: rSeed,
      };
    };

    // Concentric outward shell iteration guarantees 360-degree symmetric open-ocean coverage
    // around the explorer even when `maxInstances` caps the drawn windrow count.
    const tryCell = (dsCell: number, duCell: number): void => {
      const cellS = floorMod(centerCellS + dsCell, totalCellsS);
      const cellU = centerCellU + duCell;
      const key = this.#cellMap.keyFor(cellS, cellU, totalCellsS);
      const cached = key !== null ? this.#cellMap.get(key) : undefined;
      if (cached !== undefined) {
        if (cached !== null) this.anchors.push(cached);
        return;
      }
      const evaluated = evaluateCell(cellS, cellU);
      if (key !== null) this.#cellMap.set(key, evaluated);
      if (evaluated !== null) this.anchors.push(evaluated);
    };

    tryCell(0, 0);
    for (let shell = 1; shell <= gridRadius; shell += 1) {
      for (let d = -shell; d <= shell; d += 1) {
        tryCell(d, -shell);
        tryCell(d, shell);
      }
      for (let d = -shell + 1; d <= shell - 1; d += 1) {
        tryCell(-shell, d);
        tryCell(shell, d);
      }
    }

    this.syncStats.cacheHit = false;
    this.syncStats.probes = probes;
    return this.syncStats;
  }
}

/**
 * Packs visible open-ocean Langmuir foam lanes & cresting whitecaps into `out` (`3 x vec4<f32>`
 * = 48 B per instance) with zero per-frame heap allocations and warm-frame 0-probe caching.
 */
export function packLangmuirFoamInto(
  out: Float32Array,
  cache: LangmuirFoamCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  wind: LangmuirWindSample,
  sampler: LangmuirFoamHeightSampler = defaultLangmuirFoamHeightSampler,
  active = true,
  options?: PackLangmuirFoamOptions,
): PackLangmuirFoamResult {
  const skip = langmuirFoamSkipReason(ring, wind.speedMps, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return writeLangmuirFoamResult(cache.result, skip, 0, false, 0);
  }

  const cellSizeM = Math.max(24, options?.cellSizeM ?? LANGMUIR_FOAM_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(18, options?.gridRadius ?? LANGMUIR_FOAM_GRID_RADIUS));
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / LANGMUIR_FOAM_INSTANCE_FLOATS),
      options?.maxInstances ?? LANGMUIR_FOAM_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.72, 0.05, 1);

  const circ = ring.circumferenceM;
  const widthM = ring.widthM;
  if (
    !Number.isFinite(circ) ||
    circ <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(camS) ||
    !Number.isFinite(camU)
  ) {
    return writeLangmuirFoamResult(cache.result, 'no-open-water', 0, false, 0);
  }
  const totalCellsS = Math.max(1, Math.round(circ / cellSizeM));
  const centerCellS = floorMod(Math.floor(floorMod(camS, circ) / cellSizeM), totalCellsS);
  const centerCellU = Math.floor(camU / cellSizeM);

  const syncRes = cache.sync(
    ring,
    sampler,
    centerCellS,
    centerCellU,
    cellSizeM,
    gridRadius,
    spawnChance,
  );

  const farDistM = Math.max(cellSizeM * gridRadius, LANGMUIR_FOAM_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const anchors = cache.anchors;
  const windNorm = Math.hypot(wind.dirS, wind.dirU) || 1;
  const wS = wind.dirS / windNorm;
  const wU = wind.dirU / windNorm;
  const windStrength = clamp(
    smoothstep(LANGMUIR_FOAM_MIN_WIND_MPS, 12.0, wind.speedMps),
    0.2,
    1.25,
  );

  let visible = 0;
  for (let i = 0; i < anchors.length && visible < maxInstances; i += 1) {
    const a = anchors[i];
    if (!a) continue;
    const dS = wrapDeltaS(a.absS, camS, circ);
    const dU = a.absU - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    // Rotate base wind direction by tiny per-windrow organic convergence angle.
    const cJ = Math.cos(a.yawJitterRad);
    const sJ = Math.sin(a.yawJitterRad);
    const dirS = wS * cJ - wU * sJ;
    const dirU = wS * sJ + wU * cJ;

    const base = visible * LANGMUIR_FOAM_INSTANCE_FLOATS;
    // vec4 posSpan = (deltaS, deltaU, baseZ, halfLenM)
    out[base + 0] = dS;
    out[base + 1] = dU;
    out[base + 2] = a.baseZ;
    out[base + 3] = a.halfLenM;
    // vec4 shape = (halfWidthM, dirS, dirU, streakFreq)
    out[base + 4] = a.halfWidthM;
    out[base + 5] = dirS;
    out[base + 6] = dirU;
    out[base + 7] = a.streakFreq;
    // vec4 attrib = (intensity, phase01, depthWeight, seed01)
    out[base + 8] = clamp(a.intensity * windStrength, 0.18, 1.0);
    out[base + 9] = a.phase01;
    out[base + 10] = a.depthWeight;
    out[base + 11] = a.seed01;
    visible += 1;
  }

  if (visible === 0) {
    return writeLangmuirFoamResult(
      cache.result,
      'no-open-water',
      0,
      syncRes.cacheHit,
      syncRes.probes,
    );
  }

  return writeLangmuirFoamResult(cache.result, 'ok', visible, syncRes.cacheHit, syncRes.probes);
}
