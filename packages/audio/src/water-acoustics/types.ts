// Pure types, sanitization, and target resolver (`computeWaterAcousticsTargets`) for the
// Procedural Underwater Hydrophone, Bubble Percolation & Waterfall Cascade Synthesizer
// (`packages/audio/src/water-acoustics/`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `WaterAcousticsEngine`. */
export const WATER_ACOUSTICS_PROCESSOR_NAME = 'arcward-water-acoustics';

/** Air density at or below this cutoff enforces strict airless silence (`0.0000`). */
export const WATER_ACOUSTICS_VACUUM_DENSITY = 0.02;

/** Altitude (metres) below which the listener is treated as submerged underwater. */
export const WATER_ACOUSTICS_SUBMERGED_ALT_M = -0.25;

/** World, water-proximity, and accessibility state sampled into `computeWaterAcousticsTargets`. */
export interface WaterAcousticsSample {
  /** Listener altitude relative to sea/water datum in metres (`< -0.25` submerged). */
  altitudeM: number;
  /** Explicit underwater override (auto-enabled when `oceanFraction > 0.02 && altitudeM < -0.25`). */
  submerged: boolean;
  /** Global ring ocean/water coverage fraction in `[0, 1]`. */
  oceanFraction: number;
  /** Proximity to active waterfalls or river rapids in `[0, 1]`. */
  cascadeProximity: number;
  /** Proximity to shoreline wave-lap zone in `[0, 1]`. */
  shoreProximity: number;
  /** Surface wave & turbulence energy in `[0, 1]`. */
  waveEnergy: number;
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.02` airless silence). */
  airDensity: number;
  /** True over an O'Neill Option B transparent window strip (strictly silences water layers). */
  inOptionBWindow: boolean;
  /** True when the ring condition is `'wrecked'` (silences biological underwater whale calls). */
  wrecked: boolean;
  /** Master/a11y linear gain trim in `[0, 2]`. */
  gain: number;
  /** WCAG `prefers-reduced-motion`: calms swell LFOs, bubble rate & leviathan call cadence. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  monoAudio: boolean;
  /** Deterministic uint32 PRNG seed. */
  seed: number;
}

export const DEFAULT_WATER_ACOUSTICS_SAMPLE: Readonly<WaterAcousticsSample> = {
  altitudeM: 4,
  submerged: false,
  oceanFraction: 0.45,
  cascadeProximity: 0,
  shoreProximity: 0,
  waveEnergy: 0.4,
  airDensity: 1,
  inOptionBWindow: false,
  wrecked: false,
  gain: 1,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x517c_c1b7,
};

/** Clamped synthesis layer targets produced by `computeWaterAcousticsTargets`. */
export interface WaterAcousticsTargets {
  readonly submerged: boolean;
  readonly hydrophoneRumble: number;
  readonly bubbleRate: number;
  readonly whaleCall: number;
  readonly waveLap: number;
  readonly cascadeHiss: number;
  readonly depthNorm: number;
  readonly waveEnergy: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Diagnostic telemetry snapshot returned by `WaterAcousticsEngine` / `WaterAcousticsProcessor`. */
export interface WaterAcousticsStats {
  readonly blocks: number;
  readonly activeBubbles: number;
  readonly whaleActive: boolean;
  readonly hydrophoneEnv: number;
  readonly cascadeEnv: number;
  readonly peakAbs: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

export function emptyWaterAcousticsSample(): WaterAcousticsSample {
  return { ...DEFAULT_WATER_ACOUSTICS_SAMPLE };
}

export function sanitizeWaterAcousticsSample(
  input: Readonly<Partial<WaterAcousticsSample>> | null | undefined,
  out: WaterAcousticsSample,
): WaterAcousticsSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_WATER_ACOUSTICS_SAMPLE;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -5_000,
    100_000,
    DEFAULT_WATER_ACOUSTICS_SAMPLE.altitudeM,
  );
  out.submerged = Boolean(src.submerged ?? false);
  out.oceanFraction = clampFinite(
    src.oceanFraction,
    0,
    1,
    DEFAULT_WATER_ACOUSTICS_SAMPLE.oceanFraction,
  );
  out.cascadeProximity = clampFinite(
    src.cascadeProximity,
    0,
    1,
    DEFAULT_WATER_ACOUSTICS_SAMPLE.cascadeProximity,
  );
  out.shoreProximity = clampFinite(
    src.shoreProximity,
    0,
    1,
    DEFAULT_WATER_ACOUSTICS_SAMPLE.shoreProximity,
  );
  out.waveEnergy = clampFinite(src.waveEnergy, 0, 1, DEFAULT_WATER_ACOUSTICS_SAMPLE.waveEnergy);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_WATER_ACOUSTICS_SAMPLE.airDensity);
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_WATER_ACOUSTICS_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_WATER_ACOUSTICS_SAMPLE.seed
      : DEFAULT_WATER_ACOUSTICS_SAMPLE.seed;
  return out;
}

export function mergeWaterAcousticsSample(
  target: WaterAcousticsSample,
  patch: Readonly<Partial<WaterAcousticsSample>> | null | undefined,
): WaterAcousticsSample {
  if (patch && typeof patch === 'object') {
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.submerged !== undefined) target.submerged = patch.submerged;
    if (patch.oceanFraction !== undefined) target.oceanFraction = patch.oceanFraction;
    if (patch.cascadeProximity !== undefined) target.cascadeProximity = patch.cascadeProximity;
    if (patch.shoreProximity !== undefined) target.shoreProximity = patch.shoreProximity;
    if (patch.waveEnergy !== undefined) target.waveEnergy = patch.waveEnergy;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeWaterAcousticsSample(target, target);
}

/**
 * Pure, deterministic mapper turning a `WaterAcousticsSample` into clamped `[0, 1]` targets
 * for Submerged Hydrophone (pressure rumble, rising bubble pops, distant whale sub-calls)
 * and Above-Water Shoreline Wave-Lap & Waterfall Cascade layers.
 */
export function computeWaterAcousticsTargets(
  rawSample: Readonly<Partial<WaterAcousticsSample>> | null | undefined,
): WaterAcousticsTargets {
  const s = sanitizeWaterAcousticsSample(rawSample, emptyWaterAcousticsSample());
  const airless = s.airDensity <= WATER_ACOUSTICS_VACUUM_DENSITY;
  const dry = s.oceanFraction <= 0.02 && s.cascadeProximity <= 0.01;

  if (airless || s.inOptionBWindow || s.gain <= 0 || dry) {
    return {
      submerged: false,
      hydrophoneRumble: 0,
      bubbleRate: 0,
      whaleCall: 0,
      waveLap: 0,
      cascadeHiss: 0,
      depthNorm: 0,
      waveEnergy: s.waveEnergy,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const hasOcean = s.oceanFraction > 0.02;
  const isSubmerged = hasOcean && (s.submerged || s.altitudeM < WATER_ACOUSTICS_SUBMERGED_ALT_M);
  const oceanWeight = smoothstep01(0.02, 0.25, s.oceanFraction);

  if (isSubmerged) {
    const depthM = Math.max(0.25, -s.altitudeM);
    const depthNorm = smoothstep01(0.25, 24, depthM);
    const hydrophoneRumble = clamp01((0.48 + 0.52 * depthNorm) * oceanWeight);
    const bubbleRate = clamp01(
      (0.32 + 0.68 * s.waveEnergy) * (1 - 0.35 * depthNorm) * (s.reducedMotion ? 0.45 : 1),
    );
    const whaleCall = s.wrecked
      ? 0
      : clamp01((0.35 + 0.65 * depthNorm) * oceanWeight * (s.reducedMotion ? 0.5 : 1));
    return {
      submerged: true,
      hydrophoneRumble,
      bubbleRate,
      whaleCall,
      waveLap: 0,
      cascadeHiss: 0,
      depthNorm,
      waveEnergy: s.waveEnergy,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  // Above-water shoreline wave-lap & waterfall cascade layers (muted when high above datum).
  const altFade = 1 - smoothstep01(25, 180, Math.max(0, s.altitudeM));
  const waveLap = hasOcean
    ? clamp01(s.shoreProximity * oceanWeight * altFade * (0.35 + 0.65 * s.waveEnergy))
    : 0;
  const cascadeHiss = clamp01(s.cascadeProximity * (0.45 + 0.55 * s.waveEnergy));

  return {
    submerged: false,
    hydrophoneRumble: 0,
    bubbleRate: 0,
    whaleCall: 0,
    waveLap,
    cascadeHiss,
    depthNorm: 0,
    waveEnergy: s.waveEnergy,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
