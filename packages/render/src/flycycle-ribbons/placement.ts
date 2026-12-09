// Deterministic placement for Arcward Acoustic-Wing Flycycle Glowing Ion-Glide Wingtip
// Contrail Ribbons (`?flags=flycycle-ribbons`, order 423 = PASS_ORDER.clouds + 113).
// Wrap-safe sky corridors (85-680 m on open rings; 0.08-0.34 * R on O'Neill cylinders with
// strict Option B window-strip exclusion via `windowBandPairCount`), full 32-bit salted PRNG
// (`mixHashU32`, 0 shift collapse), and zero per-frame heap allocations.
import { absS, floorMod, PASS_ORDER, type RingSpec, type ViewState } from '@arcward/core';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating Arcward flycycle ion-glide wingtip contrail ribbons. */
export const FLYCYCLE_RIBBONS_FLAG = 'flycycle-ribbons';

/**
 * Pass order: unused slot `PASS_ORDER.clouds + 113 = 423` (cleanly above clouds 310 /
 * flycycle-slalom-gates 422, strictly before PASS_ORDER.resolve 800).
 */
export const FLYCYCLE_RIBBONS_PASS_ORDER = PASS_ORDER.clouds + 113; // 423

/** Nominal sky-rider flight corridor grid cell spacing (metres) on open rings. */
export const FLYCYCLE_RIBBONS_CELL_M = 1536;
/** Maximum visible flycycle twin-ribbon pairs rendered in 1 single instanced draw call. */
export const FLYCYCLE_RIBBONS_MAX_COUNT = 28;
/** Segments per wingtip ribbon (2 wingtip ribbons x 12 segments x 6 verts = 144 verts/instance). */
export const FLYCYCLE_RIBBONS_SEGMENTS = 12;
export const FLYCYCLE_RIBBONS_VERTS_PER_INSTANCE = 2 * FLYCYCLE_RIBBONS_SEGMENTS * 6;
/** 4 x vec4<f32> = 64 bytes per packed instance. */
export const FLYCYCLE_RIBBONS_INSTANCE_FLOATS = 16;
export const FLYCYCLE_RIBBONS_INSTANCE_BYTES = FLYCYCLE_RIBBONS_INSTANCE_FLOATS * 4;
/** 5 x vec4<f32> = 80 bytes uniform block. */
export const FLYCYCLE_RIBBONS_UNIFORM_FLOATS = 20;
export const FLYCYCLE_RIBBONS_UNIFORM_BYTES = FLYCYCLE_RIBBONS_UNIFORM_FLOATS * 4;
/** Minimum atmospheric density required for aerodynamic ion-glide wings. */
export const FLYCYCLE_RIBBONS_MIN_DENSITY = 0.02;
/** WCAG-calm translucent ion-ribbon peak opacity cap. */
export const FLYCYCLE_RIBBONS_MAX_ALPHA = 0.44;
/** Flight altitude bounds above open ring surface (metres). */
export const FLYCYCLE_RIBBONS_OPEN_MIN_ALT_M = 85;
export const FLYCYCLE_RIBBONS_OPEN_MAX_ALT_M = 680;
/** Flight altitude bounds on capped O'Neill cylinders (fraction of cylinder radius R). */
export const FLYCYCLE_RIBBONS_ONEILL_MIN_ALT_FRAC = 0.08;
export const FLYCYCLE_RIBBONS_ONEILL_MAX_ALT_FRAC = 0.34;
/** Camera depth below datum treated as subterranean (0-draw skip). */
export const FLYCYCLE_RIBBONS_UNDERGROUND_H_M = -12;

export type FlycycleRibbonsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'vacuum'
  | 'wrecked'
  | 'underground'
  | 'no-ribbons'
  | 'zero-viewport';

export interface FlycycleRibbonsPassStats {
  visibleCount: number;
  drawCalls: number;
  lastCoalesced: boolean;
  lastSkipReason: FlycycleRibbonsSkipReason;
  usedF16: boolean;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  const c = Math.min(hi, Math.max(lo, v));
  return c === 0 ? 0 : c;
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
  let x = Math.imul((h ^ salt) >>> 0, 0x7feb352d) >>> 0;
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
  return 0x517cc1b7;
}

function wrapDeltaS(targetS: number, originS: number, circM: number): number {
  let d = floorMod(targetS - originS, circM);
  if (d > circM * 0.5) d -= circM;
  return d;
}

/**
 * Returns `true` when `absSCoord` lies inside (or within a 1.5% / pair-scaled safety margin of)
 * a transparent glass window strip on a banded O'Neill Option B cylinder (`windowBandPairCount >= 1`).
 */
