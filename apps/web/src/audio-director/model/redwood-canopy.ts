import {
  computeRedwoodCanopyTargets,
  type RedwoodCanopyMode,
  type RedwoodCanopySample,
  type RedwoodCanopyTargets,
} from '@arcward/audio';
import type { RingPos, RingSpec } from '@arcward/core';
import { clamp01, isPoseInOptionBSkylightWindow, ringSpecSeedUint32 } from './shared.ts';
import { REDWOOD_CANOPY_VACUUM_DENSITY } from './thresholds.ts';

/** Default base gain for `redwood-canopy` (M3 old-growth redwood groves, cloud forests & mist ravines). */
export const AUDIO_DIRECTOR_REDWOOD_CANOPY_BASE_GAIN = 0.16;

/** Minimum cooldown (ms) between automatic canopy arrival condensate needle-drip bursts. */
export const AUDIO_DIRECTOR_REDWOOD_DRIP_COOLDOWN_MS = 18_000;

/** Live status snapshot for the `redwood-canopy` M3 old-growth redwood & cloud-forest AudioWorklet bridge. */
export interface AudioDirectorRedwoodCanopyStatus {
  readonly active: boolean;
  readonly mode: RedwoodCanopyMode;
  readonly canopyDensity: number;
  readonly mistMoisture: number;
  readonly windSpeedMps: number;
  readonly duskFactor: number;
  readonly airDensity: number;
  readonly wrecked: boolean;
  readonly inOptionBWindow: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly needleLevel: number;
  readonly trunkLevel: number;
  readonly dripRateHz: number;
  readonly callRateHz: number;
}

