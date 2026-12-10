// Scheme C: artificial light — axis-line and track-sun (task light-artificial, design 02).
// Pure deterministic model using @arcward/detmath and 32-bit integer hashing only.

import {
  type ArtificialLight,
  LIGHT_BLOCK_FLOATS,
  type LightSample,
  type RingSpec,
  type Seed,
} from '@arcward/core';
import { clamp, datan2, dcos, dsin, dsqrt, fract, smoothstep } from '@arcward/detmath';
import { LIGHT_KIND_ARTIFICIAL, NIGHT_SKY_FLOOR, TWO_PI } from '../constants.ts';
import {
  isPlainRecord,
  safeAlphaRad,
  safeDayFrac,
  safeFinite,
  safeFract,
  safeHalfWidthOverR,
  safeNonNeg,
  writeLocalSunDir,
} from '../sanitize.ts';
import { evalArtificialLightWasmInto, evalArtificialStateWasm } from '../wasm/runtime.ts';

/** Number of discrete emitter / power-rail segments around the ring (fits exact in f32 mantissa). */
export const ARTIFICIAL_SEGMENTS = 24;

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

function mix32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x85ebca6b) >>> 0;
  h ^= h >>> 13;
  h = Math.imul(h, 0xc2b2ae35) >>> 0;
  return (h ^ (h >>> 16)) >>> 0;
}

/** Deterministic 32-bit hash derived once from a 64-bit RingSpec seed. */
export function seedHash32(seed: Seed): number {
  const s = typeof seed === 'bigint' ? seed : 0n;
  const lo = Number(s & 0xffff_ffffn) >>> 0;
  const hi = Number((s >> 32n) & 0xffff_ffffn) >>> 0;
  return mix32(lo ^ mix32(hi ^ 0x9e3779b9));
}

function hashUnit(seed32: number, salt: number): number {
  return mix32((seed32 ^ Math.imul(salt | 0, 0x27d4eb2d)) >>> 0) / 4294967296;
}

export interface ArtificialSegmentMasks {
  /** 24-bit integer mask: bit i == 1 means segment i is dead (outage). */
  deadMask: number;
  /** 24-bit integer mask: bit i == 1 means segment i is browning out / flickering. */
  dimMask: number;
}

