// Pure types, wetland acoustic modes, Option B glass-bay exclusion & deterministic target mapper
// for `TidalEstuaryProcessor` (`arcward-tidal-estuary`, 30th procedural AudioWorklet, M3).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const TIDAL_ESTUARY_PROCESSOR_NAME = 'arcward-tidal-estuary';
export const TIDAL_ESTUARY_VACUUM_DENSITY = 0.005;
export const TIDAL_ESTUARY_MIN_PRESENCE = 0.02;
export const TIDAL_ESTUARY_MAX_VOICES = 6;
export const TIDAL_ESTUARY_BUDGET_MS = 0.05;

export const TIDAL_ESTUARY_MODES = [
  'mangrove-delta',
  'tidal-flats',
  'salt-marsh',
  'cenote-basin',
] as const;
export type TidalEstuaryMode = (typeof TIDAL_ESTUARY_MODES)[number];

export function isTidalEstuaryMode(v: unknown): v is TidalEstuaryMode {
  return (
    v === 'mangrove-delta' || v === 'tidal-flats' || v === 'salt-marsh' || v === 'cenote-basin'
  );
}

export interface TidalEstuaryModeProfile {
  readonly reedHz: number;
  readonly reedQ: number;
  readonly tideHz: number;
  readonly tideQ: number;
  readonly bubbleBaseHz: number;
  readonly callBaseHz: number;
  readonly bubbleRateScale: number;
  readonly callRateScale: number;
}

export const TIDAL_ESTUARY_MODE_PROFILES: Readonly<
  Record<TidalEstuaryMode, TidalEstuaryModeProfile>
> = {
  'mangrove-delta': {
    reedHz: 1_550,
    reedQ: 1.5,
    tideHz: 340,
    tideQ: 1.15,
    bubbleBaseHz: 520,
    callBaseHz: 940,
    bubbleRateScale: 1.25,
    callRateScale: 1.15,
  },
  'tidal-flats': {
    reedHz: 2_050,
    reedQ: 1.35,
    tideHz: 280,
    tideQ: 1.0,
    bubbleBaseHz: 740,
    callBaseHz: 1_480,
    bubbleRateScale: 1.5,
    callRateScale: 0.75,
  },
  'salt-marsh': {
    reedHz: 2_350,
    reedQ: 1.85,
    tideHz: 390,
    tideQ: 1.25,
    bubbleBaseHz: 610,
    callBaseHz: 1_120,
    bubbleRateScale: 0.9,
    callRateScale: 1.3,
  },
  'cenote-basin': {
    reedHz: 1_320,
    reedQ: 1.9,
    tideHz: 250,
    tideQ: 1.4,
    bubbleBaseHz: 460,
    callBaseHz: 780,
    bubbleRateScale: 0.8,
    callRateScale: 0.65,
  },
};

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeTidalEstuarySeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x4e8c_19a5,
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

export interface TidalEstuarySample {
  /** Wetland acoustic mode shaping reed wind filter, brackish wash, mud bubbles & marsh calls. */
  mode: TidalEstuaryMode;
  /** Proximity/presence inside a coastal estuary, mangrove, marsh, or cenote basin `[0, 1]`. */
  wetlandPresence: number;
  /** Brackish tidal flow / water-slosh surge energy `[0, 1]`. */
  tideSurge: number;
  /** Local surface wind speed in m/s (`0..40`) driving cordgrass/mangrove reed rustle. */
  windSpeedMps: number;
  /** Dusk/night factor `[0, 1]` elevating marsh amphibian & insect chorus calls. */
  duskFactor: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True over O'Neill Option B transparent glass skylight bays (exact `0.0000` silence — no wetlands on glass). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type TidalEstuarySampleInput = Omit<Partial<TidalEstuarySample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_TIDAL_ESTUARY_SAMPLE: Readonly<TidalEstuarySample> = {
  mode: 'mangrove-delta',
  wetlandPresence: 0,
  tideSurge: 0.45,
  windSpeedMps: 4,
  duskFactor: 0.35,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.68,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x4e8c_19a5,
};

export interface TidalEstuaryTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly reedLevel: number;
  readonly reedHz: number;
  readonly reedQ: number;
  readonly tideLevel: number;
  readonly tideHz: number;
  readonly tideQ: number;
  readonly bubbleRateHz: number;
  readonly callRateHz: number;
  readonly tideLfoDepth: number;
  readonly masterGain: number;
}

