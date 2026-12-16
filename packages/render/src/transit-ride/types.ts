// Pure CPU state mapping and WCAG flicker clamping for `render-transit-ride`
// (?flags=transit, docs/tasks/render-transit-ride.md, docs/design/13-fast-travel.md).
import { absS, floorMod, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';
import { windowBandPairCount } from '../sky/oneill.ts';

/** Feature flag gating transit visuals behind `?flags=transit` (OFF by default). */
export const TRANSIT_RIDE_FLAG = 'transit';

/** Runs strictly after `clouds` (310) and before `craft` (330) / `resolve` (800) inside M1.5 `sharedColorPass`. */
export const TRANSIT_RIDE_PASS_ORDER = PASS_ORDER.clouds + 13;

/** Strict WCAG 2.2 SC 2.3.1 safe flash ceiling (< 3.0 Hz). */
export const TRANSIT_WCAG_MAX_FLICKER_HZ = 2.5;

/** Calmer ceiling when `prefers-reduced-motion` / user reduced motion is enabled. */
export const TRANSIT_REDUCED_MOTION_HZ = 1.5;

/** Option B glass-bay seam safety margin (fraction of band pitch). */
const ONEILL_WINDOW_SEAM_MARGIN = 0.015;

/**
 * Returns the Option B `(land + window)` strip-pair count for a closed O'Neill cylinder,
 * normalizing omitted/non-finite `bands` on `ends === 'caps' && generator === 'oneill-banded-v1'`
 * to `3` pairs (`0` for Option A `bands <= 1` or open rings).
 */
export function transitRideOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (ring?.ends !== 'caps') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  const rawBands = 'bands' in ring ? ring.bands : undefined;
  if (
    (rawBands === undefined || (typeof rawBands === 'number' && !Number.isFinite(rawBands))) &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return 3;
  }
  return 0;
}

/** Multi-tile wrap-safe Option B glass skylight bay predicate (`absS(pos)` + `0.015` seam margin). */
export function isTransitRidePosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Readonly<RingPos> | null | undefined,
): boolean {
  if (!ring || !pos) return false;
  const pairs = transitRideOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circM =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (circM <= 0) return false;
  const totalS = absS(pos);
  if (!Number.isFinite(totalS)) return false;
  const sNorm = floorMod(totalS, circM) / circM;
  const phase = floorMod(sNorm * pairs, 1);
  return (
    phase >= 0.5 - ONEILL_WINDOW_SEAM_MARGIN ||
    phase < ONEILL_WINDOW_SEAM_MARGIN ||
    phase > 1 - ONEILL_WINDOW_SEAM_MARGIN
  );
}

export const TRANSIT_RIDE_UNIFORM_FLOATS = 20;
export const TRANSIT_RIDE_UNIFORM_BYTES = TRANSIT_RIDE_UNIFORM_FLOATS * 4;

export type TransitRidePhase = 'idle' | 'riding';
export type TransitRideDirection = 'spinward' | 'anti-spinward' | 'cross-ring';

export interface TransitFlickerInput {
  readonly sunVisible: number;
  readonly flickerHz: number;
  readonly bandPhase: number;
  readonly safePulseGain: number;
  readonly epilepsySafeClamped?: boolean;
}

/** Minimal telemetry snapshot mirroring `sim-transit` (`#1303`) cleanly without layer bleed. */
export interface TransitRideInput {
  readonly phase: TransitRidePhase;
  readonly direction: TransitRideDirection;
  readonly isRimExpress: boolean;
  readonly progress: number;
  readonly visualSpeedMps: number;
  readonly effectiveG: number;
  readonly weightless: boolean;
  readonly altitudeM: number;
  readonly flicker: TransitFlickerInput;
}

export interface TransitRidePackResult {
  shouldDraw: boolean;
  clampedFlickerHz: number;
  clampedPulseAlpha: number;
  speedNorm: number;
  weightlessFactor: number;
}

export function createTransitRidePackResult(): TransitRidePackResult {
  return {
    shouldDraw: false,
    clampedFlickerHz: 0,
    clampedPulseAlpha: 0,
    speedNorm: 0,
    weightlessFactor: 0,
  };
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(hi, v));
}

/**
 * Packs active compressed transit ride uniforms into `out` (`Float32Array(20)`) with zero heap
 * allocations, setting `res.shouldDraw = false` on idle/non-riding frames for 0 GPU cost.
 */
