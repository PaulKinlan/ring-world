// Deterministic distant rain-curtain virga & sunlit cloudburst squall shaft placement
// (`?flags=cloud-virga`, order 316 = PASS_ORDER.clouds + 6).
// Wrap-safe 2,560 m mesoscale cell grid (2–14 km horizon band, scaled neatly inside closed
// O'Neill cylinders with h <= 0.42 * R and strict Option B window-strip exclusion).
// Zero GPU API dependencies and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { getCloudVirgaWasmKernel } from './wasm/index.ts';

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

function seedLow32(ring: RingSpec): number {
  const s = ring.seed;
  if (typeof s === 'bigint') return Number(s & 0xffffffffn) >>> 0;
  if (typeof s === 'number' && Number.isFinite(s)) return Math.trunc(s) >>> 0;
  return 0x517cc1b7;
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

function detIsOneillWindowStrip(pairs: number, sNorm: number): boolean {
  if (pairs <= 0 || !Number.isFinite(sNorm)) return false;
  const f = detFloorMod(sNorm, 1);
  const p = detFloorMod(f * pairs, 1);
  return p >= 0.5;
}

function detIsVirgaInWindow(pairs: number, circM: number, absSCoord: number): boolean {
  if (pairs <= 0) return false;
  const sNorm = detFloorMod(absSCoord, circM) / circM;
  const margin = 0.015;
  if (detIsOneillWindowStrip(pairs, sNorm)) return true;
  if (detIsOneillWindowStrip(pairs, sNorm - margin)) return true;
  return detIsOneillWindowStrip(pairs, sNorm + margin);
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = detFloorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` lies inside (or within a 1.5% angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`ends === 'caps'`,
 * `bands >= 2`). Always `false` on open rings and Option A continuous cylinders.
 */
export function isVirgaInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  if (!isCappedCylinder(ring)) return false;
  const bands = ring.bands;
  if (typeof bands !== 'number' || !Number.isFinite(bands) || bands < 2) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015;
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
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

function packCloudVirgaImpl(
  ring: RingSpec,
  view: Readonly<ViewState>,
  out: Float32Array,
  opts: PackCloudVirgaOptions,
  useWasm: boolean,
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
  const camAbsS = detFloorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;

  const defaultMinDist = capped
    ? Math.min(CLOUD_VIRGA_MIN_DIST_M, radiusM * 0.28)
    : CLOUD_VIRGA_MIN_DIST_M;
  const defaultMaxDist = capped
    ? Math.min(CLOUD_VIRGA_MAX_DIST_M, radiusM * 2.2)
    : CLOUD_VIRGA_MAX_DIST_M;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 120, 40_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 200, 50_000);

  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const baseSpawnChance = clamp(
    opts.spawnChance ?? 0.24 + 0.14 * Math.min(airDensity, 1.4),
    0.05,
    0.95,
  );
  const seed = seedLow32(ring);
  const bandPairs = windowBandPairCount(ring);

  const kernel = useWasm ? getCloudVirgaWasmKernel() : null;
  if (kernel) {
    const count = kernel.packCloudVirga(
      circM,
      widthM,
      radiusM,
      camAbsS,
      camU,
      minDistM,
      maxDistM,
      baseSpawnChance,
      airDensity,
      seed,
      capped ? 1 : 0,
      bandPairs,
      maxOut,
    );
    const { outF32 } = kernel;
    const nFloats = count * CLOUD_VIRGA_INSTANCE_FLOATS;
    for (let i = 0; i < nFloats; i++) {
      out[i] = outF32[i] ?? 0;
    }
    return count;
  }

  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.84 : halfW * 0.94;

  // Scale mesoscale cell spacing & horizon range cleanly for closed O'Neill cylinders vs open rings.
  const nominalCell = capped
    ? Math.min(CLOUD_VIRGA_CELL_M, Math.max(960, radiusM * 0.42))
    : CLOUD_VIRGA_CELL_M;
  const cellsAround = Math.max(4, roundPos(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;
  const densScale = Math.min(1.15, 0.55 + airDensity * 0.5);

  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;

  // Keep a fixed small sorted selection (closest/strongest shafts within maxOut) with zero allocations:
  // we iterate outward in concentric square rings so nearby horizon shafts fill `out` deterministically.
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

        const cS = detFloorMod(camCellS + dsCell, cellsAround);
        const cU = camCellU + duCell;
        const h0 = hashU32(seed ^ 0x2c1b3c6d, cS, cU);
        if (hashUnit(h0) > baseSpawnChance) continue;

        const h1 = hashU32(seed ^ 0x6f4a8e91, cS * 17 + 3, cU * 31 + 7);
        const h2 = hashU32(seed ^ 0x9b71c2f5, cS * 29 + 11, cU * 13 + 19);

        const jitterS = (0.15 + 0.7 * hashUnit(h0 >>> 8)) * cellS;
        const jitterU = (0.15 + 0.7 * hashUnit(h0 >>> 16)) * cellU;
        const worldAbsS = detFloorMod(cS * cellS + jitterS, circM);
        const worldU = cU * cellU + jitterU;

        if (Math.abs(worldU) > uLimit) continue;

        const ds = wrapDeltaS(worldAbsS, camAbsS, circM);
        const du = worldU - camU;
        const distSq = ds * ds + du * du;
        if (distSq < minDistSq || distSq > maxDistSq) continue;

        // Coriolis wind-sheared rain curtain slant (spinward + subtle cross-ring drift).
        const slantS = (capped ? 140 : 420) * (0.55 + 0.9 * hashUnit(h1));
        const slantU = (capped ? 60 : 180) * (hashUnit(h1 >>> 8) - 0.5) * 2;

        // Strictly exclude O'Neill Option B glass window strips at BOTH cloud-base anchor and slanted tail.
        if (
          detIsVirgaInWindow(bandPairs, circM, worldAbsS) ||
          detIsVirgaInWindow(bandPairs, circM, worldAbsS + slantS)
        ) {
          continue;
        }

        const topAltM = capped
          ? radiusM * (0.24 + 0.16 * hashUnit(h1 >>> 16)) // strictly <= 0.40 * R (< 0.42 * R)
          : 1950 + hashUnit(h1 >>> 16) * 1200; // 1.95..3.15 km open-ring cloud base
        const dropHeightM = capped
          ? radiusM * (0.14 + 0.12 * hashUnit(h2)) // hangs down gracefully inside cavity
          : 1250 + hashUnit(h2) * 1000; // 1.25..2.25 km virga descent curtain
        const halfWidthM = capped ? 200 + hashUnit(h2 >>> 8) * 260 : 380 + hashUnit(h2 >>> 8) * 520;
        const density = (0.48 + 0.52 * hashUnit(h2 >>> 16)) * densScale;
        const phase01 = hashUnit(h0 >>> 4);
        const streakFreq = 10.0 + hashUnit(h1 >>> 4) * 12.0;
        // Heavier squall cores reach further downward before evaporating.
        const rainIntensity = 0.35 + 0.65 * hashUnit(h2 >>> 4);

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

/**
 * Pure TypeScript reference and fallback implementation of `packCloudVirgaInto` used when
 * WebAssembly is unavailable and for direct 0-ULP parity testing against the WAT kernel.
 */
export function packCloudVirgaIntoTs(
  ring: RingSpec,
  view: Readonly<ViewState>,
  out: Float32Array,
  opts: PackCloudVirgaOptions = {},
): number {
  return packCloudVirgaImpl(ring, view, out, opts, false);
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
