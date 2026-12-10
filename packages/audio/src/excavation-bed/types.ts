// Pure types, stratum acoustic profiles, vacuum-honesty gating & deterministic target mapper
// for `ExcavationBedProcessor` (`arcward-excavation-bed`, 27th procedural AudioWorklet, M5).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const EXCAVATION_BED_PROCESSOR_NAME = 'arcward-excavation-bed';
export const EXCAVATION_BED_VACUUM_DENSITY = 0.005;
export const EXCAVATION_BED_MAX_VOICES = 4;

export const EXCAVATION_STRATA = ['soil', 'basalt', 'calcite', 'builderAlloy'] as const;
export type ExcavationStratum = (typeof EXCAVATION_STRATA)[number];

export function isExcavationStratum(v: unknown): v is ExcavationStratum {
  return v === 'soil' || v === 'basalt' || v === 'calcite' || v === 'builderAlloy';
}

export interface StratumAcousticProfile {
  readonly crunchHz: number;
  readonly crunchQ: number;
  readonly resonanceHz: number;
  readonly alloyHarmonic: number;
  readonly dustWeight: number;
  readonly solidConductGain: number;
}

export const STRATUM_ACOUSTIC_PROFILES: Readonly<
  Record<ExcavationStratum, StratumAcousticProfile>
> = {
  soil: {
    crunchHz: 420,
    crunchQ: 0.75,
    resonanceHz: 110,
    alloyHarmonic: 0,
    dustWeight: 0.9,
    solidConductGain: 0.35,
  },
  basalt: {
    crunchHz: 1_250,
    crunchQ: 2.2,
    resonanceHz: 290,
    alloyHarmonic: 0.08,
    dustWeight: 0.65,
    solidConductGain: 0.52,
  },
  calcite: {
    crunchHz: 1_680,
    crunchQ: 3.1,
    resonanceHz: 460,
    alloyHarmonic: 0.2,
    dustWeight: 0.55,
    solidConductGain: 0.58,
  },
  builderAlloy: {
    crunchHz: 2_150,
    crunchQ: 4.0,
    resonanceHz: 540,
    alloyHarmonic: 0.85,
    dustWeight: 0.25,
    solidConductGain: 0.72,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeExcavationBedSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x3e71_a4b5,
): number {
  if (typeof raw === 'bigint') {
    return Number(BigInt.asUintN(32, raw)) >>> 0 || fallback;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >>> 0 || fallback;
  }
  if (typeof raw === 'string' && raw.length > 0) {
    let h = 2_166_136_261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16_777_619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

export interface ExcavationBedSample {
  /** Active subterranean stratum being excavated (`soil`, `basalt`, `calcite`, `builderAlloy`). */
  stratum: ExcavationStratum;
  /** Normalized continuous excavation intensity `[0, 1]` (`<= 0.01` -> idle silent). */
  digIntensity: number;
  /** Depth below terrain surface in metres (`0..200`) darkening subterranean resonance. */
  depthM: number;
  /** Ambient exterior atmospheric density (`<= 0.005` mutes airborne dust scatter, keeps attenuated solid tool conduction when digging). */
  airDensity: number;
  /** Stereo pan `[-1, 1]` toward active excavation point. */
  pan: number;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type ExcavationBedSampleInput = Omit<Partial<ExcavationBedSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_EXCAVATION_BED_SAMPLE: Readonly<ExcavationBedSample> = {
  stratum: 'soil',
  digIntensity: 0,
  depthM: 0,
  airDensity: 1,
  pan: 0,
  gain: 0.72,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x3e71_a4b5,
};

export interface ExcavationBedTargets {
  readonly active: boolean;
  readonly inVacuum: boolean;
  readonly surfaceCrunch: number;
  readonly crunchHz: number;
  readonly airborneDust: number;
  readonly solidConduct: number;
  readonly alloyShimmer: number;
  readonly resonanceHz: number;
  readonly pan: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface ExcavationBedStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly burstCount: number;
  readonly glassGuardCount: number;
  readonly crunchEnv: number;
  readonly dustEnv: number;
  readonly alloyEnv: number;
  readonly peakAbs: number;
}

export function emptyExcavationBedSample(): ExcavationBedSample {
  return { ...DEFAULT_EXCAVATION_BED_SAMPLE };
}

export function sanitizeExcavationBedSample(
  input: Readonly<ExcavationBedSampleInput> | null | undefined,
  out: ExcavationBedSample,
): ExcavationBedSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_EXCAVATION_BED_SAMPLE;
  out.stratum = isExcavationStratum(src.stratum)
    ? src.stratum
    : DEFAULT_EXCAVATION_BED_SAMPLE.stratum;
  out.digIntensity = clampFinite(
    src.digIntensity,
    0,
    1,
    DEFAULT_EXCAVATION_BED_SAMPLE.digIntensity,
  );
  out.depthM = clampFinite(src.depthM, 0, 200, DEFAULT_EXCAVATION_BED_SAMPLE.depthM);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_EXCAVATION_BED_SAMPLE.airDensity);
  out.pan = clampFinite(src.pan, -1, 1, DEFAULT_EXCAVATION_BED_SAMPLE.pan);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_EXCAVATION_BED_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeExcavationBedSeed(src.seed, DEFAULT_EXCAVATION_BED_SAMPLE.seed);
  return out;
}

export function mergeExcavationBedSample(
  target: ExcavationBedSample,
  patch: Readonly<ExcavationBedSampleInput> | null | undefined,
): ExcavationBedSample {
  if (patch && typeof patch === 'object') {
    if (patch.stratum !== undefined) target.stratum = patch.stratum;
    if (patch.digIntensity !== undefined) target.digIntensity = patch.digIntensity;
    if (patch.depthM !== undefined) target.depthM = patch.depthM;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.pan !== undefined) target.pan = patch.pan;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeExcavationBedSeed(patch.seed, target.seed);
    }
  }
  return sanitizeExcavationBedSample(target, target);
}

