// Pure types, basalt-steppe acoustic modes, Option B glass-bay exclusion & deterministic target
// mapper for `ObsidianSteppeProcessor` (`arcward-obsidian-steppe`, 32nd procedural AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const OBSIDIAN_STEPPE_PROCESSOR_NAME = 'arcward-obsidian-steppe';
export const OBSIDIAN_STEPPE_VACUUM_DENSITY = 0.005;
export const OBSIDIAN_STEPPE_MIN_PRESENCE = 0.02;
export const OBSIDIAN_STEPPE_MAX_VOICES = 6;
export const OBSIDIAN_STEPPE_BUDGET_MS = 0.05;

export const OBSIDIAN_STEPPE_MODES = [
  'basalt-harp',
  'obsidian-plain',
  'sea-stack',
  'mesa-rim',
] as const;
export type ObsidianSteppeMode = (typeof OBSIDIAN_STEPPE_MODES)[number];

export function isObsidianSteppeMode(v: unknown): v is ObsidianSteppeMode {
  return v === 'basalt-harp' || v === 'obsidian-plain' || v === 'sea-stack' || v === 'mesa-rim';
}

export interface ObsidianSteppeModeProfile {
  readonly harpHz: number;
  readonly harpQ: number;
  readonly humHz: number;
  readonly humQ: number;
  readonly shardBaseHz: number;
  readonly columnBaseHz: number;
  readonly shardRateScale: number;
  readonly columnRateScale: number;
}

export const OBSIDIAN_STEPPE_MODE_PROFILES: Readonly<
  Record<ObsidianSteppeMode, ObsidianSteppeModeProfile>
> = {
  'basalt-harp': {
    harpHz: 520,
    harpQ: 6.2,
    humHz: 96,
    humQ: 2.4,
    shardBaseHz: 2_240,
    columnBaseHz: 262,
    shardRateScale: 0.95,
    columnRateScale: 1.35,
  },
  'obsidian-plain': {
    harpHz: 780,
    harpQ: 4.8,
    humHz: 84,
    humQ: 2.1,
    shardBaseHz: 2_880,
    columnBaseHz: 330,
    shardRateScale: 1.4,
    columnRateScale: 0.9,
  },
  'sea-stack': {
    harpHz: 390,
    harpQ: 5.5,
    humHz: 74,
    humQ: 2.6,
    shardBaseHz: 1_860,
    columnBaseHz: 220,
    shardRateScale: 0.85,
    columnRateScale: 1.2,
  },
  'mesa-rim': {
    harpHz: 640,
    harpQ: 4.2,
    humHz: 108,
    humQ: 1.9,
    shardBaseHz: 2_420,
    columnBaseHz: 294,
    shardRateScale: 1.15,
    columnRateScale: 0.8,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeObsidianSteppeSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x5c2e_91b3,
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

export interface ObsidianSteppeSample {
  /** Basalt/obsidian geological acoustic mode shaping aeolian harps, sub-hum, shards & column chimes. */
  mode: ObsidianSteppeMode;
  /** Volcanic-glass / columnar basalt terrain presence `[0, 1]`. */
  steppePresence: number;
  /** Mineral dryness / crystalline scree density `[0, 1]` driving vitreous shard clinks. */
  mineralDryness: number;
  /** Local crosswind speed in m/s (`0..40`) driving aeolian basalt harps and column resonance. */
  windSpeedMps: number;
  /** Thermal gradient / twilight cooling `[0, 1]` driving volcanic glass fracture ticks. */
  thermalShift: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True over O'Neill Option B transparent glass skylight bays (exact `0.0000` silence — no basalt steppe on glass). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type ObsidianSteppeSampleInput = Omit<Partial<ObsidianSteppeSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_OBSIDIAN_STEPPE_SAMPLE: Readonly<ObsidianSteppeSample> = {
  mode: 'basalt-harp',
  steppePresence: 0,
  mineralDryness: 0.65,
  windSpeedMps: 7,
  thermalShift: 0.35,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.66,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x5c2e_91b3,
};

export interface ObsidianSteppeTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly harpLevel: number;
  readonly harpHz: number;
  readonly harpQ: number;
  readonly humLevel: number;
  readonly humHz: number;
  readonly humQ: number;
  readonly shardRateHz: number;
  readonly columnRateHz: number;
  readonly gustLfoDepth: number;
  readonly masterGain: number;
}

export interface ObsidianSteppeStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly shardCount: number;
  readonly columnCount: number;
  readonly harpEnv: number;
  readonly humEnv: number;
  readonly peakAbs: number;
}