export function isFlycycleRibbonInOneillWindow(ring: RingSpec, absSCoord: number): boolean {
  const pairs = windowBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM = ring.circumferenceM;
  if (!Number.isFinite(circM) || circM <= 0) return false;

  const sNorm = floorMod(absSCoord, circM) / circM;
  const margin = 0.015 / Math.max(1, pairs * 0.35);
  if (isOneillWindowStrip(ring, sNorm)) return true;
  if (isOneillWindowStrip(ring, sNorm - margin)) return true;
  if (isOneillWindowStrip(ring, sNorm + margin)) return true;
  return false;
}

/**
 * Fast-skip gate guaranteeing `0` GPU work on airless (`density <= 0.02`), wrecked,
 * subterranean, or inactive states.
 */
export function flycycleRibbonsSkipReason(
  ring: RingSpec | null | undefined,
  active = true,
  viewH = 0,
): FlycycleRibbonsSkipReason {
  if (!active || !ring) return 'inactive';
  if (ring.condition === 'wrecked') return 'wrecked';
  const density = ring.atmosphere?.density ?? 0;
  if (!Number.isFinite(density) || density <= FLYCYCLE_RIBBONS_MIN_DENSITY) return 'vacuum';
  if (Number.isFinite(viewH) && viewH < FLYCYCLE_RIBBONS_UNDERGROUND_H_M) return 'underground';
  return 'ok';
}

export interface PackFlycycleRibbonsOptions {
  readonly minDistM?: number;
  readonly maxDistM?: number;
  readonly spawnChance?: number;
}

/**
 * Deterministically packs up to `FLYCYCLE_RIBBONS_MAX_COUNT` glowing ion-glide wingtip
 * contrail ribbons into `out` (`16` floats per instance, `0` heap allocations).
 */
