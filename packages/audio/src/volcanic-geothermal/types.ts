// Pure types, Option B strip check, biome gating & target mapper for
// `VolcanicGeothermalProcessor` (`arcward-volcanic-geothermal`, 20th AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const VOLCANIC_GEOTHERMAL_PROCESSOR_NAME = 'arcward-volcanic-geothermal';
export const VOLCANIC_GEOTHERMAL_VACUUM_DENSITY = 0.02;
export const VOLCANIC_GEOTHERMAL_MAX_ALT_M = 320;
export const VOLCANIC_GEOTHERMAL_MAX_BUBBLES = 6;

export type VolcanicGeothermalBiomeMode = 'caldera-rich' | 'selective' | 'inactive';

const INACTIVE_GENERATORS = new Set([
  'glacial-icecap-v1',
  'coral-atoll-v1',
  'archipelago-v1',
  'braided-delta-v1',
  'desert-dunes-v1',
  'mesa-buttes-v1',
]);

/**
 * Classifies geothermal audio prominence by pluggable world generator ID:
 * - `'caldera-rich'` on `volcanic-caldera-v1`
 * - `'inactive'` (strictly silent) on oceans/atolls, glaciers, and arid flats
 * - `'selective'` on basalt/canyon/karst/canonical rings when near local vents or springs
 */
export function resolveVolcanicGeothermalBiomeMode(
  generatorId: string | null | undefined,
): VolcanicGeothermalBiomeMode {
  if (typeof generatorId !== 'string' || generatorId.length === 0) return 'selective';
  if (generatorId === 'volcanic-caldera-v1') return 'caldera-rich';
  if (INACTIVE_GENERATORS.has(generatorId)) return 'inactive';
  return 'selective';
}

/**
 * Checks whether normalized cylinder azimuth `sNorm` falls on an O'Neill Option B glass window
 * strip, normalizing both even (`bands: 6`) and odd (`bands: 3`) specs identically to `3L+3W`.
 */
