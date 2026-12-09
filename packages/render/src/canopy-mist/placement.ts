// Deterministic rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps
// placement (`?flags=canopy-mist`, order 318 = PASS_ORDER.clouds + 8).
// Wrap-safe 144 m wooded-valley grid with warm-frame 0-probe per-cell cache, injectable height
// sampler (`h in [14 m, 420 m]` below climate snowline), strict O'Neill Option B window-strip
// exclusion, and zero per-frame heap allocations.
import {
  absS,
  floorMod,
  PASS_ORDER,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import {
  CANOPY_MIST_CAND_F64_STRIDE,
  CANOPY_MIST_SLOT_F64_STRIDE,
  type CanopyMistWasmRuntime,
  getCanopyMistWasmRuntime,
} from './wasm/index.ts';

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

function roundPos(x: number): number {
  const f = Math.floor(x);
  return x - f >= 0.5 ? f + 1 : f;
}

function detRem(a: number, n: number): number {
  return a - Math.trunc(a / n) * n;
}

function detFloorMod(a: number, n: number): number {
  if (a >= 0 && a < n) return a;
  let r = detRem(a, n);
  if (r === 0) return 0;
  if (r < 0) {
    r += n;
    return r >= n ? 0 : r;
  }
  return r >= n ? 0 : r;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = detFloorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

function detIsOneillWindowStrip(bandPairs: number, sNorm: number): boolean {
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * bandPairs, 1);
  return p >= 0.5;
}

function detIsCanopyMistInWindow(
  bandPairs: number,
  absSCoord: number,
  circM: number,
  halfWidthM: number,
): boolean {
  if (bandPairs <= 0 || circM <= 0) return false;
  const sNorm = detFloorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + Math.max(0, halfWidthM * 1.4) / circM;
  if (detIsOneillWindowStrip(bandPairs, sNorm)) return true;
  if (detIsOneillWindowStrip(bandPairs, sNorm - marginNorm)) return true;
  if (detIsOneillWindowStrip(bandPairs, sNorm + marginNorm)) return true;
  return false;
}

const cacheWasmRev = new WeakMap<object, number>();
let nextWasmRev = 0;
let loadedWasmRev = 0;

function uploadCacheSlotsToWasm(rt: CanopyMistWasmRuntime, cache: CanopyMistCellCache): void {
  const slotsF64 = rt.slotsF64;
  const count = Math.min(cache.count, CANOPY_MIST_MAX_WISPS);
  for (let i = 0; i < count; i++) {
    const slot = cache.slots[i];
    if (!slot) continue;
    const sOff = i * CANOPY_MIST_SLOT_F64_STRIDE;
    slotsF64[sOff] = slot.worldAbsS;
    slotsF64[sOff + 1] = slot.worldU;
    slotsF64[sOff + 2] = slot.baseAltM;
    slotsF64[sOff + 3] = slot.riseHeightM;
    slotsF64[sOff + 4] = slot.halfWidthM;
    slotsF64[sOff + 5] = slot.windDriftS;
    slotsF64[sOff + 6] = slot.windDriftU;
    slotsF64[sOff + 7] = slot.density;
    slotsF64[sOff + 8] = slot.phase01;
    slotsF64[sOff + 9] = slot.curlFreq;
  }
  const existing = cacheWasmRev.get(cache);
  const rev = existing !== undefined ? existing : ++nextWasmRev;
  if (existing === undefined) cacheWasmRev.set(cache, rev);
  loadedWasmRev = rev;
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
 * Returns `true` when `absSCoord` (including wisp half-width plus a `1.5%` angular safety margin)
 * overlaps a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`). Always `false` on open rings and Option A continuous cylinders.
 */
export function isCanopyMistInOneillWindow(
  ring: RingSpec,
  absSCoord: number,
  halfWidthM = 36,
): boolean {
  if (!isCappedCylinder(ring)) return false;
  const bands = ring.bands;
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const marginNorm = 0.015 + Math.max(0, halfWidthM * 1.4) / circM;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - marginNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm + marginNorm)) return true;
  return false;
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
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= CANOPY_MIST_MIN_DENSITY) return 'vacuum';
  if (Number.isFinite(camH) && camH > CANOPY_MIST_MAX_CAM_H_M) return 'high-altitude';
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
  camCellS = Number.NaN;
  camCellU = Number.NaN;
  spawnChance = -1;
  count = 0;
  readonly slots: CachedMistSlot[];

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
    this.camCellS = Number.NaN;
    this.camCellU = Number.NaN;
    this.spawnChance = -1;
    this.count = 0;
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
 * Pure TypeScript reference implementation of `packCanopyMistInto`.
 * Uses identical range reduction (`detFloorMod`/`detRem`) to guarantee 0-ULP `Uint32Array` parity
 * with `canopy-mist-kernel.wasm` in fallback environments.
 */
export function packCanopyMistIntoTs(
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

  const cellsAround = Math.max(12, roundPos(circM / CANOPY_MIST_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = CANOPY_MIST_CELL_M;

  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const spawnChance = clamp(
    opts.spawnChance ?? 0.36 + 0.18 * Math.min(airDensity, 1.4),
    0.05,
    0.98,
  );

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    cacheWasmRev.delete(cache);
    const seed = seedLow32(ring);
    const halfW = widthM * 0.5;
    const uLimit = isCappedCylinder(ring) ? halfW * 0.84 : halfW * 0.94;
    const ceilingM = computeCanopyCeilingM(ring);
    const bandPairs = windowBandPairCount(ring);
    const radiusCells = Math.min(CANOPY_MIST_GRID_RADIUS, Math.floor(cellsAround * 0.5));
    let count = 0;

    for (let ringIdx = 0; ringIdx <= radiusCells && count < maxOut; ringIdx++) {
      for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
        for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
          if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
            continue;
          }

          const cS = detFloorMod(camCellS + dsCell, cellsAround) | 0;
          const cU = (camCellU + duCell) | 0;
          const h0 = hashU32(seed ^ 0x1f83d9ab, cS, cU);
          if (hashUnit(h0) > spawnChance) continue;

          const h1 = hashU32(seed ^ 0x3c6ef372, cS * 19 + 3, cU * 37 + 9);
          const h2 = hashU32(seed ^ 0x510e527f, cS * 29 + 7, cU * 17 + 13);

          const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 101))) * cellS;
          const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 211))) * cellU;
          const worldAbsS = detFloorMod(cS * cellS + jitterS, circM);
          const worldU = (camCellU + duCell) * cellU + jitterU;

          if (Math.abs(worldU) > uLimit) continue;

          const halfWidthM = 18 + hashUnit(h1) * 26; // 18..44 m woodland vapor veil
          if (detIsCanopyMistInWindow(bandPairs, worldAbsS, circM, halfWidthM)) continue;

          const groundH = sampler(ring, worldAbsS, worldU);
          probes++;
          if (!Number.isFinite(groundH) || groundH < CANOPY_MIST_MIN_ELEV_M || groundH > ceilingM) {
            continue;
          }

          const hoverOffsetM = 6 + hashUnit(mixHashU32(h1, 307)) * 14; // starts 6..20 m above woodland floor
          const riseHeightM = 16 + hashUnit(mixHashU32(h1, 409)) * 22; // rises to 22..42 m above canopy
          const windDriftS = 10 + hashUnit(h2) * 18;
          const windDriftU = (hashUnit(mixHashU32(h2, 503)) - 0.5) * 16;

          // Also verify downwind tip stays outside Option B window strips.
          if (detIsCanopyMistInWindow(bandPairs, worldAbsS + windDriftS, circM, halfWidthM))
            continue;

          const slot = cache.slots[count];
          if (!slot) break;
          slot.worldAbsS = worldAbsS;
          slot.worldU = worldU;
          slot.baseAltM = groundH + hoverOffsetM;
          slot.riseHeightM = riseHeightM;
          slot.halfWidthM = halfWidthM;
          slot.windDriftS = windDriftS;
          slot.windDriftU = windDriftU;
          slot.density =
            (0.52 + 0.48 * hashUnit(mixHashU32(h2, 601))) * Math.min(1.15, 0.55 + airDensity * 0.5);
          slot.phase01 = hashUnit(mixHashU32(h0, 709));
          slot.curlFreq = 1.8 + hashUnit(mixHashU32(h1, 811)) * 2.2;
          count++;
        }
      }
    }

    cache.ring = ring;
    cache.sampler = sampler;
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

/**
 * Deterministically packs up to `CANOPY_MIST_MAX_WISPS` rising woodland transpiration vapor wisps
 * around `view` into `out` (zero per-frame heap allocations; exact `0` probes on warm cache hits).
 * Runs `canopy-mist-kernel.wasm` when available and falls back cleanly to `packCanopyMistIntoTs`.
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
  const rt = getCanopyMistWasmRuntime();
  if (rt === null || !cache || cache.slots.length < CANOPY_MIST_MAX_WISPS) {
    return packCanopyMistIntoTs(ring, view, sampler, cache, out, resultOut, opts);
  }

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

  const cellsAround = Math.max(12, roundPos(circM / CANOPY_MIST_CELL_M));
  const cellS = circM / cellsAround;
  const cellU = CANOPY_MIST_CELL_M;

  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const spawnChance = clamp(
    opts.spawnChance ?? 0.36 + 0.18 * Math.min(airDensity, 1.4),
    0.05,
    0.98,
  );

  const hit =
    cache.ring === ring &&
    cache.sampler === sampler &&
    cache.camCellS === camCellS &&
    cache.camCellU === camCellU &&
    cache.spawnChance === spawnChance;

  let probes = 0;
  if (!hit) {
    const seed = seedLow32(ring);
    const ceilingM = computeCanopyCeilingM(ring);
    const bandPairs = windowBandPairCount(ring);
    const isCyl = isCappedCylinder(ring) ? 1 : 0;

    const cellCount = rt.exports.collectCanopyCells(
      circM,
      widthM,
      camCellS,
      camCellU,
      seed,
      spawnChance,
      isCyl,
      airDensity,
      bandPairs,
    );

    const candF64 = rt.candF64;
    const heightsF64 = rt.heightsF64;
    let accepted = 0;
    let usedCells = cellCount;
    for (let i = 0; i < cellCount; i++) {
      const cOff = i * CANOPY_MIST_CAND_F64_STRIDE;
      const groundH = sampler(ring, candF64[cOff] ?? 0, candF64[cOff + 1] ?? 0);
      probes++;
      heightsF64[i] = groundH;
      if (
        Number.isFinite(groundH) &&
        groundH >= CANOPY_MIST_MIN_ELEV_M &&
        groundH <= ceilingM &&
        (candF64[cOff + 10] ?? 0) > 0.5
      ) {
        accepted++;
        if (accepted >= maxOut) {
          usedCells = i + 1;
          break;
        }
      }
    }

    const builtCount = rt.exports.buildCanopyCache(
      usedCells,
      CANOPY_MIST_MIN_ELEV_M,
      ceilingM,
      maxOut,
    );

    const slotsF64 = rt.slotsF64;
    for (let i = 0; i < builtCount; i++) {
      const sOff = i * CANOPY_MIST_SLOT_F64_STRIDE;
      const slot = cache.slots[i];
      if (!slot) continue;
      slot.worldAbsS = slotsF64[sOff] ?? 0;
      slot.worldU = slotsF64[sOff + 1] ?? 0;
      slot.baseAltM = slotsF64[sOff + 2] ?? 0;
      slot.riseHeightM = slotsF64[sOff + 3] ?? 0;
      slot.halfWidthM = slotsF64[sOff + 4] ?? 0;
      slot.windDriftS = slotsF64[sOff + 5] ?? 0;
      slot.windDriftU = slotsF64[sOff + 6] ?? 0;
      slot.density = slotsF64[sOff + 7] ?? 0;
      slot.phase01 = slotsF64[sOff + 8] ?? 0;
      slot.curlFreq = slotsF64[sOff + 9] ?? 0;
    }

    cache.ring = ring;
    cache.sampler = sampler;
    cache.camCellS = camCellS;
    cache.camCellU = camCellU;
    cache.spawnChance = spawnChance;
    cache.count = builtCount;

    const rev = ++nextWasmRev;
    cacheWasmRev.set(cache, rev);
    loadedWasmRev = rev;
  } else if (
    cache.count > 0 &&
    (loadedWasmRev === 0 || cacheWasmRev.get(cache) !== loadedWasmRev)
  ) {
    uploadCacheSlotsToWasm(rt, cache);
  }

  const count = rt.exports.packCanopyFrame(cache.count, circM, camAbsS, camU, maxOut);
  const srcInst = rt.instF32;
  const floatCount = count * CANOPY_MIST_INSTANCE_FLOATS;
  for (let i = 0; i < floatCount; i++) {
    out[i] = srcInst[i] ?? 0;
  }

  resultOut.count = count;
  resultOut.cacheHit = hit;
  resultOut.probes = probes;
  return count;
}
