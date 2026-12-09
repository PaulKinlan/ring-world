// Pure types, biome gating, O'Neill Option B strip check & deterministic target mapper for
// `DesertCanyonProcessor` (`arcward-desert-canyon`, 22nd registered procedural AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const DESERT_CANYON_PROCESSOR_NAME = 'arcward-desert-canyon';
export const DESERT_CANYON_VACUUM_DENSITY = 0.02;
export const DESERT_CANYON_MAX_AGL_M = 1_400;
export const DESERT_CANYON_SALTATION_MAX_AGL_M = 80;
export const DESERT_CANYON_MAX_CRACKLES = 6;

export type DesertCanyonBiomeMode = 'dune-rich' | 'canyon-rich' | 'salar-rich' | 'inactive';

const CANYON_GENERATORS = new Set(['canyon-rift-v1', 'mesa-buttes-v1', 'badlands-hoodoos-v1']);

/**
 * Classifies arid acoustic prominence by pluggable world generator ID:
 * - `'dune-rich'` on `desert-dunes-v1` (singing sand dunes + saltation)
 * - `'canyon-rich'` on `canyon-rift-v1`, `mesa-buttes-v1`, `badlands-hoodoos-v1` (aeolian rock-slot flutes)
 * - `'salar-rich'` on `salt-flats-v1` (thermal salt-crust crackle + whisper)
 * - `'inactive'` (strictly silent) on lush, ocean, glacial, volcanic, and temperate worlds
 */
export function resolveDesertCanyonBiomeMode(
  generatorId: string | null | undefined,
): DesertCanyonBiomeMode {
  if (typeof generatorId !== 'string' || generatorId.length === 0) return 'inactive';
  if (generatorId === 'desert-dunes-v1') return 'dune-rich';
  if (CANYON_GENERATORS.has(generatorId)) return 'canyon-rich';
  if (generatorId === 'salt-flats-v1') return 'salar-rich';
  return 'inactive';
}

/**
 * Checks whether normalized cylinder azimuth `sNorm` falls on an O'Neill Option B glass window
 * strip, normalizing both even (`bands: 6`) and odd (`bands: 3`) specs identically to `3L+3W`.
 */
export function isDesertCanyonInOptionBWindow(
  ends: 'rim' | 'caps',
  bands: number,
  sNorm: number,
): boolean {
  if (ends !== 'caps') return false;
  if (!Number.isFinite(bands) || bands < 2) return false;
  const n = Math.floor(bands);
  const stripCount = n % 2 === 0 ? n : n * 2;
  const wrapped = Number.isFinite(sNorm) ? ((sNorm % 1) + 1) % 1 : 0;
  const stripIdx = Math.floor(wrapped * stripCount) % stripCount;
  return stripIdx % 2 === 1;
}

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeDesertCanyonSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5a17_d04e,
): number {
  if (typeof raw === 'bigint') {
    return Number(BigInt.asUintN(32, raw)) >>> 0 || fallback;
  }
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >>> 0 || fallback;
  }
  if (typeof raw === 'string' && raw.length > 0) {
    let h = 2166136261;
    for (let i = 0; i < raw.length; i++) {
      h ^= raw.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return h >>> 0 || fallback;
  }
  return fallback;
}

