// Pure types, magnetospheric aurora modes, O'Neill Option B skylight transmission &
// deterministic target mapper for `AuroraChoirProcessor` (`arcward-aurora-choir`, 29th procedural AudioWorklet, M3/M6).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const AURORA_CHOIR_PROCESSOR_NAME = 'arcward-aurora-choir';
export const AURORA_CHOIR_VACUUM_DENSITY = 0.005;
export const AURORA_CHOIR_MIN_ACTIVITY = 0.02;
export const AURORA_CHOIR_MAX_VOICES = 6;
export const AURORA_CHOIR_BUDGET_MS = 0.05;

export const AURORA_CHOIR_MODES = [
  'polar-curtain',
  'eclipse-corona',
  'fjord-phosphor',
  'relay-harmonic',
] as const;
export type AuroraChoirMode = (typeof AURORA_CHOIR_MODES)[number];

export function isAuroraChoirMode(v: unknown): v is AuroraChoirMode {
  return (
    v === 'polar-curtain' ||
    v === 'eclipse-corona' ||
    v === 'fjord-phosphor' ||
    v === 'relay-harmonic'
  );
}

export interface AuroraModeProfile {
  readonly rootHz: number;
  readonly secondRatio: number;
  readonly thirdRatio: number;
  readonly whisperHz: number;
  readonly whisperQ: number;
  readonly glintRateScale: number;
  readonly shimmerDepth: number;
}

export const AURORA_MODE_PROFILES: Readonly<Record<AuroraChoirMode, AuroraModeProfile>> = {
  'polar-curtain': {
    rootHz: 220,
    secondRatio: 1.5,
    thirdRatio: 2.25,
    whisperHz: 1_850,
    whisperQ: 1.8,
    glintRateScale: 1.0,
    shimmerDepth: 0.22,
  },
  'eclipse-corona': {
    rootHz: 196,
    secondRatio: 1.5,
    thirdRatio: 2.0,
    whisperHz: 1_240,
    whisperQ: 2.2,
    glintRateScale: 0.65,
    shimmerDepth: 0.16,
  },
  'fjord-phosphor': {
    rootHz: 246.94,
    secondRatio: 1.5,
    thirdRatio: 2.25,
    whisperHz: 2_250,
    whisperQ: 1.65,
    glintRateScale: 1.35,
    shimmerDepth: 0.24,
  },
  'relay-harmonic': {
    rootHz: 261.63,
    secondRatio: 1.5,
    thirdRatio: 2.5,
    whisperHz: 2_600,
    whisperQ: 2.4,
    glintRateScale: 1.15,
    shimmerDepth: 0.2,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeAuroraChoirSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5a7f_3c91,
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

export interface AuroraChoirSample {
  /** Magnetospheric acoustic mode shaping harmonic ratios, whisper filter & glint cadence. */
  mode: AuroraChoirMode;
  /** Polar aurora curtain intensity `[0, 1]`. */
  auroraIntensity: number;
  /** Ringworld shadow-square eclipse totality depth `[0, 1]`. */
  eclipseDepth: number;
  /** Nighttime darkness factor `[0, 1]` (1 = full night, boosts aurora clarity). */
  nightFactor: number;
  /** Listener altitude in metres (`0..30_000`) lifting electrophonic clarity at high altitudes. */
  altitudeM: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True when beneath an O'Neill Option B glass skylight bay (brightens sky-choir transmission). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type AuroraChoirSampleInput = Omit<Partial<AuroraChoirSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_AURORA_CHOIR_SAMPLE: Readonly<AuroraChoirSample> = {
  mode: 'polar-curtain',
  auroraIntensity: 0,
  eclipseDepth: 0,
  nightFactor: 0.85,
  altitudeM: 20,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.65,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5a7f_3c91,
};

export interface AuroraChoirTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly choirLevel: number;
  readonly rootHz: number;
  readonly secondHz: number;
  readonly thirdHz: number;
  readonly whisperLevel: number;
  readonly whisperHz: number;
  readonly whisperQ: number;
  readonly glintRateHz: number;
  readonly shimmerDepth: number;
  readonly windowTransmission: number;
  readonly masterGain: number;
}

export interface AuroraChoirStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly glintCount: number;
  readonly chimeCount: number;
  readonly choirEnv: number;
  readonly whisperEnv: number;
  readonly peakAbs: number;
}

export function emptyAuroraChoirSample(): AuroraChoirSample {
  return { ...DEFAULT_AURORA_CHOIR_SAMPLE };
}

