import {
  computeSoaringWindTargets,
  type SoaringWindSample,
  type SoaringWindTargets,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { clamp01, ringSpecSeedUint32 } from './shared.ts';
import { SOARING_WIND_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `soaring-wind` (M2/M6 airspeed wing-whistle, thermal updraft swell & cloud flutter). */
export const AUDIO_DIRECTOR_SOARING_WIND_BASE_GAIN = 0.16;

/** Live status snapshot for the `soaring-wind` M2/M6 atmospheric flight & thermal AudioWorklet bridge. */
export interface AudioDirectorSoaringWindStatus {
  readonly active: boolean;
  readonly airspeedMps: number;
  readonly altitudeM: number;
  readonly airDensity: number;
  readonly effectiveDensity: number;
  readonly vacuumSilent: boolean;
  readonly thermalLift: number;
  readonly cloudMoisture: number;
  readonly bankRad: number;
  readonly wingWhistle: number;
  readonly wingWhistleHz: number;
  readonly thermalSwell: number;
  readonly cloudFlutter: number;
}

export interface BuildSoaringWindSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly airborne: boolean;
  readonly airspeedMps: number;
  readonly altitudeM: number;
  readonly craftAirDensity?: number | null;
  readonly verticalSpeedMps?: number;
  readonly daylight?: number;
  readonly stormIntensity?: number;
  readonly explicitThermalLift?: number | null;
  readonly explicitCloudMoisture?: number | null;
  readonly bankRad?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, craft flight envelope, altitude, weather humidity & a11y mix into a
 * vacuum-honest `SoaringWindSample` (strictly `0` on airless rings, above `32 km` exosphere,
 * or while grounded on foot).
 */
export function buildSoaringWindSample(input: BuildSoaringWindSampleInput): SoaringWindSample {
  const spec = input.spec;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const craftDensity =
    typeof input.craftAirDensity === 'number' && Number.isFinite(input.craftAirDensity)
      ? Math.max(0, Math.min(4, input.craftAirDensity))
      : specAirDensity;
  const airDensity =
    specAirDensity <= SOARING_WIND_VACUUM_DENSITY ? 0 : Math.min(specAirDensity, craftDensity);
  const altitudeM =
    typeof input.altitudeM === 'number' && Number.isFinite(input.altitudeM)
      ? Math.max(0, Math.min(60_000, input.altitudeM))
      : 0;
  const airborne = Boolean(input.airborne);
  const airspeedMps =
    airborne && typeof input.airspeedMps === 'number' && Number.isFinite(input.airspeedMps)
      ? Math.max(0, Math.min(600, input.airspeedMps))
      : 0;

  let thermalLift = 0;
  if (airborne && airDensity > SOARING_WIND_VACUUM_DENSITY) {
    if (
      typeof input.explicitThermalLift === 'number' &&
      Number.isFinite(input.explicitThermalLift)
    ) {
      thermalLift = clamp01(input.explicitThermalLift);
    } else {
      const climb =
        typeof input.verticalSpeedMps === 'number' && Number.isFinite(input.verticalSpeedMps)
          ? Math.max(0, input.verticalSpeedMps - 1.2) / 14
          : 0;
      const sunFactor =
        typeof input.daylight === 'number' && Number.isFinite(input.daylight)
          ? 0.35 + 0.65 * clamp01(input.daylight)
          : 0.7;
      thermalLift = clamp01(climb * sunFactor);
    }
  }

  let cloudMoisture = 0;
  if (airborne && airDensity > SOARING_WIND_VACUUM_DENSITY) {
    if (
      typeof input.explicitCloudMoisture === 'number' &&
      Number.isFinite(input.explicitCloudMoisture)
    ) {
      cloudMoisture = clamp01(input.explicitCloudMoisture);
    } else if (altitudeM >= 750 && altitudeM <= 4_800) {
      const bandWeight =
        altitudeM < 1_400
          ? (altitudeM - 750) / 650
          : altitudeM > 3_800
            ? (4_800 - altitudeM) / 1_000
            : 1;
      const humid =
        typeof input.stormIntensity === 'number' && Number.isFinite(input.stormIntensity)
          ? 0.25 + 0.75 * clamp01(input.stormIntensity)
          : 0.3;
      cloudMoisture = clamp01(bandWeight * humid);
    }
  }

  const bankRad =
    airborne && typeof input.bankRad === 'number' && Number.isFinite(input.bankRad)
      ? Math.max(-1.4, Math.min(1.4, input.bankRad))
      : 0;

  return {
    airspeedMps,
    altitudeM,
    airDensity,
    thermalLift,
    cloudMoisture,
    bankRad,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5c2b_7a19),
  };
}

/** Resolves live `AudioDirectorSoaringWindStatus` from a `SoaringWindSample` and active flag. */
export function resolveAudioDirectorSoaringWindStatus(
  active: boolean,
  sample: Readonly<SoaringWindSample>,
  precomputed?: Readonly<SoaringWindTargets> | null,
): AudioDirectorSoaringWindStatus {
  const t = precomputed ?? computeSoaringWindTargets(sample);
  return {
    active,
    airspeedMps: sample.airspeedMps,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    effectiveDensity: t.effectiveDensity,
    vacuumSilent: t.vacuumSilent,
    thermalLift: sample.thermalLift,
    cloudMoisture: sample.cloudMoisture,
    bankRad: sample.bankRad,
    wingWhistle: t.wingWhistle,
    wingWhistleHz: t.wingWhistleHz,
    thermalSwell: t.thermalSwell,
    cloudFlutter: t.cloudFlutter,
  };
}

export function formatAudioDirectorSoaringWindStatus(
  active: boolean,
  sample: Readonly<SoaringWindSample>,
  precomputed?: Readonly<SoaringWindTargets> | null,
): AudioDirectorSoaringWindStatus {
  if (precomputed) {
    return {
      active,
      airspeedMps: sample.airspeedMps,
      altitudeM: sample.altitudeM,
      airDensity: sample.airDensity,
      effectiveDensity: precomputed.effectiveDensity,
      vacuumSilent: precomputed.vacuumSilent,
      thermalLift: sample.thermalLift,
      cloudMoisture: sample.cloudMoisture,
      bankRad: sample.bankRad,
      wingWhistle: precomputed.wingWhistle,
      wingWhistleHz: precomputed.wingWhistleHz,
      thermalSwell: precomputed.thermalSwell,
      cloudFlutter: precomputed.cloudFlutter,
    };
  }
  return {
    active,
    airspeedMps: sample.airspeedMps,
    altitudeM: sample.altitudeM,
    airDensity: sample.airDensity,
    effectiveDensity: 0,
    vacuumSilent: sample.airDensity <= SOARING_WIND_VACUUM_DENSITY,
    thermalLift: sample.thermalLift,
    cloudMoisture: sample.cloudMoisture,
    bankRad: sample.bankRad,
    wingWhistle: 0,
    wingWhistleHz: 0,
    thermalSwell: 0,
    cloudFlutter: 0,
  };
}
