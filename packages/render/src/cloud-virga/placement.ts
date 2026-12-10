// Deterministic distant rain-curtain virga & sunlit cloudburst squall shaft placement
// (`?flags=cloud-virga`, order 316 = PASS_ORDER.clouds + 6).
// Wrap-safe 2,560 m mesoscale cell grid (2–14 km horizon band, scaled neatly inside closed
// O'Neill cylinders with h <= 0.42 * R and strict Option B window-strip exclusion).
// Zero GPU API dependencies and zero per-frame heap allocations.
import {
  floorMod,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type ViewState,
} from '@arcward/core';
import { isCappedCylinder, windowBandPairCount } from '../sky/oneill.ts';
import { CLOUD_VIRGA_WASM_MAX_SHAFTS, getCloudVirgaWasmKernel } from './wasm/index.ts';

/** Feature flag gating distant rain-curtain virga & cloudburst shafts (`?flags=cloud-virga`). */
export const CLOUD_VIRGA_FLAG = 'cloud-virga';

/**
 * Pass order: right after `CloudsPass` (`310`) and strictly before `MicroLifePass` (`320`),
 * so translucent rain curtains composite cleanly beneath distant cloud decks.
 */
export const CLOUD_VIRGA_PASS_ORDER = PASS_ORDER.clouds + 6; // 316

/** Nominal mesoscale grid spacing (metres) around the ring circumference and cross-ring width. */
export const CLOUD_VIRGA_CELL_M = 2560;
/** Minimum horizontal distance from camera (metres) on open rings. */
export const CLOUD_VIRGA_MIN_DIST_M = 1800;
/** Maximum horizontal distance from camera (metres) on open rings. */
export const CLOUD_VIRGA_MAX_DIST_M = 14_000;
/** Maximum visible virga/squall curtains drawn in 1 single instanced draw call (`draw(6, visible)`). */
export const CLOUD_VIRGA_MAX_SHAFTS = 24;
/** 3 x vec4<f32> = 48 bytes per packed virga curtain instance. */
export const CLOUD_VIRGA_INSTANCE_FLOATS = 12;
export const CLOUD_VIRGA_INSTANCE_BYTES = CLOUD_VIRGA_INSTANCE_FLOATS * 4;
/** 4 x vec4<f32> = 64 bytes per uniform block. */
export const CLOUD_VIRGA_UNIFORM_FLOATS = 16;
export const CLOUD_VIRGA_UNIFORM_BYTES = CLOUD_VIRGA_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density below which no precipitation curtains can form. */
export const CLOUD_VIRGA_MIN_DENSITY = 0.02;
/** WCAG-calm translucent virga curtain alpha ceiling. */
export const CLOUD_VIRGA_MAX_ALPHA = 0.34;
/** Maximum cloud-deck top altitude fraction of cylinder radius `R` on closed O'Neill cylinders. */
export const CLOUD_VIRGA_ONEILL_MAX_ALT_FRAC = 0.42;
/** Hue-preserving finite HDR luminance ceiling matching `CV_HDR_CAP` in WGSL. */
export const CLOUD_VIRGA_HDR_CAP = 2.4;

export type CloudVirgaSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'no-virga'
  | 'zero-viewport';

export interface CloudVirgaPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: CloudVirgaSkipReason;
  usedF16: boolean;
  lastUploadedBytes: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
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

function hashUnit(h: number): number {
  return (h & 0x00ffffff) * (1 / 16_777_216);
}

function hashUnit16(h: number): number {
  return (h & 0xffff) * (1 / 65_536);
}

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x517cc1b7;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns the O'Neill Option B `(land + window)` band pair count for `ring` (`0` for open rings
 * and Option A continuous land). Matches `windowBandPairCount` for explicit even (`6` -> `3`) and
 * odd (`3` -> `3`) `bands >= 2` (capped `<= 12`), and normalizes omitted/non-finite `bands` on
 * capped trimmed lowercase `'oneill-banded-v1'` to `3` pairs (`3L+3W`).
 */
