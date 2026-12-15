// Scheme C: artificial light — axis-line and track-sun (task light-artificial, design 02).
// Pure deterministic model using @arcward/detmath and 32-bit integer hashing only.

import {
  type ArtificialLight,
  LIGHT_BLOCK_FLOATS,
  type LightSample,
  type RingSpec,
  type Seed,
} from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt } from '@arcward/detmath';
import {
  artificialDayFractionAt,
  artificialDayLengthS,
  artificialTimeForDayFraction,
} from '../clock.ts';
import { LIGHT_KIND_ARTIFICIAL, NIGHT_SKY_FLOOR, TWO_PI } from '../constants.ts';
import {
  isPlainRecord,
  safeAlphaRad,
  safeDayFrac,
  safeHalfWidthOverR,
  writeLocalSunDir,
} from '../sanitize.ts';
import {
  ALL_SEGMENTS_MASK,
  ARTIFICIAL_SEGMENTS,
  resolveArtificialStateCached,
  seedHash32,
  seedHash32Cached,
  specSeedHash32,
} from './state.ts';

/** Number of discrete emitter / power-rail segments around the ring (fits exact in f32 mantissa). */
export { ARTIFICIAL_SEGMENTS, seedHash32 };

/** Inner orbital track radius for `track-sun`, as a fraction of ring radius. */
export const TRACK_SUN_RADIUS_OVER_R = 0.72;

/** Axis-line dimming curve thresholds in -cos(2pi * dayFraction). */
export const AXIS_CYCLE_LO = -0.35;
export const AXIS_CYCLE_HI = 0.45;

/** Track-sun directional beam falloff thresholds in cos(delta). */
export const TRACK_BEAM_LO = -0.15;
export const TRACK_BEAM_HI = 0.65;

/** Minimum ember glow when a track-sun crosses a dead power-rail segment. */
export const TRACK_DEAD_RAIL_EMBER = 0.08;

/** Boundary feather fraction on each side of a segment for C1 continuity across seams. */
const SEG_FEATHER = 0.1;
const INV_ARTIFICIAL_SEGMENTS = 1 / ARTIFICIAL_SEGMENTS;
const ONE_MINUS_ULP = 0.9999999999999999;

// Module-local copies of hot imports to avoid cross-file ESM getter lookups inside tight loops.
const _dsin = dsin;
const _dcos = dcos;
const _dsqrt = dsqrt;
const _twoPi = TWO_PI;
const _nightSkyFloor = NIGHT_SKY_FLOOR;
const _oneMinusNightSky = 1 - NIGHT_SKY_FLOOR;
const _segments = ARTIFICIAL_SEGMENTS;
const _allSegmentsMask = ALL_SEGMENTS_MASK;
const _axisCycleSpan = AXIS_CYCLE_HI - AXIS_CYCLE_LO;
const _trackBeamSpan = TRACK_BEAM_HI - TRACK_BEAM_LO;
const _trackTwSpan = 0.35 - -0.35;

function clamp01(x: number): number {
  // biome-ignore lint/complexity/useMathMinMax: preserves exact NaN passthrough parity with @arcward/detmath
  return x < 0 ? 0 : x > 1 ? 1 : x;
}

function smoothstepSpan(edge0: number, span: number, x: number): number {
  const t = clamp01((x - edge0) / span);
  return t * t * (3 - 2 * t);
}

function fractLocal(x: number): number {
  const r = x - Math.floor(x);
  return r < 1 ? r : r === 1 ? ONE_MINUS_ULP : r;
}

function safeDayFracLocal(timeS: number, dayLengthS: number, phaseRad: number): number {
  const t = Number.isFinite(timeS) ? timeS : 0;
  const phase = Number.isFinite(phaseRad) ? phaseRad : 0;
  const v =
    Number.isFinite(dayLengthS) && dayLengthS > 0
      ? t / dayLengthS + phase / _twoPi
      : phase / _twoPi;
  return Number.isFinite(v) ? fractLocal(v) : 0;
}

function writeTrackSunDir(
  vx: number,
  u: number,
  radiusM: number,
  vz: number,
  outDir: [number, number, number],
): void {
  const safeU = Number.isFinite(u) ? u : 0;
  const uOverR = safeU / radiusM;
  if (Math.abs(uOverR) <= 1e100) {
    const vy = -uOverR;
    const sum = vx * vx + vy * vy + vz * vz;
    const invLen = 1 / _dsqrt(Math.max(1e-12, sum));
    outDir[0] = vx === 0 ? 0 : vx * invLen + 0;
    outDir[1] = vy * invLen + 0;
    outDir[2] = vz === 0 ? 0 : vz * invLen + 0;
    return;
  }
  writeLocalSunDir(vx, u, radiusM, vz, outDir);
}