/** Full 24-bit bitmask with every segment marked dead. */
const ALL_SEGMENTS_MASK = (1 << ARTIFICIAL_SEGMENTS) - 1;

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

  const s32 = seedHash32(seed);
  if (evalArtificialStateWasm(s32, 0, cond, repairedMask, out, null)) {
    return out;
  }

  const damage = 1 - cond; // (0.05..1.0)
  let deadMask = 0;
  let dimMask = 0;

  // Contiguous regional outage cluster for failing / wrecked rings (condition <= 0.65).
  if (cond <= 0.65) {
    const clusterStart = mix32(s32 ^ 0x51a7_3001) % ARTIFICIAL_SEGMENTS;
    const clusterLen = Math.min(ARTIFICIAL_SEGMENTS - 2, Math.max(2, Math.floor(damage * 8)));
    for (let k = 0; k < clusterLen; k++) {
      deadMask |= 1 << ((clusterStart + k) % ARTIFICIAL_SEGMENTS);
    }
  }

  // Scattered dead and flickering segments scaled by damage.
  const deadProb = clamp(damage * 0.55, 0, 0.78);
  const dimProb = clamp(damage * 0.45, 0, 0.5);
  for (let i = 0; i < ARTIFICIAL_SEGMENTS; i++) {
    if (((deadMask >>> i) & 1) !== 0) continue;
    const u = hashUnit(s32, 0x100 + i);
    if (u < deadProb) {
      deadMask |= 1 << i;
    } else if (u < deadProb + dimProb) {
      dimMask |= 1 << i;
    }
  }

  // For any condition > 0, preserve at least one surviving pocket of light.
  if (deadMask === ALL_SEGMENTS_MASK) {
    const survivor = mix32(s32 ^ 0x7777_1234) % ARTIFICIAL_SEGMENTS;
    deadMask &= ~(1 << survivor);
    dimMask |= 1 << survivor;
  }

  out.deadMask = (deadMask & clear) >>> 0;
  out.dimMask = (dimMask & clear) >>> 0;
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

  const s32 = seedHash32(seed);
  if (evalArtificialStateWasm(s32, timeS, cond, repairedMask, null, out)) {
    return out;
  }

  const damage = 1 - cond;
  const tickRate = 1.25;
  const rawTimeS = Number.isFinite(timeS) ? timeS : 0;
  const safeTimeS = Number.isFinite(rawTimeS * tickRate) ? rawTimeS : 0;

  // Smooth 1.25 Hz quantized value-noise envelope (no high-frequency strobing).
  const scaled = safeTimeS * tickRate;
  const t0 = Math.floor(scaled);
  const frac = scaled - t0;
  const blend = frac * frac * (3 - 2 * frac);

  const g0 = hashUnit(s32, 0x2000 + (t0 & 0x7fff_ffff));
  const g1 = hashUnit(s32, 0x2000 + ((t0 + 1) & 0x7fff_ffff));
  const gWave = g0 + (g1 - g0) * blend;

  // Occasional gentle global brownout dip; bounded amplitude so it never flashes harshly.
  const dipStrength = clamp(damage * 0.42, 0, 0.42);
  const dip = smoothstep(0.55, 0.95, gWave);
  const globalFlicker = clamp(1 - dipStrength * dip, 0.55, 1);

  // Slower 0.6 Hz oscillation for brownout segments.
  const slowScaled = safeTimeS * 0.6;
  const s0 = Math.floor(slowScaled);
  const sFrac = slowScaled - s0;
  const sBlend = sFrac * sFrac * (3 - 2 * sFrac);
  const d0 = hashUnit(s32, 0x4000 + (s0 & 0x7fff_ffff));
  const d1 = hashUnit(s32, 0x4000 + ((s0 + 1) & 0x7fff_ffff));
  const dWave = d0 + (d1 - d0) * sBlend;
  const dimGain = clamp(0.22 + 0.58 * cond + 0.2 * dWave * (0.4 + 0.6 * cond), 0.15, 0.92);

  out.globalFlicker = globalFlicker;
  out.dimGain = dimGain;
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
  const safeSNorm = Number.isFinite(sNorm) ? fract(sNorm) : 0;
  const norm = safeSNorm >= 1 || safeSNorm < 0 ? 0 : safeSNorm;
  const safeDimGain = Number.isFinite(dimGain) ? clamp(dimGain, 0, 1) : 0;
  const scaled = norm * ARTIFICIAL_SEGMENTS;
  const idx = Math.floor(scaled) % ARTIFICIAL_SEGMENTS;
  const local = scaled - Math.floor(scaled);
  const cur = segmentValue(idx, deadMask, dimMask, safeDimGain);

  if (local < SEG_FEATHER) {
    const prevIdx = (idx + ARTIFICIAL_SEGMENTS - 1) % ARTIFICIAL_SEGMENTS;
    const prev = segmentValue(prevIdx, deadMask, dimMask, safeDimGain);
    const t = smoothstep(0, 1, 0.5 + 0.5 * (local / SEG_FEATHER));
    return prev + (cur - prev) * t;
  }
  if (local > 1 - SEG_FEATHER) {
    const nextIdx = (idx + 1) % ARTIFICIAL_SEGMENTS;
    const next = segmentValue(nextIdx, deadMask, dimMask, safeDimGain);
    const t = smoothstep(0, 1, 0.5 + 0.5 * ((1 - local) / SEG_FEATHER));
    return next + (cur - next) * t;
  }
  return cur;
}

/** Day length in seconds for Scheme C. */
export function artificialDayLengthS(art: ArtificialLight): number {
  return safeNonNeg(art.dayLengthS);
}

/**
 * Local day fraction in [0, 1): 0 = midnight, 0.5 = noon.
 * - `axis-line`: uniform across the ring (dims everywhere together).
 * - `track-sun`: varies with `sNorm` as the moving sun sweeps overhead.
 */
export function artificialDayFractionAt(
  art: ArtificialLight,
  sNorm: number,
  timeS: number,
): number {
  const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
  return art.kind === 'track-sun' ? safeFract(dayPhase - safeFinite(sNorm, 0)) : dayPhase;
}