export interface TidalEstuaryStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly bubbleCount: number;
  readonly callCount: number;
  readonly tideEnv: number;
  readonly reedEnv: number;
  readonly peakAbs: number;
}

export function emptyTidalEstuarySample(): TidalEstuarySample {
  return { ...DEFAULT_TIDAL_ESTUARY_SAMPLE };
}

export function mergeTidalEstuarySample(
  base: TidalEstuarySample,
  patch: Readonly<TidalEstuarySampleInput> | null | undefined,
): TidalEstuarySample {
  if (!patch || typeof patch !== 'object') return base;
  if (isTidalEstuaryMode(patch.mode)) base.mode = patch.mode;
  if (patch.wetlandPresence !== undefined) {
    base.wetlandPresence = clamp01(patch.wetlandPresence);
  }
  if (patch.tideSurge !== undefined) {
    base.tideSurge = clamp01(patch.tideSurge);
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
    base.seed = normalizeTidalEstuarySeed(patch.seed, base.seed);
  }
  return base;
}

/**
 * Pure deterministic target mapper for `TidalEstuaryEngine`.
 * Enforces exact `0.0000` silence in airless vacuum, on wrecked hulks, over O'Neill Option B
 * transparent glass bays, or when wetland presence is below `TIDAL_ESTUARY_MIN_PRESENCE`.
 */
export function computeTidalEstuaryTargets(
  sample: Readonly<TidalEstuarySample>,
): TidalEstuaryTargets {
  const mode = isTidalEstuaryMode(sample.mode) ? sample.mode : 'mangrove-delta';
  const profile = TIDAL_ESTUARY_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const vacuumSilent = sample.wrecked || airDensity <= TIDAL_ESTUARY_VACUUM_DENSITY;
  const optionBSilent = Boolean(sample.inOptionBWindow);
  const presence = clamp01(sample.wetlandPresence);
  const tideSurge = clamp01(sample.tideSurge);
  const windNorm = clamp01(clampFinite(sample.windSpeedMps, 0, 40, 0) / 18);
  const dusk = clamp01(sample.duskFactor);
  const masterGain = clampFinite(sample.gain, 0, 2, 0);

  if (
    vacuumSilent ||
    optionBSilent ||
    masterGain <= 1e-4 ||
    presence <= TIDAL_ESTUARY_MIN_PRESENCE
  ) {
    return {
      active: false,
      vacuumSilent,
      optionBSilent,
      reedLevel: 0,
      reedHz: profile.reedHz,
      reedQ: profile.reedQ,
      tideLevel: 0,
      tideHz: profile.tideHz,
      tideQ: profile.tideQ,
      bubbleRateHz: 0,
      callRateHz: 0,
      tideLfoDepth: 0,
      masterGain: 0,
    };
  }

  const airScale = Math.min(1.25, Math.sqrt(Math.min(airDensity, 1.6)));
  const activeFrac = Math.max(
    0,
    Math.min(1, (presence - TIDAL_ESTUARY_MIN_PRESENCE) / (1 - TIDAL_ESTUARY_MIN_PRESENCE)),
  );
  const reedLevel = Math.min(0.42, activeFrac * (0.08 + 0.3 * windNorm) * airScale);
  const reedHz = Math.min(4_200, profile.reedHz * (0.85 + 0.55 * windNorm));
  const tideLevel = Math.min(0.48, activeFrac * (0.14 + 0.32 * tideSurge) * airScale);
  const tideHz = Math.min(950, profile.tideHz * (0.88 + 0.42 * tideSurge));
  const bubbleRateHz = Math.min(
    4.5,
    (0.45 + 1.85 * activeFrac * (0.45 + 0.55 * tideSurge)) * profile.bubbleRateScale,
  );
  const callRateHz = Math.min(
    2.2,
    (0.12 + 0.85 * activeFrac * (0.25 + 0.75 * dusk)) * profile.callRateScale,
  );
  const tideLfoDepth = sample.reducedMotion ? 0 : 0.22 * (0.4 + 0.6 * tideSurge);

  return {
    active: true,
    vacuumSilent: false,
    optionBSilent: false,
    reedLevel,
    reedHz,
    reedQ: profile.reedQ,
    tideLevel,
    tideHz,
    tideQ: profile.tideQ,
    bubbleRateHz,
    callRateHz,
    tideLfoDepth,
    masterGain,
  };
}
