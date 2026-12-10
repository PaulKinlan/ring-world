// Pure types, salar salt-flat acoustic modes, Option B glass-bay exclusion & deterministic target
// mapper for `SalarSaltflatsProcessor` (`arcward-salar-saltflats`, 34th procedural AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const SALAR_SALTFLATS_PROCESSOR_NAME = 'arcward-salar-saltflats';
export const SALAR_SALTFLATS_VACUUM_DENSITY = 0.005;
export const SALAR_SALTFLATS_MIN_PRESENCE = 0.02;
export const SALAR_SALTFLATS_MAX_VOICES = 6;
export const SALAR_SALTFLATS_BUDGET_MS = 0.05;

export const SALAR_SALTFLATS_MODES = [
  'mirror-basin',
  'polygon-crust',
  'brine-terrace',
  'halite-spire',
] as const;
export type SalarSaltflatsMode = (typeof SALAR_SALTFLATS_MODES)[number];

export function isSalarSaltflatsMode(v: unknown): v is SalarSaltflatsMode {
  return (
    v === 'mirror-basin' || v === 'polygon-crust' || v === 'brine-terrace' || v === 'halite-spire'
  );
}

export interface SalarSaltflatsModeProfile {
  readonly shimmerHz: number;
  readonly shimmerQ: number;
  readonly humHz: number;
  readonly humQ: number;
  readonly crackleBaseHz: number;
  readonly chimeBaseHz: number;
  readonly crackleRateScale: number;
  readonly chimeRateScale: number;
}

export const SALAR_SALTFLATS_MODE_PROFILES: Readonly<
  Record<SalarSaltflatsMode, SalarSaltflatsModeProfile>
> = {
  'mirror-basin': {
    shimmerHz: 1_180,
    shimmerQ: 2.6,
    humHz: 196,
    humQ: 2.8,
    crackleBaseHz: 2_650,
    chimeBaseHz: 784,
    crackleRateScale: 0.75,
    chimeRateScale: 1.25,
  },
  'polygon-crust': {
    shimmerHz: 1_540,
    shimmerQ: 2.2,
    humHz: 164,
    humQ: 2.4,
    crackleBaseHz: 3_350,
    chimeBaseHz: 660,
    crackleRateScale: 1.45,
    chimeRateScale: 0.8,
  },
  'brine-terrace': {
    shimmerHz: 940,
    shimmerQ: 2.0,
    humHz: 148,
    humQ: 2.5,
    crackleBaseHz: 2_250,
    chimeBaseHz: 588,
    crackleRateScale: 1.05,
    chimeRateScale: 1.1,
  },
  'halite-spire': {
    shimmerHz: 1_760,
    shimmerQ: 3.1,
    humHz: 220,
    humQ: 3.0,
    crackleBaseHz: 3_680,
    chimeBaseHz: 880,
    crackleRateScale: 1.15,
    chimeRateScale: 1.35,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeSalarSaltflatsSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5c3e_9b41,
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

export interface SalarSaltflatsSample {
  /** Salar / brine basin acoustic mode shaping mineral shimmer, thermal crackles & glass chimes. */
  mode: SalarSaltflatsMode;
  /** Salt-flat / crystalline basin proximity presence `[0, 1]`. */
  salarPresence: number;
  /** Solar heat & desiccation factor `[0, 1]` driving halite crust thermal expansion crackles. */
  solarHeat: number;
  /** Local crosswind speed in m/s (`0..40`) driving crystalline wind shimmer & spire overtones. */
  windSpeedMps: number;
  /** Shallow mirror-brine wetness `[0, 1]` shifting balance toward resonant brine chimes. */
  brineFilm: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True over O'Neill Option B transparent glass skylight bays (exact `0.0000` silence). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type SalarSaltflatsSampleInput = Omit<Partial<SalarSaltflatsSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_SALAR_SALTFLATS_SAMPLE: Readonly<SalarSaltflatsSample> = {
  mode: 'mirror-basin',
  salarPresence: 0,
  solarHeat: 0.72,
  windSpeedMps: 7,
  brineFilm: 0.45,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.64,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5c3e_9b41,
};

export interface SalarSaltflatsTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly shimmerLevel: number;
  readonly shimmerHz: number;
  readonly shimmerQ: number;
  readonly humLevel: number;
  readonly humHz: number;
  readonly humQ: number;
  readonly crackleRateHz: number;
  readonly chimeRateHz: number;
  readonly mirageLfoDepth: number;
  readonly masterGain: number;
}

export interface SalarSaltflatsStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly crackleCount: number;
  readonly chimeCount: number;
  readonly shimmerEnv: number;
  readonly humEnv: number;
  readonly peakAbs: number;
}

export function emptySalarSaltflatsSample(): SalarSaltflatsSample {
  return { ...DEFAULT_SALAR_SALTFLATS_SAMPLE };
}