export interface ArtificialSegmentMasks {
  /** 24-bit integer mask: bit i == 1 means segment i is dead (outage). */
  deadMask: number;
  /** 24-bit integer mask: bit i == 1 means segment i is browning out / flickering. */
  dimMask: number;
}

/**
 * Computes deterministic 24-bit dead-segment and brownout-segment masks into `out` without
 * allocating. `condition = 1` is pristine (no dead/dim segments); `condition = 0` is
 * completely dead (all 24 segments dead). Lower condition introduces both a contiguous
 * regional outage cluster and scattered dead/flickering segments.
 */
export function artificialSegmentMasksInto(
  seed: Seed,
  condition: number,
  out: ArtificialSegmentMasks,
  repairedMask = 0,
): ArtificialSegmentMasks {
  if (!isPlainRecord(out)) {
    throw new RangeError('artificialSegmentMasksInto: out must be an object');
  }
  const clear = ~(repairedMask >>> 0) & ALL_SEGMENTS_MASK;
  const cond = Number.isFinite(condition) ? clamp(condition, 0, 1) : 0;
  if (cond <= 0) {
    out.deadMask = (ALL_SEGMENTS_MASK & clear) >>> 0;
    out.dimMask = 0;
    return out;
  }
  if (cond >= 0.95) {
    out.deadMask = 0;
    out.dimMask = 0;
    return out;
  }

  resolveArtificialStateCached(seedHash32Cached(seed), 0, cond, repairedMask, out, null);
  return out;
}

/**
 * Convenience wrapper around `artificialSegmentMasksInto` that returns a fresh object.
 */
export function artificialSegmentMasks(
  seed: Seed,
  condition: number,
  repairedMask = 0,
): ArtificialSegmentMasks {
  return artificialSegmentMasksInto(seed, condition, { deadMask: 0, dimMask: 0 }, repairedMask);
}

export interface ArtificialFlicker {
  /** Global power-bus stability factor in [0.55, 1.0] while active, or 0 when `condition <= 0`. */
  globalFlicker: number;
  /** Current output multiplier of flickering / brownout segments in [0.15, 0.92], or 0 when dead. */
  dimGain: number;
}

/**
 * Computes deterministic, low-frequency (<= 1.5 Hz, accessibility-safe) flicker state into `out`
 * without allocating. Pristine rings (`condition >= 0.999`) are steady (`1, 1`); dead rings
 * (`condition <= 0`) return zero power (`0, 0`).
 */
export function artificialFlickerInto(
  seed: Seed,
  timeS: number,
  condition: number,
  out: ArtificialFlicker,
  repairedMask = 0,
): ArtificialFlicker {
  if (!isPlainRecord(out)) {
    throw new RangeError('artificialFlickerInto: out must be an object');
  }
  const cond = Number.isFinite(condition) ? clamp(condition, 0, 1) : 0;
  if (cond <= 0) {
    const hasRepaired = ((repairedMask >>> 0) & ALL_SEGMENTS_MASK) !== 0;
    out.globalFlicker = hasRepaired ? 1 : 0;
    out.dimGain = 0;
    return out;
  }
  if (cond >= 0.999) {
    out.globalFlicker = 1;
    out.dimGain = 1;
    return out;
  }

  resolveArtificialStateCached(seedHash32Cached(seed), timeS, cond, repairedMask, null, out);
  return out;
}

/**
 * Convenience wrapper around `artificialFlickerInto` that returns a fresh object.
 */
export function artificialFlickerAt(
  seed: Seed,
  timeS: number,
  condition: number,
  repairedMask = 0,
): ArtificialFlicker {
  return artificialFlickerInto(
    seed,
    timeS,
    condition,
    { globalFlicker: 1, dimGain: 1 },
    repairedMask,
  );
}

// Reusable scratch storage so per-frame hot paths (`artificialLightInto`, `artificialPackUniforms`)
// perform zero heap allocations.
const _scratchMasks: ArtificialSegmentMasks = { deadMask: 0, dimMask: 0 };
const _scratchFlicker: ArtificialFlicker = { globalFlicker: 1, dimGain: 1 };

function segmentValue(i: number, deadMask: number, dimMask: number, dimGain: number): number {
  if (((deadMask >>> i) & 1) !== 0) return 0;
  if (((dimMask >>> i) & 1) !== 0) return dimGain;
  return 1;
}

