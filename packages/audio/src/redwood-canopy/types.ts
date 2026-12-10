// Pure types, old-growth canopy modes, Option B glass-bay exclusion & deterministic target mapper
// for `RedwoodCanopyProcessor` (`arcward-redwood-canopy`, 31st procedural AudioWorklet, M3).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const REDWOOD_CANOPY_PROCESSOR_NAME = 'arcward-redwood-canopy';
export const REDWOOD_CANOPY_VACUUM_DENSITY = 0.005;
export const REDWOOD_CANOPY_MIN_DENSITY = 0.02;
export const REDWOOD_CANOPY_MAX_VOICES = 6;
export const REDWOOD_CANOPY_BUDGET_MS = 0.05;

export const REDWOOD_CANOPY_MODES = [
  'redwood-grove',
  'cloud-canopy',
  'mist-ravine',
  'timber-ridge',
] as const;
export type RedwoodCanopyMode = (typeof REDWOOD_CANOPY_MODES)[number];

export function isRedwoodCanopyMode(v: unknown): v is RedwoodCanopyMode {
  return (
    v === 'redwood-grove' || v === 'cloud-canopy' || v === 'mist-ravine' || v === 'timber-ridge'
  );
}

export interface RedwoodCanopyModeProfile {
  readonly needleHz: number;
  readonly needleQ: number;
  readonly trunkHz: number;
  readonly trunkQ: number;
  readonly dripBaseHz: number;
  readonly callBaseHz: number;
  readonly dripRateScale: number;
  readonly callRateScale: number;
}

export const REDWOOD_CANOPY_MODE_PROFILES: Readonly<
  Record<RedwoodCanopyMode, RedwoodCanopyModeProfile>
> = {
  'redwood-grove': {
    needleHz: 1_750,
    needleQ: 1.45,
    trunkHz: 145,
    trunkQ: 2.1,
    dripBaseHz: 1_120,
    callBaseHz: 620,
    dripRateScale: 1.1,
    callRateScale: 0.95,
  },
  'cloud-canopy': {
    needleHz: 2_180,
    needleQ: 1.65,
    trunkHz: 185,
    trunkQ: 1.8,
    dripBaseHz: 1_360,
    callBaseHz: 1_040,
    dripRateScale: 1.45,
    callRateScale: 1.25,
  },
  'mist-ravine': {
    needleHz: 1_420,
    needleQ: 1.8,
    trunkHz: 120,
    trunkQ: 2.35,
    dripBaseHz: 940,
    callBaseHz: 540,
    dripRateScale: 1.3,
    callRateScale: 0.75,
  },
  'timber-ridge': {
    needleHz: 2_480,
    needleQ: 1.35,
    trunkHz: 210,
    trunkQ: 1.95,
    dripBaseHz: 1_240,
    callBaseHz: 860,
    dripRateScale: 0.65,
    callRateScale: 0.85,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeRedwoodCanopySeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x3b6d_8a27,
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

export interface RedwoodCanopySample {
  /** Old-growth forest acoustic mode shaping cathedral needle wind, trunk sway, drips & forest calls. */
  mode: RedwoodCanopyMode;
  /** Canopy overhead foliage density `[0, 1]`. */
  canopyDensity: number;
  /** Local fog / cloud-drip condensate moisture `[0, 1]`. */
  mistMoisture: number;
  /** Local wind speed in m/s (`0..40`) driving high needle soughing and deep trunk creaks. */
  windSpeedMps: number;
  /** Twilight/night factor `[0, 1]` shifting forest calls toward dusk owls & nocturnal thrushes. */
  duskFactor: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True over O'Neill Option B transparent glass skylight bays (exact `0.0000` silence — no forest on glass). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type RedwoodCanopySampleInput = Omit<Partial<RedwoodCanopySample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_REDWOOD_CANOPY_SAMPLE: Readonly<RedwoodCanopySample> = {
  mode: 'redwood-grove',
  canopyDensity: 0,
  mistMoisture: 0.45,
  windSpeedMps: 5,
  duskFactor: 0.3,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.68,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x3b6d_8a27,
};

export interface RedwoodCanopyTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly needleLevel: number;
  readonly needleHz: number;
  readonly needleQ: number;
  readonly trunkLevel: number;
  readonly trunkHz: number;
  readonly trunkQ: number;
  readonly dripRateHz: number;
  readonly callRateHz: number;
  readonly swayLfoDepth: number;
  readonly masterGain: number;
}

export interface RedwoodCanopyStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly dripCount: number;
  readonly callCount: number;
  readonly needleEnv: number;
  readonly trunkEnv: number;
  readonly peakAbs: number;
}