export interface DesertCanyonSample {
  generatorId: string;
  altitudeM: number;
  groundH: number;
  windSpeedMps: number;
  sunIntensity: number;
  duneProximity: number;
  slotEnclosure: number;
  submerged: boolean;
  airDensity: number;
  ends: 'rim' | 'caps';
  bands: number;
  sNorm: number;
  inOptionBWindow: boolean;
  wrecked: boolean;
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type DesertCanyonSampleInput = Omit<Partial<DesertCanyonSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_DESERT_CANYON_SAMPLE: Readonly<DesertCanyonSample> = {
  generatorId: 'desert-dunes-v1',
  altitudeM: 10,
  groundH: 6,
  windSpeedMps: 11,
  sunIntensity: 0.85,
  duneProximity: 0.8,
  slotEnclosure: 0.55,
  submerged: false,
  airDensity: 1,
  ends: 'rim',
  bands: 0,
  sNorm: 0,
  inOptionBWindow: false,
  wrecked: false,
  gain: 0.72,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5a17_d04e,
};

export interface DesertCanyonTargets {
  readonly active: boolean;
  readonly biomeMode: DesertCanyonBiomeMode;
  readonly inOptionBWindow: boolean;
  readonly singingDune: number;
  readonly canyonWhistle: number;
  readonly saltCrackle: number;
  readonly sandSaltation: number;
  readonly windNorm: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface DesertCanyonStats {
  readonly blocks: number;
  readonly activeCrackles: number;
  readonly crackleCount: number;
  readonly duneEnv: number;
  readonly whistleEnv: number;
  readonly saltationEnv: number;
  readonly peakAbs: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

export function emptyDesertCanyonSample(): DesertCanyonSample {
  return { ...DEFAULT_DESERT_CANYON_SAMPLE };
}

export function sanitizeDesertCanyonSample(
  input: Readonly<DesertCanyonSampleInput> | null | undefined,
  out: DesertCanyonSample,
): DesertCanyonSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_DESERT_CANYON_SAMPLE;
  out.generatorId =
    typeof src.generatorId === 'string'
      ? src.generatorId
      : DEFAULT_DESERT_CANYON_SAMPLE.generatorId;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -5_000,
    100_000,
    DEFAULT_DESERT_CANYON_SAMPLE.altitudeM,
  );
  out.groundH = clampFinite(src.groundH, -5_000, 50_000, DEFAULT_DESERT_CANYON_SAMPLE.groundH);
  out.windSpeedMps = clampFinite(
    src.windSpeedMps,
    0,
    60,
    DEFAULT_DESERT_CANYON_SAMPLE.windSpeedMps,
  );
  out.sunIntensity = clampFinite(src.sunIntensity, 0, 1, DEFAULT_DESERT_CANYON_SAMPLE.sunIntensity);
  out.duneProximity = clampFinite(
    src.duneProximity,
    0,
    1,
    DEFAULT_DESERT_CANYON_SAMPLE.duneProximity,
  );
  out.slotEnclosure = clampFinite(
    src.slotEnclosure,
    0,
    1,
    DEFAULT_DESERT_CANYON_SAMPLE.slotEnclosure,
  );
  out.submerged = Boolean(src.submerged ?? false);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_DESERT_CANYON_SAMPLE.airDensity);
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.bands = clampFinite(src.bands, 0, 24, DEFAULT_DESERT_CANYON_SAMPLE.bands);
  out.sNorm = Number.isFinite(src.sNorm) ? (((src.sNorm as number) % 1) + 1) % 1 : 0;
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_DESERT_CANYON_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeDesertCanyonSeed(src.seed, DEFAULT_DESERT_CANYON_SAMPLE.seed);
  return out;
}

export function mergeDesertCanyonSample(
  target: DesertCanyonSample,
  patch: Readonly<DesertCanyonSampleInput> | null | undefined,
): DesertCanyonSample {
  if (patch && typeof patch === 'object') {
    if (patch.generatorId !== undefined) target.generatorId = patch.generatorId;
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.groundH !== undefined) target.groundH = patch.groundH;
    if (patch.windSpeedMps !== undefined) target.windSpeedMps = patch.windSpeedMps;
    if (patch.sunIntensity !== undefined) target.sunIntensity = patch.sunIntensity;
    if (patch.duneProximity !== undefined) target.duneProximity = patch.duneProximity;
    if (patch.slotEnclosure !== undefined) target.slotEnclosure = patch.slotEnclosure;
    if (patch.submerged !== undefined) target.submerged = patch.submerged;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.ends !== undefined) target.ends = patch.ends;
    if (patch.bands !== undefined) target.bands = patch.bands;
    if (patch.sNorm !== undefined) target.sNorm = patch.sNorm;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = normalizeDesertCanyonSeed(patch.seed, target.seed);
  }
  return sanitizeDesertCanyonSample(target, target);
}