function segmentHealthSanitized(
  norm: number,
  deadMask: number,
  dimMask: number,
  safeDimGain: number,
): number {
  const scaled = norm * _segments;
  const fl = Math.floor(scaled);
  const idx = fl % _segments;
  const local = scaled - fl;
  const cur = segmentValue(idx, deadMask, dimMask, safeDimGain);

  if (local < SEG_FEATHER) {
    const prevIdx = idx === 0 ? _segments - 1 : idx - 1;
    const prev = segmentValue(prevIdx, deadMask, dimMask, safeDimGain);
    if (prev === cur) return cur;
    const t = clamp01(0.5 + 0.5 * (local / SEG_FEATHER));
    return prev + (cur - prev) * (t * t * (3 - 2 * t));
  }
  if (local > 1 - SEG_FEATHER) {
    const nextIdx = idx === _segments - 1 ? 0 : idx + 1;
    const next = segmentValue(nextIdx, deadMask, dimMask, safeDimGain);
    if (next === cur) return cur;
    const t = clamp01(0.5 + 0.5 * ((1 - local) / SEG_FEATHER));
    return next + (cur - next) * (t * t * (3 - 2 * t));
  }
  return cur;
}

/**
 * Evaluates C1-continuous segment health in [0, 1] at ring fraction `sNorm` in [0, 1).
 * Interior 80% of every dead segment is exact 0; interior 80% of healthy segments is exact 1.
 */
export function artificialSegmentHealth(
  sNorm: number,
  deadMask: number,
  dimMask: number,
  dimGain: number,
): number {
  if ((deadMask & _allSegmentsMask) === 0 && (dimMask & _allSegmentsMask) === 0) {
    return 1;
  }
  const safeSNorm = Number.isFinite(sNorm) ? fractLocal(sNorm) : 0;
  const norm = safeSNorm >= 1 || safeSNorm < 0 ? 0 : safeSNorm;
  const safeDimGain = Number.isFinite(dimGain) ? clamp01(dimGain) : 0;
  return segmentHealthSanitized(norm, deadMask, dimMask, safeDimGain);
}

export { artificialDayFractionAt, artificialDayLengthS, artificialTimeForDayFraction };

function dacos(x: number): number {
  const c = Number.isFinite(x) ? clamp(x, -1, 1) : 0;
  return datan2(dsqrt(Math.max(0, 1 - c * c)), c);
}

/** Duration of the dusk transition (bright day plateau down to night) in seconds. */
export function artificialDuskDurationS(art: ArtificialLight): number {
  const dayS = artificialDayLengthS(art);
  if (dayS <= 0) return 0;
  if (art.kind === 'axis-line') {
    const spanRad = dacos(AXIS_CYCLE_LO) - dacos(AXIS_CYCLE_HI);
    return (spanRad / TWO_PI) * dayS;
  }
  const spanRad = dacos(TRACK_BEAM_LO) - dacos(TRACK_BEAM_HI);
  return (spanRad / TWO_PI) * dayS;
}

// Unboxed 1-slot frame-invariant cache for Scheme C (`artificialLightIntoTs`, #6704).
// Keys [0..5]: timeS, rawCond, rawDayLengthS, rawPhase, rawRadiusM, repairedMask.
// Values [6..12]: deadMask, dimMask, globalFlicker, dimGain, dayPhase, frameFactor (cycle | railHealth), radiusM.
const _af = new Float64Array(13);
let afKind: 0 | 1 | 2 = 0; // 1 = axis-line, 2 = track-sun
let afSpec: RingSpec | null = null;
let afArt: ArtificialLight | null = null;
let afSeed: Seed | undefined;
let afSeedHash = 0;

function sameNum(a: number, b: number): boolean {
  return a === b ? a !== 0 || 1 / a === 1 / b : Number.isNaN(a) && Number.isNaN(b);
}