/**
 * Pure deterministic target mapper for M5 excavation acoustics.
 * - Idle (`digIntensity <= 0.01`) -> exact `0` targets.
 * - Hard vacuum (`airDensity <= 0.005`) -> `airborneDust === 0` while allowing attenuated
 *   solid-conducted tool vibration & stratum resonance when actively excavating.
 */
export function computeExcavationBedTargets(
  sample: Readonly<ExcavationBedSample>,
): ExcavationBedTargets {
  const stratum = isExcavationStratum(sample.stratum) ? sample.stratum : 'soil';
  const profile = STRATUM_ACOUSTIC_PROFILES[stratum];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const inVacuum = airDensity <= EXCAVATION_BED_VACUUM_DENSITY;
  const masterGain = clampFinite(sample.gain, 0, 2, 0);
  const reducedMotion = Boolean(sample.reducedMotion);
  const monoAudio = Boolean(sample.monoAudio);
  const dig = clamp01(sample.digIntensity);
  const depthNorm = clamp01(clampFinite(sample.depthM, 0, 200, 0) / 80);

  if (dig <= 0.01 || masterGain <= 1e-4) {
    return {
      active: false,
      inVacuum,
      surfaceCrunch: 0,
      crunchHz: profile.crunchHz,
      airborneDust: 0,
      solidConduct: 0,
      alloyShimmer: 0,
      resonanceHz: profile.resonanceHz,
      pan: 0,
      masterGain,
      reducedMotion,
      monoAudio,
    };
  }

  const airScale = inVacuum ? 0 : Math.min(1.2, Math.sqrt(airDensity));
  const depthDarken = 1 - 0.32 * depthNorm;
  const crunchHz = Math.max(180, profile.crunchHz * depthDarken);
  const resonanceHz = Math.max(70, profile.resonanceHz * (1 - 0.18 * depthNorm));

  const airborneDust = inVacuum ? 0 : clamp01(dig * profile.dustWeight * airScale * 0.72);
  const solidConduct = clamp01(dig * profile.solidConductGain * (inVacuum ? 0.42 : 0.78));
  const surfaceCrunch = clamp01(dig * (inVacuum ? 0.28 : 0.75 * airScale));
  const alloyShimmer = clamp01(dig * profile.alloyHarmonic * (inVacuum ? 0.35 : 0.8));

  return {
    active: true,
    inVacuum,
    surfaceCrunch,
    crunchHz,
    airborneDust,
    solidConduct,
    alloyShimmer,
    resonanceHz,
    pan: monoAudio ? 0 : clampFinite(sample.pan, -1, 1, 0),
    masterGain,
    reducedMotion,
    monoAudio,
  };
}
