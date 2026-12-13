import {
  type CaveAcousticTheme,
  type CaveDripSample,
  type CaveDripTargets,
  computeCaveDripTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { CAVE_DRIP_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `cave-drip` (M3 subterranean karst cavern draft, stalactite drips & Builders' undercroft hum). */
export const AUDIO_DIRECTOR_CAVE_DRIP_BASE_GAIN = 0.17;

/** Live status snapshot for the `cave-drip` M3 subterranean karst cavern & Builders' undercroft AudioWorklet bridge. */
export interface AudioDirectorCaveDripStatus {
  readonly active: boolean;
  readonly theme: CaveAcousticTheme;
  readonly enclosure: number;
  readonly wetness: number;
  readonly depthM: number;
  readonly undercroft: number;
  readonly airDensity: number;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly cavernDraft: number;
  readonly dripRateHz: number;
  readonly undercroftHum: number;
}

export interface BuildCaveDripSampleInput {
  readonly spec: RingSpec | null | undefined;
  readonly pos: RingPos | null | undefined;
  readonly enclosure: number;
  readonly depthM: number;
  readonly wetness: number;
  readonly flooded?: boolean;
  readonly caveTheme?: unknown;
  readonly caveKind?: unknown;
  readonly gain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Resolves live `AudioDirectorCaveDripStatus` from a `CaveDripSample` and active flag. */
export function resolveAudioDirectorCaveDripStatus(
  active: boolean,
  sample: Readonly<CaveDripSample>,
  precomputed?: Readonly<CaveDripTargets> | null,
): AudioDirectorCaveDripStatus {
  const t = precomputed ?? computeCaveDripTargets(sample);
  return {
    active,
    theme: sample.theme,
    enclosure: sample.enclosure,
    wetness: sample.wetness,
    depthM: sample.depthM,
    undercroft: sample.undercroft,
    airDensity: sample.airDensity,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    cavernDraft: t.cavernDraft,
    dripRateHz: t.dripRateHz,
    undercroftHum: t.undercroftHum,
  };
}

export function formatAudioDirectorCaveDripStatus(
  active: boolean,
  sample: Readonly<CaveDripSample>,
  precomputed?: Readonly<CaveDripTargets> | null,
): AudioDirectorCaveDripStatus {
  if (precomputed) {
    return {
      active,
      theme: sample.theme,
      enclosure: sample.enclosure,
      wetness: sample.wetness,
      depthM: sample.depthM,
      undercroft: sample.undercroft,
      airDensity: sample.airDensity,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      cavernDraft: precomputed.cavernDraft,
      dripRateHz: precomputed.dripRateHz,
      undercroftHum: precomputed.undercroftHum,
    };
  }
  return {
    active,
    theme: sample.theme,
    enclosure: sample.enclosure,
    wetness: sample.wetness,
    depthM: sample.depthM,
    undercroft: sample.undercroft,
    airDensity: sample.airDensity,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.airDensity <= CAVE_DRIP_VACUUM_DENSITY,
    cavernDraft: 0,
    dripRateHz: 0,
    undercroftHum: 0,
  };
}
