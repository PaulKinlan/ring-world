// Pure synthesis parameter mapping for the procedural ambience bed (docs/tasks/audio-ambience.md,
// docs/design/25-audio.md). Shadow edges are intentionally silent per 25-audio.md.
//
// Rule: nothing exported for the render path allocates objects, closures, or typed arrays.
import { SPEED_FULL_MPS, windStrength } from '../wind-params.ts';

/** Query flag that enables the procedural ambience bed: `?flags=audio-ambience`. */
export const AUDIO_AMBIENCE_FLAG = 'audio-ambience';

/** Default atmospheric thickness in metres when a caller has not passed ring geometry. */
export const DEFAULT_AIR_THICKNESS_M = 30_000;

/** Continuous environment and accessibility parameters read by the ambience voice. */
export interface AmbienceParams {
  /** Overhead / surrounding terrain enclosure in [0, 1] (0 = open plain, 1 = sheltered). */
  shelter: number;
  /** Proximity to audible shoreline or flowing water in [0, 1] (0 = silent). */
  waterProximity: number;
  /** Character of nearby water in [0, 1] (0 = calm lapping shore, 1 = steady rushing flow). */
  waterFlow: number;
  /** Stereo pan for water in [-1, 1] (-1 = left, 0 = centre, 1 = right; ignored in mono). */
  waterPan: number;
  /** Relative air density in [0, 4] (1 = Earth sea level, 0 = vacuum). */
  airDensity: number;
  /** Height of the ring's local atmosphere slab in metres in [0, 1e7] (0 = vacuum). */
  airThicknessM: number;
  /** Underwater submersion blend in [0, 1] (0 = air, 1 = submerged). */
  submerged: number;
  /** Independent wind layer linear gain trim in [0, 2]. */
  windGain: number;
  /** Independent water layer linear gain trim in [0, 2]. */
  waterGain: number;
  /** Collapse stereo panning and ambience width to identical mono channels (30-accessibility). */
  mono: boolean;
}

export const DEFAULT_AMBIENCE_PARAMS: Readonly<AmbienceParams> = {
  shelter: 0,
  waterProximity: 0,
  waterFlow: 0.2,
  waterPan: 0,
  airDensity: 1,
  airThicknessM: DEFAULT_AIR_THICKNESS_M,
  submerged: 0,
  windGain: 1,
  waterGain: 1,
  mono: false,
};

export function emptyAmbienceParams(): AmbienceParams {
  return {
    shelter: DEFAULT_AMBIENCE_PARAMS.shelter,
    waterProximity: DEFAULT_AMBIENCE_PARAMS.waterProximity,
    waterFlow: DEFAULT_AMBIENCE_PARAMS.waterFlow,
    waterPan: DEFAULT_AMBIENCE_PARAMS.waterPan,
    airDensity: DEFAULT_AMBIENCE_PARAMS.airDensity,
    airThicknessM: DEFAULT_AMBIENCE_PARAMS.airThicknessM,
    submerged: DEFAULT_AMBIENCE_PARAMS.submerged,
    windGain: DEFAULT_AMBIENCE_PARAMS.windGain,
    waterGain: DEFAULT_AMBIENCE_PARAMS.waterGain,
    mono: DEFAULT_AMBIENCE_PARAMS.mono,
  };
}