function resolveArtificialFrame(
  spec: RingSpec,
  art: ArtificialLight,
  kindCode: 1 | 2,
  timeS: number,
  repairedMask: number,
): void {
  const rawCond = art.condition;
  const rawDayLengthS = art.dayLengthS;
  const rawPhase = art.phase;
  const rawRadiusM = spec.radiusM;
  const rawSeed = spec.seed;
  if (
    afKind === kindCode &&
    sameNum(_af[0] as number, timeS) &&
    afSpec === spec &&
    afArt === art &&
    Object.is(afSeed, rawSeed) &&
    sameNum(_af[1] as number, rawCond) &&
    sameNum(_af[2] as number, rawDayLengthS) &&
    sameNum(_af[3] as number, rawPhase) &&
    sameNum(_af[4] as number, rawRadiusM) &&
    sameNum(_af[5] as number, repairedMask)
  ) {
    return;
  }

  const s32 = afSpec === spec && Object.is(afSeed, rawSeed) ? afSeedHash : specSeedHash32(spec);
  const cond = Number.isFinite(rawCond) ? clamp01(rawCond) : 0;
  resolveArtificialStateCached(s32, timeS, cond, repairedMask, _scratchMasks, _scratchFlicker);
  const deadMask = _scratchMasks.deadMask;
  const dimMask = _scratchMasks.dimMask;
  const globalFlicker = _scratchFlicker.globalFlicker;
  const dimGain = _scratchFlicker.dimGain;
  const dayPhase = safeDayFracLocal(timeS, rawDayLengthS, rawPhase);
  const radiusM = Number.isFinite(rawRadiusM) && rawRadiusM > 0 ? rawRadiusM : 1;
  let frameFactor: number;
  if (kindCode === 1) {
    frameFactor = smoothstepSpan(AXIS_CYCLE_LO, _axisCycleSpan, -_dcos(_twoPi * dayPhase));
  } else if (deadMask === 0 && dimMask === 0) {
    frameFactor = 1;
  } else {
    const sunSNorm = fractLocal(dayPhase + 0.5);
    const rawRailHealth = segmentHealthSanitized(
      sunSNorm >= 1 || sunSNorm < 0 ? 0 : sunSNorm,
      deadMask,
      dimMask,
      dimGain,
    );
    frameFactor = TRACK_DEAD_RAIL_EMBER + (1 - TRACK_DEAD_RAIL_EMBER) * rawRailHealth;
  }

  afKind = kindCode;
  afSpec = spec;
  afArt = art;
  afSeed = rawSeed;
  afSeedHash = s32;
  _af[0] = timeS;
  _af[1] = rawCond;
  _af[2] = rawDayLengthS;
  _af[3] = rawPhase;
  _af[4] = rawRadiusM;
  _af[5] = repairedMask;
  _af[6] = deadMask;
  _af[7] = dimMask;
  _af[8] = globalFlicker;
  _af[9] = dimGain;
  _af[10] = dayPhase;
  _af[11] = frameFactor;
  _af[12] = radiusM;
}

/** Pure TypeScript fallback evaluator for Scheme C artificial lighting (#1599). */
export function artificialLightIntoTs(
  spec: RingSpec,
  art: ArtificialLight,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
  repairedMask = 0,
): LightSample {
  const safeS = Number.isFinite(sNorm) ? sNorm : 0;
  const kindCode: 1 | 2 = art.kind === 'axis-line' ? 1 : 2;
  resolveArtificialFrame(spec, art, kindCode, timeS, repairedMask);
  const globalFlicker = _af[8] as number;

  if (kindCode === 1) {
    // Dimming luminous line along the central axis: light is always straight overhead.
    const deadMask = _af[6] as number;
    const dimMask = _af[7] as number;
    const dimGain = _af[9] as number;
    const cycle = _af[11] as number;
    let sunVisible: number;
    let spill: number;
    if (deadMask === 0 && dimMask === 0) {
      sunVisible = clamp01(cycle * globalFlicker);
      spill = cycle * globalFlicker;
    } else {
      const fCur = fractLocal(safeS);
      const segHealth = segmentHealthSanitized(
        fCur >= 1 || fCur < 0 ? 0 : fCur,
        deadMask,
        dimMask,
        dimGain,
      );
      sunVisible = clamp01(cycle * segHealth * globalFlicker);

      // Slight ambient spill from neighbouring live segments so dead segments still feel twilight-lit during day.
      const fLeft = fractLocal(safeS - INV_ARTIFICIAL_SEGMENTS);
      const neighbourLeft = segmentHealthSanitized(
        fLeft >= 1 || fLeft < 0 ? 0 : fLeft,
        deadMask,
        dimMask,
        dimGain,
      );
      const fRight = fractLocal(safeS + INV_ARTIFICIAL_SEGMENTS);
      const neighbourRight = segmentHealthSanitized(
        fRight >= 1 || fRight < 0 ? 0 : fRight,
        deadMask,
        dimMask,
        dimGain,
      );
      spill = (neighbourLeft + neighbourRight) * 0.5 * cycle * globalFlicker;
    }
    const skyLight = _nightSkyFloor + _oneMinusNightSky * clamp01(0.85 * sunVisible + 0.15 * spill);

    out.sunDirLocal[0] = 0;
    out.sunDirLocal[1] = 0;
    out.sunDirLocal[2] = 1;
    out.sunVisible = sunVisible;
    out.skyLight = skyLight;
    return out;
  }

  // `track-sun`: moving shrouded sun riding an inner track at radius q * R.
  const dayPhase = _af[10] as number;
  const railHealth = _af[11] as number;
  const radiusM = _af[12] as number;
  const diff = dayPhase - safeS;
  const localFrac = Number.isFinite(diff) ? fractLocal(diff) : 0;
  const delta = (localFrac - 0.5) * _twoPi; // 0 at local noon, +-pi at midnight
  const sinD = _dsin(delta);
  const cosD = _dcos(delta);
  const vx = TRACK_SUN_RADIUS_OVER_R * sinD;
  const vz = 1 - TRACK_SUN_RADIUS_OVER_R * cosD;

  const beam = smoothstepSpan(TRACK_BEAM_LO, _trackBeamSpan, cosD);
  const sunVisible = clamp01(beam * railHealth * globalFlicker);

  const tw = smoothstepSpan(-0.35, _trackTwSpan, cosD) * railHealth * globalFlicker;
  const skyLight = _nightSkyFloor + _oneMinusNightSky * clamp01(0.75 * sunVisible + 0.25 * tw);

  writeTrackSunDir(vx, u, radiusM, vz, out.sunDirLocal);
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}