export function computeTransitRideUniformsInto(
  out: Float32Array,
  input: TransitRideInput | null,
  timeS: number,
  reducedMotion: boolean,
  res: TransitRidePackResult,
): TransitRidePackResult {
  out.fill(0);
  if (input?.phase !== 'riding') {
    res.shouldDraw = false;
    res.clampedFlickerHz = 0;
    res.clampedPulseAlpha = 0;
    res.speedNorm = 0;
    res.weightlessFactor = 0;
    return res;
  }

  const speedMps =
    Number.isFinite(input.visualSpeedMps) && input.visualSpeedMps > 0 ? input.visualSpeedMps : 0;
  const progress = clamp(input.progress, 0, 1);
  // Smooth ease-in/out envelope across the 8..22 s compressed ride.
  const edgeFade = Math.min(1, progress * 10) * Math.min(1, (1 - progress) * 10);
  const speedNorm = clamp(speedMps / 1_000_000, 0.25, 1) * (0.35 + 0.65 * edgeFade);
  const isRim = input.isRimExpress ? 1 : 0;
  const effG = Number.isFinite(input.effectiveG) ? clamp(input.effectiveG, 0, 2) : 1;
  const weightlessFactor = input.weightless ? clamp(1 - effG * 4, 0.5, 1) : 0;
  const dirSign = input.direction === 'anti-spinward' ? -1 : input.direction === 'spinward' ? 1 : 0;

  const maxHz = reducedMotion ? TRANSIT_REDUCED_MOTION_HZ : TRANSIT_WCAG_MAX_FLICKER_HZ;
  const flicker = input.flicker;
  const rawHz =
    flicker && Number.isFinite(flicker.flickerHz) && flicker.flickerHz > 0 ? flicker.flickerHz : 0;
  const clampedFlickerHz = Math.min(rawHz, maxHz);
  const pulseGain = flicker ? clamp(flicker.safePulseGain, 0, 1) : 0;
  // Strict contrast ceiling: never exceed subtle 0.22 HDR modulation (0.08 under reduced motion).
  const maxAlpha = reducedMotion ? 0.08 : 0.22;
  const clampedPulseAlpha =
    clampedFlickerHz > 0.01 ? clamp(pulseGain * (reducedMotion ? 0.08 : 0.22), 0, maxAlpha) : 0;
  const bandPhase = flicker ? clamp(flicker.bandPhase, 0, 1) : 0;
  const sunVisible = flicker ? clamp(flicker.sunVisible, 0, 1) : 0;
  const altFactor = isRim > 0.5 ? clamp((input.altitudeM || 0) / 100_000, 0.2, 1) : 0;
  const safeTime = Number.isFinite(timeS) ? timeS : 0;

  // params0: speedNorm, isRimExpress, weightlessFactor, progress
  out[0] = speedNorm;
  out[1] = isRim;
  out[2] = weightlessFactor;
  out[3] = progress;

  // params1: dirSign, bandPhaseRad, clampedPulseAlpha, timeS (frozen to 0 under reducedMotion)
  out[4] = dirSign;
  out[5] = bandPhase * Math.PI * 2;
  out[6] = clampedPulseAlpha;
  out[7] = reducedMotion ? 0 : safeTime;

  // params2: sunVisible, reducedMotion, altFactor, activeFlag
  out[8] = sunVisible;
  out[9] = reducedMotion ? 1 : 0;
  out[10] = altFactor;
  out[11] = 1;

  // tubeTint: evacuated bronze/cyan conduit shimmer & edge tunnel vignette
  out[12] = isRim > 0.5 ? 0.36 : 0.52;
  out[13] = isRim > 0.5 ? 0.78 : 0.86;
  out[14] = isRim > 0.5 ? 1.0 : 0.94;
  out[15] = isRim > 0.5 ? 0.08 : 0.26 * (1 - 0.5 * (reducedMotion ? 1 : 0));

  // rimTint: weightless anti-spinward sky/arch halo
  out[16] = 0.42;
  out[17] = 0.84;
  out[18] = 1.05;
  out[19] = weightlessFactor * 0.24 * (1 - 0.5 * (reducedMotion ? 1 : 0));

  res.shouldDraw = speedNorm > 0.01 || weightlessFactor > 0.01 || clampedPulseAlpha > 0.005;
  res.clampedFlickerHz = clampedFlickerHz;
  res.clampedPulseAlpha = clampedPulseAlpha;
  res.speedNorm = speedNorm;
  res.weightlessFactor = weightlessFactor;
  return res;
}