export interface BuildRedwoodCanopySampleInput {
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

/** Resolves the curated old-growth forest acoustic mode for a RingSpec generator, or `null` if non-forest. */
export function resolveRedwoodCanopyMode(
  spec: Pick<RingSpec, 'generator'> | null | undefined,
): RedwoodCanopyMode | null {
  const gen = spec?.generator;
  if (gen === 'redwood-calderas-v1') return 'redwood-grove';
  if (gen === 'cloud-forest-v1') return 'cloud-canopy';
  if (gen === 'terraced-garden-v1' || gen === 'karst-towers-v1') return 'mist-ravine';
  if (gen === 'ring-v1' || gen === 'oneill-habitat-v1' || gen === 'oneill-banded-v1') {
    return 'timber-ridge';
  }
  return null;
}

/**
 * Maps live RingSpec, pose, elevation, AGL, daylight, wind, storm & cave occlusion into a
 * vacuum-honest, Option-B-honest `RedwoodCanopySample` (exact `0.0000` silence in vacuum, on
 * wrecked hulks, over O'Neill Option B glass skylight bays, underwater, or high above tree line).
 */
export function buildRedwoodCanopySample(
  input: BuildRedwoodCanopySampleInput,
): RedwoodCanopySample {
  const spec = input.spec;
  const wrecked = spec?.condition === 'wrecked';
  const rawSpecDensity = spec?.atmosphere?.density;
  const specAirDensity =
    typeof rawSpecDensity === 'number' && Number.isFinite(rawSpecDensity)
      ? Math.max(0, Math.min(4, rawSpecDensity))
      : 1;
  const airDensity =
    wrecked || specAirDensity <= REDWOOD_CANOPY_VACUUM_DENSITY ? 0 : specAirDensity;
  const inOptionBWindow = isPoseInOptionBSkylightWindow(spec, input.pos);
  const groundH = Number.isFinite(input.groundH) ? input.groundH : 25;
  const aglM = Number.isFinite(input.aglM) ? Math.max(0, input.aglM) : 0;
  const heightM = Number.isFinite(input.heightM) ? input.heightM : groundH + aglM;
  const windSpeedMps = Number.isFinite(input.windSpeedMps)
    ? Math.max(0, Math.min(40, input.windSpeedMps))
    : 0;
  const storm = clamp01(input.stormIntensity ?? 0);
  const caveOcclusion = clamp01(input.caveEnclosure ?? 0);
  const duskFactor = clamp01(1 - clamp01(input.daylight));
  const curatedMode = resolveRedwoodCanopyMode(spec);

  const mode: RedwoodCanopyMode = curatedMode ?? 'redwood-grove';
  let baseAffinity = 0;
  if (curatedMode === 'redwood-grove') baseAffinity = 0.96;
  else if (curatedMode === 'cloud-canopy') baseAffinity = 0.9;
  else if (curatedMode === 'mist-ravine') baseAffinity = 0.72;
  else if (curatedMode === 'timber-ridge') baseAffinity = 0.52;

  const submerged = heightM < -0.5 || groundH < 2;
  const elevFade = groundH <= 320 ? 1 : clamp01(1 - (groundH - 320) / 260);
  const aglFade = aglM <= 20 ? 1 : clamp01(1 - (aglM - 20) / 70);
  const openAir = clamp01(1 - caveOcclusion * 0.92);
  const rawCanopy =
    airDensity <= 0 || inOptionBWindow || submerged
      ? 0
      : clamp01(baseAffinity * elevFade * aglFade * openAir);

  const mistMoisture = clamp01(
    (curatedMode === 'cloud-canopy' ? 0.68 : curatedMode === 'redwood-grove' ? 0.55 : 0.35) +
      storm * 0.35 +
      duskFactor * 0.12,
  );

  return {
    mode,
    canopyDensity: rawCanopy,
    mistMoisture,
    windSpeedMps,
    duskFactor,
    airDensity,
    wrecked,
    inOptionBWindow,
    gain: Number.isFinite(input.gain) ? Math.max(0, Math.min(2, input.gain)) : 0,
    reducedMotion: Boolean(input.reducedMotion),
    monoAudio: Boolean(input.monoAudio),
    seed: ringSpecSeedUint32(spec, 0x3b6d_8a27),
  };
}

/** Resolves live `AudioDirectorRedwoodCanopyStatus` from a `RedwoodCanopySample` and active flag. */
export function resolveAudioDirectorRedwoodCanopyStatus(
  active: boolean,
  sample: Readonly<RedwoodCanopySample>,
  precomputed?: Readonly<RedwoodCanopyTargets> | null,
): AudioDirectorRedwoodCanopyStatus {
  const t = precomputed ?? computeRedwoodCanopyTargets(sample);
  return {
    active,
    mode: sample.mode,
    canopyDensity: sample.canopyDensity,
    mistMoisture: sample.mistMoisture,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: t.vacuumSilent,
    optionBSilent: t.optionBSilent,
    needleLevel: t.needleLevel,
    trunkLevel: t.trunkLevel,
    dripRateHz: t.dripRateHz,
    callRateHz: t.callRateHz,
  };
}

export function formatAudioDirectorRedwoodCanopyStatus(
  active: boolean,
  sample: Readonly<RedwoodCanopySample>,
  precomputed?: Readonly<RedwoodCanopyTargets> | null,
): AudioDirectorRedwoodCanopyStatus {
  if (precomputed) {
    return {
      active,
      mode: sample.mode,
      canopyDensity: sample.canopyDensity,
      mistMoisture: sample.mistMoisture,
      windSpeedMps: sample.windSpeedMps,
      duskFactor: sample.duskFactor,
      airDensity: sample.airDensity,
      wrecked: sample.wrecked,
      inOptionBWindow: sample.inOptionBWindow,
      vacuumSilent: precomputed.vacuumSilent,
      optionBSilent: precomputed.optionBSilent,
      needleLevel: precomputed.needleLevel,
      trunkLevel: precomputed.trunkLevel,
      dripRateHz: precomputed.dripRateHz,
      callRateHz: precomputed.callRateHz,
    };
  }
  return {
    active,
    mode: sample.mode,
    canopyDensity: sample.canopyDensity,
    mistMoisture: sample.mistMoisture,
    windSpeedMps: sample.windSpeedMps,
    duskFactor: sample.duskFactor,
    airDensity: sample.airDensity,
    wrecked: sample.wrecked,
    inOptionBWindow: sample.inOptionBWindow,
    vacuumSilent: sample.wrecked || sample.airDensity <= REDWOOD_CANOPY_VACUUM_DENSITY,
    optionBSilent: sample.inOptionBWindow,
    needleLevel: 0,
    trunkLevel: 0,
    dripRateHz: 0,
    callRateHz: 0,
  };
}
