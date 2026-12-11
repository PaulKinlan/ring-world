// Deterministic Arctic fjord evaporation sea-smoke steam tendrils placement
// (`?flags=sea-smoke`, unused order 385 = PASS_ORDER.clouds + 75).
// Wrap-safe 64 m concentric outward cold-water grid with warm-frame 0-probe cell cache,
// zero per-frame allocations, generator-aware gating ('polar-rich' on glacial-icecap-v1 /
// alpine-fjord-v1, 'selective' on cool stars elsewhere, strict 0-draw 'non-polar' skip on
// desert-dunes-v1 / coral-atoll-v1 / mesa-buttes-v1 / salt-flats-v1 / volcanic-caldera-v1 /
// cloud-forest-v1 and warm stars on non-polar generators), frigid fjord depth gating
// (-60 m <= h <= -1.5 m), O'Neill Option B glass window-strip exclusion (even 6, odd 3, and
// defaulted capped `oneill-banded-v1` bands checked at BOTH center and +-halfWidthM span edges
// with 1.5% margin), and strict 0-draw skips.
import { floorMod, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightRaw } from '../terrain/synthetic.ts';

/** Feature flag gating Arctic fjord evaporation sea-smoke steam tendrils (`?flags=sea-smoke`). */
export const SEA_SMOKE_FLAG = 'sea-smoke';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 75 = 385` (strictly after `summit-alpenglow` `384`,
 * strictly before `river-dragonflies` `386` and `PASS_ORDER.resolve` `800`).
 */
export const SEA_SMOKE_PASS_ORDER = PASS_ORDER.clouds + 75; // 385

/** Single instanced curling sea-smoke steam ribbon quad (`draw(6, visible)`). */
export const SEA_SMOKE_VERTS_PER_INSTANCE = 6;
/** Maximum visible sea-smoke ribbons per frame (`low: 32`, `high: 64`). */
export const SEA_SMOKE_MAX_INSTANCES = 64;
export const SEA_SMOKE_LOW_INSTANCES = 32;
/** 3 x vec4<f32> = 48 bytes per GPU instance. */
export const SEA_SMOKE_INSTANCE_FLOATS = 12;
export const SEA_SMOKE_INSTANCE_BYTES = SEA_SMOKE_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const SEA_SMOKE_UNIFORM_FLOATS = 16;
export const SEA_SMOKE_UNIFORM_BYTES = SEA_SMOKE_UNIFORM_FLOATS * 4;

/** Minimum atmospheric density below which evaporation steam plumes cannot condense. */
export const SEA_SMOKE_MIN_DENSITY = 0.02;
/** Maximum camera altitude (m) above which low-lying fjord sea-smoke fast-skips with 0 draws. */
export const SEA_SMOKE_MAX_ALT_M = 1100;
/** Open frigid fjord water depth band (`-60 m <= h <= -1.5 m`). */
export const SEA_SMOKE_MIN_WATER_H_M = -60;
export const SEA_SMOKE_MAX_WATER_H_M = -1.5;
/** Stellar luminosity threshold below which non-polar generators qualify for selective sea-smoke. */
export const SEA_SMOKE_COOL_STAR_MAX_LUM = 0.65;
/** Steam ribbon height envelope (`2..18 m` above sea level). */
export const SEA_SMOKE_MIN_HEIGHT_M = 2;
export const SEA_SMOKE_MAX_HEIGHT_M = 18;
/** WCAG-calm premultiplied HDR cap (`<= 0.30`). */
export const SEA_SMOKE_HDR_CAP = 0.3;
/** Default cold-water grid cell size (64 m) and search radius (`+-10` -> 640 m). */
export const SEA_SMOKE_CELL_SIZE_M = 64;
export const SEA_SMOKE_GRID_RADIUS = 10;
/** Far fade distance (m) matching the `+-10` cell radius. */
export const SEA_SMOKE_FAR_FADE_M = 640;

const WINDOW_STRIP_MARGIN = 0.015;
const DEFAULT_ONEILL_BAND_PAIRS = 3;

const POLAR_RICH_GENERATORS = new Set<string>(['glacial-icecap-v1', 'alpine-fjord-v1']);
const NON_POLAR_GENERATORS = new Set<string>([
  'desert-dunes-v1',
  'coral-atoll-v1',
  'mesa-buttes-v1',
  'salt-flats-v1',
  'volcanic-caldera-v1',
  'cloud-forest-v1',
]);

export type SeaSmokeBiomeMode = 'polar-rich' | 'selective' | 'non-polar';

export type SeaSmokeSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'non-polar'
  | 'high-altitude'
  | 'no-fjord-water'
  | 'zero-viewport';

export interface SeaSmokePassStats {
  drawCalls: number;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
  lastCoalesced: boolean;
  lastSkipReason: SeaSmokeSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

export type SeaSmokeHeightSampler = (ring: RingSpec, sM: number, uM: number) => number;

export function defaultSeaSmokeHeightSampler(ring: RingSpec, sM: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(sM, circM) : sM;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightRaw(ring, ts0, sOffsetM, uM);
}

export interface PackSeaSmokeOptions {
  readonly cellSizeM?: number;
  readonly gridRadius?: number;
  readonly maxInstances?: number;
  readonly spawnChance?: number;
}

export interface PackSeaSmokeResult {
  skipReason: SeaSmokeSkipReason;
  visibleCount: number;
  cacheHit: boolean;
  probesThisFrame: number;
}

export interface SeaSmokeSyncStats {
  cacheHit: boolean;
  probes: number;
}

function writeSeaSmokeResult(
  out: PackSeaSmokeResult,
  skipReason: SeaSmokeSkipReason,
  visibleCount: number,
  cacheHit: boolean,
  probesThisFrame: number,
): PackSeaSmokeResult {
  out.skipReason = skipReason;
  out.visibleCount = visibleCount;
  out.cacheHit = cacheHit;
  out.probesThisFrame = probesThisFrame;
  return out;
}

interface CachedSeaSmokeAnchor {
  readonly absS: number;
  readonly absU: number;
  readonly baseZ: number;
  readonly halfWidthM: number;
  readonly heightM: number;
  readonly driftDirS: number;
  readonly driftDirU: number;
  readonly curlFreq: number;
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
    return Number(BigInt.asUintN(32, seed ^ (seed >> 19n)));
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return Math.floor(Math.abs(seed)) >>> 0;
  }
  return 0x5c3e9a17;
}

/** Shortest signed wrap-safe circumferential delta `s - camS` on `[-C/2, +C/2)`. */
export function wrapDeltaS(absS: number, camS: number, circumferenceM: number): number {
  if (!(circumferenceM > 0)) return absS - camS;
  const half = circumferenceM * 0.5;
  return floorMod(absS - camS + half, circumferenceM) - half;
}

/** True when the ring's star is cool enough (`red` / `orange` / low luminosity) to chill open water. */
export function isSeaSmokeCoolStar(ring: RingSpec | null | undefined): boolean {
  const star = ring?.star;
  if (!star) return false;
  if (star.starClass === 'red' || star.starClass === 'orange') return true;
  return (
    typeof star.luminositySun === 'number' &&
    Number.isFinite(star.luminositySun) &&
    star.luminositySun <= SEA_SMOKE_COOL_STAR_MAX_LUM
  );
}

function normaliseGenerator(generator: string | undefined): string {
  return typeof generator === 'string' ? generator.trim().toLowerCase() : '';
}

/**
 * Classifies generator & stellar climate suitability for Arctic fjord sea-smoke:
 * - `'polar-rich'`: `glacial-icecap-v1`, `alpine-fjord-v1`
 * - `'non-polar'`: `desert-dunes-v1`, `coral-atoll-v1`, `mesa-buttes-v1`, `salt-flats-v1`,
 *   `volcanic-caldera-v1`, `cloud-forest-v1` (and warm-star non-polar generators)
 * - `'selective'`: other generators orbiting a cool star (`red` / `orange` / `luminositySun <= 0.65`)
 */
export function seaSmokeBiomeMode(ring: RingSpec | null | undefined): SeaSmokeBiomeMode {
  const gen = normaliseGenerator(ring?.generator);
  if (NON_POLAR_GENERATORS.has(gen)) return 'non-polar';
  if (POLAR_RICH_GENERATORS.has(gen)) return 'polar-rich';
  return isSeaSmokeCoolStar(ring) ? 'selective' : 'non-polar';
}

/**
 * Resolves the effective O'Neill Option B land/window band-pair count for sea-smoke placement:
 * - Open rings (`ends !== 'caps'`) -> `0`
 * - Explicit finite `bands <= 1` (Option A solid cylinder) -> `0`
 * - Explicit finite `bands >= 2` -> `windowBandPairCount(ring)` (even `6 -> 3`, odd `3 -> 3`)
 * - Omitted or non-finite `bands` on `ends === 'caps'` + `oneill-banded-v1` -> `3` (`3L+3W`)
 */
export function seaSmokeOneillBandPairCount(ring: RingSpec | null | undefined): number {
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
 * True when circumferential coordinate `absSM` (or either ribbon span edge `absSM +- halfSpanM`)
 * falls inside (or within `1.5%` margin of) an O'Neill Option B glass window strip.
 * Handles even (`6`), odd (`3`), and defaulted capped `oneill-banded-v1` band counts cleanly.
 */
export function isSeaSmokeInOneillWindow(
  ring: RingSpec | null | undefined,
  absSM: number,
  halfSpanM = 0,
): boolean {
  if (!ring) return false;
  const pairCount = seaSmokeOneillBandPairCount(ring);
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
export function isSeaSmokePosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
  halfSpanM = 0,
): boolean {
  const safeTs0 = Number.isFinite(pos.ts0) ? pos.ts0 : 0;
  const safeS = Number.isFinite(pos.s) ? pos.s : 0;
  return isSeaSmokeInOneillWindow(ring, safeTs0 * TILE_BASE_M + safeS, halfSpanM);
}

/**
 * Evaluates fast-skip gates guaranteeing `0` GPU work and `0` buffer writes when inactive,
 * wrecked, airless (`density <= 0.02`), non-polar, or above `1,100 m` altitude.
 */
export function seaSmokeSkipReason(
  ring: RingSpec | null | undefined,
  camAltM: number,
  active = true,
): SeaSmokeSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= SEA_SMOKE_MIN_DENSITY) return 'vacuum';
  if (seaSmokeBiomeMode(ring) === 'non-polar') return 'non-polar';
  if (!Number.isFinite(camAltM) || camAltM > SEA_SMOKE_MAX_ALT_M) return 'high-altitude';
  return 'ok';
}

/** Warm-frame 0-probe cache storing discovered open frigid fjord sea-smoke ribbon anchors. */
export class SeaSmokeCellCache {
  #ringRef: RingSpec | null = null;
  #ringSeed: bigint | number | undefined = undefined;
  #ringCircM = 0;
  #ringWidthM = 0;
  #ringEnds = '';
  #ringBandPairs = 0;
  #ringGen = '';
  #samplerRef: SeaSmokeHeightSampler | null = null;
  #centerCellS = Number.NaN;
  #centerCellU = Number.NaN;
  #cellSizeM = 0;
  #gridRadius = 0;
  #spawnChance = 0;
  readonly anchors: CachedSeaSmokeAnchor[] = [];
  readonly #cellMap = new BoundedCellCache<CachedSeaSmokeAnchor>();
  readonly syncStats: SeaSmokeSyncStats = { cacheHit: false, probes: 0 };
  readonly result: PackSeaSmokeResult = {
    skipReason: 'uninitialized',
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
  }

  sync(
    ring: RingSpec,
    sampler: SeaSmokeHeightSampler,
    centerCellS: number,
    centerCellU: number,
    cellSizeM: number,
    gridRadius: number,
    spawnChance: number,
  ): SeaSmokeSyncStats {
    const bandPairs = seaSmokeOneillBandPairCount(ring);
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

    const biomeMode = seaSmokeBiomeMode(ring);
    if (biomeMode === 'non-polar') {
      this.syncStats.cacheHit = false;
      this.syncStats.probes = 0;
      return this.syncStats;
    }

    const effectiveSpawn = biomeMode === 'polar-rich' ? spawnChance : spawnChance * 0.48;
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
      effectiveSpawn,
      centerCellS,
      centerCellU,
      totalCellsS,
    );

    const evaluateCell = (cellS: number, cellU: number): CachedSeaSmokeAnchor | null => {
      const roll = hashCell(seedLo, cellS, cellU, 0x13a7);
      if (roll > effectiveSpawn) return null;

      const jS = hashCell(seedLo, cellS, cellU, 0x29c1);
      const jU = hashCell(seedLo, cellS, cellU, 0x4b1d);
      const absS = floorMod((cellS + 0.16 + 0.68 * jS) * cellSizeM, circ);
      const absU = (cellU + 0.16 + 0.68 * jU) * cellSizeM;
      if (Math.abs(absU) > halfWidth) return null;

      const rSpan = hashCell(seedLo, cellS, cellU, 0x62f3);
      const halfWidthM = 12 + rSpan * 16; // 12..28 m half-width (24..56 m curling ribbon sheet)
      if (isSeaSmokeInOneillWindow(ring, absS, halfWidthM)) return null;

      const h = sampler(ring, absS, absU);
      probes += 1;
      if (!Number.isFinite(h) || h < SEA_SMOKE_MIN_WATER_H_M || h > SEA_SMOKE_MAX_WATER_H_M) {
        return null;
      }

      const rHeight = hashCell(seedLo, cellS, cellU, 0x7e41);
      const rDrift = hashCell(seedLo, cellS, cellU, 0x91b9);
      const rCurl = hashCell(seedLo, cellS, cellU, 0xa52d);
      const rPhase = hashCell(seedLo, cellS, cellU, 0xb873);
      const rSeed = hashCell(seedLo, cellS, cellU, 0xcd91);

      // Smooth depth suitability: strongest over open cold fjord channels (-4..-45 m), tapering
      // cleanly near shoals (-1.5 m) and deep abyssal boundary (-60 m).
      const shallowFade = smoothstep(-1.5, -6.5, h);
      const deepFade = 1 - smoothstep(-48, -60, h);
      const depthWeight = clamp(0.35 + 0.65 * shallowFade * deepFade, 0.2, 1);

      const heightM =
        SEA_SMOKE_MIN_HEIGHT_M +
        (SEA_SMOKE_MAX_HEIGHT_M - SEA_SMOKE_MIN_HEIGHT_M) * (0.28 + 0.72 * rHeight);
      const baseZ = 0.18 + 0.22 * rSeed;
      const driftAngle = (rDrift - 0.5) * 1.15 + 0.35; // gentle coherent katabatic fjord drift
      const driftDirS = Math.cos(driftAngle);
      const driftDirU = Math.sin(driftAngle);
      const curlFreq = 0.85 + 0.55 * rCurl;
      const biomeScale = biomeMode === 'polar-rich' ? 1.0 : 0.72;
      const intensity = clamp(biomeScale * depthWeight * (0.72 + 0.28 * rHeight), 0.25, 1);

      return {
        absS,
        absU,
        baseZ,
        halfWidthM,
        heightM,
        driftDirS,
        driftDirU,
        curlFreq,
        intensity,
        phase01: rPhase,
        depthWeight,
        seed01: rSeed,
      };
    };

    // Traverse concentric outward shells around the camera cell so open fjord expanses surround
    // the explorer 360 degrees symmetrically even when maxInstances caps the drawn count.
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
 * Packs visible Arctic fjord sea-smoke steam ribbon instances into `out` (`3 x vec4<f32>` = 48 B
 * per instance) with zero per-frame allocations and warm-frame 0-probe caching.
 */
export function packSeaSmokeInto(
  out: Float32Array,
  cache: SeaSmokeCellCache,
  ring: RingSpec | null | undefined,
  camS: number,
  camU: number,
  camAltM: number,
  sampler: SeaSmokeHeightSampler = defaultSeaSmokeHeightSampler,
  active = true,
  options?: PackSeaSmokeOptions,
): PackSeaSmokeResult {
  const skip = seaSmokeSkipReason(ring, camAltM, active);
  if (skip !== 'ok' || !ring) {
    return writeSeaSmokeResult(cache.result, skip, 0, false, 0);
  }

  const cellSizeM = Math.max(16, options?.cellSizeM ?? SEA_SMOKE_CELL_SIZE_M);
  const gridRadius = Math.max(1, Math.min(16, options?.gridRadius ?? SEA_SMOKE_GRID_RADIUS));
  const maxInstances = Math.max(
    1,
    Math.min(
      Math.floor(out.length / SEA_SMOKE_INSTANCE_FLOATS),
      options?.maxInstances ?? SEA_SMOKE_MAX_INSTANCES,
    ),
  );
  const spawnChance = clamp(options?.spawnChance ?? 0.74, 0.05, 1);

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
    return writeSeaSmokeResult(cache.result, 'no-fjord-water', 0, false, 0);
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

  const farDistM = Math.max(cellSizeM * gridRadius, SEA_SMOKE_FAR_FADE_M);
  const farDistSq = farDistM * farDistM;
  const anchors = cache.anchors;
  let visible = 0;

  for (let i = 0; i < anchors.length && visible < maxInstances; i += 1) {
    const a = anchors[i];
    if (!a) continue;
    const dS = wrapDeltaS(a.absS, camS, circ);
    const dU = a.absU - camU;
    const distSq = dS * dS + dU * dU;
    if (distSq > farDistSq) continue;

    const base = visible * SEA_SMOKE_INSTANCE_FLOATS;
    // vec4 posSpan = (deltaS, deltaU, baseZ, halfWidthM)
    out[base + 0] = dS;
    out[base + 1] = dU;
    out[base + 2] = a.baseZ;
    out[base + 3] = a.halfWidthM;
    // vec4 shape = (heightM, driftDirS, driftDirU, curlFreq)
    out[base + 4] = a.heightM;
    out[base + 5] = a.driftDirS;
    out[base + 6] = a.driftDirU;
    out[base + 7] = a.curlFreq;
    // vec4 meta = (intensity, phase01, depthWeight, seed01)
    out[base + 8] = a.intensity;
    out[base + 9] = a.phase01;
    out[base + 10] = a.depthWeight;
    out[base + 11] = a.seed01;
    visible += 1;
  }

  if (visible === 0) {
    return writeSeaSmokeResult(cache.result, 'no-fjord-water', 0, syncRes.cacheHit, syncRes.probes);
  }

  return writeSeaSmokeResult(cache.result, 'ok', visible, syncRes.cacheHit, syncRes.probes);
}
