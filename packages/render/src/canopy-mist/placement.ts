// Deterministic rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps
// placement (`?flags=canopy-mist`, order 318 = PASS_ORDER.clouds + 8).
// Wrap-safe 144 m wooded-valley grid with warm-frame 0-probe per-cell cache, injectable height
// sampler (`h in [14 m, 420 m]` below climate snowline), strict O'Neill Option B window-strip
// exclusion, and zero per-frame heap allocations.
import {
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { BoundedCellCache } from '../frame/cell-cache.ts';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';

/** Feature flag gating rising forest-canopy transpiration mist (`?flags=canopy-mist`). */
export const CANOPY_MIST_FLAG = 'canopy-mist';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 8 = 318` (cleanly between `lenticular-caps`
 * `317` and `micro-life` `320`, strictly before `PASS_ORDER.resolve` `800`).
 */
export const CANOPY_MIST_PASS_ORDER = PASS_ORDER.clouds + 8; // 318

/** Wrap-safe wooded-valley probe cell spacing (metres). */
export const CANOPY_MIST_CELL_M = 144;
/** Search radius in grid cells (`±7` cells ≈ `1,008 m` around camera). */
export const CANOPY_MIST_GRID_RADIUS = 7;
/** Maximum sunlit woodland vapor wisps rendered in 1 single instanced draw call (`draw(6, visible)`). */
export const CANOPY_MIST_MAX_WISPS = 48;
/** 3 x vec4<f32> = 48 bytes per packed vapor wisp instance. */
export const CANOPY_MIST_INSTANCE_FLOATS = 12;
export const CANOPY_MIST_INSTANCE_BYTES = CANOPY_MIST_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const CANOPY_MIST_UNIFORM_FLOATS = 16;
export const CANOPY_MIST_UNIFORM_BYTES = CANOPY_MIST_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no woodland vapor wisps can form. */
export const CANOPY_MIST_MIN_DENSITY = 0.02;
/** Camera altitude ceiling (metres AGL) beyond which canopy mist skips with 0 draws. */
export const CANOPY_MIST_MAX_CAM_H_M = 1400;
/** Minimum forested lowland elevation (metres) excluding ocean & beaches. */
export const CANOPY_MIST_MIN_ELEV_M = 14;
/** Maximum forested valley elevation (metres) strictly below alpine snowline. */
export const CANOPY_MIST_MAX_ELEV_M = 420;
/** WCAG-calm translucent vapor wisp premultiplied alpha cap. */
export const CANOPY_MIST_MAX_ALPHA = 0.28;
/** Hue-preserving finite HDR luminance ceiling matching `CM_HDR_CAP` in WGSL. */
export const CANOPY_MIST_HDR_CAP = 2.4;

const CANOPY_MIST_NON_CANOPY_GENERATORS = new Set([
  'desert-dunes-v1',
  'salt-flats-v1',
  'mesa-buttes-v1',
  'badlands-hoodoos-v1',
  'glacial-icecap-v1',
  'coral-atoll-v1',
  'volcanic-caldera-v1',
]);

export function isCanopyMistExcludedGenerator(ring: RingSpec | null | undefined): boolean {
  const gen = typeof ring?.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen.length > 0 && CANOPY_MIST_NON_CANOPY_GENERATORS.has(gen);
}

export type CanopyMistSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'high-altitude'
  | 'no-canopy'
  | 'zero-viewport';

export interface CanopyMistPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: CanopyMistSkipReason;
  usedF16: boolean;
  cacheHit: boolean;
  probesThisFrame: number;
  lastUploadedBytes: number;
}

/** Injectable terrain height sampler (`>= 0` land elevation in metres). */
export type CanopyHeightSampler = (ring: RingSpec, absSCoord: number, uM: number) => number;

/** Default terrain height sampler backed by `@arcward/render`'s synthetic heightfield. */
export function defaultCanopyHeightSampler(ring: RingSpec, absSCoord: number, uM: number): number {
  const circM = ring.circumferenceM;
  const wrapped = Number.isFinite(circM) && circM > 0 ? floorMod(absSCoord, circM) : absSCoord;
  const ts0 = Math.floor(wrapped / TILE_BASE_M);
  const sOffsetM = wrapped - ts0 * TILE_BASE_M;
  return syntheticHeightAt(ring, ts0, sOffsetM, uM);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function hashU32(a: number, b: number, c: number): number {
  let h =
    (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul(b | 0, 0x85ebca77) ^ Math.imul(c | 0, 0xc2b2ae3d)) >>>
    0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d) >>> 0;
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b) >>> 0;
  h ^= h >>> 16;
  return h >>> 0;
}

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x85ebca6b) >>> 0;
  x ^= x >>> 13;
  x = Math.imul(x, 0xc2b2ae35) >>> 0;
  x ^= x >>> 16;
  return x >>> 0;
}

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x9b05688c;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Computes the climate-adapted woodland canopy ceiling (metres), strictly capped at
 * `CANOPY_MIST_MAX_ELEV_M = 420 m` and below the ring's alpine snowline.
 */
export function computeCanopyCeilingM(ring: RingSpec): number {
  const lum = ring.star?.luminositySun ?? 1;
  const snowlineM = 175 + 285 * smoothstep(0.45, 1.85, Number.isFinite(lum) ? lum : 1);
  const cappedLimit = isCappedCylinder(ring)
    ? Math.min(CANOPY_MIST_MAX_ELEV_M, ring.radiusM * 0.14)
    : CANOPY_MIST_MAX_ELEV_M;
  return clamp(
    Math.min(snowlineM - 15, cappedLimit),
    CANOPY_MIST_MIN_ELEV_M + 20,
    CANOPY_MIST_MAX_ELEV_M,
  );
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous land). Normalizes even (`bands: 6` -> 3), odd (`bands: 3` -> 3), and
 * omitted/defaulted `bands` on `ends: 'caps'` + `generator: 'oneill-banded-v1'` (-> 3 pairs).
 */
export function canopyMistOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const pairs = windowBandPairCount(ring);
  if (pairs > 0) return pairs;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  if (
    gen === 'oneill-banded-v1' &&
    (rawBands === undefined || typeof rawBands !== 'number' || !Number.isFinite(rawBands))
  ) {
    return 3;
  }
  return 0;
}

/**
 * Overflow-safe modular circumferential coordinate for any `RingPos` (`ts0`, `s`) in `[0, circM)`,
 * remaining finite even at extreme `ts0 = 1e305`.
 */
export function wrapCanopyMistAbsS(
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  circM: number,
): number {
  if (
    !pos ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circM) ||
    circM <= 0
  ) {
    return Number.NaN;
  }
  const tiles = circM / TILE_BASE_M;
  const tileS = floorMod(pos.ts0, tiles) * TILE_BASE_M;
  return floorMod(tileS + floorMod(pos.s, circM), circM);
}

function isSNormOnOneillWindowPair(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = floorMod(sNorm, 1);
  const p = floorMod(f * pairs, 1);
  return p >= 0.5;
}

/**
 * Returns `true` when `absSCoord` (including wisp half-width plus a `1.5%` angular safety margin)
 * overlaps a transparent glass window strip on a banded O'Neill Option B cylinder (`3L+3W`,
 * including omitted `bands` on `oneill-banded-v1`). Always `false` on open rings and Option A.
 */
export function isCanopyMistInOneillWindow(
  ring: RingSpec,
  absSCoord: number,
  halfWidthM = 36,
): boolean {
  const pairs = canopyMistOneillBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(absSCoord)) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + Math.max(0, halfWidthM * 1.4) / circM;
  if (isSNormOnOneillWindowPair(sNorm, pairs)) return true;
  if (isSNormOnOneillWindowPair(sNorm - marginNorm, pairs)) return true;
  if (isSNormOnOneillWindowPair(sNorm + marginNorm, pairs)) return true;
  return false;
}

/** Multi-tile overflow-safe O'Neill Option B glass-bay exclusion helper for any `RingPos`. */
export function isCanopyMistPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
  halfWidthM = 36,
): boolean {
  if (!ring || !pos) return false;
  const sAbs = wrapCanopyMistAbsS(pos, ring.circumferenceM);
  if (!Number.isFinite(sAbs)) return false;
  return isCanopyMistInOneillWindow(ring, sAbs, halfWidthM);
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless worlds (`density <= 0.02`), wrecked
 * habitats, high-altitude flight (`h > 1,400 m`), or inactive pass state.
 */
export function canopyMistSkipReason(
  ring: RingSpec | null | undefined,
  camH: number,
  active = true,
): CanopyMistSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  if (isCanopyMistExcludedGenerator(ring)) return 'no-canopy';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= CANOPY_MIST_MIN_DENSITY) return 'vacuum';
  if (!Number.isFinite(camH) || camH > CANOPY_MIST_MAX_CAM_H_M) return 'high-altitude';
  return 'ok';
}

interface CachedMistSlot {
  worldAbsS: number;
  worldU: number;
  baseAltM: number;
  riseHeightM: number;
  halfWidthM: number;
  windDriftS: number;
  windDriftU: number;
  density: number;
  phase01: number;
  curlFreq: number;
}

/** Reusable zero-allocation per-cell cache eliminating terrain probes on warm frames. */
export class CanopyMistCellCache {
  ring: RingSpec | null = null;
  sampler: CanopyHeightSampler | null = null;
  bandPairs = -1;
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly slots: CachedMistSlot[];
  readonly cellCache = new BoundedCellCache<CachedMistSlot>();

  constructor() {
    this.slots = Array.from({ length: CANOPY_MIST_MAX_WISPS }, () => ({
      worldAbsS: 0,
      worldU: 0,
      baseAltM: 24,
      riseHeightM: 28,
      halfWidthM: 28,
      windDriftS: 12,
      windDriftU: 4,
      density: 0.7,
      phase01: 0,
      curlFreq: 2.2,
    }));
  }

  invalidate(): void {
    this.ring = null;
    this.sampler = null;
    this.bandPairs = -1;
    this.camCellS = Number.NaN;
    this.camCellU = Number.NaN;
    this.spawnChance = -1;
    this.count = 0;
    this.cellCache.clear();
  }
}

export interface PackCanopyMistOptions {
  /** Override per-cell mist wisp spawn probability in `[0.05, 0.98]`. */
  readonly spawnChance?: number;
}

export interface PackCanopyMistResult {
  count: number;
  cacheHit: boolean;
  probes: number;
}

/**
 * Deterministically packs up to `CANOPY_MIST_MAX_WISPS` rising woodland transpiration vapor wisps
 * around `view` into `out` (zero per-frame heap allocations; exact `0` probes on warm cache hits).
 */
export function packCanopyMistInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  sampler: CanopyHeightSampler,
  cache: CanopyMistCellCache,
  out: Float32Array,
  resultOut: PackCanopyMistResult,
  opts: PackCanopyMistOptions = {},
): number {
  resultOut.count = 0;
  resultOut.cacheHit = false;
  resultOut.probes = 0;

  const maxOut = Math.min(
    CANOPY_MIST_MAX_WISPS,
    Math.floor(out.length / CANOPY_MIST_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || canopyMistSkipReason(ring, view.h, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  if (!Number.isFinite(circM) || circM <= 0 || !Number.isFinite(widthM) || widthM <= 0) {
    return 0;
  }

  const cellsAround = Math.max(12, Math.round(circM / CANOPY_MIST_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = CANOPY_MIST_CELL_M;

  const camAbsS = wrapCanopyMistAbsS(view, circM);
  if (!Number.isFinite(camAbsS)) return 0;
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const spawnChance = clamp(
    opts.spawnChance ?? 0.36 + 0.18 * Math.min(airDensity, 1.4),
    0.05,
    0.98,
  );

  const bandPairs = canopyMistOneillBandPairCount(ring);
  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.bandPairs === bandPairs &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const halfW = widthM * 0.5;
    const uLimit = isCappedCylinder(ring) ? halfW * 0.84 : halfW * 0.94;
    const ceilingM = computeCanopyCeilingM(ring);
    const radiusCells = Math.min(CANOPY_MIST_GRID_RADIUS, Math.floor(cellsAround * 0.5));
    const cellCache = cache.cellCache;
    const wrappedCenterS = floorMod(camCellS, cellsAround);
    cellCache.ensureScope(
      ring,
      ring.seed,
      circM,
      widthM,
      ring.ends ?? '',
      bandPairs,
      ring.generator ?? '',
      sampler,
      CANOPY_MIST_CELL_M,
      spawnChance,
      airDensity,
      wrappedCenterS,
      camCellU,
      cellsAround,
    );
    let count = 0;

    for (let ringIdx = 0; ringIdx <= radiusCells && count < maxOut; ringIdx++) {
      for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
        for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
          if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
            continue;
          }

          const cS = floorMod(camCellS + dsCell, cellsAround);
          const cU = camCellU + duCell;
          const cacheKey = cellCache.keyFor(cS, cU, cellsAround);
          let cellEntry = cacheKey !== null ? cellCache.get(cacheKey) : undefined;

          if (cellEntry === undefined) {
            cellEntry = null;
            const h0 = hashU32(seed ^ 0x1f83d9ab, cS, cU);
            if (hashUnit(h0) <= spawnChance) {
              const h1 = hashU32(seed ^ 0x3c6ef372, cS * 19 + 3, cU * 37 + 9);
              const h2 = hashU32(seed ^ 0x510e527f, cS * 29 + 7, cU * 17 + 13);

              const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 101))) * cellS;
              const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 211))) * cellU;
              const worldAbsS = floorMod(cS * cellS + jitterS, circM);
              const worldU = cU * cellU + jitterU;

              if (Math.abs(worldU) <= uLimit) {
                const halfWidthM = 18 + hashUnit(h1) * 26; // 18..44 m woodland vapor veil
                if (!isCanopyMistInOneillWindow(ring, worldAbsS, halfWidthM)) {
                  const groundH = sampler(ring, worldAbsS, worldU);
                  probes++;
                  if (
                    Number.isFinite(groundH) &&
                    groundH >= CANOPY_MIST_MIN_ELEV_M &&
                    groundH <= ceilingM
                  ) {
                    const hoverOffsetM = 6 + hashUnit(mixHashU32(h1, 307)) * 14; // starts 6..20 m above woodland floor
                    const riseHeightM = 16 + hashUnit(mixHashU32(h1, 409)) * 22; // rises to 22..42 m above canopy
                    const windDriftS = 10 + hashUnit(h2) * 18;
                    const windDriftU = (hashUnit(mixHashU32(h2, 503)) - 0.5) * 16;

                    // Also verify downwind tip stays outside Option B window strips.
                    if (!isCanopyMistInOneillWindow(ring, worldAbsS + windDriftS, halfWidthM)) {
                      cellEntry = {
                        worldAbsS,
                        worldU,
                        baseAltM: groundH + hoverOffsetM,
                        riseHeightM,
                        halfWidthM,
                        windDriftS,
                        windDriftU,
                        density:
                          (0.52 + 0.48 * hashUnit(mixHashU32(h2, 601))) *
                          Math.min(1.15, 0.55 + airDensity * 0.5),
                        phase01: hashUnit(mixHashU32(h0, 709)),
                        curlFreq: 1.8 + hashUnit(mixHashU32(h1, 811)) * 2.2,
                      };
                    }
                  }
                }
              }
            }
            if (cacheKey !== null) {
              cellCache.set(cacheKey, cellEntry);
            }
          }

          if (cellEntry === null) continue;

          const slot = cache.slots[count];
          if (!slot) break;
          slot.worldAbsS = cellEntry.worldAbsS;
          slot.worldU = cellEntry.worldU;
          slot.baseAltM = cellEntry.baseAltM;
          slot.riseHeightM = cellEntry.riseHeightM;
          slot.halfWidthM = cellEntry.halfWidthM;
          slot.windDriftS = cellEntry.windDriftS;
          slot.windDriftU = cellEntry.windDriftU;
          slot.density = cellEntry.density;
          slot.phase01 = cellEntry.phase01;
          slot.curlFreq = cellEntry.curlFreq;
          count++;
        }
      }
    }

    cache.ring = ring;
    cache.sampler = sampler;
    cache.bandPairs = bandPairs;
    cache.camCellS = camCellS;
    cache.camCellU = camCellU;
    cache.spawnChance = spawnChance;
    cache.count = count;
  }

  const count = Math.min(cache.count, maxOut);
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) break;
    const o = i * CANOPY_MIST_INSTANCE_FLOATS;
    // anchorAndRise: (ds, du, baseAltM, riseHeightM)
    out[o] = wrapDeltaS(slot.worldAbsS, camAbsS, circM);
    out[o + 1] = slot.worldU - camU;
    out[o + 2] = slot.baseAltM;
    out[o + 3] = slot.riseHeightM;
    // sizeAndDrift: (halfWidthM, windDriftS, windDriftU, density)
    out[o + 4] = slot.halfWidthM;
    out[o + 5] = slot.windDriftS;
    out[o + 6] = slot.windDriftU;
    out[o + 7] = slot.density;
    // curlParams: (phase01, curlFreq, 0, 0)
    out[o + 8] = slot.phase01;
    out[o + 9] = slot.curlFreq;
    out[o + 10] = 0;
    out[o + 11] = 0;
  }

  resultOut.count = count;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return count;
}
