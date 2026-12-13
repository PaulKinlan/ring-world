import {
  computeTransitMaglevTargets,
  type TransitMaglevLineMode,
  type TransitMaglevSample,
  type TransitMaglevTargets,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { clamp01, ringSpecSeedUint32 } from './shared.ts';
import { TRANSIT_MAGLEV_VACUUM_DENSITY } from './thresholds.ts';

function isTransitMaglevLineMode(v: unknown): v is TransitMaglevLineMode {
  return v === 'under-floor-tube' || v === 'rim-wall';
}

/** Default base gain for `maglev-transit` (M4 maglev coil hum, under-floor tube pass-by & rim wind shear). */
export const AUDIO_DIRECTOR_MAGLEV_BASE_GAIN = 0.25;

/** Live status snapshot for the `maglev-transit` M4 maglev & under-floor tube AudioWorklet bridge. */
export interface AudioDirectorMaglevStatus {
  readonly active: boolean;
  readonly lineMode: TransitMaglevLineMode;
  readonly speedMps: number;
  readonly braking: number;
  readonly cabinPressurized: boolean;
  readonly airDensity: number;
  readonly coilHum: number;
  readonly coilHz: number;
  readonly tubeWhoosh: number;
  readonly rimWindShear: number;
  readonly bulkheadRateHz: number;
  readonly brakeWhine: number;
}

export interface BuildTransitMaglevInput {
  readonly spec: RingSpec | null | undefined;
  readonly lineMode?: TransitMaglevLineMode | null;
  readonly speedMps?: number;
  readonly braking?: number;
  readonly bulkheadSpacingM?: number;
  readonly cabinPressurized?: boolean;
  readonly pan?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec & M4 `arcward:transit-ride` telemetry into a `TransitMaglevSample`
 * (enforcing pressurized interior conduction in vacuum with exact `0` exterior rim wind shear).
 */
export function buildTransitMaglevSample(input: BuildTransitMaglevInput): TransitMaglevSample {
  const spec = input.spec;
  const rawDensity = spec?.atmosphere?.density;
  const specDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = specDensity <= TRANSIT_MAGLEV_VACUUM_DENSITY ? 0 : specDensity;

  return {
    lineMode: isTransitMaglevLineMode(input.lineMode) ? input.lineMode : 'under-floor-tube',
    speedMps:
      typeof input.speedMps === 'number' && Number.isFinite(input.speedMps)
        ? Math.max(0, Math.min(2_000, input.speedMps))
        : 0,
    braking: clamp01(input.braking ?? 0),
    bulkheadSpacingM:
      typeof input.bulkheadSpacingM === 'number' && Number.isFinite(input.bulkheadSpacingM)
        ? Math.max(20, Math.min(1_000, input.bulkheadSpacingM))
        : 120,
    cabinPressurized: input.cabinPressurized !== undefined ? Boolean(input.cabinPressurized) : true,
    airDensity: safeAirDensity,
    pan:
      typeof input.pan === 'number' && Number.isFinite(input.pan)
        ? Math.max(-1, Math.min(1, input.pan))
        : 0,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x4d61_6734),
  };
}

/** Resolves live `AudioDirectorMaglevStatus` from a `TransitMaglevSample` and active flag. */
export function resolveAudioDirectorMaglevStatus(
  active: boolean,
  sample: Readonly<TransitMaglevSample>,
  precomputed?: Readonly<TransitMaglevTargets> | null,
): AudioDirectorMaglevStatus {
  const t = precomputed ?? computeTransitMaglevTargets(sample);
  return {
    active,
    lineMode: sample.lineMode,
    speedMps: sample.speedMps,
    braking: sample.braking,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    coilHum: t.coilHum,
    coilHz: t.coilHz,
    tubeWhoosh: t.tubeWhoosh,
    rimWindShear: t.rimWindShear,
    bulkheadRateHz: t.bulkheadRateHz,
    brakeWhine: t.brakeWhine,
  };
}

export function formatAudioDirectorMaglevStatus(
  active: boolean,
  sample: Readonly<TransitMaglevSample>,
  precomputed?: Readonly<TransitMaglevTargets> | null,
): AudioDirectorMaglevStatus {
  if (precomputed) {
    return {
      active,
      lineMode: sample.lineMode,
      speedMps: sample.speedMps,
      braking: sample.braking,
      cabinPressurized: sample.cabinPressurized,
      airDensity: sample.airDensity,
      coilHum: precomputed.coilHum,
      coilHz: precomputed.coilHz,
      tubeWhoosh: precomputed.tubeWhoosh,
      rimWindShear: precomputed.rimWindShear,
      bulkheadRateHz: precomputed.bulkheadRateHz,
      brakeWhine: precomputed.brakeWhine,
    };
  }
  return {
    active,
    lineMode: sample.lineMode,
    speedMps: sample.speedMps,
    braking: sample.braking,
    cabinPressurized: sample.cabinPressurized,
    airDensity: sample.airDensity,
    coilHum: 0,
    coilHz: 0,
    tubeWhoosh: 0,
    rimWindShear: 0,
    bulkheadRateHz: 0,
    brakeWhine: 0,
  };
}
