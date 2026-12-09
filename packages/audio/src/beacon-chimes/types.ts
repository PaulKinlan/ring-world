// Pure types, sanitization, pentatonic harmonic timbre map, and Doppler/panning resolver
// for the Spatial Landmark, Portal & Cairn Harmonic Resonance Synthesizer (`packages/audio/src/beacon-chimes/`).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Registered AudioWorkletProcessor name for `BeaconChimesEngine`. */
export const BEACON_CHIMES_PROCESSOR_NAME = 'arcward-beacon-chimes';

/** Maximum simultaneous nearest spatial landmark/cairn resonance voices. */
export const BEACON_CHIMES_MAX_SOURCES = 4;

/** Maximum audible proximity range (metres) for spatial beacon resonance. */
export const BEACON_CHIMES_MAX_DISTANCE_M = 600;

/** Air density at or below this cutoff enforces strict airless silence (`0.0000`). */
export const BEACON_CHIMES_VACUUM_DENSITY = 0.02;

/** Standard sea-level speed of sound (m/s) for gentle flyby Doppler pitch shift. */
export const BEACON_CHIMES_SPEED_OF_SOUND_MPS = 343;

/** Landmark/cairn acoustic timbre categories. */
export const BEACON_CHIME_CATEGORIES = ['ruin', 'station', 'cairn', 'portal'] as const;

export type BeaconChimeCategory = (typeof BEACON_CHIME_CATEGORIES)[number];

/** Pentatonic scale ratios (1, 9/8, 5/4, 3/2, 5/3, 2) for deterministic musical pitch selection. */
export const BEACON_CHIME_PENTATONIC_RATIOS: readonly number[] = [
  1.0, 1.125, 1.25, 1.5, 1.666_666_7, 2.0,
];

/** Spatial descriptor for one nearby Hero Landmark, Obelisk, Portal, Axial Dock, or Cairn. */
export interface BeaconChimeSourceInput {
  /** Stable numeric identifier (used for deterministic pentatonic note & chime phase). */
  readonly id?: number;
  /** Landmark category controlling harmonic timbre. */
  readonly category: BeaconChimeCategory;
  /** Distance from listener in metres (`0..600 m` audible). */
  readonly distanceM: number;
  /** Listener-relative azimuth angle in radians (`0` ahead, `+pi/2` right, `-pi/2` left). */
  readonly azimuthRad: number;
  /** Radial velocity in m/s (`< 0` approaching -> pitch rises; `> 0` receding -> pitch falls). */
  readonly radialVelocityMps?: number;
  /** Optional deterministic seed overriding `id` for harmonic pitch selection. */
  readonly seed?: number;
  /** Optional relative presence weight in `[0, 1]` (default `1`). */
  readonly strength?: number;
}

/** Sanitized mutable source slot used internally without per-block allocations. */
export interface SanitizedBeaconChimeSource {
  id: number;
  category: BeaconChimeCategory;
  distanceM: number;
  azimuthRad: number;
  radialVelocityMps: number;
  seed: number;
  strength: number;
}

