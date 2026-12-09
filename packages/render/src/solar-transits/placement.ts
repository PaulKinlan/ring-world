// Deterministic Ringworld overhead arch specular glints & distant rim-sea sun-bridge placement
// (`?flags=solar-transits`, order 373 = PASS_ORDER.clouds + 63).
// Wrap-safe arc-cell anchoring across arbitrary ring radii (3 km capped O'Neill cylinders up to
// 1 AU Niven Ringworlds) with Option B glass window-strip exclusion (`windowBandPairCount`),
// zero GPU API dependencies, and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating Ringworld overhead arch specular glints & rim-sea sun-bridges. */
export const SOLAR_TRANSITS_FLAG = 'solar-transits';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 63 = 373` (disjoint from active cloud-band peers
 * 365..370 and strictly before `PASS_ORDER.resolve` 800).
 */
export const SOLAR_TRANSITS_PASS_ORDER = PASS_ORDER.clouds + 63; // 373

/** Number of angular arc cells partitioning the ring circumference (`2.5 deg` per cell). */
export const SOLAR_TRANSITS_ARC_CELLS = 144;
/** Maximum visible overhead arch glint / rim-sea sun-bridge instances per frame. */
export const SOLAR_TRANSITS_MAX_GLINTS = 28;
/** Curved longitudinal ribbon segments per glint (`12 segments x 6 verts = 72 verts/instance`). */
export const SOLAR_TRANSITS_SEGMENTS = 12;
export const SOLAR_TRANSITS_VERTS_PER_INSTANCE = SOLAR_TRANSITS_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const SOLAR_TRANSITS_INSTANCE_FLOATS = 16;
export const SOLAR_TRANSITS_INSTANCE_BYTES = SOLAR_TRANSITS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes per uniform block. */
export const SOLAR_TRANSITS_UNIFORM_FLOATS = 20;
export const SOLAR_TRANSITS_UNIFORM_BYTES = SOLAR_TRANSITS_UNIFORM_FLOATS * 4;
/** Subtle WCAG-calm peak premultiplied alpha cap to avoid horizon washout. */
export const SOLAR_TRANSITS_MAX_ALPHA = 0.34;
/** Altitude offset above nominal `h = 0` ring arch floor (metres) to sit cleanly ahead of sky/sea surface. */
export const SOLAR_TRANSITS_MIN_ALT_M = 18;
export const SOLAR_TRANSITS_MAX_ALT_M = 56;
/** Underground threshold below which overhead arch reflections skip cleanly with 0 draw calls. */
export const SOLAR_TRANSITS_UNDERGROUND_H_M = -12;

/**
 * Deterministic symmetric arc-cell offsets relative to the camera's cell (`2.5 deg` steps).
 * Covers lower horizon rising curve (`±5 deg .. ±20 deg`), mid arch (`±25 deg .. ±55 deg`),
 * and high overhead transit crown (`±65 deg .. ±105 deg`) in bounded `O(1)` time for any radius.
 */
const ARCH_ARC_OFFSETS: readonly number[] = [
  2, -2, 3, -3, 4, -4, 5, -5, 7, -7, 9, -9, 12, -12, 16, -16, 21, -21, 27, -27, 34, -34, 42, -42,
];

export type SolarTransitsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'wrecked'
  | 'underground'
  | 'no-glints'
  | 'zero-viewport';

export interface SolarTransitsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: SolarTransitsSkipReason;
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
  return 0x51a7c93d;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` lies inside (or within a `1.5%` angular safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`windowBandPairCount >= 1`).
 */
export function isGlintInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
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
 * Fast-skip gate guaranteeing `0` GPU work when inactive, wrecked, or deeply underground (`h < -12 m`).
 */
export function solarTransitsSkipReason(
  ring: RingSpec | null | undefined,
  view: Readonly<ViewState> | null | undefined,
  active = true,
): SolarTransitsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const camH = view?.h;
  if (typeof camH === 'number' && Number.isFinite(camH) && camH < SOLAR_TRANSITS_UNDERGROUND_H_M) {
    return 'underground';
  }
  return 'ok';
}