export function cloudVirgaOneillBandPairCount(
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

function isWindowStripPhase(sNorm: number, pairs: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  return floorMod(floorMod(sNorm, 1) * pairs, 1) >= 0.5;
}

/**
 * Overflow-safe modular circumferential coordinate for any `RingPos` (`ts0`, `s`) in `[0, circM)`,
 * remaining finite even at extreme `ts0 = 1e305`.
 */
export function wrapCloudVirgaAbsS(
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

/**
 * Returns `true` when `absSCoord` lies inside (or within a 1.5% angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * explicit `bands >= 2` or defaulted `oneill-banded-v1`). Always `false` on open rings and Option A.
 */
export function isVirgaInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  const pairs = cloudVirgaOneillBandPairCount(ring);
  if (pairs <= 0 || !Number.isFinite(absSCoord)) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015;
  if (isWindowStripPhase(sNorm, pairs)) return true;
  if (isWindowStripPhase(sNorm - margin, pairs)) return true;
  if (isWindowStripPhase(sNorm + margin, pairs)) return true;
  return false;
}

/** Multi-tile overflow-safe O'Neill Option B glass-bay exclusion helper for any `RingPos`. */
export function isVirgaPosInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const absSM = wrapCloudVirgaAbsS(pos, ring.circumferenceM);
  if (!Number.isFinite(absSM)) return false;
  return isVirgaInOneillWindow(ring, absSM);
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless worlds (`density <= 0.02`),
 * wrecked habitats, or inactive pass state.
 */
export function cloudVirgaSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
): CloudVirgaSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= CLOUD_VIRGA_MIN_DENSITY) return 'vacuum';
  return 'ok';
}

export interface PackCloudVirgaOptions {
  /** Override minimum distance (m) for focused tests; defaults to scale-aware horizon band. */
  readonly minDistM?: number;
  /** Override maximum distance (m) for focused tests; defaults to scale-aware horizon band. */
  readonly maxDistM?: number;
  /** Override density threshold probability (0..1); lower spawns more curtains in tests. */
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `CLOUD_VIRGA_MAX_SHAFTS` distant rain-curtain virga & sunlit
 * cloudburst squall shafts around `view` into `out` (zero heap allocations).
 *
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Strictly excludes O'Neill Option B window strips (checked at both top anchor & downwind tail).
 * - Scales cloud-deck top altitude strictly below `0.42 * R` inside closed O'Neill cylinders.
 */
export function packCloudVirgaInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  out: Float32Array,
  opts: PackCloudVirgaOptions = {},
): number {
  return packCloudVirgaImpl(ring, view, out, opts, true);
}

/**
 * Pure TypeScript reference implementation of `packCloudVirgaInto` for parity tests
 * and automatic runtime fallback when WebAssembly is unavailable.
 */
export function packCloudVirgaIntoTs(
  ring: RingSpec,
  view: Readonly<ViewState>,
  out: Float32Array,
  opts: PackCloudVirgaOptions = {},
): number {
  return packCloudVirgaImpl(ring, view, out, opts, false);
}

