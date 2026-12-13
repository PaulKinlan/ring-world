import {
  computeVolcanicGeothermalTargets,
  type VolcanicGeothermalBiomeMode,
  type VolcanicGeothermalSample,
  type VolcanicGeothermalTargets,
} from '@arcward/audio';
import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBWindow, ringSpecSeedUint32 } from './shared.ts';
import {
  VOLCANIC_GEOTHERMAL_VACUUM_DENSITY,
  WATER_ACOUSTICS_SUBMERGED_ALT_M,
} from './thresholds.ts';

/** Default base gain for `volcanic-geothermal` (fumarole steam vents, hydrothermal spring bubbles & caldera sub-tremor). */
export const AUDIO_DIRECTOR_VOLCANIC_BASE_GAIN = 0.16;

/** Live status snapshot for the `volcanic-geothermal` AudioWorklet bridge. */
export interface AudioDirectorVolcanicStatus {
  readonly active: boolean;
  readonly biomeMode: VolcanicGeothermalBiomeMode;
  readonly fumaroleSteam: number;
  readonly springBubbles: number;
  readonly calderaTremor: number;
  readonly inOptionBWindow: boolean;
  readonly airDensity: number;
}

export interface BuildVolcanicGeothermalInput {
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
 * Maps live RingSpec, generator ID (`volcanic-caldera-v1` caldera-rich, `basalt-columns-v1` &
 * `canyon-rift-v1` selective fissure vents, all other non-volcanic generators cleanly silent),
 * altitude/ground height, wind/storm energy, Option B even/odd window suppression, vacuum/wrecked
 * silence, and a11y mix into a `VolcanicGeothermalSample`.
 */
export function buildVolcanicGeothermalSample(
  input: BuildVolcanicGeothermalInput,
): VolcanicGeothermalSample {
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
  const safeAirDensity = airDensity <= VOLCANIC_GEOTHERMAL_VACUUM_DENSITY ? 0 : airDensity;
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

  const wind = clamp01(input.windIntensity);
  const storm = clamp01(input.stormIntensity);
  let ventProximity = 0;
  let springProximity = 0;
  let calderaActivity = 0;
  if (safeAirDensity > 0 && !wrecked && !inOptionBWindow && !submerged) {
    if (generatorId === 'volcanic-caldera-v1') {
      ventProximity = clamp01(0.72 + 0.16 * wind + 0.12 * storm);
      springProximity = groundH <= 90 ? 0.64 : 0.25;
      calderaActivity = clamp01(0.75 + 0.15 * storm);
    } else if (generatorId === 'basalt-columns-v1' || generatorId === 'canyon-rift-v1') {
      ventProximity = clamp01(0.42 + 0.12 * wind);
      springProximity = groundH <= 60 ? 0.35 : 0.1;
      calderaActivity = 0.38;
    }
  }

  return {
    generatorId,
    altitudeM,
    groundH,
    submerged,
    oceanFraction,
    ventProximity,
    springProximity,
    calderaActivity,
    airDensity: safeAirDensity,
    ends,
    bands,
    sNorm,
    inOptionBWindow,
    wrecked,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x7a1c_e04d),
  };
}

/** Resolves live `AudioDirectorVolcanicStatus` from a `VolcanicGeothermalSample` and active flag. */
export function resolveAudioDirectorVolcanicStatus(
  active: boolean,
  sample: Readonly<VolcanicGeothermalSample>,
  precomputed?: Readonly<VolcanicGeothermalTargets> | null,
): AudioDirectorVolcanicStatus {
  const t = precomputed ?? computeVolcanicGeothermalTargets(sample);
  return {
    active,
    biomeMode: t.biomeMode,
    fumaroleSteam: t.fumaroleSteam,
    springBubbles: t.springBubbles,
    calderaTremor: t.calderaTremor,
    inOptionBWindow: t.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}

export function formatAudioDirectorVolcanicStatus(
  active: boolean,
  sample: Readonly<VolcanicGeothermalSample>,
  precomputed?: Readonly<VolcanicGeothermalTargets> | null,
): AudioDirectorVolcanicStatus {
  if (precomputed) {
    return {
      active,
      biomeMode: precomputed.biomeMode,
      fumaroleSteam: precomputed.fumaroleSteam,
      springBubbles: precomputed.springBubbles,
      calderaTremor: precomputed.calderaTremor,
      inOptionBWindow: precomputed.inOptionBWindow,
      airDensity: sample.airDensity,
    };
  }
  return {
    active,
    biomeMode: 'inactive',
    fumaroleSteam: 0,
    springBubbles: 0,
    calderaTremor: 0,
    inOptionBWindow: sample.inOptionBWindow,
    airDensity: sample.airDensity,
  };
}
