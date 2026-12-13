import {
  computeDesertCanyonTargets,
  type DesertCanyonBiomeMode,
  type DesertCanyonSample,
  type DesertCanyonTargets,
} from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import { DESERT_CANYON_VACUUM_DENSITY, WATER_ACOUSTICS_SUBMERGED_ALT_M } from './thresholds.ts';

/** Default base gain for `desert-canyon` (singing sand dunes, aeolian rock-slot flutes, salt-crust crackle & saltation). */
export const AUDIO_DIRECTOR_DESERT_BASE_GAIN = 0.16;

/** Live status snapshot for the `desert-canyon` AudioWorklet bridge. */
export interface AudioDirectorDesertStatus {
  readonly active: boolean;
  readonly biomeMode: DesertCanyonBiomeMode;
  readonly singingDune: number;
  readonly canyonWhistle: number;
  readonly saltCrackle: number;
  readonly sandSaltation: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

export interface BuildDesertCanyonInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windSpeedMps: number;
  readonly daylight: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pluggable arid generator (`desert-dunes-v1` dune-rich, `canyon-rift-v1`/
 * `mesa-buttes-v1`/`badlands-hoodoos-v1` canyon-rich, `salt-flats-v1` salar-rich, all non-arid
 * generators strictly silent), wind/daylight, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into a `DesertCanyonSample`.
 */
export function buildDesertCanyonSample(input: BuildDesertCanyonInput): DesertCanyonSample {
  const spec = input.spec;
  const rawGen = (spec as { generator?: unknown } | null | undefined)?.generator;
  const generatorId = typeof rawGen === 'string' && rawGen.length > 0 ? rawGen : 'ring-v1';
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= DESERT_CANYON_VACUUM_DENSITY ? 0 : airDensity;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const bands =
    typeof spec?.bands === 'number' && Number.isFinite(spec.bands) && spec.bands >= 0
      ? Math.min(24, Math.floor(spec.bands))
      : 0;
  const circ =
    typeof spec?.circumferenceM === 'number' &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0
      ? spec.circumferenceM
      : 0;
  const rawS = input.pos ? absS(input.pos) : 0;
  const sNorm = circ > 0 && Number.isFinite(rawS) ? (((rawS % circ) + circ) % circ) / circ : 0;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  let duneProximity = 0;
  let slotEnclosure = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (generatorId === 'desert-dunes-v1') {
      duneProximity = 0.88;
      slotEnclosure = 0.25;
    } else if (generatorId === 'canyon-rift-v1' || generatorId === 'badlands-hoodoos-v1') {
      duneProximity = 0.22;
      slotEnclosure = 0.78;
    } else if (generatorId === 'mesa-buttes-v1') {
      duneProximity = 0.28;
      slotEnclosure = 0.62;
    } else if (generatorId === 'salt-flats-v1') {
      duneProximity = 0.1;
      slotEnclosure = 0.18;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps)
      ? Math.max(0, Math.min(60, input.windSpeedMps))
      : 0,
    sunIntensity: clamp01(input.daylight),
    duneProximity,
    slotEnclosure,
    submerged,
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5a17_d04e),
  };
}

/** Resolves live `AudioDirectorDesertStatus` from a `DesertCanyonSample` and active flag. */
export function resolveAudioDirectorDesertStatus(
  active: boolean,
  sample: Readonly<DesertCanyonSample>,
  precomputed?: Readonly<DesertCanyonTargets> | null,
): AudioDirectorDesertStatus {
  const t = precomputed ?? computeDesertCanyonTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    singingDune: t.singingDune,
    canyonWhistle: t.canyonWhistle,
    saltCrackle: t.saltCrackle,
    sandSaltation: t.sandSaltation,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorDesertStatus(
  active: boolean,
  sample: Readonly<DesertCanyonSample>,
  precomputed?: Readonly<DesertCanyonTargets> | null,
): AudioDirectorDesertStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      singingDune: precomputed.singingDune,
      canyonWhistle: precomputed.canyonWhistle,
      saltCrackle: precomputed.saltCrackle,
      sandSaltation: precomputed.sandSaltation,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    singingDune: 0,
    canyonWhistle: 0,
    saltCrackle: 0,
    sandSaltation: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}