/** Global environment, accessibility, and spatial source state for `BeaconChimesEngine`. */
export interface BeaconChimeParams {
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.02` airless silence). */
  airDensity: number;
  /** Master linear output trim in `[0, 2]`. */
  gain: number;
  /** Root pentatonic fundamental frequency in Hz (`[110, 440]`, default `220 Hz`). */
  baseRootHz: number;
  /** WCAG `prefers-reduced-motion`: calms shimmer modulation, chime cadence & Doppler swing. */
  reducedMotion: boolean;
  /** Collapse stereo output to identical mono channels (`outL[i] === outR[i]`). */
  monoAudio: boolean;
  /** Deterministic uint32 PRNG seed. */
  seed: number;
  /** Up to 4 nearest spatial landmark/cairn sources. */
  sources: readonly BeaconChimeSourceInput[];
}

export const DEFAULT_BEACON_CHIME_PARAMS: Readonly<BeaconChimeParams> = {
  airDensity: 1,
  gain: 1,
  baseRootHz: 220,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x9e37_79b9,
  sources: [],
};

/** Pure resolved acoustic synthesis parameters for a single spatial beacon voice. */
export interface BeaconChimeResolvedVoice {
  readonly active: boolean;
  readonly category: BeaconChimeCategory;
  readonly proximity: number;
  readonly pan: number;
  readonly gainL: number;
  readonly gainR: number;
  readonly dopplerRatio: number;
  readonly rootHz: number;
  readonly partial2Ratio: number;
  readonly partial3Ratio: number;
  readonly partial2Amp: number;
  readonly partial3Amp: number;
  readonly bedAmp: number;
  readonly chimeDecayS: number;
  readonly shimmerRateHz: number;
}

/** Diagnostic telemetry snapshot returned by `BeaconChimesEngine` / `BeaconChimesProcessor`. */
export interface BeaconChimesStats {
  readonly blocks: number;
  readonly activeSources: number;
  readonly ringingChimes: number;
  readonly peakAbs: number;
}

interface CategoryTimbreSpec {
  readonly octaveScale: number;
  readonly partial2Ratio: number;
  readonly partial3Ratio: number;
  readonly partial2Amp: number;
  readonly partial3Amp: number;
  readonly bedAmp: number;
  readonly chimeDecayS: number;
  readonly shimmerRateHz: number;
}

const CATEGORY_TIMBRE: Readonly<Record<BeaconChimeCategory, CategoryTimbreSpec>> = {
  // Warm stone-bell harmonic resonance for ancient ruins & obelisks.
  ruin: {
    octaveScale: 0.75,
    partial2Ratio: 2.0,
    partial3Ratio: 2.756,
    partial2Amp: 0.34,
    partial3Amp: 0.14,
    bedAmp: 0.24,
    chimeDecayS: 2.4,
    shimmerRateHz: 0.55,
  },
  // Crisp glass-alloy harmonic bell for O'Neill stations & axial docks.
  station: {
    octaveScale: 1.5,
    partial2Ratio: 2.0,
    partial3Ratio: 3.012,
    partial2Amp: 0.44,
    partial3Amp: 0.26,
    bedAmp: 0.22,
    chimeDecayS: 1.85,
    shimmerRateHz: 0.85,
  },
  // Soft wooden marimba/chime for player-placed explorer cairns.
  cairn: {
    octaveScale: 1.0,
    partial2Ratio: 2.98,
    partial3Ratio: 5.4,
    partial2Amp: 0.24,
    partial3Amp: 0.08,
    bedAmp: 0.12,
    chimeDecayS: 1.05,
    shimmerRateHz: 0.35,
  },
  // Airy ethereal fifth+octave shimmer for dimensional portals & monoliths.
  portal: {
    octaveScale: 1.0,
    partial2Ratio: 1.5,
    partial3Ratio: 2.004,
    partial2Amp: 0.52,
    partial3Amp: 0.36,
    bedAmp: 0.42,
    chimeDecayS: 2.9,
    shimmerRateHz: 1.15,
  },
};

export function isBeaconChimeCategory(value: unknown): value is BeaconChimeCategory {
  return (
    typeof value === 'string' && (BEACON_CHIME_CATEGORIES as readonly string[]).includes(value)
  );
}

export function emptyBeaconChimeParams(): BeaconChimeParams {
  return {
    ...DEFAULT_BEACON_CHIME_PARAMS,
    sources: [],
  };
}

export function sanitizeBeaconChimeSource(
  raw: Readonly<Partial<BeaconChimeSourceInput>> | null | undefined,
  fallbackIndex = 0,
): SanitizedBeaconChimeSource {
  const src = raw && typeof raw === 'object' ? raw : null;
  const id =
    typeof src?.id === 'number' && Number.isFinite(src.id) ? Math.floor(src.id) : fallbackIndex + 1;
  const rawSeed = src?.seed;
  const seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || (id * 0x45d9_f3b) >>> 0 || 1
      : (id * 0x45d9_f3b) >>> 0 || 1;
  return {
    id,
    category: isBeaconChimeCategory(src?.category) ? src.category : 'ruin',
    distanceM: clampFinite(src?.distanceM, 0, 100_000, BEACON_CHIMES_MAX_DISTANCE_M),
    azimuthRad: Number.isFinite(src?.azimuthRad) ? (src?.azimuthRad as number) : 0,
    radialVelocityMps: clampFinite(src?.radialVelocityMps, -150, 150, 0),
    seed,
    strength: clampFinite(src?.strength, 0, 1, 1),
  };
}

export function sanitizeBeaconChimeParams(
  input: Readonly<Partial<BeaconChimeParams>> | null | undefined,
  out: BeaconChimeParams,
): BeaconChimeParams {
  const src = input && typeof input === 'object' ? input : DEFAULT_BEACON_CHIME_PARAMS;
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_BEACON_CHIME_PARAMS.airDensity);
  out.gain = clampFinite(src.gain, 0, 2, DEFAULT_BEACON_CHIME_PARAMS.gain);
  out.baseRootHz = clampFinite(src.baseRootHz, 110, 440, DEFAULT_BEACON_CHIME_PARAMS.baseRootHz);
  out.reducedMotion = Boolean(src.reducedMotion ?? false);
  out.monoAudio = Boolean(src.monoAudio ?? false);
  const rawSeed = src.seed;
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_BEACON_CHIME_PARAMS.seed
      : DEFAULT_BEACON_CHIME_PARAMS.seed;
  if (Array.isArray(src.sources)) {
    // Keep up to 4 nearest audible sources sorted deterministically by distance then id.
    const normalized: SanitizedBeaconChimeSource[] = [];
    for (let i = 0; i < src.sources.length; i++) {
      normalized.push(sanitizeBeaconChimeSource(src.sources[i], i));
    }
    normalized.sort((a, b) => a.distanceM - b.distanceM || a.id - b.id);
    out.sources = normalized.slice(0, BEACON_CHIMES_MAX_SOURCES);
  } else {
    out.sources = [];
  }
  return out;
}

export function mergeBeaconChimeParams(
  target: BeaconChimeParams,
  patch: Readonly<Partial<BeaconChimeParams>> | null | undefined,
): BeaconChimeParams {
  if (patch && typeof patch === 'object') {
    if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
    if (patch.gain !== undefined) target.gain = patch.gain;
    if (patch.baseRootHz !== undefined) target.baseRootHz = patch.baseRootHz;
    if (patch.reducedMotion !== undefined) target.reducedMotion = patch.reducedMotion;
    if (patch.monoAudio !== undefined) target.monoAudio = patch.monoAudio;
    if (patch.seed !== undefined) target.seed = patch.seed;
    if (patch.sources !== undefined) target.sources = patch.sources;
  }
  return sanitizeBeaconChimeParams(target, target);
}

/**
 * Pure, deterministic resolver turning a spatial landmark/portal/cairn descriptor into
 * distance-attenuated constant-power stereo gains, gentle Doppler pitch ratio, and
 * category-differentiated pentatonic harmonic timbre.
 */
export function computeBeaconChimeVoice(
  rawSource: Readonly<Partial<BeaconChimeSourceInput>> | null | undefined,
  airDensity = 1,
  baseRootHz = 220,
  reducedMotion = false,
): BeaconChimeResolvedVoice {
  const s = sanitizeBeaconChimeSource(rawSource, 0);
  const timbre = CATEGORY_TIMBRE[s.category];
  const safeDensity = clampFinite(airDensity, 0, 4, 1);
  const safeBaseHz = clampFinite(baseRootHz, 110, 440, 220);

  const noteIdx = s.seed % BEACON_CHIME_PENTATONIC_RATIOS.length;
  const noteRatio = BEACON_CHIME_PENTATONIC_RATIOS[noteIdx] ?? 1;
  const rootHz = safeBaseHz * timbre.octaveScale * noteRatio;

  const panRaw = Math.sin(s.azimuthRad);
  const pan = Math.abs(panRaw) < 1e-4 ? 0 : Math.max(-1, Math.min(1, panRaw));

  if (
    safeDensity <= BEACON_CHIMES_VACUUM_DENSITY ||
    s.distanceM >= BEACON_CHIMES_MAX_DISTANCE_M ||
    s.strength <= 0
  ) {
    return {
      active: false,
      category: s.category,
      proximity: 0,
      pan,
      gainL: 0,
      gainR: 0,
      dopplerRatio: 1,
      rootHz,
      partial2Ratio: timbre.partial2Ratio,
      partial3Ratio: timbre.partial3Ratio,
      partial2Amp: timbre.partial2Amp,
      partial3Amp: timbre.partial3Amp,
      bedAmp: timbre.bedAmp,
      chimeDecayS: timbre.chimeDecayS,
      shimmerRateHz: reducedMotion ? timbre.shimmerRateHz * 0.25 : timbre.shimmerRateHz,
    };
  }

  // Smooth proximity curve: full near 0..40 m, graceful inverse-square + cosine tail to 0 at 600 m.
  const normDist = clamp01(s.distanceM / BEACON_CHIMES_MAX_DISTANCE_M);
  const cosineTail = 0.5 * (1 + Math.cos(Math.PI * normDist));
  const invCurve = 1 / (1 + (s.distanceM / 140) * (s.distanceM / 140));
  const proximity = clamp01(cosineTail * (0.35 + 0.65 * invCurve));

  const densityScale = Math.min(1.25, Math.sqrt(safeDensity));
  const amp = clamp01(proximity * s.strength * densityScale);

  // Constant-power stereo azimuth law: pan = -1 -> (1, 0), pan = 0 -> (0.707, 0.707), pan = +1 -> (0, 1).
  const panAngle = (pan + 1) * (Math.PI * 0.25);
  const gainL = amp * Math.cos(panAngle);
  const gainR = amp * Math.sin(panAngle);

  // Gentle Doppler pitch shift for fast flybys (`radialVelocityMps < 0` approaching -> pitch up).
  const clampedV = Math.max(-120, Math.min(120, s.radialVelocityMps));
  const rawDoppler =
    BEACON_CHIMES_SPEED_OF_SOUND_MPS / (BEACON_CHIMES_SPEED_OF_SOUND_MPS + clampedV);
  const scaledDoppler = reducedMotion ? 1 + (rawDoppler - 1) * 0.35 : rawDoppler;
  const dopplerRatio = Math.max(0.78, Math.min(1.28, scaledDoppler));

  return {
    active: amp > 1e-4,
    category: s.category,
    proximity,
    pan,
    gainL,
    gainR,
    dopplerRatio,
    rootHz: rootHz * dopplerRatio,
    partial2Ratio: timbre.partial2Ratio,
    partial3Ratio: timbre.partial3Ratio,
    partial2Amp: timbre.partial2Amp,
    partial3Amp: timbre.partial3Amp,
    bedAmp: timbre.bedAmp,
    chimeDecayS: timbre.chimeDecayS,
    shimmerRateHz: reducedMotion ? timbre.shimmerRateHz * 0.25 : timbre.shimmerRateHz,
  };
}
