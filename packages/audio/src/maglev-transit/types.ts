// Pure types, vacuum/zero-speed honesty & deterministic target mapper for
// `TransitMaglevProcessor` (`arcward-transit-maglev`, M4 Under-Floor Tube & Rim-Wall Maglev DSP).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const TRANSIT_MAGLEV_PROCESSOR_NAME = 'arcward-transit-maglev';
export const TRANSIT_MAGLEV_VACUUM_DENSITY = 0.005;
export const TRANSIT_MAGLEV_MIN_SPEED_MPS = 0.25;
export const TRANSIT_MAGLEV_MAX_DETENTS = 4;

export type TransitMaglevLineMode = 'under-floor-tube' | 'rim-wall';

export function isTransitMaglevLineMode(v: unknown): v is TransitMaglevLineMode {
  return v === 'under-floor-tube' || v === 'rim-wall';
}

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeTransitMaglevSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x4d61_6734,
): number {
  if (typeof raw === 'bigint') {
    return Number(BigInt.asUintN(32, raw)) >>> 0 || fallback;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >>> 0 || fallback;
  }
  if (typeof raw === 'string' && raw.length > 0) {
    let h = 2_166_136_261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16_777_619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

export interface TransitMaglevSample {
  /** Transit corridor kind (`under-floor-tube` vs open `rim-wall` track). */
  lineMode: TransitMaglevLineMode;
  /** Instantaneous carriage velocity in metres/second (`<= 0.25` -> silent). */
  speedMps: number;
  /** Normalized regenerative braking intensity `[0, 1]` on station approach. */
  braking: number;
  /** Spacing (metres) between tube bulkhead ribs / rim pylons driving pass-by pulse rate. */
  bulkheadSpacingM: number;
  /** True when the carriage interior is pressurized (conducts coil hum & interior resonance in vacuum). */
  cabinPressurized: boolean;
  /** Exterior atmospheric density (`<= 0.005` is hard vacuum -> exact 0 exterior wind shear). */
  airDensity: number;
  /** Stereo directional bias `[-1, 1]` for approaching station chime / rail sway. */
  pan: number;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type TransitMaglevSampleInput = Omit<Partial<TransitMaglevSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_TRANSIT_MAGLEV_SAMPLE: Readonly<TransitMaglevSample> = {
  lineMode: 'under-floor-tube',
  speedMps: 0,
  braking: 0,
  bulkheadSpacingM: 120,
  cabinPressurized: true,
  airDensity: 1,
  pan: 0,
  gain: 0.72,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x4d61_6734,
};

export interface TransitMaglevTargets {
  readonly active: boolean;
  readonly canConduct: boolean;
  readonly coilHum: number;
  readonly coilHz: number;
  readonly tubeWhoosh: number;
  readonly rimWindShear: number;
  readonly bulkheadRateHz: number;
  readonly brakeWhine: number;
  readonly pan: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface TransitMaglevStats {
  readonly blocks: number;
  readonly activeDetents: number;
  readonly detentCount: number;
  readonly coilEnv: number;
  readonly tubeEnv: number;
  readonly rimEnv: number;
  readonly peakAbs: number;
}

export function emptyTransitMaglevSample(): TransitMaglevSample {
  return { ...DEFAULT_TRANSIT_MAGLEV_SAMPLE };
}

export function sanitizeTransitMaglevSample(
  input: Readonly<TransitMaglevSampleInput> | null | undefined,
  out: TransitMaglevSample,
): TransitMaglevSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_TRANSIT_MAGLEV_SAMPLE;
  out.lineMode = isTransitMaglevLineMode(src.lineMode)
    ? src.lineMode
    : DEFAULT_TRANSIT_MAGLEV_SAMPLE.lineMode;
  out.speedMps = clampFinite(src.speedMps, 0, 2_000, DEFAULT_TRANSIT_MAGLEV_SAMPLE.speedMps);
  out.braking = clampFinite(src.braking, 0, 1, DEFAULT_TRANSIT_MAGLEV_SAMPLE.braking);
  out.bulkheadSpacingM = clampFinite(
    src.bulkheadSpacingM,
    20,
    1_000,
    DEFAULT_TRANSIT_MAGLEV_SAMPLE.bulkheadSpacingM,
  );
  out.cabinPressurized = Boolean(
    src.cabinPressurized ?? DEFAULT_TRANSIT_MAGLEV_SAMPLE.cabinPressurized,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_TRANSIT_MAGLEV_SAMPLE.airDensity);
  out.pan = clampFinite(src.pan, -1, 1, DEFAULT_TRANSIT_MAGLEV_SAMPLE.pan);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_TRANSIT_MAGLEV_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeTransitMaglevSeed(src.seed, DEFAULT_TRANSIT_MAGLEV_SAMPLE.seed);
  return out;
}

export function mergeTransitMaglevSample(
  target: TransitMaglevSample,
  patch: Readonly<TransitMaglevSampleInput> | null | undefined,
): TransitMaglevSample {
  if (patch && typeof patch === 'object') {
    if (patch.lineMode !== undefined) target.lineMode = patch.lineMode;
    if (patch.speedMps !== undefined) target.speedMps = patch.speedMps;
    if (patch.braking !== undefined) target.braking = patch.braking;
    if (patch.bulkheadSpacingM !== undefined) target.bulkheadSpacingM = patch.bulkheadSpacingM;
    if (patch.cabinPressurized !== undefined) target.cabinPressurized = patch.cabinPressurized;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.pan !== undefined) target.pan = patch.pan;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeTransitMaglevSeed(patch.seed, target.seed);
    }
  }
  return sanitizeTransitMaglevSample(target, target);
}

/**
 * Pure deterministic target mapper for M4 Maglev & Under-Floor Tube Transit DSP:
 * 1) Velocity-coupled sub-bass magnetic levitation coil hum (`48 -> 210 Hz`)
 * 2) Under-floor tube tunnel resonance & periodic bulkhead pass-by whoosh
 * 3) Open rim-wall high-speed aerodynamic wind shear (strictly `0` in vacuum)
 * 4) Regenerative braking deceleration whine
 *
 * Enforces strict zero-speed (`<= 0.25 m/s`) and unpressurized vacuum (`!cabinPressurized && airDensity <= 0.005`) silence.
 */
export function computeTransitMaglevTargets(
  rawSample: Readonly<TransitMaglevSampleInput> | null | undefined,
): TransitMaglevTargets {
  const s = sanitizeTransitMaglevSample(rawSample, emptyTransitMaglevSample());
  const hasExteriorAir = s.airDensity > TRANSIT_MAGLEV_VACUUM_DENSITY;
  const canConduct = s.cabinPressurized || hasExteriorAir;
  const speedNorm = clamp01(s.speedMps / 600);
  const coilHz = 48 + speedNorm * 162;
  // Cap WCAG-safe periodic bulkhead pulse modulation strictly <= 2.4 Hz (never photosensitive/flashing audio rate).
  const rawBulkheadRate = s.speedMps / Math.max(20, s.bulkheadSpacingM);
  const bulkheadRateHz = Math.min(2.4, Math.max(0.15, rawBulkheadRate));

  if (!canConduct || s.speedMps <= TRANSIT_MAGLEV_MIN_SPEED_MPS || s.gain <= 0) {
    return {
      active: false,
      canConduct,
      coilHum: 0,
      coilHz,
      tubeWhoosh: 0,
      rimWindShear: 0,
      bulkheadRateHz,
      brakeWhine: 0,
      pan: s.pan,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const motionScale = s.reducedMotion ? 0.65 : 1;
  const airScale = hasExteriorAir ? clamp01(0.4 + 0.6 * Math.min(2, s.airDensity)) : 0;
  const conductScale = s.cabinPressurized ? 1 : airScale;

  const coilHum = clamp01((0.18 + 0.82 * Math.sqrt(speedNorm)) * conductScale * motionScale);
  const tubeWhoosh =
    s.lineMode === 'under-floor-tube'
      ? clamp01(speedNorm * (s.cabinPressurized ? 0.92 : airScale) * motionScale)
      : 0;
  const rimWindShear =
    s.lineMode === 'rim-wall' && hasExteriorAir ? clamp01(speedNorm * airScale * motionScale) : 0;
  const brakeWhine =
    s.braking > 0.02 ? clamp01(s.braking * Math.sqrt(speedNorm) * conductScale * motionScale) : 0;

  const active = coilHum > 1e-4 || tubeWhoosh > 1e-4 || rimWindShear > 1e-4 || brakeWhine > 1e-4;

  return {
    active,
    canConduct,
    coilHum,
    coilHz,
    tubeWhoosh,
    rimWindShear,
    bulkheadRateHz,
    brakeWhine,
    pan: s.pan,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