function packCloudVirgaImpl(
  ring: RingSpec,
  view: Readonly<ViewState>,
  out: Float32Array,
  opts: PackCloudVirgaOptions,
  allowWasm: boolean,
): number {
  const maxOut = Math.min(
    CLOUD_VIRGA_MAX_SHAFTS,
    Math.floor(out.length / CLOUD_VIRGA_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (cloudVirgaSkipReason(ring, true) !== 'ok') return 0;

  const circM = ring.circumferenceM;
  const widthM = ring.widthM;
  const radiusM = ring.radiusM;
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(widthM) ||
    widthM <= 0 ||
    !Number.isFinite(radiusM) ||
    radiusM <= 0
  ) {
    return 0;
  }

  const capped = isCappedCylinder(ring);
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.84 : halfW * 0.94;
  const camAbsS = wrapCloudVirgaAbsS(view, circM);
  if (!Number.isFinite(camAbsS)) return 0;
  const camU = Number.isFinite(view.u) ? view.u : 0;

  // Scale mesoscale cell spacing & horizon range cleanly for closed O'Neill cylinders vs open rings.
  const nominalCell = capped
    ? Math.min(CLOUD_VIRGA_CELL_M, Math.max(960, radiusM * 0.42))
    : CLOUD_VIRGA_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped
    ? Math.min(CLOUD_VIRGA_MIN_DIST_M, radiusM * 0.28)
    : CLOUD_VIRGA_MIN_DIST_M;
  const defaultMaxDist = capped
    ? Math.min(CLOUD_VIRGA_MAX_DIST_M, radiusM * 2.2)
    : CLOUD_VIRGA_MAX_DIST_M;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 120, 40_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 200, 50_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const baseSpawnChance = clamp(
    opts.spawnChance ?? 0.24 + 0.14 * Math.min(airDensity, 1.4),
    0.05,
    0.95,
  );

  const seed = seedLow32(ring);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;

  const k = allowWasm && maxOut <= CLOUD_VIRGA_WASM_MAX_SHAFTS ? getCloudVirgaWasmKernel() : null;
  if (k) {
    const pf64 = k.paramsF64;
    const pi32 = k.paramsI32;
    pf64[0] = camAbsS;
    pf64[1] = camU;
    pf64[2] = circM;
    pf64[3] = radiusM;
    pf64[4] = uLimit;
    pf64[5] = cellS;
    pf64[6] = cellU;
    pf64[7] = minDistSq;
    pf64[8] = maxDistSq;
    pf64[9] = baseSpawnChance;
    pf64[10] = airDensity;

    pi32[0] = seed | 0;
    pi32[1] = cellsAround;
    pi32[2] = camCellS;
    pi32[3] = camCellU;
    pi32[4] = radiusCellsS;
    pi32[5] = radiusCellsU;
    pi32[6] = cloudVirgaOneillBandPairCount(ring);
    pi32[7] = capped ? 1 : 0;

    const count = k.exports.packCloudVirga(maxOut);
    if (count > 0) {
      const slice = k.outSlices[count];
      if (slice) out.set(slice, 0);
    }
    return count;
  }

  return packCloudVirgaPreparedTs(
    ring,
    camAbsS,
    camU,
    circM,
    radiusM,
    uLimit,
    cellS,
    cellU,
    cellsAround,
    minDistSq,
    maxDistSq,
    airDensity,
    baseSpawnChance,
    seed,
    camCellS,
    camCellU,
    radiusCellsS,
    radiusCellsU,
    capped,
    maxOut,
    out,
  );
}

function packCloudVirgaPreparedTs(
  ring: RingSpec,
  camAbsS: number,
  camU: number,
  circM: number,
  radiusM: number,
  uLimit: number,
  cellS: number,
  cellU: number,
  cellsAround: number,
  minDistSq: number,
  maxDistSq: number,
  airDensity: number,
  baseSpawnChance: number,
  seed: number,
  camCellS: number,
  camCellU: number,
  radiusCellsS: number,
  radiusCellsU: number,
  capped: boolean,
  maxOut: number,
  out: Float32Array,
): number {
  const maxRing = Math.max(radiusCellsS, radiusCellsU);
  let count = 0;

  for (let ringIdx = 0; ringIdx <= maxRing && count < maxOut; ringIdx++) {
    for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
      if (Math.abs(dsCell) > radiusCellsS) continue;
      for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
        if (Math.abs(duCell) > radiusCellsU) continue;
        // Process perimeter of square ring `ringIdx` only so every cell is visited exactly once.
        if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
          continue;
        }

        const cS = floorMod(camCellS + dsCell, cellsAround);
        const cU = camCellU + duCell;
        const h0 = hashU32(seed ^ 0x2c1b3c6d, cS, cU);
        if (hashUnit(h0) > baseSpawnChance) continue;

        const h1 = hashU32(seed ^ 0x6f4a8e91, cS * 17 + 3, cU * 31 + 7);
        const h2 = hashU32(seed ^ 0x9b71c2f5, cS * 29 + 11, cU * 13 + 19);
        const h3 = hashU32(seed ^ 0x3a6e5b1d, cS * 37 + 13, cU * 41 + 23);
        const h4 = hashU32(seed ^ 0x51a7c3d9, cS * 43 + 5, cU * 53 + 29);

        const jitterS = (0.15 + 0.7 * hashUnit16(h1)) * cellS;
        const jitterU = (0.15 + 0.7 * hashUnit16(h1 >>> 16)) * cellU;
        const worldAbsS = floorMod(cS * cellS + jitterS, circM);
        const worldU = cU * cellU + jitterU;

        if (Math.abs(worldU) > uLimit) continue;

        const ds = wrapDeltaS(worldAbsS, camAbsS, circM);
        const du = worldU - camU;
        const distSq = ds * ds + du * du;
        if (distSq < minDistSq || distSq > maxDistSq) continue;

        // Coriolis wind-sheared rain curtain slant (spinward + subtle cross-ring drift).
        const slantS = (capped ? 140 : 420) * (0.55 + 0.9 * hashUnit16(h2));
        const slantU = (capped ? 60 : 180) * (hashUnit16(h2 >>> 16) - 0.5) * 2;

        // Strictly exclude O'Neill Option B glass window strips at BOTH cloud-base anchor and slanted tail.
        if (
          isVirgaInOneillWindow(ring, worldAbsS) ||
          isVirgaInOneillWindow(ring, worldAbsS + slantS)
        ) {
          continue;
        }

        const topAltM = capped
          ? radiusM * (0.24 + 0.16 * hashUnit16(h3)) // strictly <= 0.40 * R (< 0.42 * R)
          : 1950 + hashUnit16(h3) * 1200; // 1.95..3.15 km open-ring cloud base
        const dropHeightM = capped
          ? radiusM * (0.14 + 0.12 * hashUnit16(h3 >>> 16)) // hangs down gracefully inside cavity
          : 1250 + hashUnit16(h3 >>> 16) * 1000; // 1.25..2.25 km virga descent curtain
        const halfWidthM = capped ? 200 + hashUnit16(h4) * 260 : 380 + hashUnit16(h4) * 520;
        const density =
          (0.48 + 0.52 * hashUnit16(h4 >>> 16)) * Math.min(1.15, 0.55 + airDensity * 0.5);
        const phase01 = hashUnit(h1 ^ h4);
        const streakFreq = 10.0 + hashUnit(h2 ^ h3) * 12.0;
        // Heavier squall cores reach further downward before evaporating.
        const rainIntensity = 0.35 + 0.65 * hashUnit(h3 ^ h4);

        const o = count * CLOUD_VIRGA_INSTANCE_FLOATS;
        // anchorAndTop: (ds, du, topAltM, dropHeightM)
        out[o] = ds;
        out[o + 1] = du;
        out[o + 2] = topAltM;
        out[o + 3] = dropHeightM;
        // widthAndSlant: (halfWidthM, slantS, slantU, density)
        out[o + 4] = halfWidthM;
        out[o + 5] = slantS;
        out[o + 6] = slantU;
        out[o + 7] = density;
        // phaseAndSeed: (phase01, streakFreq, rainIntensity, 0)
        out[o + 8] = phase01;
        out[o + 9] = streakFreq;
        out[o + 10] = rainIntensity;
        out[o + 11] = 0;
        count++;
      }
    }
  }

  return count;
}
