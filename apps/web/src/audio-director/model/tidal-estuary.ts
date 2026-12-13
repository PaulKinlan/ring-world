import {
  computeTidalEstuaryTargets,
  type TidalEstuaryMode,
  type TidalEstuarySample,
  type TidalEstuaryTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBSkylightWindow, ringSpecSeedUint32 } from './shared.ts';
import { TIDAL_ESTUARY_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `tidal-estuary` (M3 mangrove deltas, tidal flats, salt marshes & cenote basins). */
export const AUDIO_DIRECTOR_TIDAL_ESTUARY_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic wetland arrival mud-bubble bursts. */
export const AUDIO_DIRECTOR_TIDAL_BUBBLE_COOLDOWN_MS = 18_000;

/** Live status snapshot for the `tidal-estuary` M3 coastal wetland & brackish estuary AudioWorklet bridge. */
export interface AudioDirectorTidalEstuaryStatus {
  readonly active: boolean;
  readonly mode: TidalEstuaryMode;
  readonly wetlandPresence: number;
  readonly tideSurge: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly reedLevel: number;
  readonly tideLevel: number;
  readonly bubbleRateHz: number;
  readonly callRateHz: number;
}

export interface BuildTidalEstuarySampleInput {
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

/** Resolves the curated wetland acoustic mode for a RingSpec generator, or `null` if non-wetland. */
export function resolveTidalEstuaryMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): TidalEstuaryMode | null {
  const gen = spec?.generator;
  if (gen === 'mangrove-deltas-v1') return 'mangrove-delta';
  if (gen === 'braided-delta-v1' || gen === 'archipelago-v1' || gen === 'tidal-flats-v1') {
    return 'tidal-flats';
  }
  if (gen === 'coral-atoll-v1' || gen === 'terraced-garden-v1' || gen === 'estuary-marshes-v1') {
    return 'salt-marsh';
  }
  if (gen === 'limestone-cenotes-v1' || gen === 'karst-towers-v1') return 'cenote-basin';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `TidalEstuarySample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high aloft).
 */
export function buildTidalEstuarySample(input: BuildTidalEstuarySampleInput): TidalEstuarySample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= TIDAL_ESTUARY_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 12;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const duskFactor = clamp01(1 - clamp01(input.daylight));
  const curatedMode = resolveTidalEstuaryMode(spec);
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0;

  let mode: TidalEstuaryMode = curatedMode ?? 'tidal-flats';
  let baseAffinity = 0;
  if (curatedMode === 'mangrove-delta') baseAffinity = 0.95;
  else if (curatedMode === 'cenote-basin') baseAffinity = 0.85;
  else if (curatedMode === 'tidal-flats') baseAffinity = 0.78;
  else if (curatedMode === 'salt-marsh') baseAffinity = 0.72;
  else if (oceanFraction >= 0.25 && groundH >= -1 && groundH <= 10) {
    mode = 'tidal-flats';
    baseAffinity = 0.42;
  }

  // Smooth rolloff with elevation, AGL, underwater submersion, and deep subterranean occlusion.
  const submerged = heightM < -0.5;
  const elevFade = groundH <= 18 ? 1 : clamp01(1 - (groundH - 18) / 72);
  const aglFade = aglM <= 15 ? 1 : clamp01(1 - (aglM - 15) / 65);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const rawPresence =
    airDensity <= 0 || inOptionBWindow || submerged
      ? 0
      : clamp01(baseAffinity * elevFade * aglFade * openAir);

  const tideSurge = clamp01(0.32 + storm * 0.38 + (windSpeedMps / 40) * 0.3);

  return {
    mode,
    wetlandPresence: rawPresence,
    tideSurge,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x4e8c_19a5),
  };
}

/** Resolves live `AudioDirectorTidalEstuaryStatus` from a `TidalEstuarySample` and active flag. */
export function resolveAudioDirectorTidalEstuaryStatus(
  active: boolean,
  sample: Readonly<TidalEstuarySample>,
  precomputed?: Readonly<TidalEstuaryTargets> | null,
): AudioDirectorTidalEstuaryStatus {
  const t = precomputed ?? computeTidalEstuaryTargets(sample);
  return {
    active,
    mode: sample.mode,
    wetlandPresence: sample.wetlandPresence,
    tideSurge: sample.tideSurge,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    reedLevel: t.reedLevel,
    tideLevel: t.tideLevel,
    bubbleRateHz: t.bubbleRateHz,
    callRateHz: t.callRateHz,
  };
}

export function formatAudioDirectorTidalEstuaryStatus(
  active: boolean,
  sample: Readonly<TidalEstuarySample>,
  precomputed?: Readonly<TidalEstuaryTargets> | null,
): AudioDirectorTidalEstuaryStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      wetlandPresence: sample.wetlandPresence,
      tideSurge: sample.tideSurge,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      reedLevel: precomputed.reedLevel,
      tideLevel: precomputed.tideLevel,
      bubbleRateHz: precomputed.bubbleRateHz,
      callRateHz: precomputed.callRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    wetlandPresence: sample.wetlandPresence,
    tideSurge: sample.tideSurge,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= TIDAL_ESTUARY_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    reedLevel: 0,
    tideLevel: 0,
    bubbleRateHz: 0,
    callRateHz: 0,
  };
}