export function isVolcanicGeothermalInOptionBWindow(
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

export interface VolcanicGeothermalSample {
  generatorId: string;
  altitudeM: number;
  groundH: number;
  submerged: boolean;
  oceanFraction: number;
  ventProximity: number;
  springProximity: number;
  calderaActivity: number;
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

export const DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE: Readonly<VolcanicGeothermalSample> = {
  generatorId: 'volcanic-caldera-v1',
  altitudeM: 8,
  groundH: 6,
  submerged: false,
  oceanFraction: 0.15,
  ventProximity: 0.75,
  springProximity: 0.6,
  calderaActivity: 0.7,
  airDensity: 1,
  ends: 'rim',
  bands: 0,
  sNorm: 0,
  inOptionBWindow: false,
  wrecked: false,
  gain: 0.75,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x7a1c_e04d,
};

export interface VolcanicGeothermalTargets {
  readonly active: boolean;
  readonly biomeMode: VolcanicGeothermalBiomeMode;
  readonly inOptionBWindow: boolean;
  readonly fumaroleSteam: number;
  readonly springBubbles: number;
  readonly calderaTremor: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

export interface VolcanicGeothermalStats {
  readonly blocks: number;
  readonly activeBubbles: number;
  readonly steamEnv: number;
  readonly tremorEnv: number;
  readonly peakAbs: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

export function emptyVolcanicGeothermalSample(): VolcanicGeothermalSample {
  return { ...DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE };
}

export function sanitizeVolcanicGeothermalSample(
  input: Readonly<Partial<VolcanicGeothermalSample>> | null | undefined,
  out: VolcanicGeothermalSample,
): VolcanicGeothermalSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE;
  out.generatorId =
    typeof src.generatorId === 'string'
      ? src.generatorId
      : DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.generatorId;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -5_000,
    100_000,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.altitudeM,
  );
  out.groundH = clampFinite(
    src.groundH,
    -5_000,
    50_000,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.groundH,
  );
  out.submerged = Boolean(src.submerged ?? false);
  out.oceanFraction = clampFinite(
    src.oceanFraction,
    0,
    1,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.oceanFraction,
  );
  out.ventProximity = clampFinite(
    src.ventProximity,
    0,
    1,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.ventProximity,
  );
  out.springProximity = clampFinite(
    src.springProximity,
    0,
    1,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.springProximity,
  );
  out.calderaActivity = clampFinite(
    src.calderaActivity,
    0,
    1,
    DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.calderaActivity,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.airDensity);
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.bands = clampFinite(src.bands, 0, 24, DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.bands);
  out.sNorm = Number.isFinite(src.sNorm) ? (((src.sNorm as number) % 1) + 1) % 1 : 0;
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.seed
      : DEFAULT_VOLCANIC_GEOTHERMAL_SAMPLE.seed;
  return out;
}

export function mergeVolcanicGeothermalSample(
  target: VolcanicGeothermalSample,
  patch: Readonly<Partial<VolcanicGeothermalSample>> | null | undefined,
): VolcanicGeothermalSample {
  if (patch && typeof patch === 'object') {
    if (patch.generatorId !== undefined) target.generatorId = patch.generatorId;
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.groundH !== undefined) target.groundH = patch.groundH;
    if (patch.submerged !== undefined) target.submerged = patch.submerged;
    if (patch.oceanFraction !== undefined) target.oceanFraction = patch.oceanFraction;
    if (patch.ventProximity !== undefined) target.ventProximity = patch.ventProximity;
    if (patch.springProximity !== undefined) target.springProximity = patch.springProximity;
    if (patch.calderaActivity !== undefined) target.calderaActivity = patch.calderaActivity;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.ends !== undefined) target.ends = patch.ends;
    if (patch.bands !== undefined) target.bands = patch.bands;
    if (patch.sNorm !== undefined) target.sNorm = patch.sNorm;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeVolcanicGeothermalSample(target, target);
}

/**
 * Pure, deterministic mapper turning a `VolcanicGeothermalSample` into clamped `[0, 1]` targets
 * for Fumarole Steam Vents, Hydrothermal Spring Bubble Pops, and Deep Caldera Sub-Tremor.
 */
export function computeVolcanicGeothermalTargets(
  rawSample: Readonly<Partial<VolcanicGeothermalSample>> | null | undefined,
): VolcanicGeothermalTargets {
  const s = sanitizeVolcanicGeothermalSample(rawSample, emptyVolcanicGeothermalSample());
  const biomeMode = resolveVolcanicGeothermalBiomeMode(s.generatorId);
  const inOptionBWindow =
    s.inOptionBWindow || isVolcanicGeothermalInOptionBWindow(s.ends, s.bands, s.sNorm);
  const airless = s.airDensity <= VOLCANIC_GEOTHERMAL_VACUUM_DENSITY;
  const openOcean = s.oceanFraction >= 0.85 && s.groundH <= 2;
  const aglM = Math.max(0, s.altitudeM - s.groundH);
  const tooHigh = aglM >= VOLCANIC_GEOTHERMAL_MAX_ALT_M;

  if (
    airless ||
    s.wrecked ||
    s.submerged ||
    inOptionBWindow ||
    biomeMode === 'inactive' ||
    openOcean ||
    tooHigh ||
    s.gain <= 0
  ) {
    return {
      active: false,
      biomeMode,
      inOptionBWindow,
      fumaroleSteam: 0,
      springBubbles: 0,
      calderaTremor: 0,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const biomeScale = biomeMode === 'caldera-rich' ? 1.0 : 0.62;
  const densityScale = clamp01(0.45 + 0.55 * Math.min(2, s.airDensity));
  const steamAltFade = 1 - smoothstep01(35, VOLCANIC_GEOTHERMAL_MAX_ALT_M, aglM);
  const springAltFade = 1 - smoothstep01(20, 180, aglM);
  const tremorAltFade = 1 - smoothstep01(60, VOLCANIC_GEOTHERMAL_MAX_ALT_M, aglM);

  const fumaroleSteam = clamp01(
    s.ventProximity * (0.45 + 0.55 * s.calderaActivity) * biomeScale * densityScale * steamAltFade,
  );
  const springBubbles = clamp01(
    s.springProximity * (0.4 + 0.6 * s.calderaActivity) * biomeScale * densityScale * springAltFade,
  );
  const calderaTremor = clamp01(
    s.calderaActivity * biomeScale * densityScale * tremorAltFade * (s.reducedMotion ? 0.7 : 1),
  );
  const active = fumaroleSteam > 1e-4 || springBubbles > 1e-4 || calderaTremor > 1e-4;

  return {
    active,
    biomeMode,
    inOptionBWindow,
    fumaroleSteam,
    springBubbles,
    calderaTremor,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