export interface PackSolarTransitsOptions {
  /** Override spawn probability (`0..1`) for deterministic unit/GPU testing. */
  readonly spawnChance?: number;
  /** Override minimum normalized angular offset factor (`0..1`). */
  readonly minArcFrac?: number;
}

/**
 * Deterministically packs up to `SOLAR_TRANSITS_MAX_GLINTS` curving overhead arch specular
 * glints and distant rim-sea sun-bridge ribbons around `view` into `out` (zero heap allocs).
 *
 * - Seamless wrap across `s = 0 / circumferenceM`.
 * - Bounded `O(1)` arc-cell evaluation independent of ring radius (`3 km` to `1 AU`).
 * - Strictly excludes Option B O'Neill glass window strips at entry, midpoint, and exit.
 * - Preserves `f32` precision at large times via wrapped phase offset.
 */
export function packSolarTransitsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  animTimeS: number,
  out: Float32Array,
  opts: PackSolarTransitsOptions = {},
): number {
  const maxOut = Math.min(
    SOLAR_TRANSITS_MAX_GLINTS,
    Math.floor(out.length / SOLAR_TRANSITS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0) return 0;
  if (solarTransitsSkipReason(ring, view, true) !== 'ok') return 0;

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

  const cellS = circM / SOLAR_TRANSITS_ARC_CELLS;
  const camCell = Math.floor(camAbsS / cellS);
  const seedLo = seedLow32(ring);

  const oceanFrac = clamp(ring.oceanFraction ?? 0.35, 0, 1);
  const defaultSpawn = clamp(0.62 + 0.32 * oceanFrac, 0.5, 0.94);
  const spawnChance = clamp(opts.spawnChance ?? defaultSpawn, 0, 1);
  const minArcFrac = clamp(opts.minArcFrac ?? 0, 0, 1);
  const minCellIdxOffset = minArcFrac * 44;

  // On closed O'Neill cylinders, keep glints close to cylinder terrain altitude;
  // on open rings, let sun-bridges float delicately ahead of far ocean/rim floors.
  const minAltM = capped ? 6 : SOLAR_TRANSITS_MIN_ALT_M;
  const maxAltM = capped ? 18 : SOLAR_TRANSITS_MAX_ALT_M;

  let count = 0;

  for (let i = 0; i < ARCH_ARC_OFFSETS.length && count < maxOut; i++) {
    const kOffset = ARCH_ARC_OFFSETS[i] ?? 0;
    if (Math.abs(kOffset) < minCellIdxOffset) continue;

    const rawCell = camCell + kOffset;
    const cellIdx = floorMod(rawCell, SOLAR_TRANSITS_ARC_CELLS);

    for (let lane = -1; lane <= 1 && count < maxOut; lane++) {
      // Lower horizon rim-sea corridors keep all 3 lanes (left rim sea, center basin, right rim sea);
      // high overhead arch slots spawn center + alternating rim edge to stay airy and calm.
      if (Math.abs(kOffset) > 12 && lane !== 0 && ((cellIdx + lane) & 1) !== 0) {
        continue;
      }

      const h0 = hashU32(cellIdx, lane + 3, seedLo);
      if (hashUnit(h0) > spawnChance) continue;

      const h1 = mixHashU32(h0, 1);
      const h2 = mixHashU32(h0, 2);
      const h3 = mixHashU32(h0, 3);
      const h4 = mixHashU32(h0, 4);
      const h5 = mixHashU32(h0, 5);
      const h6 = mixHashU32(h0, 6);
      const h7 = mixHashU32(h0, 7);

      const jitterS = (hashUnit(h1) - 0.5) * 0.55;
      const centerAbsS = floorMod((cellIdx + 0.5 + jitterS) * cellS, circM);

      // Lateral distribution biases toward rim-sea margins when oceanFraction > 0.1.
      const laneBaseU =
        lane === 0
          ? (hashUnit(h2) - 0.5) * uLimit * 0.48
          : lane * uLimit * (0.58 + 0.36 * hashUnit(h2));
      const centerU = clamp(laneBaseU, -uLimit, uLimit);

      const ds = wrapDeltaS(centerAbsS, camAbsS, circM);
      const absDs = Math.abs(ds);
      const theta = absDs / radiusM;
      // Keep glints strictly out beyond local foreground terrain (theta >= 0.055 rad).
      if (theta < 0.055) continue;

      const du = centerU - camU;
      const chordSq = 2 * radiusM * radiusM * Math.max(0, 1 - Math.cos(theta));
      const arcDistM = Math.sqrt(chordSq + du * du);

      // Curving longitudinal transit ribbon length and rim-sea width scale gracefully with distance.
      const lenFrac = 0.42 + 0.36 * hashUnit(h3);
      const ribbonLenM = clamp(cellS * lenFrac, Math.max(180, radiusM * 0.015), cellS * 0.85);
      const dirSignS = ds >= 0 ? 1 : -1;
      const yawJitter = (hashUnit(h4) - 0.5) * 0.36;
      const cosYaw = Math.cos(yawJitter);
      const sinYaw = Math.sin(yawJitter);
      const dirS = dirSignS * cosYaw;
      const dirU = sinYaw;

      if (bandedOneill) {
        const halfLen = ribbonLenM * 0.5;
        const startAbsS = floorMod(centerAbsS - dirS * halfLen, circM);
        const endAbsS = floorMod(centerAbsS + dirS * halfLen, circM);
        if (
          isGlintInOneillWindow(ring, centerAbsS) ||
          isGlintInOneillWindow(ring, startAbsS) ||
          isGlintInOneillWindow(ring, endAbsS)
        ) {
          continue;
        }
      }

      const halfWidthM = clamp(
        arcDistM * (0.011 + 0.014 * hashUnit(h5)),
        capped ? 18 : 260,
        Math.min(uLimit * 0.32, 18_500),
      );
      const altM = minAltM + (maxAltM - minAltM) * hashUnit(h6);
      const phase01 = hashUnit(h7);

      // Gentle sun-bridge drift speed along arch shimmer, scaled identically across sizes.
      const h8 = mixHashU32(h0, 8);
      const h9 = mixHashU32(h0, 9);
      const rippleFreq = 1.6 + 1.8 * hashUnit(h8);
      const rimSeaBias = lane !== 0 ? 0.65 + 0.35 * hashUnit(h9) : 0.25 * hashUnit(h9);
      const density =
        clamp(0.45 + 0.55 * hashUnit(mixHashU32(h0, 10)), 0.35, 1) *
        (0.75 + 0.25 * Math.sin(clamp(theta, 0.05, 2.4)));

      // Horizon-arch shimmer subtly shifts along arch circumference over slow transit time.
      const slowShiftS = Math.sin(safeTime * 0.04 + phase01 * Math.PI * 2) * (cellS * 0.06);

      const base = count * SOLAR_TRANSITS_INSTANCE_FLOATS;
      // centerAndLen: x = centerDs, y = centerDu, z = altM, w = ribbonLenM
      out[base] = ds + slowShiftS;
      out[base + 1] = du;
      out[base + 2] = altM;
      out[base + 3] = ribbonLenM;
      // dirAndWidth: x = dirS, y = dirU, z = halfWidthM, w = thetaRad
      out[base + 4] = dirS;
      out[base + 5] = dirU;
      out[base + 6] = halfWidthM;
      out[base + 7] = theta;
      // waveParams: x = phase01, y = rippleFreq, z = rimSeaBias, w = density
      out[base + 8] = phase01;
      out[base + 9] = rippleFreq;
      out[base + 10] = rimSeaBias;
      out[base + 11] = density;
      // extra: x = arcDistM, y = yawJitter, z = laneNorm (-1..1), w = 0
      out[base + 12] = arcDistM;
      out[base + 13] = yawJitter;
      out[base + 14] = lane;
      out[base + 15] = 0;

      count++;
    }
  }

  return count;
}
