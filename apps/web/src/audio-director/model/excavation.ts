import {
  computeExcavationBedTargets,
  type ExcavationBedSample,
  type ExcavationBedTargets,
  type ExcavationStratum,
} from '@arcward/audio';
import type { RingSpec } from '@arcward/core';
import { clamp01, ringSpecSeedUint32 } from './shared.ts';
import { EXCAVATION_BED_VACUUM_DENSITY } from './thresholds.ts';

function isExcavationStratum(v: unknown): v is ExcavationStratum {
  return v === 'soil' || v === 'basalt' || v === 'calcite' || v === 'builderAlloy';
}

/** Default base gain for `excavation-bed` (M5 stratum excavation crunch, builder-alloy resonance & Option B glass guard). */
export const AUDIO_DIRECTOR_EXCAVATION_BASE_GAIN = 0.25;

/** Elapsed time (ms) after last dig yield before continuous excavation bed settles back to 0.0000 idle silence. */
export const EXCAVATION_ACTIVITY_DECAY_MS = 1_800;

/** Live status snapshot for the `excavation-bed` M5 stratum excavation & Option B glass-guard AudioWorklet bridge. */
export interface AudioDirectorExcavationStatus {
  readonly active: boolean;
  readonly stratum: ExcavationStratum;
  readonly digIntensity: number;
  readonly depthM: number;
  readonly airDensity: number;
  readonly inVacuum: boolean;
  readonly surfaceCrunch: number;
  readonly crunchHz: number;
  readonly airborneDust: number;
  readonly solidConduct: number;
  readonly alloyShimmer: number;
}

/** Normalizes live web digging stratum tokens (`'builder-alloy'` -> `'builderAlloy'`) into `ExcavationStratum`. */
export function normalizeDigStratum(raw: unknown): ExcavationStratum {
  if (isExcavationStratum(raw)) return raw;
  if (typeof raw === 'string') {
    const token = raw.trim().toLowerCase();
    if (token === 'builder-alloy' || token === 'builderalloy' || token === 'alloy') {
      return 'builderAlloy';
    }
    if (token === 'basalt') return 'basalt';
    if (token === 'calcite') return 'calcite';
  }
  return 'soil';
}

export interface BuildExcavationBedSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly stratum: unknown;
  readonly digIntensity: number;
  readonly depthM: number;
  readonly pan?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, excavation stratum, depth & a11y mix into a vacuum-honest
 * `ExcavationBedSample` (muting airborne dust scatter in vacuum while preserving
 * attenuated solid-conducted tool vibration when actively excavating).
 */
export function buildExcavationBedSample(
  input: BuildExcavationBedSampleInput,
): ExcavationBedSample {
  const spec = input.spec;
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = specAirDensity <= EXCAVATION_BED_VACUUM_DENSITY ? 0 : specAirDensity;
  const digIntensity =
    typeof input.digIntensity === 'number' && Number.isFinite(input.digIntensity)
      ? clamp01(input.digIntensity)
      : 0;
  const depthM =
    typeof input.depthM === 'number' && Number.isFinite(input.depthM)
      ? Math.max(0, Math.min(200, input.depthM))
      : 0;
  const pan =
    typeof input.pan === 'number' && Number.isFinite(input.pan)
      ? Math.max(-1, Math.min(1, input.pan))
      : 0;

  return {
    stratum: normalizeDigStratum(input.stratum),
    digIntensity,
    depthM,
    airDensity,
    pan,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3e71_a4b5),
  };
}

/** Resolves live `AudioDirectorExcavationStatus` from an `ExcavationBedSample` and active flag. */
export function resolveAudioDirectorExcavationStatus(
  active: boolean,
  sample: Readonly<ExcavationBedSample>,
  precomputed?: Readonly<ExcavationBedTargets> | null,
): AudioDirectorExcavationStatus {
  const t = precomputed ?? computeExcavationBedTargets(sample);
  return {
    active,
    stratum: sample.stratum,
    digIntensity: sample.digIntensity,
    depthM: sample.depthM,
    airDensity: sample.airDensity,
    inVacuum: t.inVacuum,
    surfaceCrunch: t.surfaceCrunch,
    crunchHz: t.crunchHz,
    airborneDust: t.airborneDust,
    solidConduct: t.solidConduct,
    alloyShimmer: t.alloyShimmer,
  };
}

export function formatAudioDirectorExcavationStatus(
  active: boolean,
  sample: Readonly<ExcavationBedSample>,
  precomputed?: Readonly<ExcavationBedTargets> | null,
): AudioDirectorExcavationStatus {
  if (precomputed) {
    return {
      active,
      stratum: sample.stratum,
      digIntensity: sample.digIntensity,
      depthM: sample.depthM,
      airDensity: sample.airDensity,
      inVacuum: precomputed.inVacuum,
      surfaceCrunch: precomputed.surfaceCrunch,
      crunchHz: precomputed.crunchHz,
      airborneDust: precomputed.airborneDust,
      solidConduct: precomputed.solidConduct,
      alloyShimmer: precomputed.alloyShimmer,
    };
  }
  return {
    active,
    stratum: sample.stratum,
    digIntensity: sample.digIntensity,
    depthM: sample.depthM,
    airDensity: sample.airDensity,
    inVacuum: sample.airDensity <= EXCAVATION_BED_VACUUM_DENSITY,
    surfaceCrunch: 0,
    crunchHz: 0,
    airborneDust: 0,
    solidConduct: 0,
    alloyShimmer: 0,
  };
}
