// Pure types, stratospheric thinning & vacuum-honesty gating, and deterministic target mapper
// for `SoaringWindProcessor` (`arcward-soaring-wind`, 26th procedural AudioWorklet, M2/M6).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const SOARING_WIND_PROCESSOR_NAME = 'arcward-soaring-wind';
export const SOARING_WIND_VACUUM_DENSITY = 0.005;
export const SOARING_WIND_MAX_GUSTS = 4;

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeSoaringWindSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5c2b_7a19,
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

export interface SoaringWindSample {
  /** True airspeed in m/s (`0..600`). */
  airspeedMps: number;
  /** Altitude above terrain/datum in metres (`0..60_000`) driving stratospheric thinning. */
  altitudeM: number;
  /** Ambient exterior atmospheric density (`<= 0.005` is hard vacuum -> exact `0.0000`). */
  airDensity: number;
  /** Normalized thermal updraft lift strength `[0, 1]`. */
  thermalLift: number;
  /** Normalized cloud-deck moisture / mist density `[0, 1]`. */
  cloudMoisture: number;
  /** Craft bank angle in radians (`[-1.4, 1.4]`) panning wing-whistle asymmetrically. */
  bankRad: number;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type SoaringWindSampleInput = Omit<Partial<SoaringWindSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_SOARING_WIND_SAMPLE: Readonly<SoaringWindSample> = {
  airspeedMps: 0,
  altitudeM: 0,
  airDensity: 1,
  thermalLift: 0,
  cloudMoisture: 0,
  bankRad: 0,
  gain: 0.7,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5c2b_7a19,
};

export interface SoaringWindTargets {
  readonly active: boolean;
  /** Effective atmospheric conduction factor after stratospheric altitude thinning (`0` in vacuum). */
  readonly effectiveDensity: number;
  /** True in hard vacuum (`effectiveDensity <= 0`). */
  readonly vacuumSilent: boolean;
  readonly wingWhistle: number;
  readonly wingWhistleHz: number;
  readonly thermalSwell: number;
  readonly thermalHz: number;
  readonly cloudFlutter: number;
  readonly cloudHz: number;
  readonly bankPan: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface SoaringWindStats {
  readonly blocks: number;
  readonly activeGusts: number;
  readonly gustCount: number;
  readonly whistleEnv: number;
  readonly thermalEnv: number;
  readonly cloudEnv: number;
  readonly peakAbs: number;
}

export function emptySoaringWindSample(): SoaringWindSample {
  return { ...DEFAULT_SOARING_WIND_SAMPLE };
}

export function sanitizeSoaringWindSample(
  input: Readonly<SoaringWindSampleInput> | null | undefined,
  out: SoaringWindSample,
): SoaringWindSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_SOARING_WIND_SAMPLE;
  out.airspeedMps = clampFinite(src.airspeedMps, 0, 600, DEFAULT_SOARING_WIND_SAMPLE.airspeedMps);
  out.altitudeM = clampFinite(src.altitudeM, 0, 60_000, DEFAULT_SOARING_WIND_SAMPLE.altitudeM);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_SOARING_WIND_SAMPLE.airDensity);
  out.thermalLift = clampFinite(src.thermalLift, 0, 1, DEFAULT_SOARING_WIND_SAMPLE.thermalLift);
  out.cloudMoisture = clampFinite(
    src.cloudMoisture,
    0,
    1,
    DEFAULT_SOARING_WIND_SAMPLE.cloudMoisture,
  );
  out.bankRad = clampFinite(src.bankRad, -1.4, 1.4, DEFAULT_SOARING_WIND_SAMPLE.bankRad);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_SOARING_WIND_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeSoaringWindSeed(src.seed, DEFAULT_SOARING_WIND_SAMPLE.seed);
  return out;
}