/**
 * Pure, deterministic mapper turning a `DesertCanyonSample` into clamped `[0, 1]` targets
 * for Singing Sand Dune Booming, Canyon/Hoodoo Rock-Slot Whistles, Salt-Flat Thermal Crust
 * Crackle, and Near-Ground Sand-Saltation Whisper (`< 80 m` AGL).
 */
export function computeDesertCanyonTargets(
  rawSample: Readonly<DesertCanyonSampleInput> | null | undefined,
): DesertCanyonTargets {
  const s = sanitizeDesertCanyonSample(rawSample, emptyDesertCanyonSample());
  const biomeMode = resolveDesertCanyonBiomeMode(s.generatorId);
  const inOptionBWindow =
    s.inOptionBWindow || isDesertCanyonInOptionBWindow(s.ends, s.bands, s.sNorm);
  const airless = s.airDensity <= DESERT_CANYON_VACUUM_DENSITY;
  const aglM = Math.max(0, s.altitudeM - s.groundH);
  const tooHigh = aglM >= DESERT_CANYON_MAX_AGL_M;
  const windNorm = clamp01(s.windSpeedMps / 24);

  if (
    airless ||
    s.wrecked ||
    s.submerged ||
    inOptionBWindow ||
    biomeMode === 'inactive' ||
    tooHigh ||
    s.gain <= 0
  ) {
    return {
      active: false,
      biomeMode,
      inOptionBWindow,
      singingDune: 0,
      canyonWhistle: 0,
      saltCrackle: 0,
      sandSaltation: 0,
      windNorm,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const densityScale = clamp01(0.45 + 0.55 * Math.min(2, s.airDensity));
  const motionScale = s.reducedMotion ? 0.72 : 1;
  const highAltFade = 1 - smoothstep01(120, DESERT_CANYON_MAX_AGL_M, aglM);
  const saltationAltFade =
    aglM >= DESERT_CANYON_SALTATION_MAX_AGL_M
      ? 0
      : 1 - smoothstep01(8, DESERT_CANYON_SALTATION_MAX_AGL_M, aglM);

  const duneWeight = biomeMode === 'dune-rich' ? 1.0 : biomeMode === 'canyon-rich' ? 0.14 : 0;
  const whistleWeight = biomeMode === 'canyon-rich' ? 1.0 : biomeMode === 'dune-rich' ? 0.22 : 0.12;
  const crackleWeight = biomeMode === 'salar-rich' ? 1.0 : biomeMode === 'canyon-rich' ? 0.2 : 0.08;
  const saltationWeight =
    biomeMode === 'dune-rich' ? 1.0 : biomeMode === 'canyon-rich' ? 0.65 : 0.4;

  const singingDune = clamp01(
    duneWeight *
      s.duneProximity *
      (0.28 + 0.72 * smoothstep01(0.12, 0.85, windNorm)) *
      (1 - smoothstep01(60, 480, aglM)) *
      densityScale *
      motionScale,
  );
  const canyonWhistle = clamp01(
    whistleWeight *
      (0.35 + 0.65 * s.slotEnclosure) *
      (0.22 + 0.78 * smoothstep01(0.08, 0.9, windNorm)) *
      highAltFade *
      densityScale *
      motionScale,
  );
  const saltCrackle = clamp01(
    crackleWeight *
      (0.35 + 0.65 * s.sunIntensity) *
      (1 - smoothstep01(15, 160, aglM)) *
      densityScale *
      (s.reducedMotion ? 0.6 : 1),
  );
  const sandSaltation = clamp01(
    saltationWeight *
      smoothstep01(0.08, 0.8, windNorm) *
      saltationAltFade *
      densityScale *
      motionScale,
  );

  const active =
    singingDune > 1e-4 || canyonWhistle > 1e-4 || saltCrackle > 1e-4 || sandSaltation > 1e-4;

  return {
    active,
    biomeMode,
    inOptionBWindow,
    singingDune,
    canyonWhistle,
    saltCrackle,
    sandSaltation,
    windNorm,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
