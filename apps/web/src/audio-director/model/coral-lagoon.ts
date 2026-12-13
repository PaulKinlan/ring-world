import {
  type CoralLagoonMode,
  type CoralLagoonSample,
  type CoralLagoonTargets,
  computeCoralLagoonTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBSkylightWindow, ringSpecSeedUint32 } from './shared.ts';
import { CORAL_LAGOON_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `coral-lagoon` (M3 shallow coral atoll surf, lagoon swell, snapping shrimp & reef bubbles). */
export const AUDIO_DIRECTOR_CORAL_LAGOON_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic reef arrival snapping-shrimp crackle bursts. */
export const AUDIO_DIRECTOR_CORAL_SHRIMP_COOLDOWN_MS = 18_000;

/** Live status snapshot for the `coral-lagoon` M3 shallow coral atoll & bioluminescent reef AudioWorklet bridge. */
export interface AudioDirectorCoralLagoonStatus {
  readonly active: boolean;
  readonly mode: CoralLagoonMode;
  readonly lagoonPresence: number;
  readonly reefVitality: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly surfLevel: number;
  readonly swellLevel: number;
  readonly shrimpRateHz: number;
  readonly bubbleRateHz: number;
}

export interface BuildCoralLagoonSampleInput {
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

/** Resolves the curated coral reef / lagoon acoustic mode for a RingSpec generator, or `null` if non-reef. */
export function resolveCoralLagoonMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): CoralLagoonMode | null {
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'coral-atoll-v1') return 'atoll-reef';
  if (gen === 'bioluminescent-fjords-v1') return 'biolum-shoal';
  if (gen === 'archipelago-v1') return 'tide-pool';
  if (gen === 'sea-stacks-v1') return 'kelp-cove';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `CoralLagoonSample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, deep underwater, or high aloft).
 */
export function buildCoralLagoonSample(input: BuildCoralLagoonSampleInput): CoralLagoonSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity = wrecked || specAirDensity <= CORAL_LAGOON_VACUUM_DENSITY ? 0 : specAirDensity;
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
  const curatedMode = resolveCoralLagoonMode(spec);

  const mode: CoralLagoonMode = curatedMode ?? 'atoll-reef';
  let baseAffinity = 0;
  if (curatedMode === 'atoll-reef') baseAffinity = 0.96;
  else if (curatedMode === 'biolum-shoal') baseAffinity = 0.92;
  else if (curatedMode === 'tide-pool') baseAffinity = 0.86;
  else if (curatedMode === 'kelp-cove') baseAffinity = 0.72;

  const deepSubmerged = heightM < -2.5;
  const shoreProximity = groundH <= 35 ? 1 : clamp01(1 - (groundH - 35) / 115);
  const aglFade = aglM <= 18 ? 1 : clamp01(1 - (aglM - 18) / 72);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const lagoonPresence =
    airDensity <= 0 || inOptionBWindow || deepSubmerged
      ? 0
      : clamp01(baseAffinity * shoreProximity * aglFade * openAir);

  const baseVitality =
    curatedMode === 'biolum-shoal'
      ? 0.92
      : curatedMode === 'atoll-reef'
        ? 0.88
        : curatedMode === 'tide-pool'
          ? 0.76
          : 0.68;
  const reefVitality = clamp01(baseVitality - storm * 0.22);

  // Crepuscular snapping-shrimp chorus peaks at dawn/dusk and stays elevated at night.
  const twilightGradient = 1 - Math.abs(2 * daylight - 1);
  const duskFactor = clamp01(0.2 + 0.55 * twilightGradient + 0.25 * (1 - daylight));

  return {
    mode,
    lagoonPresence,
    reefVitality,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x71a4_3d95),
  };
}

/** Resolves live `AudioDirectorCoralLagoonStatus` from a `CoralLagoonSample` and active flag. */
export function resolveAudioDirectorCoralLagoonStatus(
  active: boolean,
  sample: Readonly<CoralLagoonSample>,
  precomputed?: Readonly<CoralLagoonTargets> | null,
): AudioDirectorCoralLagoonStatus {
  const t = precomputed ?? computeCoralLagoonTargets(sample);
  return {
    active,
    mode: sample.mode,
    lagoonPresence: sample.lagoonPresence,
    reefVitality: sample.reefVitality,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    surfLevel: t.surfLevel,
    swellLevel: t.swellLevel,
    shrimpRateHz: t.shrimpRateHz,
    bubbleRateHz: t.bubbleRateHz,
  };
}

export function formatAudioDirectorCoralLagoonStatus(
  active: boolean,
  sample: Readonly<CoralLagoonSample>,
  precomputed?: Readonly<CoralLagoonTargets> | null,
): AudioDirectorCoralLagoonStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      lagoonPresence: sample.lagoonPresence,
      reefVitality: sample.reefVitality,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      surfLevel: precomputed.surfLevel,
      swellLevel: precomputed.swellLevel,
      shrimpRateHz: precomputed.shrimpRateHz,
      bubbleRateHz: precomputed.bubbleRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    lagoonPresence: sample.lagoonPresence,
    reefVitality: sample.reefVitality,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= CORAL_LAGOON_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    surfLevel: 0,
    swellLevel: 0,
    shrimpRateHz: 0,
    bubbleRateHz: 0,
  };
}