function clampFinite(
  value: number | undefined,
  min: number,
  max: number,
  fallback: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function clamp01(value: number): number {
  if (!(value > 0)) return 0;
  return Math.min(value, 1);
}

function ownProp<T extends object, K extends keyof T>(obj: T, key: K): T[K] | undefined {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

/** Clamps every field of `input` into `out`, mapping non-finite numbers to safe defaults. */
export function sanitizeAmbienceParams(
  input: Readonly<Partial<AmbienceParams>> | null | undefined,
  out: AmbienceParams,
): AmbienceParams {
  const src: Readonly<Partial<AmbienceParams>> =
    input !== null && input !== undefined && typeof input === 'object' && !Array.isArray(input)
      ? input
      : DEFAULT_AMBIENCE_PARAMS;
  out.shelter = clampFinite(ownProp(src, 'shelter'), 0, 1, DEFAULT_AMBIENCE_PARAMS.shelter);
  out.waterProximity = clampFinite(
    ownProp(src, 'waterProximity'),
    0,
    1,
    DEFAULT_AMBIENCE_PARAMS.waterProximity,
  );
  out.waterFlow = clampFinite(ownProp(src, 'waterFlow'), 0, 1, DEFAULT_AMBIENCE_PARAMS.waterFlow);
  out.waterPan = clampFinite(ownProp(src, 'waterPan'), -1, 1, DEFAULT_AMBIENCE_PARAMS.waterPan);
  out.airDensity = clampFinite(
    ownProp(src, 'airDensity'),
    0,
    4,
    DEFAULT_AMBIENCE_PARAMS.airDensity,
  );
  out.airThicknessM = clampFinite(
    ownProp(src, 'airThicknessM'),
    0,
    1e7,
    DEFAULT_AMBIENCE_PARAMS.airThicknessM,
  );
  out.submerged = clampFinite(ownProp(src, 'submerged'), 0, 1, DEFAULT_AMBIENCE_PARAMS.submerged);
  out.windGain = clampFinite(ownProp(src, 'windGain'), 0, 2, DEFAULT_AMBIENCE_PARAMS.windGain);
  out.waterGain = clampFinite(ownProp(src, 'waterGain'), 0, 2, DEFAULT_AMBIENCE_PARAMS.waterGain);
  out.mono = Boolean(ownProp(src, 'mono') ?? DEFAULT_AMBIENCE_PARAMS.mono);
  return out;
}

/**
 * Copies defined fields from `patch` into `target` and clamps all fields in place without
 * leaving non-finite readings in the audio parameter state.
 */
export function mergeAmbienceParams(
  target: AmbienceParams,
  patch: Readonly<Partial<AmbienceParams>> | null | undefined,
): AmbienceParams {
  if (patch === null || patch === undefined || typeof patch !== 'object' || Array.isArray(patch)) {
    return sanitizeAmbienceParams(target, target);
  }
  const shelter = ownProp(patch, 'shelter');
  if (shelter !== undefined) target.shelter = shelter;
  const waterProximity = ownProp(patch, 'waterProximity');
  if (waterProximity !== undefined) target.waterProximity = waterProximity;
  const waterFlow = ownProp(patch, 'waterFlow');
  if (waterFlow !== undefined) target.waterFlow = waterFlow;
  const waterPan = ownProp(patch, 'waterPan');
  if (waterPan !== undefined) target.waterPan = waterPan;
  const airDensity = ownProp(patch, 'airDensity');
  if (airDensity !== undefined) target.airDensity = airDensity;
  const airThicknessM = ownProp(patch, 'airThicknessM');
  if (airThicknessM !== undefined) target.airThicknessM = airThicknessM;
  const submerged = ownProp(patch, 'submerged');
  if (submerged !== undefined) target.submerged = submerged;
  const windGain = ownProp(patch, 'windGain');
  if (windGain !== undefined) target.windGain = windGain;
  const waterGain = ownProp(patch, 'waterGain');
  if (waterGain !== undefined) target.waterGain = waterGain;
  const mono = ownProp(patch, 'mono');
  if (mono !== undefined) target.mono = mono;
  return sanitizeAmbienceParams(target, target);
}

/**
 * Relative acoustic air scaling at `heightM`: `0` in vacuum or at/above `airThicknessM`,
 * `1` at surface datum (`heightM <= 0`) for Earth-density air (`airDensity === 1`), tapering
 * smoothly upward so thin air at high altitude grows quieter.
 */
export function airDensityScale(
  airDensity: number,
  heightM: number,
  airThicknessM: number,
): number {
  if (!Number.isFinite(airDensity) || !Number.isFinite(airThicknessM)) return 0;
  if (airDensity <= 0 || airThicknessM <= 0) return 0;
  const h = Number.isFinite(heightM) ? heightM : 0;
  const altFrac = clamp01(h / airThicknessM);
  if (altFrac >= 1) return 0;
  const rem = 1 - altFrac;
  const altEnv = rem * rem * Math.exp(-altFrac * 1.4);
  const clampedDensity = Math.min(airDensity, 4);
  return altEnv * Math.sqrt(clampedDensity);
}

/** Mixes a ring seed into a deterministic non-zero unsigned 32-bit audio oscillator/noise seed. */
export function ringSeedToAudioSeed(seed: bigint | number): number {
  let x: number;
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffff_ffffn) >>> 0;
    const hi = Number((seed >> 32n) & 0xffff_ffffn) >>> 0;
    x = (lo ^ Math.imul(hi, 0x9e37_79b1)) >>> 0;
  } else {
    x = (Number.isFinite(seed) ? Math.trunc(seed) : 0) >>> 0;
  }
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb_352d) >>> 0;
  x ^= x >>> 15;
  x = Math.imul(x, 0x846c_a68b) >>> 0;
  x ^= x >>> 16;
  return x >>> 0 || 0x9e37_79b9;
}

/** Target DSP gains and filter cutoffs written in place by `computeAmbienceTargets`. */
export interface AmbienceTargets {
  windBodyGain: number;
  windBodyCutoffHz: number;
  windWhistleGain: number;
  windWhistleCutoffHz: number;
  windWhistleQ: number;
  waterGainL: number;
  waterGainR: number;
  waterCutoffHz: number;
  waterFlow: number;
  masterCutoffHz: number;
  mono: boolean;
}

export function emptyAmbienceTargets(): AmbienceTargets {
  return {
    windBodyGain: 0,
    windBodyCutoffHz: 300,
    windWhistleGain: 0,
    windWhistleCutoffHz: 800,
    windWhistleQ: 1.4,
    waterGainL: 0,
    waterGainR: 0,
    waterCutoffHz: 900,
    waterFlow: 0.2,
    masterCutoffHz: 12_000,
    mono: false,
  };
}