/** Time in [0, dayLengthS) that puts the local clock at `sNorm` to `fraction`. */
export function artificialTimeForDayFraction(
  art: ArtificialLight,
  sNorm: number,
  fraction: number,
): number {
  const dayS = artificialDayLengthS(art);
  if (dayS <= 0) return 0;
  const offset = art.kind === 'track-sun' ? safeFinite(sNorm, 0) : 0;
  return safeFract(safeFinite(fraction, 0) + offset - safeFinite(art.phase, 0) / TWO_PI) * dayS;
}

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
  const safeS = safeFinite(sNorm, 0);
  const dayPhase = safeDayFrac(timeS, art.dayLengthS, art.phase);
  artificialSegmentMasksInto(spec.seed, art.condition, _scratchMasks, repairedMask);
  artificialFlickerInto(spec.seed, timeS, art.condition, _scratchFlicker, repairedMask);
  const deadMask = _scratchMasks.deadMask;
  const dimMask = _scratchMasks.dimMask;
  const globalFlicker = _scratchFlicker.globalFlicker;
  const dimGain = _scratchFlicker.dimGain;

  if (art.kind === 'axis-line') {
    // Dimming luminous line along the central axis: light is always straight overhead.
    const cycle = smoothstep(AXIS_CYCLE_LO, AXIS_CYCLE_HI, -dcos(TWO_PI * dayPhase));
    const segHealth = artificialSegmentHealth(safeS, deadMask, dimMask, dimGain);
    const sunVisible = clamp(cycle * segHealth * globalFlicker, 0, 1);

    // Slight ambient spill from neighbouring live segments so dead segments still feel twilight-lit during day.
    const neighbourLeft = artificialSegmentHealth(
      fract(safeS - 1 / ARTIFICIAL_SEGMENTS),
      deadMask,
      dimMask,
      dimGain,
    );
    const neighbourRight = artificialSegmentHealth(
      fract(safeS + 1 / ARTIFICIAL_SEGMENTS),
      deadMask,
      dimMask,
      dimGain,
    );
    const spill = (neighbourLeft + neighbourRight) * 0.5 * cycle * globalFlicker;
    const skyLight =
      NIGHT_SKY_FLOOR + (1 - NIGHT_SKY_FLOOR) * clamp(0.85 * sunVisible + 0.15 * spill, 0, 1);

    out.sunDirLocal[0] = 0;
    out.sunDirLocal[1] = 0;
    out.sunDirLocal[2] = 1;
    out.sunVisible = sunVisible;
    out.skyLight = skyLight;
    return out;
  }

  // `track-sun`: moving shrouded sun riding an inner track at radius q * R.
  const localFrac = safeFract(dayPhase - safeS);
  const delta = (localFrac - 0.5) * TWO_PI; // 0 at local noon, +-pi at midnight
  const q = TRACK_SUN_RADIUS_OVER_R;
  const vx = q * dsin(delta);
  const vz = 1 - q * dcos(delta);

  const beam = smoothstep(TRACK_BEAM_LO, TRACK_BEAM_HI, dcos(delta));
  const sunSNorm = fract(dayPhase + 0.5);
  const rawRailHealth = artificialSegmentHealth(sunSNorm, deadMask, dimMask, dimGain);
  const railHealth = TRACK_DEAD_RAIL_EMBER + (1 - TRACK_DEAD_RAIL_EMBER) * rawRailHealth;
  const sunVisible = clamp(beam * railHealth * globalFlicker, 0, 1);

  const tw = smoothstep(-0.35, 0.35, dcos(delta)) * railHealth * globalFlicker;
  const skyLight =
    NIGHT_SKY_FLOOR + (1 - NIGHT_SKY_FLOOR) * clamp(0.75 * sunVisible + 0.25 * tw, 0, 1);

  writeLocalSunDir(vx, u, spec.radiusM, vz, out.sunDirLocal);
  out.sunVisible = sunVisible;
  out.skyLight = skyLight;
  return out;
}

/** Evaluates Scheme C artificial light into `out` without allocating. */
export function artificialLightInto(
  spec: RingSpec,
  art: ArtificialLight,
  sNorm: number,
  u: number,
  timeS: number,
  out: LightSample,
  repairedMask = 0,
): LightSample {
  if (
    evalArtificialLightWasmInto(
      seedHash32(spec.seed),
      spec,
      sNorm,
      u,
      timeS,
      repairedMask,
      out.sunDirLocal,
      out,
    )
  ) {
    return out;
  }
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
  const s32 = seedHash32(spec.seed);
  if (!evalArtificialStateWasm(s32, timeS, cond, repairedMask, _scratchMasks, _scratchFlicker)) {
    artificialSegmentMasksInto(spec.seed, cond, _scratchMasks, repairedMask);
    artificialFlickerInto(spec.seed, timeS, cond, _scratchFlicker, repairedMask);
  }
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
