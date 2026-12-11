// Pure types, sanitization, and target resolver (`computeBiomeAmbienceTargets`) for the
// Procedural Zero-Asset Biome Soundscape Engine (`packages/audio/src/biome-ambience/`).
import type { RingEnds } from '@arcward/core';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `BiomeAmbienceEngine`. */
export const BIOME_AMBIENCE_PROCESSOR_NAME = 'arcward-biome-ambience';

/** Air density below or equal to this cutoff enforces strict airless silence (`0.0000`). */
export const BIOME_AMBIENCE_VACUUM_DENSITY = 0.02;

/** Altitude proximity band (metres from sea level `0 m`) driving coastal surf & ocean wash. */
export const BIOME_COASTAL_BAND_M = 35;

/** Altitude threshold (metres) above which high-altitude alpine ridge wind engages. */
export const BIOME_ALPINE_START_M = 1_200;

/** Radial fraction of O'Neill cylinder radius (`h / R`) above which axial air-circulation hum engages. */
export const BIOME_AXIAL_HUM_MIN_FRAC = 0.35;

/** World, biome, habitat, and accessibility state sampled into `computeBiomeAmbienceTargets`. */
export interface BiomeAmbienceSample {
  /** Listener height above sea/datum in metres. */
  altitudeM: number;
  /** Local terrain elevation in metres. */
  groundH: number;
  /** Local wind speed in m/s (`[0, 60]`). */
  windSpeedMps: number;
  /** Local woodland/forest canopy density in `[0, 1]`. */
  forestDensity: number;
  /** Global ring ocean fraction in `[0, 1]`. */
  oceanFraction: number;
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.02` airless silence). */
  airDensity: number;
  /** Normalized daylight fraction in `[0, 1]` (`0` night, `0.2..0.5` dawn/dusk, `1` noon). */
  daylight: number;
  /** Habitat end geometry (`'rim'` open ringworld vs `'caps'` enclosed O'Neill cylinder). */
  ends: RingEnds;
  /** Ring or cylinder radius in metres (`> 0`). */
  radiusM: number;
  /** True when currently positioned over an O'Neill Option B transparent window strip. */
  inOptionBWindow: boolean;
  /** True when the ring condition is `'wrecked'` (silences biological chorus). */
  wrecked: boolean;
  /** True when the listener is submerged underwater (silences aerial ambience layers). */
  submerged: boolean;
  /** Master/a11y ambience linear gain trim in `[0, 2]`. */
  gain: number;
  /** WCAG `prefers-reduced-motion`: calms wave surge modulation & chorus cadence. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  monoAudio: boolean;
  /** Deterministic uint32 PRNG seed. */
  seed: number;
}

export const DEFAULT_BIOME_AMBIENCE_SAMPLE: Readonly<BiomeAmbienceSample> = {
  altitudeM: 12,
  groundH: 10,
  windSpeedMps: 5,
  forestDensity: 0.4,
  oceanFraction: 0.4,
  airDensity: 1,
  daylight: 0.5,
  ends: 'rim',
  radiusM: 3e9,
  inOptionBWindow: false,
  wrecked: false,
  submerged: false,
  gain: 1,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x243f_6a88,
};

/** Clamped, zero-allocation synthesis layer targets produced by `computeBiomeAmbienceTargets`. */
export interface BiomeAmbienceTargets {
  readonly coastalSurf: number;
  readonly canopyRustle: number;
  readonly alpineWind: number;
  readonly avianChorus: number;
  readonly cricketChorus: number;
  readonly axialHum: number;
  readonly densityScale: number;
  readonly windNorm: number;
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Diagnostic telemetry snapshot returned by `BiomeAmbienceEngine` / `BiomeAmbienceProcessor`. */
export interface BiomeAmbienceStats {
  readonly blocks: number;
  readonly activeChirps: number;
  readonly coastalEnv: number;
  readonly canopyEnv: number;
  readonly alpineEnv: number;
  readonly axialEnv: number;
  readonly peakAbs: number;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

export function emptyBiomeAmbienceSample(): BiomeAmbienceSample {
  return { ...DEFAULT_BIOME_AMBIENCE_SAMPLE };
}

export function sanitizeBiomeAmbienceSample(
  input: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
  out: BiomeAmbienceSample,
): BiomeAmbienceSample {
  const src = input && typeof input === 'object' ? input : DEFAULT_BIOME_AMBIENCE_SAMPLE;
  out.altitudeM = clampFinite(
    src.altitudeM,
    -10_000,
    1_000_000,
    DEFAULT_BIOME_AMBIENCE_SAMPLE.altitudeM,
  );
  out.groundH = clampFinite(src.groundH, -10_000, 100_000, DEFAULT_BIOME_AMBIENCE_SAMPLE.groundH);
  out.windSpeedMps = clampFinite(
    src.windSpeedMps,
    0,
    60,
    DEFAULT_BIOME_AMBIENCE_SAMPLE.windSpeedMps,
  );
  out.forestDensity = clampFinite(
    src.forestDensity,
    0,
    1,
    DEFAULT_BIOME_AMBIENCE_SAMPLE.forestDensity,
  );
  out.oceanFraction = clampFinite(
    src.oceanFraction,
    0,
    1,
    DEFAULT_BIOME_AMBIENCE_SAMPLE.oceanFraction,
  );
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_BIOME_AMBIENCE_SAMPLE.airDensity);
  out.daylight = clampFinite(src.daylight, 0, 1, DEFAULT_BIOME_AMBIENCE_SAMPLE.daylight);
  out.ends = src.ends === 'caps' ? 'caps' : 'rim';
  out.radiusM = clampFinite(src.radiusM, 100, 1e12, DEFAULT_BIOME_AMBIENCE_SAMPLE.radiusM);
  out.inOptionBWindow = Boolean(src.inOptionBWindow ?? false);
  out.wrecked = Boolean(src.wrecked ?? false);
  out.submerged = Boolean(src.submerged ?? false);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_BIOME_AMBIENCE_SAMPLE.gain);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_BIOME_AMBIENCE_SAMPLE.seed
      : DEFAULT_BIOME_AMBIENCE_SAMPLE.seed;
  return out;
}

export function mergeBiomeAmbienceSample(
  target: BiomeAmbienceSample,
  patch: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
): BiomeAmbienceSample {
  if (patch && typeof patch === 'object') {
    if (patch.altitudeM !== undefined) target.altitudeM = patch.altitudeM;
    if (patch.groundH !== undefined) target.groundH = patch.groundH;
    if (patch.windSpeedMps !== undefined) target.windSpeedMps = patch.windSpeedMps;
    if (patch.forestDensity !== undefined) target.forestDensity = patch.forestDensity;
    if (patch.oceanFraction !== undefined) target.oceanFraction = patch.oceanFraction;
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.daylight !== undefined) target.daylight = patch.daylight;
    if (patch.ends !== undefined) target.ends = patch.ends;
    if (patch.radiusM !== undefined) target.radiusM = patch.radiusM;
    if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = patch.inOptionBWindow;
    if (patch.wrecked !== undefined) target.wrecked = patch.wrecked;
    if (patch.submerged !== undefined) target.submerged = patch.submerged;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = patch.seed;
  }
  return sanitizeBiomeAmbienceSample(target, target);
}

/**
 * Pure, deterministic mapper turning a `BiomeAmbienceSample` into clamped `[0, 1]` targets
 * for all 5 procedural biome soundscape layers (Coastal Surf, Forest Canopy, Alpine Wind,
 * Dawn/Dusk Avian & Cricket Chorus, and O'Neill Axial Interior Hum).
 */
export function computeBiomeAmbienceTargets(
  rawSample: Readonly<Partial<BiomeAmbienceSample>> | null | undefined,
): BiomeAmbienceTargets {
  const s = sanitizeBiomeAmbienceSample(rawSample, emptyBiomeAmbienceSample());
  const airless = s.airDensity <= BIOME_AMBIENCE_VACUUM_DENSITY;
  const windNorm = clamp01(s.windSpeedMps / 24);

  if (airless || s.submerged || s.gain <= 0) {
    return {
      coastalSurf: 0,
      canopyRustle: 0,
      alpineWind: 0,
      avianChorus: 0,
      cricketChorus: 0,
      axialHum: 0,
      densityScale: 0,
      windNorm,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const densityScale = Math.min(1.3, Math.sqrt(s.airDensity));
  const aglM = Math.max(0, s.altitudeM - s.groundH);

  // 1. Coastal Surf & Ocean Wash: active near sea level (`|altitudeM| < 35 m`, `|groundH| < 35 m`)
  //    on ocean-bearing worlds; strictly muted over dry inland or Option B transparent windows.
  let coastalSurf = 0;
  if (
    !s.inOptionBWindow &&
    s.oceanFraction > 0.02 &&
    Math.abs(s.altitudeM) < BIOME_COASTAL_BAND_M &&
    Math.abs(s.groundH) < BIOME_COASTAL_BAND_M
  ) {
    const seaProx = 1 - Math.abs(s.altitudeM) / BIOME_COASTAL_BAND_M;
    const shoreProx = 1 - Math.abs(s.groundH) / BIOME_COASTAL_BAND_M;
    const oceanWeight = smoothstep01(0.02, 0.25, s.oceanFraction);
    coastalSurf = clamp01(
      seaProx * (0.4 + 0.6 * shoreProx) * oceanWeight * (0.42 + 0.58 * windNorm),
    );
  }

  // 2. Forest Canopy Rustle: band-pass breeze shimmer scaled by forest density & wind speed.
  let canopyRustle = 0;
  if (!s.inOptionBWindow && s.forestDensity > 0.01 && aglM < 85) {
    const aglFade = 1 - smoothstep01(15, 85, aglM);
    const breeze = 0.18 + 0.82 * smoothstep01(0.5, 16, s.windSpeedMps);
    canopyRustle = clamp01(s.forestDensity * aglFade * breeze);
  }

  // 3. High-Altitude Alpine Wind & Thermal Hush: ridge whistle above 1,200 m thinning with airDensity.
  let alpineWind = 0;
  if (s.altitudeM > BIOME_ALPINE_START_M) {
    const altFade = smoothstep01(BIOME_ALPINE_START_M, 2_200, s.altitudeM);
    const highAirThin = Math.exp(-Math.max(0, s.altitudeM - 2_000) / 14_000);
    alpineWind = clamp01(altFade * highAirThin * (0.35 + 0.65 * windNorm));
  }

  // 4. Dawn/Dusk Distant Avian Chorus & Crickets: silent aloft (> 90 m / 60 m AGL), alpine (> 1,200 m), wrecked, or Option B window.
  let avianChorus = 0;
  let cricketChorus = 0;
  if (!s.wrecked && !s.inOptionBWindow && s.altitudeM < BIOME_ALPINE_START_M && aglM < 90) {
    const altMute = 1 - smoothstep01(750, BIOME_ALPINE_START_M, s.altitudeM);
    const birdAglMute = 1 - smoothstep01(18, 90, aglM);
    const insectAglMute = 1 - smoothstep01(10, 60, aglM);
    const habitatLife = Math.max(0.25, s.forestDensity);
    const windCalm = 1 - 0.65 * smoothstep01(10, 26, s.windSpeedMps);

    // Avian chorus peaks gently around dawn/dusk (`daylight ~ 0.25..0.50`), softer at bright noon.
    const dawnDuskPeak =
      smoothstep01(0.08, 0.26, s.daylight) * (1 - 0.55 * smoothstep01(0.55, 0.95, s.daylight));
    avianChorus = clamp01(dawnDuskPeak * altMute * birdAglMute * habitatLife * windCalm);

    // Crickets peak at twilight/night (`daylight ~ 0.02..0.38`) and fade out by full day.
    const nightTwilightPeak =
      (0.45 + 0.55 * smoothstep01(0.02, 0.16, s.daylight)) *
      (1 - smoothstep01(0.28, 0.52, s.daylight));
    cricketChorus = clamp01(nightTwilightPeak * altMute * insectAglMute * habitatLife * windCalm);
  }

  // 5. O'Neill Axial Interior Hum: ultra-subtle low-mid air-circulation resonance when `ends === 'caps'` & `h > 0.35 * R`.
  let axialHum = 0;
  if (s.ends === 'caps' && s.radiusM > 0) {
    const radialFrac = s.altitudeM / s.radiusM;
    if (radialFrac > BIOME_AXIAL_HUM_MIN_FRAC) {
      axialHum = smoothstep01(BIOME_AXIAL_HUM_MIN_FRAC, 0.72, radialFrac);
    }
  }

  return {
    coastalSurf,
    canopyRustle,
    alpineWind,
    avianChorus,
    cricketChorus,
    axialHum,
    densityScale,
    windNorm,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}