export function packFlycycleRibbonsInto(
  ring: RingSpec,
  view: Readonly<ViewState>,
  timeS: number,
  out: Float32Array,
  opts: PackFlycycleRibbonsOptions = {},
): number {
  const maxOut = Math.min(
    FLYCYCLE_RIBBONS_MAX_COUNT,
    Math.floor(out.length / FLYCYCLE_RIBBONS_INSTANCE_FLOATS),
  );
  if (maxOut <= 0 || flycycleRibbonsSkipReason(ring, true, view.h) !== 'ok') return 0;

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

  const camAbsS = floorMod(absS(view), circM);
  const camU = Number.isFinite(view.u) ? view.u : 0;
  const rawTime = Number.isFinite(timeS) ? floorMod(timeS, 4096) : 0;

  const capped = isCappedCylinder(ring);
  const halfW = widthM * 0.5;
  const uLimit = capped ? halfW * 0.85 : halfW * 0.92;

  const nominalCell = capped
    ? Math.min(FLYCYCLE_RIBBONS_CELL_M, Math.max(640, radiusM * 0.28))
    : FLYCYCLE_RIBBONS_CELL_M;
  const cellsAround = Math.max(4, Math.round(circM / nominalCell));
  const cellS = circM / cellsAround;
  const cellU = nominalCell;

  const defaultMinDist = capped ? Math.min(220, radiusM * 0.1) : 180;
  const defaultMaxDist = capped ? Math.min(8_000, radiusM * 1.9) : 7_500;
  const minDistM = clamp(opts.minDistM ?? defaultMinDist, 50, 25_000);
  const maxDistM = clamp(opts.maxDistM ?? defaultMaxDist, minDistM + 150, 35_000);
  const minDistSq = minDistM * minDistM;
  const maxDistSq = maxDistM * maxDistM;

  const airDensity = clamp(ring.atmosphere?.density ?? 1, 0, 2);
  const baseSpawnChance = clamp(
    opts.spawnChance ?? 0.34 + 0.14 * Math.min(airDensity, 1.4),
    0.05,
    0.96,
  );

  const seed = seedLow32(ring);
  const camCellS = Math.floor(camAbsS / cellS);
  const camCellU = Math.floor(camU / cellU);
  const radiusCellsS = Math.min(Math.floor(cellsAround * 0.5), Math.ceil(maxDistM / cellS) + 1);
  const radiusCellsU = Math.ceil(maxDistM / cellU) + 1;
  const maxRing = Math.max(radiusCellsS, radiusCellsU);
  const isBandedOneill = windowBandPairCount(ring) > 0;

  let count = 0;
  for (let ringIdx = 0; ringIdx <= maxRing && count < maxOut; ringIdx++) {
    for (let dsCell = -ringIdx; dsCell <= ringIdx && count < maxOut; dsCell++) {
      if (Math.abs(dsCell) > radiusCellsS) continue;
      for (let duCell = -ringIdx; duCell <= ringIdx && count < maxOut; duCell++) {
        if (Math.abs(duCell) > radiusCellsU) continue;
        if (ringIdx > 0 && Math.abs(dsCell) !== ringIdx && Math.abs(duCell) !== ringIdx) {
          continue;
        }

        const cS = floorMod(camCellS + dsCell, cellsAround);
        const cU = camCellU + duCell;
        const h0 = hashU32(seed ^ 0x6c62272e, cS, cU);
        if (hashUnit(h0) > baseSpawnChance) continue;

        const h1 = hashU32(seed ^ 0x9b05688c, cS * 23 + 7, cU * 41 + 11);
        const h2 = hashU32(seed ^ 0x1f83d9ab, cS * 31 + 13, cU * 19 + 5);

        const dirBitU = hashUnit(h1);
        const headingJitterU = hashUnit(mixHashU32(h1, 101));
        const heading = isBandedOneill
          ? (dirBitU > 0.5 ? Math.PI * 0.5 : -Math.PI * 0.5) + (headingJitterU - 0.5) * 0.28
          : dirBitU * Math.PI * 2;
        const dirS = Math.cos(heading);
        const dirU = Math.sin(heading);

        // Agile sky-rider flycycles sweep 65..145 m/s through low valleys & ring corridors.
        const speedU = hashUnit(mixHashU32(h1, 211));
        const speedMps = 65 + speedU * 80;
        const travelPhase = floorMod(rawTime * speedMps, cellS) - cellS * 0.5;

        const jitterS = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 307))) * cellS;
        const jitterU = (0.14 + 0.72 * hashUnit(mixHashU32(h0, 409))) * cellU;
        const noseAbsS = floorMod(cS * cellS + jitterS + dirS * travelPhase, circM);
        const noseU = cU * cellU + jitterU + dirU * travelPhase;

        if (Math.abs(noseU) > uLimit) continue;

        const ds = wrapDeltaS(noseAbsS, camAbsS, circM);
        const du = noseU - camU;
        const distSq = ds * ds + du * du;
        if (distSq < minDistSq || distSq > maxDistSq) continue;

        const lenU = hashUnit(mixHashU32(h2, 503));
        const ribbonLenM = capped ? 260 + lenU * 340 : 420 + lenU * 580;

        // Strictly exclude O'Neill Option B glass window strips along nose, mid, and tail.
        if (
          isFlycycleRibbonInOneillWindow(ring, noseAbsS) ||
          isFlycycleRibbonInOneillWindow(ring, noseAbsS - dirS * ribbonLenM * 0.5) ||
          isFlycycleRibbonInOneillWindow(ring, noseAbsS - dirS * ribbonLenM)
        ) {
          continue;
        }

        const altU = hashUnit(mixHashU32(h2, 607));
        const altM = capped
          ? radiusM *
            (FLYCYCLE_RIBBONS_ONEILL_MIN_ALT_FRAC +
              altU * (FLYCYCLE_RIBBONS_ONEILL_MAX_ALT_FRAC - FLYCYCLE_RIBBONS_ONEILL_MIN_ALT_FRAC))
          : FLYCYCLE_RIBBONS_OPEN_MIN_ALT_M +
            altU * (FLYCYCLE_RIBBONS_OPEN_MAX_ALT_M - FLYCYCLE_RIBBONS_OPEN_MIN_ALT_M);

        const spanU = hashUnit(mixHashU32(h2, 709));
        const widthU = hashUnit(mixHashU32(h0, 811));
        const bankU = hashUnit(mixHashU32(h0, 919));
        const pulseU = hashUnit(mixHashU32(h1, 1021));
        const phase01 = hashUnit(mixHashU32(h2, 1123));
        const ionMix = hashUnit(mixHashU32(h1, 1229));
        const alphaU = hashUnit(mixHashU32(h0, 1327));
        const climbU = hashUnit(mixHashU32(h2, 1429));

        const wingHalfSpanM = capped ? 6.5 + spanU * 7.5 : 8.5 + spanU * 9.5;
        const baseRibbonW = capped ? 2.4 + widthU * 2.4 : 3.2 + widthU * 3.4;
        const bankAmpM = (bankU - 0.5) * ribbonLenM * 0.24;
        const pulseFreq = 2.0 + pulseU * 2.8;
        const alphaScale = 0.72 + 0.28 * alphaU;
        const climbDropM = (climbU - 0.5) * 48;

        const base = count * FLYCYCLE_RIBBONS_INSTANCE_FLOATS;
        // noseAndAlt: (ds, du, altM, ribbonLenM)
        out[base] = ds;
        out[base + 1] = du;
        out[base + 2] = altM;
        out[base + 3] = ribbonLenM;
        // dirAndSpan: (dirS, dirU, wingHalfSpanM, baseRibbonW)
        out[base + 4] = dirS;
        out[base + 5] = dirU;
        out[base + 6] = wingHalfSpanM;
        out[base + 7] = baseRibbonW;
        // motionAndHue: (bankAmpM, pulseFreq, phase01, ionMix)
        out[base + 8] = bankAmpM;
        out[base + 9] = pulseFreq;
        out[base + 10] = phase01;
        out[base + 11] = ionMix;
        // extra: (climbDropM, alphaScale, 0, 0)
        out[base + 12] = climbDropM;
        out[base + 13] = alphaScale;
        out[base + 14] = 0;
        out[base + 15] = 0;
        count++;
      }
    }
  }

  return count;
}