export function emptyRedwoodCanopySample(): RedwoodCanopySample {
  return { ...DEFAULT_REDWOOD_CANOPY_SAMPLE };
}

export function mergeRedwoodCanopySample(
  base: RedwoodCanopySample,
  patch: Readonly<RedwoodCanopySampleInput> | null | undefined,
): RedwoodCanopySample {
  if (!patch || typeof patch !== 'object') return base;
  if (isRedwoodCanopyMode(patch.mode)) base.mode = patch.mode;
  if (patch.canopyDensity !== undefined) {
    base.canopyDensity = clamp01(patch.canopyDensity);
  }
  if (patch.mistMoisture !== undefined) {
    base.mistMoisture = clamp01(patch.mistMoisture);
  }
  if (patch.windSpeedMps !== undefined) {
    base.windSpeedMps = clampFinite(patch.windSpeedMps, 0, 40, base.windSpeedMps);
  }
  if (patch.duskFactor !== undefined) {
    base.duskFactor = clamp01(patch.duskFactor);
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
    base.seed = normalizeRedwoodCanopySeed(patch.seed, base.seed);
  }
  return base;
}

/**
 * Pure deterministic target mapper for `RedwoodCanopyEngine`.
 * Enforces exact `0.0000` silence in airless vacuum, on wrecked hulks, over O'Neill Option B
 * transparent glass bays, or when canopy density is below `REDWOOD_CANOPY_MIN_DENSITY`.
 */
export function computeRedwoodCanopyTargets(
  sample: Readonly<RedwoodCanopySample>,
): RedwoodCanopyTargets {
  const mode = isRedwoodCanopyMode(sample.mode) ? sample.mode : 'redwood-grove';
  const profile = REDWOOD_CANOPY_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const vacuumSilent = sample.wrecked || airDensity <= REDWOOD_CANOPY_VACUUM_DENSITY;
  const optionBSilent = Boolean(sample.inOptionBWindow);
  const canopy = clamp01(sample.canopyDensity);
  const mist = clamp01(sample.mistMoisture);
  const windNorm = clamp01(clampFinite(sample.windSpeedMps, 0, 40, 0) / 18);
  const dusk = clamp01(sample.duskFactor);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);

  if (vacuumSilent || optionBSilent || masterGain <= 1e-4 || canopy <= REDWOOD_CANOPY_MIN_DENSITY) {
    return {
      active: false,
      vacuumSilent,
      optionBSilent,
      needleLevel: 0,
      needleHz: profile.needleHz,
      needleQ: profile.needleQ,
      trunkLevel: 0,
      trunkHz: profile.trunkHz,
      trunkQ: profile.trunkQ,
      dripRateHz: 0,
      callRateHz: 0,
      swayLfoDepth: 0,
      masterGain: 0,
    };
  }

  const airScale = Math.min(1.25, Math.sqrt(Math.min(airDensity, 1.6)));
  const activeFrac = Math.max(
    0,
    Math.min(1, (canopy - REDWOOD_CANOPY_MIN_DENSITY) / (1 - REDWOOD_CANOPY_MIN_DENSITY)),
  );
  const needleLevel = Math.min(0.44, activeFrac * (0.1 + 0.32 * windNorm) * airScale);
  const needleHz = Math.min(4_200, profile.needleHz * (0.82 + 0.52 * windNorm));
  const trunkLevel = Math.min(0.36, activeFrac * (0.06 + 0.28 * windNorm * windNorm) * airScale);
  const trunkHz = Math.min(340, profile.trunkHz * (0.9 + 0.24 * windNorm));
  const dripRateHz = Math.min(4.0, (0.2 + 2.1 * activeFrac * mist) * profile.dripRateScale);
  const callRateHz = Math.min(
    1.8,
    (0.08 + 0.65 * activeFrac * (0.35 + 0.65 * dusk)) * profile.callRateScale,
  );
  const swayLfoDepth = sample.reducedMotion ? 0 : 0.24 * (0.35 + 0.65 * windNorm);

  return {
    active: true,
    vacuumSilent: false,
    optionBSilent: false,
    needleLevel,
    needleHz,
    needleQ: profile.needleQ,
    trunkLevel,
    trunkHz,
    trunkQ: profile.trunkQ,
    dripRateHz,
    callRateHz,
    swayLfoDepth,
    masterGain,
  };
}
