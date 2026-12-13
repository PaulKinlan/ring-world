import {
  computeShelterHearthTargets,
  type ShelterHearthSample,
  type ShelterHearthTargets,
  type ShelterMaterialKind,
} from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import { SHELTER_HEARTH_VACUUM_DENSITY, WATER_ACOUSTICS_SUBMERGED_ALT_M } from './thresholds.ts';

function isShelterMaterialKind(v: unknown): v is ShelterMaterialKind {
  return v === 'timber' || v === 'stone' || v === 'composite';
}

/** Default base gain for `shelter-hearth` (M5 timber hearth fire, muffled exterior storm, settling creaks & beacon hum). */
export const AUDIO_DIRECTOR_SHELTER_BASE_GAIN = 0.18;

/** Live status snapshot for the `shelter-hearth` M5 modular shelter AudioWorklet bridge. */
export interface AudioDirectorShelterStatus {
  readonly active: boolean;
  readonly enclosure: number;
  readonly hearthLit: boolean;
  readonly hearthWarmth: number;
  readonly material: ShelterMaterialKind;
  readonly beaconLit: boolean;
  readonly pressurized: boolean;
  readonly emberBed: number;
  readonly muffledStorm: number;
  readonly stormCutoffHz: number;
  readonly structureCreak: number;
  readonly beaconResonance: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

export interface BuildShelterHearthInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly altitudeM: number;
  readonly enclosure: number;
  readonly hearthLit: boolean;
  readonly hearthWarmth: number;
  readonly material: ShelterMaterialKind;
  readonly beaconLit: boolean;
  readonly pressurized: boolean;
  readonly exteriorWindMps: number;
  readonly exteriorRain: number;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/**
 * Maps live RingSpec, M5 building enclosure/hearth/material/beacon telemetry, exterior weather,
 * Option B glass-strip suppression, vacuum honesty (pressurized interior vs airless exterior),
 * and a11y mix into a `ShelterHearthSample`.
 */
export function buildShelterHearthSample(input: BuildShelterHearthInput): ShelterHearthSample {
  const spec = input.spec;
  const altitudeM = Number.isFinite(input.altitudeM) ? input.altitudeM : 12;
  const rawDensity = spec?.atmosphere?.density;
  const airDensity =
    typeof rawDensity === 'number' && Number.isFinite(rawDensity)
      ? Math.max(0, Math.min(4, rawDensity))
      : 1;
  const safeAirDensity = airDensity <= SHELTER_HEARTH_VACUUM_DENSITY ? 0 : airDensity;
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

  return {
    enclosure: clamp01(input.enclosure),
    hearthLit: Boolean(input.hearthLit),
    hearthWarmth: clamp01(input.hearthWarmth),
    exteriorWindMps: Number.isFinite(input.exteriorWindMps)
      ? Math.max(0, Math.min(60, input.exteriorWindMps))
      : 0,
    exteriorRain: clamp01(input.exteriorRain),
    material: isShelterMaterialKind(input.material) ? input.material : 'timber',
    beaconLit: Boolean(input.beaconLit),
    pressurized: Boolean(input.pressurized),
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
    seed: ringSpecSeedUint32(spec, 0x7e4a_9c13),
  };
}

/** Resolves live `AudioDirectorShelterStatus` from a `ShelterHearthSample` and active flag. */
export function resolveAudioDirectorShelterStatus(
  active: boolean,
  sample: Readonly<ShelterHearthSample>,
  precomputed?: Readonly<ShelterHearthTargets> | null,
): AudioDirectorShelterStatus {
  const t = precomputed ?? computeShelterHearthTargets(sample);
  return {
    active,
    enclosure: sample.enclosure,
    hearthLit: sample.hearthLit,
    hearthWarmth: sample.hearthWarmth,
    material: sample.material,
    beaconLit: sample.beaconLit,
    pressurized: sample.pressurized,
    emberBed: t.emberBed,
    muffledStorm: t.muffledStorm,
    stormCutoffHz: t.stormCutoffHz,
    structureCreak: t.structureCreak,
    beaconResonance: t.beaconResonance,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorShelterStatus(
  active: boolean,
  sample: Readonly<ShelterHearthSample>,
  precomputed?: Readonly<ShelterHearthTargets> | null,
): AudioDirectorShelterStatus {
  if (precomputed) {
    return {
      active,
      enclosure: sample.enclosure,
      hearthLit: sample.hearthLit,
      hearthWarmth: sample.hearthWarmth,
      material: sample.material,
      beaconLit: sample.beaconLit,
      pressurized: sample.pressurized,
      emberBed: precomputed.emberBed,
      muffledStorm: precomputed.muffledStorm,
      stormCutoffHz: precomputed.stormCutoffHz,
      structureCreak: precomputed.structureCreak,
      beaconResonance: precomputed.beaconResonance,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    enclosure: sample.enclosure,
    hearthLit: sample.hearthLit,
    hearthWarmth: sample.hearthWarmth,
    material: sample.material,
    beaconLit: sample.beaconLit,
    pressurized: sample.pressurized,
    emberBed: 0,
    muffledStorm: 0,
    stormCutoffHz: 0,
    structureCreak: 0,
    beaconResonance: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}
