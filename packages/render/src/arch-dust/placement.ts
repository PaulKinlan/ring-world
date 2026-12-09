// Deterministic wrap-safe placement for Niven Ringworld High-Altitude Lit Arch Dust-Lane
// Scatter Veils (`?flags=arch-dust`, order 392 = PASS_ORDER.clouds + 82).
// Bounded O(1) arc-cell + local-horizon placement scaling seamlessly from 3.2 km O'Neill
// cylinders (`0.18-0.46 * R`) to 1 AU Niven Ringworlds (`900-9,500 m` stratospheric bands),
// strict Option B glass window exclusion via `windowBandPairCount`, full 32-bit salted PRNG
// (`mixHashU32`), and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating sunlit high-altitude arch dust-lane scatter veils (`?flags=arch-dust`). */
export const ARCH_DUST_FLAG = 'arch-dust';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 82 = 392` (disjoint from `380..391`
 * and strictly before `PASS_ORDER.resolve` 800).
 */
export const ARCH_DUST_PASS_ORDER = PASS_ORDER.clouds + 82; // 392

/** Angular arc cells partitioning the ring circumference (`2.5 deg` per cell). */
export const ARCH_DUST_ARC_CELLS = 144;
/** Maximum visible stratospheric scatter veil filaments drawn in 1 single instanced draw call. */
export const ARCH_DUST_MAX_COUNT = 26;
/** Longitudinal ring-curved ribbon segments per filament (`14 x 6 = 84` verts/instance). */
export const ARCH_DUST_SEGMENTS = 14;
export const ARCH_DUST_VERTS_PER_INSTANCE = ARCH_DUST_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const ARCH_DUST_INSTANCE_FLOATS = 16;
export const ARCH_DUST_INSTANCE_BYTES = ARCH_DUST_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const ARCH_DUST_UNIFORM_FLOATS = 20;
export const ARCH_DUST_UNIFORM_BYTES = ARCH_DUST_UNIFORM_FLOATS * 4;
/** Minimum relative atmospheric density required to suspend high-altitude dust aerosols. */
export const ARCH_DUST_MIN_DENSITY = 0.02;
/** Calm WCAG-safe peak premultiplied alpha cap to keep horizon scatter translucent and serene. */
export const ARCH_DUST_MAX_ALPHA = 0.28;
/** Stratospheric dust-lane altitude bounds on open rings (metres). */
export const ARCH_DUST_OPEN_MIN_ALT_M = 900;
export const ARCH_DUST_OPEN_MAX_ALT_M = 9500;
/** O'Neill cylinder upper-air dust strata (fraction of R). */
export const ARCH_DUST_ONEILL_MIN_ALT_FRAC = 0.18;
export const ARCH_DUST_ONEILL_MAX_ALT_FRAC = 0.46;
/** Deep underground floor threshold where high-altitude atmospheric scatter skips cleanly. */
export const ARCH_DUST_UNDERGROUND_H_M = -12;

/**
 * Symmetric O(1) arc-cell offsets relative to the camera's cell (`2.5 deg` steps).
 * Covers nearby high-altitude sunlit belts (`±1 .. ±6` cells = `2.5..15 deg` elevation curve)
 * plus sweeping mid/upper Ringworld arch lanes (`±8 .. ±34` cells).
 */
const ARCH_DUST_ARC_OFFSETS: readonly number[] = [
  1, -1, 2, -2, 3, -3, 4, -4, 5, -5, 6, -6, 8, -8, 10, -10, 13, -13, 17, -17, 22, -22, 28, -28, 34,
  -34,
];

export type ArchDustSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'no-veils'
  | 'zero-viewport';

export interface ArchDustPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: ArchDustSkipReason;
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

function mixHashU32(h: number, salt: number): number {
  let x = (h ^ Math.imul(salt | 0, 0x9e3779b1)) >>> 0;
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846ca68b) >>> 0;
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
  return 0x3b719e45;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` falls inside (or within a `1.5%` angular safety margin of)
 * a transparent glass window strip on an Option B banded O'Neill cylinder (`windowBandPairCount >= 1`).
 */