export function mergeSoaringWindSample(
  target: SoaringWindSample,
  patch: Readonly<SoaringWindSampleInput> | null | undefined,
): SoaringWindSample {
  if (patch && typeof patch === 'object') {
    if (patch.airspeedMps !== undefined) target.airspeedMps = patch.airspeedMps;
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.thermalLift !== undefined) target.thermalLift = patch.thermalLift;
    if (patch.cloudMoisture !== undefined) target.cloudMoisture = patch.cloudMoisture;
    if (patch.bankRad !== undefined) target.bankRad = patch.bankRad;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeSoaringWindSeed(patch.seed, target.seed);
    }
  }
  return sanitizeSoaringWindSample(target, target);
}

/**
 * Pure deterministic target mapper converting live flight airspeed, altitude, air density,
 * thermal updrafts, cloud moisture & bank angle into smooth DSP targets.
 * Guarantees exact `0` targets in vacuum (`airDensity <= 0.005` or altitude `>= 32 km`).
 */
export function computeSoaringWindTargets(sample: Readonly<SoaringWindSample>): SoaringWindTargets {
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const altitudeM = clampFinite(sample.altitudeM, 0, 60_000, 0);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);
  const reducedMotion = Boolean(sample.reducedMotion);
  const monoAudio = Boolean(sample.monoAudio);

  // Smooth exponential stratospheric roll-off (`H = 8_500 m`) cutting smoothly to 0 above 30 km.
  const stratFade =
    altitudeM >= 32_000
      ? 0
      : altitudeM <= 18_000
        ? Math.exp(-altitudeM / 12_000)
        : Math.exp(-altitudeM / 12_000) * clamp01((32_000 - altitudeM) / 14_000);
  const rawEffDensity = airDensity <= SOARING_WIND_VACUUM_DENSITY ? 0 : airDensity * stratFade;
  const effectiveDensity = rawEffDensity <= SOARING_WIND_VACUUM_DENSITY ? 0 : rawEffDensity;
  const vacuumSilent = effectiveDensity <= 0;

  if (vacuumSilent || masterGain <= 1e-4) {
    return {
      active: false,
      effectiveDensity: 0,
      vacuumSilent,
      wingWhistle: 0,
      wingWhistleHz: 340,
      thermalSwell: 0,
      thermalHz: 115,
      cloudFlutter: 0,
      cloudHz: 1_100,
      bankPan: 0,
      masterGain,
      reducedMotion,
      monoAudio,
    };
  }

  const speedMps = clampFinite(sample.airspeedMps, 0, 600, 0);
  const thermalLift = clamp01(sample.thermalLift);
  const cloudMoisture = clamp01(sample.cloudMoisture);
  const bankRad = clampFinite(sample.bankRad, -1.4, 1.4, 0);

  // Density scaling saturates gently above 1 atm while fading smoothly toward vacuum.
  const densityGain = Math.min(1.25, Math.sqrt(effectiveDensity));
  const speedNorm = speedMps <= 1.5 ? 0 : clamp01((speedMps - 1.5) / 140);
  const highSpeedCurve = speedNorm * Math.sqrt(speedNorm);

  const wingWhistle = clamp01(highSpeedCurve * densityGain * 0.85);
  const wingWhistleHz = 320 + clamp01(speedMps / 180) * 1_630;

  const thermalSwell = clamp01(thermalLift * densityGain * (0.35 + 0.65 * clamp01(speedMps / 40)));
  const thermalHz = 95 + thermalLift * 145;

  const cloudFlutter = clamp01(
    cloudMoisture * densityGain * (0.25 + 0.75 * clamp01(speedMps / 50)),
  );
  const cloudHz = 900 + clamp01(speedMps / 150) * 1_500;

  const bankPan = monoAudio ? 0 : clampFinite(bankRad * 0.48, -0.65, 0.65, 0);
  const active = wingWhistle > 1e-4 || thermalSwell > 1e-4 || cloudFlutter > 1e-4;

  return {
    active,
    effectiveDensity,
    vacuumSilent: false,
    wingWhistle,
    wingWhistleHz,
    thermalSwell,
    thermalHz,
    cloudFlutter,
    cloudHz,
    bankPan,
    masterGain,
    reducedMotion,
    monoAudio,
  };
}