export function mergeAuroraChoirSample(
  base: AuroraChoirSample,
  patch: Readonly<AuroraChoirSampleInput> | null | undefined,
): AuroraChoirSample {
  if (!patch || typeof patch !== 'object') return base;
  if (isAuroraChoirMode(patch.mode)) base.mode = patch.mode;
  if (patch.auroraIntensity !== undefined) {
    base.auroraIntensity = clamp01(patch.auroraIntensity);
  }
  if (patch.eclipseDepth !== undefined) {
    base.eclipseDepth = clamp01(patch.eclipseDepth);
  }
  if (patch.nightFactor !== undefined) {
    base.nightFactor = clamp01(patch.nightFactor);
  }
  if (patch.altitudeM !== undefined) {
    base.altitudeM = clampFinite(patch.altitudeM, 0, 30_000, base.altitudeM);
  }
  if (patch.airDensity !== undefined) {
    base.airDensity = clampFinite(patch.airDensity, 0, 4, base.airDensity);
  }
  if (typeof patch.wrecked === 'boolean') {
    base.wrecked = patch.wrecked;
  }
  if (typeof patch.inOptionBWindow === 'boolean') {
    base.inOptionBWindow = patch.inOptionBWindow;
  }
  if (patch.gain !== undefined) {
    base.gain = clampFinite(patch.gain, 0, 2, base.gain);
  }
  if (typeof patch.reducedMotion === 'boolean') {
    base.reducedMotion = patch.reducedMotion;
  }
  if (typeof patch.monoAudio === 'boolean') {
    base.monoAudio = patch.monoAudio;
  }
  if (patch.seed !== undefined) {
    base.seed = normalizeAuroraChoirSeed(patch.seed, base.seed);
  }
  return base;
}

/**
 * Pure deterministic target mapper for `AuroraChoirEngine`.
 * Enforces exact `0.0000` silence in airless vacuum, on wrecked hulks, or when both
 * aurora curtain intensity and eclipse depth are below `AURORA_CHOIR_MIN_ACTIVITY`.
 */
export function computeAuroraChoirTargets(sample: Readonly<AuroraChoirSample>): AuroraChoirTargets {
  const mode = isAuroraChoirMode(sample.mode) ? sample.mode : 'polar-curtain';
  const profile = AURORA_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const vacuumSilent = sample.wrecked || airDensity <= AURORA_CHOIR_VACUUM_DENSITY;
  const aurora = clamp01(sample.auroraIntensity);
  const eclipse = clamp01(sample.eclipseDepth);
  const night = clamp01(sample.nightFactor);
  const altNorm = clamp01(clampFinite(sample.altitudeM, 0, 30_000, 0) / 4_000);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);

  // Nighttime elevates polar curtain perception; eclipse totality sings even during local day.
  const effectiveAurora = aurora * (0.35 + 0.65 * night);
  const combinedActivity = Math.max(effectiveAurora, eclipse * 0.92);

  if (vacuumSilent || masterGain <= 1e-4 || combinedActivity <= AURORA_CHOIR_MIN_ACTIVITY) {
    return {
      active: false,
      vacuumSilent,
      choirLevel: 0,
      rootHz: profile.rootHz,
      secondHz: profile.rootHz * profile.secondRatio,
      thirdHz: profile.rootHz * profile.thirdRatio,
      whisperLevel: 0,
      whisperHz: profile.whisperHz,
      whisperQ: profile.whisperQ,
      glintRateHz: 0,
      shimmerDepth: 0,
      windowTransmission: sample.inOptionBWindow ? 1.15 : 1.0,
      masterGain: 0,
    };
  }

  const airScale = Math.min(1.25, Math.sqrt(Math.min(airDensity, 1.6)));
  // Looking straight up through an O'Neill Option B structural glass bay gently brightens
  // skyward aurora/eclipse resonance (bounded safely by the soft-knee limiter).
  const windowTransmission = sample.inOptionBWindow ? 1.15 : 1.0;
  const activity = Math.max(
    0,
    Math.min(1, (combinedActivity - AURORA_CHOIR_MIN_ACTIVITY) / (1 - AURORA_CHOIR_MIN_ACTIVITY)),
  );
  const altLift = 1 + 0.25 * altNorm;
  const choirLevel = Math.min(0.62, activity * 0.42 * airScale * windowTransmission);
  const whisperLevel = Math.min(
    0.45,
    (effectiveAurora * 0.28 + eclipse * 0.14) * airScale * altLift * windowTransmission,
  );
  const whisperHz = Math.min(
    4_800,
    profile.whisperHz * (1 + 0.22 * altNorm + (sample.inOptionBWindow ? 0.12 : 0)),
  );
  const glintRateHz = Math.min(
    3.5,
    (0.18 + effectiveAurora * 1.45 + eclipse * 0.55) * profile.glintRateScale * altLift,
  );
  const shimmerDepth = sample.reducedMotion ? 0 : profile.shimmerDepth * (0.4 + 0.6 * activity);

  return {
    active: true,
    vacuumSilent: false,
    choirLevel,
    rootHz: profile.rootHz,
    secondHz: profile.rootHz * profile.secondRatio,
    thirdHz: profile.rootHz * profile.thirdRatio,
    whisperLevel,
    whisperHz,
    whisperQ: profile.whisperQ,
    glintRateHz,
    shimmerDepth,
    windowTransmission,
    masterGain,
  };
}
