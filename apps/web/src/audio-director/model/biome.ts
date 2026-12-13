import {
  type BiomeAmbienceSample,
  type BiomeAmbienceTargets,
  computeBiomeAmbienceTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { deriveHabitatBiomeMix } from './habitat.ts';
import { clamp01, isPoseInOptionBWindow } from './shared.ts';

/** Default base gain for `biome-ambience` (5-layer coastal/forest/alpine/chorus/axial bed). */
export const AUDIO_DIRECTOR_BIOME_BASE_GAIN = 0.16;

/** Live status snapshot for the `biome-ambience` AudioWorklet bridge. */
export interface AudioDirectorBiomeStatus {
  readonly active: boolean;
  readonly coastalSurf: number;
  readonly canopyRustle: number;
  readonly alpineWind: number;
  readonly avianChorus: number;
  readonly cricketChorus: number;
  readonly axialHum: number;
  readonly inOptionBWindow: boolean;
  readonly submerged: boolean;
}

export interface BuildBiomeAmbienceInput {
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

/** Maps live RingSpec, pose, terrain elevation, daylight, and a11y mix into a `BiomeAmbienceSample`. */
export function buildBiomeAmbienceSample(input: BuildBiomeAmbienceInput): BiomeAmbienceSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const aglM = Math.max(0, altitudeM - groundH);
  const oceanFraction =
    typeof spec?.oceanFraction === 'number' && Number.isFinite(spec.oceanFraction)
      ? clamp01(spec.oceanFraction)
      : 0.4;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const biomeMix = deriveHabitatBiomeMix(groundH, aglM, oceanFraction);
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const submerged = oceanFraction > 0.02 && altitudeM < -0.25;
  const rawSeed: unknown = spec?.seed;
  let seed = 0x243f_6a88;
  if (typeof rawSeed === 'bigint') {
    seed = Number(BigInt.asUintN(32, rawSeed)) >>> 0 || seed;
  } else if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    seed = rawSeed >>> 0 || seed;
  } else if (typeof rawSeed === 'string' && rawSeed.length > 0) {
    let h = 2166136261;
    for (let i = 0; i < rawSeed.length; i++) {
      h ^= rawSeed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    seed = h >>> 0 || seed;
  }

  return {
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps) ? Math.max(0, input.windSpeedMps) : 0,
    forestDensity: submerged ? 0 : biomeMix.forestCanopy,
    oceanFraction,
    airDensity,
    daylight: clamp01(input.daylight),
    ends: spec?.ends === 'caps' ? 'caps' : 'rim',
    radiusM:
      typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
        ? spec.radiusM
        : 3e9,
    inOptionBWindow,
    wrecked: spec?.condition === 'wrecked',
    submerged,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed,
  };
}

/** Resolves live `AudioDirectorBiomeStatus` from a `BiomeAmbienceSample` and active flag. */
export function resolveAudioDirectorBiomeStatus(
  active: boolean,
  sample: Readonly<BiomeAmbienceSample>,
  precomputed?: Readonly<BiomeAmbienceTargets> | null,
): AudioDirectorBiomeStatus {
  const t = precomputed ?? computeBiomeAmbienceTargets(sample);
  return {
    active,
    coastalSurf: t.coastalSurf,
    canopyRustle: t.canopyRustle,
    alpineWind: t.alpineWind,
    avianChorus: t.avianChorus,
    cricketChorus: t.cricketChorus,
    axialHum: t.axialHum,
    inOptionBWindow: sample.inOptionBWindow,
    submerged: sample.submerged,
  };
}

export function formatAudioDirectorBiomeStatus(
  active: boolean,
  sample: Readonly<BiomeAmbienceSample>,
  precomputed?: Readonly<BiomeAmbienceTargets> | null,
): AudioDirectorBiomeStatus {
  if (precomputed) {
    return {
      active,
      coastalSurf: precomputed.coastalSurf,
      canopyRustle: precomputed.canopyRustle,
      alpineWind: precomputed.alpineWind,
      avianChorus: precomputed.avianChorus,
      cricketChorus: precomputed.cricketChorus,
      axialHum: precomputed.axialHum,
      inOptionBWindow: sample.inOptionBWindow,
      submerged: sample.submerged,
    };
  }
  return {
    active,
    coastalSurf: 0,
    canopyRustle: 0,
    alpineWind: 0,
    avianChorus: 0,
    cricketChorus: 0,
    axialHum: 0,
    inOptionBWindow: sample.inOptionBWindow,
    submerged: sample.submerged,
  };
}
