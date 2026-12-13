import {
  type AlpineGlacierBiomeMode,
  type AlpineGlacierSample,
  type AlpineGlacierTargets,
  computeAlpineGlacierTargets,
} from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import { ALPINE_GLACIER_VACUUM_DENSITY, WATER_ACOUSTICS_SUBMERGED_ALT_M } from './thresholds.ts';

/** Default base gain for `alpine-glacier` (sub-ice creaks, ice-shelf calving, spindrift hiss & meltwater rivulets). */
export const AUDIO_DIRECTOR_GLACIER_BASE_GAIN = 0.17;

/** Live status snapshot for the `alpine-glacier` AudioWorklet bridge. */
export interface AudioDirectorGlacierStatus {
  readonly active: boolean;
  readonly biomeMode: AlpineGlacierBiomeMode;
  readonly subIceCreak: number;
  readonly calvingRate: number;
  readonly spindriftHiss: number;
  readonly meltRivulet: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

export interface BuildAlpineGlacierInput {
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
 * Maps live RingSpec, pluggable generator (`glacial-icecap-v1`, `alpine-fjord-v1`,
 * `glacial-lagoons-v1` glacial-rich; high alpine peaks >= 240 m selective; arid/volcanic/coral
 * generators strictly silent), wind/daylight, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into an `AlpineGlacierSample`.
 */
export function buildAlpineGlacierSample(input: BuildAlpineGlacierInput): AlpineGlacierSample {
  const spec = input.spec;
  const rawGen = (spec as { generator?: unknown } | null | undefined)?.generator;
  const sourceGen = typeof rawGen === 'string' && rawGen.length > 0 ? rawGen : 'ring-v1';
  // Map proglacial lagoons (`glacial-lagoons-v1`) onto glacial-rich fjord mode and badlands
  // (`badlands-hoodoos-v1`) onto arid inactive mode without mutating `@arcward/audio`.
  const generatorId =
    sourceGen === 'glacial-lagoons-v1'
      ? 'alpine-fjord-v1'
      : sourceGen === 'badlands-hoodoos-v1'
        ? 'mesa-buttes-v1'
        : sourceGen;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 10;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= ALPINE_GLACIER_VACUUM_DENSITY ? 0 : airDensity;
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

  let iceCoverage = 0;
  let calvingProximity = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (sourceGen === 'glacial-icecap-v1') {
      iceCoverage = 0.92;
      calvingProximity = 0.72;
    } else if (sourceGen === 'glacial-lagoons-v1') {
      iceCoverage = 0.88;
      calvingProximity = 0.92;
    } else if (sourceGen === 'alpine-fjord-v1') {
      iceCoverage = 0.85;
      calvingProximity = 0.86;
    } else {
      const peakElev = Math.max(groundH, altitudeM * 0.85);
      iceCoverage = clamp01((peakElev - 220) / 380);
      calvingProximity = iceCoverage * 0.3;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    windSpeedMps: Number.isFinite(input.windSpeedMps)
      ? Math.max(0, Math.min(60, input.windSpeedMps))
      : 0,
    iceCoverage,
    calvingProximity,
    daylight: clamp01(input.daylight),
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    submerged,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5f37_59df),
  };
}

/** Resolves live `AudioDirectorGlacierStatus` from an `AlpineGlacierSample` and active flag. */
export function resolveAudioDirectorGlacierStatus(
  active: boolean,
  sample: Readonly<AlpineGlacierSample>,
  precomputed?: Readonly<AlpineGlacierTargets> | null,
): AudioDirectorGlacierStatus {
  const t = precomputed ?? computeAlpineGlacierTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    subIceCreak: t.subIceCreak,
    calvingRate: t.calvingRate,
    spindriftHiss: t.spindriftHiss,
    meltRivulet: t.meltRivulet,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorGlacierStatus(
  active: boolean,
  sample: Readonly<AlpineGlacierSample>,
  precomputed?: Readonly<AlpineGlacierTargets> | null,
): AudioDirectorGlacierStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      subIceCreak: precomputed.subIceCreak,
      calvingRate: precomputed.calvingRate,
      spindriftHiss: precomputed.spindriftHiss,
      meltRivulet: precomputed.meltRivulet,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    subIceCreak: 0,
    calvingRate: 0,
    spindriftHiss: 0,
    meltRivulet: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}