export function mergeSalarSaltflatsSample(
  target: SalarSaltflatsSample,
  patch: Readonly<SalarSaltflatsSampleInput> | null | undefined,
): SalarSaltflatsSample {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return target;
  if (Object.hasOwn(patch, 'mode') && isSalarSaltflatsMode(patch.mode)) {
    target.mode = patch.mode;
  }
  if (Object.hasOwn(patch, 'salarPresence') && patch.salarPresence !== undefined) {
    target.salarPresence = clamp01(patch.salarPresence);
  }
  if (Object.hasOwn(patch, 'solarHeat') && patch.solarHeat !== undefined) {
    target.solarHeat = clamp01(patch.solarHeat);
  }
  if (Object.hasOwn(patch, 'windSpeedMps') && patch.windSpeedMps !== undefined) {
    target.windSpeedMps = clampFinite(patch.windSpeedMps, 0, 40, target.windSpeedMps);
  }
  if (Object.hasOwn(patch, 'brineFilm') && patch.brineFilm !== undefined) {
    target.brineFilm = clamp01(patch.brineFilm);
  }
  if (Object.hasOwn(patch, 'airDensity') && patch.airDensity !== undefined) {
    target.airDensity = clampFinite(patch.airDensity, 0, 4, target.airDensity);
  }
  if (Object.hasOwn(patch, 'wrecked') && patch.wrecked !== undefined) {
    target.wrecked = Boolean(patch.wrecked);
  }
  if (Object.hasOwn(patch, 'inOptionBWindow') && patch.inOptionBWindow !== undefined) {
    target.inOptionBWindow = Boolean(patch.inOptionBWindow);
  }
  if (Object.hasOwn(patch, 'gain') && patch.gain !== undefined) {
    target.gain = clampFinite(patch.gain, 0, 2, target.gain);
  }
  if (Object.hasOwn(patch, 'reducedMotion') && patch.reducedMotion !== undefined) {
    target.reducedMotion = Boolean(patch.reducedMotion);
  }
  if (Object.hasOwn(patch, 'monoAudio') && patch.monoAudio !== undefined) {
    target.monoAudio = Boolean(patch.monoAudio);
  }
  if (Object.hasOwn(patch, 'seed') && patch.seed !== undefined) {
    target.seed = normalizeSalarSaltflatsSeed(patch.seed, target.seed);
  }
  return target;
}

/**
 * Computes smoothed acoustic DSP targets from a `SalarSaltflatsSample`.
 * Guarantees exact `0.0000` silence in vacuum (`airDensity <= 0.005`), on `'wrecked'` hulks,
 * over O'Neill Option B transparent glass bays (`inOptionBWindow === true`), or when
 * `salarPresence < 0.02` / `gain <= 0`.
 */
export function computeSalarSaltflatsTargets(
  sample: Readonly<SalarSaltflatsSample>,
): SalarSaltflatsTargets {
  const mode = isSalarSaltflatsMode(sample.mode) ? sample.mode : 'mirror-basin';
  const profile = SALAR_SALTFLATS_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const wrecked = Boolean(sample.wrecked);
  const inOptionBWindow = Boolean(sample.inOptionBWindow);
  const vacuumSilent = wrecked || airDensity <= SALAR_SALTFLATS_VACUUM_DENSITY;
  const optionBSilent = inOptionBWindow;
  const gain = clampFinite(sample.gain, 0, 2, 0);
  const presence = clamp01(sample.salarPresence);

  if (vacuumSilent || optionBSilent || presence < SALAR_SALTFLATS_MIN_PRESENCE || gain <= 1e-4) {
    return {
      active: false,
      vacuumSilent,
      optionBSilent,
      shimmerLevel: 0,
      shimmerHz: profile.shimmerHz,
      shimmerQ: profile.shimmerQ,
      humLevel: 0,
      humHz: profile.humHz,
      humQ: profile.humQ,
      crackleRateHz: 0,
      chimeRateHz: 0,
      mirageLfoDepth: 0,
      masterGain: 0,
    };
  }

  const heat = clamp01(sample.solarHeat);
  const windNorm = clampFinite(sample.windSpeedMps, 0, 40, 0) / 40;
  const brine = clamp01(sample.brineFilm);
  const reducedMotion = Boolean(sample.reducedMotion);
  const airScale = Math.min(1.25, Math.sqrt(airDensity));

  // Dry crystalline salt-crust wind shimmer rises with crosswind and solar heat.
  const shimmerLevel = clamp01(presence * (0.14 + 0.42 * windNorm + 0.12 * heat) * airScale);
  const shimmerHz = clampFinite(
    profile.shimmerHz * (0.86 + 0.44 * windNorm + 0.1 * (1 - brine)),
    420,
    3_400,
    profile.shimmerHz,
  );
  const shimmerQ = clampFinite(profile.shimmerQ * (1 - 0.2 * windNorm), 1.0, 4.8, profile.shimmerQ);

  // Subtle flat-basin acoustic refraction hum swells softly over glassy brine flats.
  const humLevel = clamp01(presence * (0.12 + 0.22 * brine + 0.14 * windNorm) * airScale);
  const humHz = clampFinite(profile.humHz * (0.94 + 0.18 * windNorm), 85, 360, profile.humHz);
  const humQ = profile.humQ;

  const motionScale = reducedMotion ? 0.5 : 1;

  // Thermal halite crust expansion crackles peak under high sun on drier crust.
  const rawCrackleRate =
    presence *
    (0.35 + 1.65 * heat) *
    (1.15 - 0.45 * brine) *
    profile.crackleRateScale *
    motionScale;
  const crackleRateHz = clampFinite(rawCrackleRate, 0, 3.2, 0);

  // Ethereal brine-mirror & spire glass chimes emerge with brine film and steady crosswind.
  const rawChimeRate =
    presence * (0.18 + 0.72 * brine + 0.35 * windNorm) * profile.chimeRateScale * motionScale;
  const chimeRateHz = clampFinite(rawChimeRate, 0, 1.6, 0);

  const mirageLfoDepth = reducedMotion ? 0 : clamp01(0.14 + 0.22 * heat);

  return {
    active: true,
    vacuumSilent: false,
    optionBSilent: false,
    shimmerLevel,
    shimmerHz,
    shimmerQ,
    humLevel,
    humHz,
    humQ,
    crackleRateHz,
    chimeRateHz,
    mirageLfoDepth,
    masterGain: gain,
  };
}
