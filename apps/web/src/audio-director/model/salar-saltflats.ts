import {
  computeSalarSaltflatsTargets,
  type SalarSaltflatsMode,
  type SalarSaltflatsSample,
  type SalarSaltflatsTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBSkylightWindow, ringSpecSeedUint32 } from './shared.ts';
import { SALAR_SALTFLATS_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `salar-saltflats` (halite crust shimmer, mirror-basin refraction hum, crackles & brine chimes). */
export const AUDIO_DIRECTOR_SALAR_SALTFLATS_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic salar arrival halite-crust thermal crackle bursts. */
export const AUDIO_DIRECTOR_SALAR_CRACKLE_COOLDOWN_MS = 18_000;

/** Live status snapshot for the `salar-saltflats` M3/M6 Salar Salt Flats AudioWorklet bridge. */
export interface AudioDirectorSalarSaltflatsStatus {
  readonly active: boolean;
  readonly mode: SalarSaltflatsMode;
  readonly salarPresence: number;
  readonly solarHeat: number;
  readonly windSpeedMps: number;
  readonly brineFilm: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly shimmerLevel: number;
  readonly humLevel: number;
  readonly crackleRateHz: number;
  readonly chimeRateHz: number;
}

export interface BuildSalarSaltflatsSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly groundH: number;
  readonly aglM: number;
  readonly heightM: number;
  readonly daylight: number;
  readonly windSpeedMps: number;
  readonly stormIntensity?: number;
  readonly caveEnclosure?: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves the curated salar salt-flat acoustic mode for a RingSpec generator, or `null` if non-salar. */
export function resolveSalarSaltflatsMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): SalarSaltflatsMode | null {
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'salt-flats-v1') return 'mirror-basin';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `SalarSaltflatsSample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, deep underwater, or high aloft).
 */
export function buildSalarSaltflatsSample(
  input: BuildSalarSaltflatsSampleInput,
): SalarSaltflatsSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity =
    wrecked || specAirDensity <= SALAR_SALTFLATS_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 12;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const daylight = clamp01(input.daylight);
  const curatedMode = resolveSalarSaltflatsMode(spec);

  const mode: SalarSaltflatsMode = curatedMode ?? 'mirror-basin';
  const baseAffinity = curatedMode ? 0.94 : 0;

  const deepSubmerged = heightM < -2.5;
  const basinProximity = groundH <= 85 ? 1 : clamp01(1 - (groundH - 85) / 140);
  const aglFade = aglM <= 24 ? 1 : clamp01(1 - (aglM - 24) / 96);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const salarPresence =
    airDensity <= 0 || inOptionBWindow || deepSubmerged
      ? 0
      : clamp01(baseAffinity * basinProximity * aglFade * openAir);

  const solarHeat = clamp01(0.18 + 0.76 * daylight - storm * 0.25);
  const brineFilm = clamp01(0.78 - clamp01(Math.max(0, groundH - 4) / 36) * 0.52 + storm * 0.18);

  return {
    mode,
    salarPresence,
    solarHeat,
    windSpeedMps,
    brineFilm,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5c3e_9b41),
  };
}

/** Resolves live `AudioDirectorSalarSaltflatsStatus` from a `SalarSaltflatsSample` and active flag. */
export function resolveAudioDirectorSalarSaltflatsStatus(
  active: boolean,
  sample: Readonly<SalarSaltflatsSample>,
  precomputed?: Readonly<SalarSaltflatsTargets> | null,
): AudioDirectorSalarSaltflatsStatus {
  const t = precomputed ?? computeSalarSaltflatsTargets(sample);
  return formatAudioDirectorSalarSaltflatsStatus(active, sample, t);
}

/** Formats `AudioDirectorSalarSaltflatsStatus` without recomputing targets unless already available. */
export function formatAudioDirectorSalarSaltflatsStatus(
  active: boolean,
  sample: Readonly<SalarSaltflatsSample>,
  precomputed?: Readonly<SalarSaltflatsTargets> | null,
): AudioDirectorSalarSaltflatsStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      salarPresence: sample.salarPresence,
      solarHeat: sample.solarHeat,
      windSpeedMps: sample.windSpeedMps,
      brineFilm: sample.brineFilm,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      shimmerLevel: precomputed.shimmerLevel,
      humLevel: precomputed.humLevel,
      crackleRateHz: precomputed.crackleRateHz,
      chimeRateHz: precomputed.chimeRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    salarPresence: sample.salarPresence,
    solarHeat: sample.solarHeat,
    windSpeedMps: sample.windSpeedMps,
    brineFilm: sample.brineFilm,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= SALAR_SALTFLATS_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    shimmerLevel: 0,
    humLevel: 0,
    crackleRateHz: 0,
    chimeRateHz: 0,
  };
}
