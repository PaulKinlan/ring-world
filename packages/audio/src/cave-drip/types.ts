// Pure types, subterranean cavern acoustic themes, O'Neill Option B glass-bay honesty &
// deterministic target mapper for `CaveDripProcessor` (`arcward-cave-drip`, 28th procedural AudioWorklet, M3).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const CAVE_DRIP_PROCESSOR_NAME = 'arcward-cave-drip';
export const CAVE_DRIP_VACUUM_DENSITY = 0.005;
export const CAVE_DRIP_MIN_ENCLOSURE = 0.02;
export const CAVE_DRIP_MAX_VOICES = 6;

export const CAVE_ACOUSTIC_THEMES = [
  'karst-cenote',
  'root-hall',
  'ember-tube',
  'ice-grotto',
  'metal-vault',
] as const;
export type CaveAcousticTheme = (typeof CAVE_ACOUSTIC_THEMES)[number];

export function isCaveAcousticTheme(v: unknown): v is CaveAcousticTheme {
  return (
    v === 'karst-cenote' ||
    v === 'root-hall' ||
    v === 'ember-tube' ||
    v === 'ice-grotto' ||
    v === 'metal-vault'
  );
}

export interface CaveThemeProfile {
  readonly draftHz: number;
  readonly draftQ: number;
  readonly dripPitchMinHz: number;
  readonly dripPitchMaxHz: number;
  readonly dripRateScale: number;
  readonly undercroftWeight: number;
  readonly humRootHz: number;
}

export const CAVE_THEME_PROFILES: Readonly<Record<CaveAcousticTheme, CaveThemeProfile>> = {
  'karst-cenote': {
    draftHz: 185,
    draftQ: 1.6,
    dripPitchMinHz: 680,
    dripPitchMaxHz: 1_550,
    dripRateScale: 1.35,
    undercroftWeight: 0.15,
    humRootHz: 98,
  },
  'root-hall': {
    draftHz: 155,
    draftQ: 1.9,
    dripPitchMinHz: 520,
    dripPitchMaxHz: 1_180,
    dripRateScale: 0.95,
    undercroftWeight: 0.55,
    humRootHz: 82.41,
  },
  'ember-tube': {
    draftHz: 130,
    draftQ: 1.35,
    dripPitchMinHz: 460,
    dripPitchMaxHz: 980,
    dripRateScale: 0.45,
    undercroftWeight: 0.3,
    humRootHz: 73.42,
  },
  'ice-grotto': {
    draftHz: 240,
    draftQ: 2.3,
    dripPitchMinHz: 880,
    dripPitchMaxHz: 2_100,
    dripRateScale: 1.1,
    undercroftWeight: 0.1,
    humRootHz: 110,
  },
  'metal-vault': {
    draftHz: 165,
    draftQ: 2.6,
    dripPitchMinHz: 740,
    dripPitchMaxHz: 1_720,
    dripRateScale: 0.65,
    undercroftWeight: 0.95,
    humRootHz: 110,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeCaveDripSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x6c4a_2e91,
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

export interface CaveDripSample {
  /** Cavern acoustic theme shaping draft resonance, drip pitch & metallic undercroft hum. */
  theme: CaveAcousticTheme;
  /** Normalized subterranean enclosure `[0, 1]` (`<= 0.02` is outdoors -> exact `0.0000`). */
  enclosure: number;
  /** Normalized subterranean water wetness `[0, 1]` driving stalactite drip rate & splash. */
  wetness: number;
  /** Depth below terrain surface in metres (`0..300`) darkening cavern resonance. */
  depthM: number;
  /** Proximity to metallic Builders' Undercroft foundation `[0, 1]`. */
  undercroft: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True when over an O'Neill Option B glass window bay (no caves -> exact `0.0000`). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type CaveDripSampleInput = Omit<Partial<CaveDripSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_CAVE_DRIP_SAMPLE: Readonly<CaveDripSample> = {
  theme: 'karst-cenote',
  enclosure: 0,
  wetness: 0.4,
  depthM: 0,
  undercroft: 0,
  airDensity: 1,
  inOptionBWindow: false,
  gain: 0.7,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x6c4a_2e91,
};

export interface CaveDripTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly cavernDraft: number;
  readonly draftHz: number;
  readonly draftQ: number;
  readonly dripRateHz: number;
  readonly dripPitchMinHz: number;
  readonly dripPitchMaxHz: number;
  readonly undercroftHum: number;
  readonly humRootHz: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface CaveDripStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly dripCount: number;
  readonly rumbleCount: number;
  readonly draftEnv: number;
  readonly humEnv: number;
  readonly peakAbs: number;
}

export function emptyCaveDripSample(): CaveDripSample {
  return { ...DEFAULT_CAVE_DRIP_SAMPLE };
}

export function sanitizeCaveDripSample(
  input: Readonly<CaveDripSampleInput> | null | undefined,
  out: CaveDripSample,
): CaveDripSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_CAVE_DRIP_SAMPLE;
  out.theme = isCaveAcousticTheme(src.theme) ? src.theme : DEFAULT_CAVE_DRIP_SAMPLE.theme;
  out.enclosure = clampFinite(src.enclosure, 0, 1, DEFAULT_CAVE_DRIP_SAMPLE.enclosure);
  out.wetness = clampFinite(src.wetness, 0, 1, DEFAULT_CAVE_DRIP_SAMPLE.wetness);
  out.depthM = clampFinite(src.depthM, 0, 300, DEFAULT_CAVE_DRIP_SAMPLE.depthM);
  out.undercroft = clampFinite(src.undercroft, 0, 1, DEFAULT_CAVE_DRIP_SAMPLE.undercroft);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_CAVE_DRIP_SAMPLE.airDensity);
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_CAVE_DRIP_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  out.seed = normalizeCaveDripSeed(src.seed, DEFAULT_CAVE_DRIP_SAMPLE.seed);
  return out;
}