const AIR_MASTER_HZ = 12_000;
const SUBMERGED_MASTER_HZ = 280;
const MASTER_HZ_RATIO = AIR_MASTER_HZ / SUBMERGED_MASTER_HZ;
const QUARTER_PI = Math.PI * 0.25;

/**
 * Fills `out` with per-layer gains, filter frequencies, and constant-power stereo panning
 * (design 25-audio.md A2(a)) from listener motion and sanitized environment parameters.
 * When `windStrengthOverride` is a finite number in `[0, 1]`, it replaces the motion-derived
 * wind exposure while preserving thin-air, shelter, and submersion attenuation.
 */
export function computeAmbienceTargets(
  heightM: number,
  speedMps: number,
  params: Readonly<AmbienceParams> | null | undefined,
  out: AmbienceTargets,
  windStrengthOverride = -1,
): void {
  const src: Readonly<Partial<AmbienceParams>> =
    params !== null && typeof params === 'object' ? params : DEFAULT_AMBIENCE_PARAMS;
  const shelter = clampFinite(src.shelter, 0, 1, DEFAULT_AMBIENCE_PARAMS.shelter);
  const waterProx = clampFinite(src.waterProximity, 0, 1, DEFAULT_AMBIENCE_PARAMS.waterProximity);
  const waterFlow = clampFinite(src.waterFlow, 0, 1, DEFAULT_AMBIENCE_PARAMS.waterFlow);
  const waterPan = clampFinite(src.waterPan, -1, 1, DEFAULT_AMBIENCE_PARAMS.waterPan);
  const airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_AMBIENCE_PARAMS.airDensity);
  const airThicknessM = clampFinite(
    src.airThicknessM,
    0,
    1e7,
    DEFAULT_AMBIENCE_PARAMS.airThicknessM,
  );
  const submerged = clampFinite(src.submerged, 0, 1, DEFAULT_AMBIENCE_PARAMS.submerged);
  const windTrim = clampFinite(src.windGain, 0, 2, DEFAULT_AMBIENCE_PARAMS.windGain);
  const waterTrim = clampFinite(src.waterGain, 0, 2, DEFAULT_AMBIENCE_PARAMS.waterGain);
  const mono = Boolean(src.mono);

  const safeHeightM = Number.isFinite(heightM) ? heightM : 0;
  const safeSpeedMps = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const hasOverride = Number.isFinite(windStrengthOverride) && windStrengthOverride >= 0;
  const exposure = hasOverride
    ? clamp01(windStrengthOverride)
    : windStrength(safeHeightM, safeSpeedMps);
  const speedT = hasOverride ? exposure : clamp01(safeSpeedMps / SPEED_FULL_MPS);

  const airScale = airDensityScale(airDensity, safeHeightM, airThicknessM);
  const shelterGain = 1 - 0.82 * shelter;
  const shelterFreq = 1 - 0.72 * shelter;
  const surfaceEnv = airScale * (1 - 0.88 * submerged);
  const windScale = windTrim * surfaceEnv * shelterGain;

  out.windBodyGain = (0.04 + 0.28 * exposure * exposure) * windScale;
  out.windBodyCutoffHz = Math.max(90, (220 + 2100 * exposure) * shelterFreq);

  const whistleDrive = Math.max(0, exposure * 0.55 + speedT * 0.65 - 0.22);
  const whistleBase = Math.min(0.18, 0.14 * whistleDrive * whistleDrive);
  out.windWhistleGain = whistleBase * windScale * (1 - 0.9 * shelter);
  out.windWhistleCutoffHz = Math.max(
    260,
    (520 + 1950 * (0.4 * exposure + 0.6 * speedT)) * (1 - 0.55 * shelter),
  );
  out.windWhistleQ = 1.4 + 2.6 * speedT * (1 - shelter);

  // Water sound propagates through air above the surface or directly through water when submerged.
  const waterMedium = Math.max(airScale, submerged);
  const waterLevel =
    waterProx <= 0
      ? 0
      : (0.05 + 0.34 * waterProx * waterProx) * (0.65 + 0.55 * waterFlow) * waterTrim * waterMedium;

  if (mono) {
    const m = waterLevel * Math.SQRT1_2;
    out.waterGainL = m;
    out.waterGainR = m;
  } else {
    const angle = (waterPan + 1) * QUARTER_PI;
    const l = Math.cos(angle);
    const r = Math.sin(angle);
    out.waterGainL = l < 1e-7 ? 0 : waterLevel * l;
    out.waterGainR = r < 1e-7 ? 0 : waterLevel * r;
  }
  out.waterCutoffHz = Math.max(
    220,
    (420 + 2800 * (0.25 + 0.75 * waterFlow)) * (1 - 0.45 * shelter),
  );
  out.waterFlow = waterFlow;
  out.masterCutoffHz = SUBMERGED_MASTER_HZ * MASTER_HZ_RATIO ** (1 - submerged);
  out.mono = mono;
}
