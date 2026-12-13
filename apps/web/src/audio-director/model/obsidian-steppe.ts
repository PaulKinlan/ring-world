import {
  computeObsidianSteppeTargets,
  type ObsidianSteppeMode,
  type ObsidianSteppeSample,
  type ObsidianSteppeTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBSkylightWindow, ringSpecSeedUint32 } from './shared.ts';
import { OBSIDIAN_STEPPE_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `obsidian-steppe` (M3 basalt wind-harps, obsidian plains, sea-stacks & mesa rims). */
export const AUDIO_DIRECTOR_OBSIDIAN_STEPPE_BASE_GAIN = 0.15;

/** Minimum cooldown (ms) between automatic basalt steppe arrival obsidian-shard clink bursts. */
export const AUDIO_DIRECTOR_OBSIDIAN_SHARD_COOLDOWN_MS = 18_000;

/** Live status snapshot for the `obsidian-steppe` M3 columnar basalt & volcanic-glass AudioWorklet bridge. */
export interface AudioDirectorObsidianSteppeStatus {
  readonly active: boolean;
  readonly mode: ObsidianSteppeMode;
  readonly steppePresence: number;
  readonly mineralDryness: number;
  readonly windSpeedMps: number;
  readonly thermalShift: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly harpLevel: number;
  readonly humLevel: number;
  readonly shardRateHz: number;
  readonly columnRateHz: number;
}

export interface BuildObsidianSteppeSampleInput {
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

/** Resolves the curated basalt/obsidian steppe acoustic mode for a RingSpec generator, or `null` if non-steppe. */
export function resolveObsidianSteppeMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): ObsidianSteppeMode | null {
  const gen = typeof spec?.generator === 'string' ? spec.generator.trim().toLowerCase() : '';
  if (gen === 'basalt-columns-v1') return 'basalt-harp';
  if (gen === 'obsidian-steppes-v1') return 'obsidian-plain';
  if (gen === 'sea-stacks-v1') return 'sea-stack';
  if (gen === 'mesa-buttes-v1' || gen === 'badlands-hoodoos-v1') return 'mesa-rim';
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `ObsidianSteppeSample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high aloft).
 */
export function buildObsidianSteppeSample(
  input: BuildObsidianSteppeSampleInput,
): ObsidianSteppeSample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity =
    wrecked || specAirDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 25;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const daylight = clamp01(input.daylight);
  const curatedMode = resolveObsidianSteppeMode(spec);

  const mode: ObsidianSteppeMode = curatedMode ?? 'basalt-harp';
  let baseAffinity = 0;
  if (curatedMode === 'basalt-harp') baseAffinity = 0.96;
  else if (curatedMode === 'obsidian-plain') baseAffinity = 0.94;
  else if (curatedMode === 'sea-stack') baseAffinity = 0.84;
  else if (curatedMode === 'mesa-rim') baseAffinity = 0.72;

  const submerged = heightM < -0.5 || groundH < -1;
  const aglFade = aglM <= 25 ? 1 : clamp01(1 - (aglM - 25) / 95);
  const openAir = clamp01(1 - caveOcclusion * 0.9);
  const steppePresence =
    airDensity <= 0 || inOptionBWindow || submerged ? 0 : clamp01(baseAffinity * aglFade * openAir);

  const baseDryness =
    curatedMode === 'obsidian-plain'
      ? 0.88
      : curatedMode === 'mesa-rim'
        ? 0.8
        : curatedMode === 'sea-stack'
          ? 0.45
          : 0.72;
  const mineralDryness = clamp01(baseDryness - storm * 0.35);

  // Peaks during dawn/dusk cooling gradients and remains elevated at night.
  const twilightGradient = 1 - Math.abs(2 * daylight - 1);
  const thermalShift = clamp01(0.25 + 0.55 * twilightGradient + 0.2 * (1 - daylight));

  return {
    mode,
    steppePresence,
    mineralDryness,
    windSpeedMps,
    thermalShift,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x5c2e_91b3),
  };
}

/** Resolves live `AudioDirectorObsidianSteppeStatus` from an `ObsidianSteppeSample` and active flag. */
export function resolveAudioDirectorObsidianSteppeStatus(
  active: boolean,
  sample: Readonly<ObsidianSteppeSample>,
  precomputed?: Readonly<ObsidianSteppeTargets> | null,
): AudioDirectorObsidianSteppeStatus {
  const t = precomputed ?? computeObsidianSteppeTargets(sample);
  return {
    active,
    mode: sample.mode,
    steppePresence: sample.steppePresence,
    mineralDryness: sample.mineralDryness,
    windSpeedMps: sample.windSpeedMps,
    thermalShift: sample.thermalShift,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    harpLevel: t.harpLevel,
    humLevel: t.humLevel,
    shardRateHz: t.shardRateHz,
    columnRateHz: t.columnRateHz,
  };
}

export function formatAudioDirectorObsidianSteppeStatus(
  active: boolean,
  sample: Readonly<ObsidianSteppeSample>,
  precomputed?: Readonly<ObsidianSteppeTargets> | null,
): AudioDirectorObsidianSteppeStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      steppePresence: sample.steppePresence,
      mineralDryness: sample.mineralDryness,
      windSpeedMps: sample.windSpeedMps,
      thermalShift: sample.thermalShift,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      harpLevel: precomputed.harpLevel,
      humLevel: precomputed.humLevel,
      shardRateHz: precomputed.shardRateHz,
      columnRateHz: precomputed.columnRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    steppePresence: sample.steppePresence,
    mineralDryness: sample.mineralDryness,
    windSpeedMps: sample.windSpeedMps,
    thermalShift: sample.thermalShift,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    harpLevel: 0,
    humLevel: 0,
    shardRateHz: 0,
    columnRateHz: 0,
  };
}