/**
 * Evaluates Scheme C artificial light into `out` without allocating.
 * Runs pure TS directly per Design 70 (#6704): with unboxed 1-slot frame/mask/flicker caching
 * and single-`dcos` `track-sun` evaluation, pure TS beats scalar `light-kernel.wasm` marshaling
 * on both `axis-line` and `track-sun` while avoiding compiling the 2-page WASM module
 * (`128 KiB/thread`) on scalar rings. Batch paths keep `light-kernel.wasm` lazy.
 */
export function artificialLightInto(
  spec: RingSpec,
  art: ArtificialLight,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
  repairedMask = 0,
): LightSample {
  return artificialLightIntoTs(spec, art, sNorm, u, timeS, out, repairedMask);
}

/**
 * Packs Scheme C artificial light parameters into the 16-float (`LIGHT_BLOCK_FLOATS`) block
 * of `FrameUniforms.light`. All time phases and 24-bit masks are exact in IEEE-754 float32.
 */
export function artificialPackUniforms(
  spec: RingSpec,
  art: ArtificialLight,
  timeS: number,
  out: Float32Array,
  repairedMask = 0,
): void {
  if (!out || out.length < LIGHT_BLOCK_FLOATS) {
    throw new RangeError(
      `out must have length >= ${LIGHT_BLOCK_FLOATS}, got ${out ? out.length : 0}`,
    );
  }
  const alpha = safeAlphaRad(spec?.star?.angularRadiusRad ?? 0);
  const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
  const cond = Number.isFinite(art.condition) ? clamp(art.condition, 0, 1) : 0;
  const s32 = specSeedHash32(spec);
  resolveArtificialStateCached(s32, timeS, cond, repairedMask, _scratchMasks, _scratchFlicker);
  const deadMask = _scratchMasks.deadMask;
  const dimMask = _scratchMasks.dimMask;
  const globalFlicker = _scratchFlicker.globalFlicker;
  const dimGain = _scratchFlicker.dimGain;
  const seedFrac = s32 / 4294967296;

  // light[0]: common header
  out[0] = LIGHT_KIND_ARTIFICIAL;
  out[1] = alpha;
  out[2] = safeHalfWidthOverR(spec);
  out[3] = NIGHT_SKY_FLOOR;

  // light[1]: primary artificial parameters
  out[4] = art.kind === 'track-sun' ? 1 : 0;
  out[5] = dayPhase;
  out[6] = cond;
  out[7] = art.kind === 'track-sun' ? TRACK_SUN_RADIUS_OVER_R : 0;

  // light[2]: deterministic flicker + exact 24-bit segment masks
  out[8] = globalFlicker;
  out[9] = ARTIFICIAL_SEGMENTS;
  out[10] = deadMask;
  out[11] = dimMask;

  // light[3]: brownout gain + seed hash
  out[12] = dimGain;
  out[13] = seedFrac;
  out[14] = 0;
  out[15] = 0;
}
