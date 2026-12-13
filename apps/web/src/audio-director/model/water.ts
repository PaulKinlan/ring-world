import {
  computeWaterAcousticsTargets,
  type WaterAcousticsSample,
  type WaterAcousticsTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import { WATER_ACOUSTICS_SUBMERGED_ALT_M, WATER_ACOUSTICS_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `water-acoustics` (submerged hydrophone, wave-lap & cascade bed). */
export const AUDIO_DIRECTOR_WATER_BASE_GAIN = 0.18;

/** Live status snapshot for the `water-acoustics` AudioWorklet bridge. */
export interface AudioDirectorWaterStatus {
  readonly active: boolean;
  readonly submerged: boolean;
  readonly hydrophoneRumble: number;
  readonly waveLap: number;
  readonly cascadeHiss: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

/** Water-prominence profile per pluggable world generator for `water-acoustics`. */
export interface GeneratorWaterProfile {
  readonly shoreBoost: number;
  readonly cascadeBoost: number;
  readonly minOcean: number;
}

const GENERATOR_WATER_PROFILES: Readonly<Record<string, GeneratorWaterProfile>> = {
  'braided-delta-v1': { shoreBoost: 1.0, cascadeBoost: 0.78, minOcean: 0.35 },
  'coral-atoll-v1': { shoreBoost: 1.0, cascadeBoost: 0.15, minOcean: 0.6 },
  'archipelago-v1': { shoreBoost: 0.95, cascadeBoost: 0.2, minOcean: 0.55 },
  'alpine-fjord-v1': { shoreBoost: 0.8, cascadeBoost: 0.85, minOcean: 0.28 },
  'karst-towers-v1': { shoreBoost: 0.75, cascadeBoost: 0.85, minOcean: 0.25 },
  'canyon-rift-v1': { shoreBoost: 0.5, cascadeBoost: 0.75, minOcean: 0.15 },
  'terraced-garden-v1': { shoreBoost: 0.7, cascadeBoost: 0.8, minOcean: 0.25 },
  'basalt-columns-v1': { shoreBoost: 0.95, cascadeBoost: 0.45, minOcean: 0.45 },
  'glacial-icecap-v1': { shoreBoost: 0.35, cascadeBoost: 0.1, minOcean: 0.2 },
  'desert-dunes-v1': { shoreBoost: 0.08, cascadeBoost: 0, minOcean: 0 },
  'mesa-buttes-v1': { shoreBoost: 0.1, cascadeBoost: 0, minOcean: 0 },
};

const DEFAULT_GENERATOR_WATER_PROFILE: Readonly<GeneratorWaterProfile> = {
  shoreBoost: 0.75,
  cascadeBoost: 0.32,
  minOcean: 0,
};

/** Resolves shoreline & waterfall-cascade prominence for a pluggable world generator ID. */
export function resolveGeneratorWaterProfile(
  generatorId: string | null | undefined,
): GeneratorWaterProfile {
  if (typeof generatorId === 'string' && Object.hasOwn(GENERATOR_WATER_PROFILES, generatorId)) {
    return GENERATOR_WATER_PROFILES[generatorId] as GeneratorWaterProfile;
  }
  return DEFAULT_GENERATOR_WATER_PROFILE;
}

export interface BuildWaterAcousticsInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly groundH: number;
  readonly windIntensity: number;
  readonly stormIntensity: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, pluggable generator water profile, pose, terrain elevation, altitude,
 * wind/storm energy, Option B strip state, and a11y mix into a `WaterAcousticsSample`.
 */
export function buildWaterAcousticsSample(input: BuildWaterAcousticsInput): WaterAcousticsSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const aglM = Math.max(0, altitudeM - groundH);
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= WATER_ACOUSTICS_VACUUM_DENSITY ? 0 : airDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const wrecked = spec?.condition === 'wrecked';
  const genId =
    typeof (spec as { generator?: unknown } | null | undefined)?.generator === 'string'
      ? ((spec as { generator?: string }).generator as string)
      : undefined;
  const profile = resolveGeneratorWaterProfile(genId);

  const rawOcean =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  // Dry arid generators (`desert-dunes-v1`, `mesa-buttes-v1`) honor explicit low oceanFraction cleanly.
  const oceanFraction =
    safeAirDensity <= 0 ? 0 : Math.max(rawOcean, wrecked ? 0 : profile.minOcean);

  const submerged =
    safeAirDensity > 0 &&
    !inOptionBWindow &&
    oceanFraction > 0.02 &&
    altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M;

  // Altitude attenuation: both shore wave-lap and river/waterfall cascade fade smoothly aloft.
  const aglFade = clamp01(1 - aglM / 180);
  const nearWaterDatum = groundH <= 18 ? clamp01(1 - Math.max(0, groundH - 1) / 17) : 0;
  const shoreProximity =
    safeAirDensity <= 0 || inOptionBWindow || submerged || oceanFraction <= 0.02
      ? 0
      : clamp01(nearWaterDatum * aglFade * profile.shoreBoost);

  // River/waterfall cascade proximity peaks along gorges/deltas/fjords below 140 m ground & 160 m AGL.
  const cascadeZone =
    groundH >= -8 && groundH <= 140 ? clamp01(1 - Math.max(0, groundH - 25) / 115) : 0;
  const cascadeProximity =
    safeAirDensity <= 0 || inOptionBWindow || submerged || profile.cascadeBoost <= 0
      ? 0
      : clamp01(cascadeZone * clamp01(1 - aglM / 160) * profile.cascadeBoost);

  const waveEnergy = clamp01(
    0.28 + 0.55 * clamp01(input.windIntensity) + 0.35 * clamp01(input.stormIntensity),
  );

  return {
    altitudeM,
    submerged,
    oceanFraction,
    cascadeProximity,
    shoreProximity,
    waveEnergy,
    airDensity: safeAirDensity,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x517c_c1b7),
  };
}

/** Resolves live `AudioDirectorWaterStatus` from a `WaterAcousticsSample` and active flag. */
export function resolveAudioDirectorWaterStatus(
  active: boolean,
  sample: Readonly<WaterAcousticsSample>,
  precomputed?: Readonly<WaterAcousticsTargets> | null,
): AudioDirectorWaterStatus {
  const t = precomputed ?? computeWaterAcousticsTargets(sample);
  return {
    active,
    submerged: t.submerged,
    hydrophoneRumble: t.hydrophoneRumble,
    waveLap: t.waveLap,
    cascadeHiss: t.cascadeHiss,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

// Lightweight zero-import runtime status formatters used by `boot.ts` (#4765): when an engine
// handle is running, `precomputed` carries the live `Targets` produced by the lazy engine; while
// dormant/not-yet-loaded, these emit zeroed silent targets without statically bundling all 17
// `compute*Targets` functions from `packages/audio/src/*/types.ts`.

export function formatAudioDirectorWaterStatus(
  active: boolean,
  sample: Readonly<WaterAcousticsSample>,
  precomputed?: Readonly<WaterAcousticsTargets> | null,
): AudioDirectorWaterStatus {
  if (precomputed) {
    return {
      active,
      submerged: precomputed.submerged,
      hydrophoneRumble: precomputed.hydrophoneRumble,
      waveLap: precomputed.waveLap,
      cascadeHiss: precomputed.cascadeHiss,
      inOptionBWindow: sample.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    submerged: false,
    hydrophoneRumble: 0,
    waveLap: 0,
    cascadeHiss: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}
