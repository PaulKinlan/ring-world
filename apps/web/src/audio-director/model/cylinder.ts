import {
  type CylinderResonanceSample,
  type CylinderResonanceTargets,
  computeCylinderResonanceTargets,
} from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import { CYLINDER_RESONANCE_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `cylinder-resonance` (O'Neill Coriolis hull bed, Option B glass shimmer & axial cavern air). */
export const AUDIO_DIRECTOR_CYLINDER_BASE_GAIN = 0.16;

/** Live status snapshot for the `cylinder-resonance` AudioWorklet bridge. */
export interface AudioDirectorCylinderStatus {
  readonly active: boolean;
  readonly coriolisBed: number;
  readonly coriolisBaseHz: number;
  readonly landDampTone: number;
  readonly windowShimmer: number;
  readonly axialCavernAir: number;
  readonly inOptionBWindow: boolean;
  readonly axialRatio: number;
  readonly airDensity: number;
}

export interface BuildCylinderResonanceInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, wrap-safe circumferential `sNorm`, Option B strip state (even `6` & odd `3`
 * bands normalized to `3L+3W`), altitude, atmosphere density, and a11y mix into a
 * `CylinderResonanceSample` (exact silent skip on open `'rim'` rings, airless vacuum, or wrecked hulks).
 */
export function buildCylinderResonanceSample(
  input: BuildCylinderResonanceInput,
): CylinderResonanceSample {
  const spec = input.spec;
  const ends: 'rim' | 'caps' = spec?.ends === 'caps' ? 'caps' : 'rim';
  const radiusM =
    typeof spec?.radiusM === 'number' && Number.isFinite(spec.radiusM) && spec.radiusM > 0
      ? spec.radiusM
      : 3_200;
  const gravityG =
    typeof spec?.gravityG === 'number' && Number.isFinite(spec.gravityG) && spec.gravityG >= 0
      ? Math.min(4, spec.gravityG)
      : 1;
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
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= CYLINDER_RESONANCE_VACUUM_DENSITY ? 0 : airDensity;
  const inOptionBWindow = isPoseInOptionBWindow(spec, input.pos);
  const altitudeM = Number.isFinite(input.altitudeM) ? Math.max(0, input.altitudeM) : 2;

  return {
    ends,
    radiusM,
    gravityG,
    bands,
    sNorm,
    inOptionBWindow,
    altitudeM,
    airDensity: safeAirDensity,
    wrecked: spec?.condition === 'wrecked',
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3c6e_f372),
  };
}

/** Resolves live `AudioDirectorCylinderStatus` from a `CylinderResonanceSample` and active flag. */
export function resolveAudioDirectorCylinderStatus(
  active: boolean,
  sample: Readonly<CylinderResonanceSample>,
  precomputed?: Readonly<CylinderResonanceTargets> | null,
): AudioDirectorCylinderStatus {
  const t = precomputed ?? computeCylinderResonanceTargets(sample);
  return {
    active,
    coriolisBed: t.coriolisBed,
    coriolisBaseHz: t.coriolisBaseHz,
    landDampTone: t.landDampTone,
    windowShimmer: t.windowShimmer,
    axialCavernAir: t.axialCavernAir,
    inOptionBWindow: t.inOptionBWindow,
    axialRatio: t.axialRatio,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorCylinderStatus(
  active: boolean,
  sample: Readonly<CylinderResonanceSample>,
  precomputed?: Readonly<CylinderResonanceTargets> | null,
): AudioDirectorCylinderStatus {
  if (precomputed) {
    return {
      active,
      coriolisBed: precomputed.coriolisBed,
      coriolisBaseHz: precomputed.coriolisBaseHz,
      landDampTone: precomputed.landDampTone,
      windowShimmer: precomputed.windowShimmer,
      axialCavernAir: precomputed.axialCavernAir,
      inOptionBWindow: precomputed.inOptionBWindow,
      axialRatio: precomputed.axialRatio,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    coriolisBed: 0,
    coriolisBaseHz: 0,
    landDampTone: 0,
    windowShimmer: 0,
    axialCavernAir: 0,
    inOptionBWindow: Boolean(sample.inOptionBWindow),
    axialRatio: 0,
    airDensity: sample.airDensity,
  };
}