export function mergeCaveDripSample(
  target: CaveDripSample,
  patch: Readonly<CaveDripSampleInput> | null | undefined,
): CaveDripSample {
  if (patch && typeof patch === 'object') {
    if (patch.theme !== undefined) target.theme = patch.theme;
    if (patch.enclosure !== undefined) target.enclosure = patch.enclosure;
    if (patch.wetness !== undefined) target.wetness = patch.wetness;
    if (patch.depthM !== undefined) target.depthM = patch.depthM;
    if (patch.undercroft !== undefined) target.undercroft = patch.undercroft;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) {
      target.seed = normalizeCaveDripSeed(patch.seed, target.seed);
    }
  }
  return sanitizeCaveDripSample(target, target);
}

/**
 * Pure deterministic target mapper converting subterranean cavern enclosure, wetness, depth,
 * undercroft proximity & atmosphere into smooth DSP targets.
 * Guarantees exact `0` targets outdoors, over Option B glass bays, or in hard vacuum.
 */
export function computeCaveDripTargets(sample: Readonly<CaveDripSample>): CaveDripTargets {
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const enclosure = clamp01(sample.enclosure);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);
  const reducedMotion = Boolean(sample.reducedMotion);
  const monoAudio = Boolean(sample.monoAudio);
  const profile = CAVE_THEME_PROFILES[sample.theme] ?? CAVE_THEME_PROFILES['karst-cenote'];
  const vacuumSilent = airDensity <= CAVE_DRIP_VACUUM_DENSITY;

  if (
    vacuumSilent ||
    sample.inOptionBWindow ||
    enclosure <= CAVE_DRIP_MIN_ENCLOSURE ||
    masterGain <= 1e-4
  ) {
    return {
      active: false,
      vacuumSilent,
      cavernDraft: 0,
      draftHz: profile.draftHz,
      draftQ: profile.draftQ,
      dripRateHz: 0,
      dripPitchMinHz: profile.dripPitchMinHz,
      dripPitchMaxHz: profile.dripPitchMaxHz,
      undercroftHum: 0,
      humRootHz: profile.humRootHz,
      masterGain,
      reducedMotion,
      monoAudio,
    };
  }

  const densityGain = Math.min(1.2, Math.sqrt(airDensity));
  const wetness = clamp01(sample.wetness);
  const depthFrac = clamp01(clampFinite(sample.depthM, 0, 300, 0) / 220);
  const undercroft = clamp01(sample.undercroft);

  const cavernDraft = clamp01(enclosure * densityGain * (0.45 + 0.45 * (1 - 0.35 * depthFrac)));
  const draftHz = Math.max(85, profile.draftHz * (1 - 0.3 * depthFrac));
  const dripRateHz =
    enclosure *
    wetness *
    profile.dripRateScale *
    (0.65 + 0.75 * depthFrac) *
    (reducedMotion ? 0.45 : 1) *
    2.4;
  const undercroftHum = clamp01(
    enclosure * densityGain * (undercroft * 0.75 + profile.undercroftWeight * 0.35 * depthFrac),
  );

  return {
    active: true,
    vacuumSilent: false,
    cavernDraft,
    draftHz,
    draftQ: profile.draftQ,
    dripRateHz,
    dripPitchMinHz: profile.dripPitchMinHz,
    dripPitchMaxHz: profile.dripPitchMaxHz,
    undercroftHum,
    humRootHz: profile.humRootHz,
    masterGain,
    reducedMotion,
    monoAudio,
  };
}