export function isArchDustInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  if (!isCappedCylinder(ring)) return false;
  if (windowBandPairCount(ring) < 1) return false;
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
 * Fast-skip gate guaranteeing `0` GPU work on inactive, vacuum (`density <= 0.02`),
 * wrecked, or deeply underground frames (`h < -12 m`).
 */
export function archDustSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
): ArchDustSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= ARCH_DUST_MIN_DENSITY) return 'vacuum';
  const camH = view?.h;
  if (typeof camH === 'number' && Number.isFinite(camH) && camH < ARCH_DUST_UNDERGROUND_H_M) {
    return 'underground';
  }
  return 'ok';
}

export interface PackArchDustOptions {
  /** Override filament spawn probability (`0..1`). */
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `ARCH_DUST_MAX_COUNT` high-altitude sunlit arch dust-lane
 * scatter veil filaments around `view` into `out` (zero heap allocations).
 *
 * - Bounded `O(1)` arc scan supporting any radius (`3.2 km` O'Neill up to `1 AU` Ringworld).
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Strictly excludes Option B O'Neill glass window strips across filament span.
 * - Preserves `f32` precision at high session timestamps via `floorMod(timeS, 4096)`.
 */
export function packArchDustInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackArchDustOptions = {},
): number {
  const maxOut = Math.min(ARCH_DUST_MAX_COUNT, Math.floor(out.length / ARCH_DUST_INSTANCE_FLOATS));
  if (maxOut <= 0) return 0;
  if (archDustSkipReason(ring, view, true) !== 'ok') return 0;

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
  const bandedOneill = capped && windowBandPairCount(ring) >= 1;
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.78 : halfW * 0.9;
  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const safeTime = Number.isFinite(animTimeS) ? floorMod(animTimeS, 4096) : 0;

  const cellS = circM / ARCH_DUST_ARC_CELLS;
  const camCell = Math.floor(camAbsS / cellS);
  const seedLo = seedLow32(ring);

  const hazeBoost = clamp(ring.atmosphere?.haze ?? 0.3, 0, 1);
  const defaultSpawn = clamp(0.64 + 0.28 * hazeBoost, 0.55, 0.92);
  const spawnChance = clamp(opts.spawnChance ?? defaultSpawn, 0, 1);

  const minAltM = capped ? radiusM * ARCH_DUST_ONEILL_MIN_ALT_FRAC : ARCH_DUST_OPEN_MIN_ALT_M;
  const maxAltM = capped ? radiusM * ARCH_DUST_ONEILL_MAX_ALT_FRAC : ARCH_DUST_OPEN_MAX_ALT_M;

  let count = 0;

  for (let i = 0; i < ARCH_DUST_ARC_OFFSETS.length && count < maxOut; i++) {
    const kOffset = ARCH_DUST_ARC_OFFSETS[i] ?? 0;
    const cellIdx = floorMod(camCell + kOffset, ARCH_DUST_ARC_CELLS);

    for (let lane = -1; lane <= 1 && count < maxOut; lane++) {
      // Sparse high-arc scatter lanes to preserve calm clear sky openness.
      if (Math.abs(kOffset) > 10 && lane !== 0 && ((cellIdx + lane) & 1) !== 0) {
        continue;
      }

      const h0 = hashU32(cellIdx, lane + 5, seedLo);
      if (hashUnit(h0) > spawnChance) continue;

      const h1 = mixHashU32(h0, 1);
      const h2 = mixHashU32(h0, 2);
      const h3 = mixHashU32(h0, 3);
      const h4 = mixHashU32(h0, 4);
      const h5 = mixHashU32(h0, 5);
      const h6 = mixHashU32(h0, 6);
      const h7 = mixHashU32(h0, 7);
      const h8 = mixHashU32(h0, 8);
      const h9 = mixHashU32(h0, 9);
      const h10 = mixHashU32(h0, 10);

      const jitterS = (hashUnit(h1) - 0.5) * 0.55;
      const centerAbsS = floorMod((cellIdx + 0.5 + jitterS) * cellS, circM);

      const laneBaseU =
        lane === 0
          ? (hashUnit(h2) - 0.5) * uLimit * 0.52
          : lane * uLimit * (0.48 + 0.4 * hashUnit(h2));
      const centerU = clamp(laneBaseU, -uLimit, uLimit);

      const ds = wrapDeltaS(centerAbsS, camAbsS, circM);
      const theta = Math.abs(ds) / radiusM;
      if (theta < 0.025) continue;

      const du = centerU - camU;
      const chordSq = 2 * radiusM * radiusM * Math.max(0, 1 - Math.cos(theta));
      const arcDistM = Math.sqrt(chordSq + du * du);

      const veilLenM = clamp(
        cellS * (0.45 + 0.4 * hashUnit(h3)),
        Math.max(220, radiusM * 0.018),
        cellS * 0.9,
      );
      const dirSignS = ds >= 0 ? 1 : -1;
      const yawShear = (hashUnit(h4) - 0.5) * 0.42;
      const dirS = dirSignS * Math.cos(yawShear);
      const dirU = Math.sin(yawShear);

      if (bandedOneill) {
        const halfLen = veilLenM * 0.5;
        const startAbsS = floorMod(centerAbsS - dirS * halfLen, circM);
        const endAbsS = floorMod(centerAbsS + dirS * halfLen, circM);
        if (
          isArchDustInOneillWindow(ring, centerAbsS) ||
          isArchDustInOneillWindow(ring, startAbsS) ||
          isArchDustInOneillWindow(ring, endAbsS)
        ) {
          continue;
        }
      }

      const halfWidthM = clamp(
        arcDistM * (0.018 + 0.02 * hashUnit(h5)),
        capped ? 24 : 380,
        Math.min(uLimit * 0.36, 22_000),
      );
      const altM = minAltM + (maxAltM - minAltM) * hashUnit(h6);
      const phase01 = hashUnit(h7);
      const wispFreq = 1.4 + 1.8 * hashUnit(h8);
      const dustWarmth = clamp(0.3 + 0.7 * hashUnit(h9), 0.2, 1);
      const density =
        clamp(0.42 + 0.58 * hashUnit(h10), 0.35, 1) *
        (0.75 + 0.25 * Math.sin(clamp(theta, 0.04, 2.2)));

      // Slow high-stratospheric wind advection modulo wrap for razor-sharp continuity.
      const slowDriftS = Math.sin(safeTime * 0.03 + phase01 * Math.PI * 2) * (cellS * 0.045);

      const base = count * ARCH_DUST_INSTANCE_FLOATS;
      // centerAndLen: x = centerDs, y = centerDu, z = altM, w = veilLenM
      out[base] = ds + slowDriftS;
      out[base + 1] = du;
      out[base + 2] = altM;
      out[base + 3] = veilLenM;
      // dirAndWidth: x = dirS, y = dirU, z = halfWidthM, w = thetaRad
      out[base + 4] = dirS;
      out[base + 5] = dirU;
      out[base + 6] = halfWidthM;
      out[base + 7] = theta;
      // veilParams: x = phase01, y = wispFreq, z = dustWarmth, w = density
      out[base + 8] = phase01;
      out[base + 9] = wispFreq;
      out[base + 10] = dustWarmth;
      out[base + 11] = density;
      // extra: x = arcDistM, y = yawShear, z = lane, w = 0
      out[base + 12] = arcDistM;
      out[base + 13] = yawShear;
      out[base + 14] = lane;
      out[base + 15] = 0;

      count++;
    }
  }

  return count;
}