export function emptyObsidianSteppeSample(): ObsidianSteppeSample {
  return { ...DEFAULT_OBSIDIAN_STEPPE_SAMPLE };
}

export function mergeObsidianSteppeSample(
  base: ObsidianSteppeSample,
  patch: Readonly<ObsidianSteppeSampleInput> | null | undefined,
): ObsidianSteppeSample {
  if (!patch || typeof patch !== 'object') return base;
  if (isObsidianSteppeMode(patch.mode)) base.mode = patch.mode;
  if (patch.steppePresence !== undefined) {
    base.steppePresence = clamp01(patch.steppePresence);
  }
  if (patch.mineralDryness !== undefined) {
    base.mineralDryness = clamp01(patch.mineralDryness);
  }
  if (patch.windSpeedMps !== undefined) {
    base.windSpeedMps = clampFinite(patch.windSpeedMps, 0, 40, base.windSpeedMps);
  }
  if (patch.thermalShift !== undefined) {
    base.thermalShift = clamp01(patch.thermalShift);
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
    base.seed = normalizeObsidianSteppeSeed(patch.seed, base.seed);
  }
  return base;
}

/**
 * Pure deterministic target mapper for `ObsidianSteppeEngine`.
 * Enforces exact `0.0000` silence in airless vacuum, on wrecked hulks, over O'Neill Option B
 * transparent glass bays, or when steppe presence is below `OBSIDIAN_STEPPE_MIN_PRESENCE`.
 */
export function computeObsidianSteppeTargets(
  sample: Readonly<ObsidianSteppeSample>,
): ObsidianSteppeTargets {
  const mode = isObsidianSteppeMode(sample.mode) ? sample.mode : 'basalt-harp';
  const profile = OBSIDIAN_STEPPE_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const vacuumSilent = sample.wrecked || airDensity <= OBSIDIAN_STEPPE_VACUUM_DENSITY;
  const optionBSilent = Boolean(sample.inOptionBWindow);
  const presence = clamp01(sample.steppePresence);
  const dryness = clamp01(sample.mineralDryness);
  const windNorm = clamp01(clampFinite(sample.windSpeedMps, 0, 40, 0) / 20);
  const thermal = clamp01(sample.thermalShift);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);

  if (
    vacuumSilent ||
    optionBSilent ||
    masterGain <= 1e-4 ||
    presence <= OBSIDIAN_STEPPE_MIN_PRESENCE
  ) {
    return {
      active: false,
      vacuumSilent,
      optionBSilent,
      harpLevel: 0,
      harpHz: profile.harpHz,
      harpQ: profile.harpQ,
      humLevel: 0,
      humHz: profile.humHz,
      humQ: profile.humQ,
      shardRateHz: 0,
      columnRateHz: 0,
      gustLfoDepth: 0,
      masterGain: 0,
    };
  }

  const airScale = Math.min(1.25, Math.sqrt(Math.min(airDensity, 1.6)));
  const activeFrac = Math.max(
    0,
    Math.min(1, (presence - OBSIDIAN_STEPPE_MIN_PRESENCE) / (1 - OBSIDIAN_STEPPE_MIN_PRESENCE)),
  );
  const harpLevel = Math.min(0.42, activeFrac * (0.09 + 0.31 * windNorm) * airScale);
  const harpHz = Math.min(1_850, profile.harpHz * (0.85 + 0.45 * windNorm));
  const humLevel = Math.min(0.34, activeFrac * (0.08 + 0.24 * (0.4 + 0.6 * dryness)) * airScale);
  const humHz = Math.min(220, profile.humHz * (0.92 + 0.18 * windNorm));
  const shardRateHz = Math.min(
    3.6,
    (0.18 + 1.85 * activeFrac * (0.45 * dryness + 0.55 * thermal)) * profile.shardRateScale,
  );
  const columnRateHz = Math.min(
    1.6,
    (0.08 + 0.72 * activeFrac * (0.25 + 0.75 * windNorm)) * profile.columnRateScale,
  );
  const gustLfoDepth = sample.reducedMotion ? 0 : 0.28 * (0.3 + 0.7 * windNorm);

  return {
    active: true,
    vacuumSilent: false,
    optionBSilent: false,
    harpLevel,
    harpHz,
    harpQ: profile.harpQ,
    humLevel,
    humHz,
    humQ: profile.humQ,
    shardRateHz,
    columnRateHz,
    gustLfoDepth,
    masterGain,
  };
}
