// Pure types, prototype-safe sanitization, rotating-frame hydrofoil target resolver,
// and WCAG accessible caption cue generator (`30-accessibility.md`) for
// Procedural Hydrofoil Water-Skim, Foil Hum & Rim-Cascade Spray Audio
// (`packages/audio/src/hydro-skimmer/`, Refs #173 Mechanic #5).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Air density at or below this cutoff enforces strict airless vacuum silence (`0.0000`). */
export const HYDRO_SKIMMER_VACUUM_DENSITY = 0.015;

/** Nominal 1 g hull-to-hydrofoil takeoff speed in m/s. */
export const HYDRO_SKIMMER_FOIL_TAKEOFF_MPS = 8.5;

/** Nominal 1 g full laminar hydrofoil cruise speed in m/s. */
export const HYDRO_SKIMMER_FOIL_CRUISE_MPS = 24.0;

/** Cavitation margin threshold below which aerated foil cavitation chatter engages. */
export const HYDRO_SKIMMER_CAVITATION_WARN_MARGIN = 0.25;

/** Discrete acoustic operating regimes for the ring habitat hydrofoil water-skimmer. */
export type HydroSkimmerRegime =
  | 'idle'
  | 'displacement'
  | 'foil-transition'
  | 'foil-laminar'
  | 'cavitating';

/** Accessible caption cue kind (`30-accessibility.md`). */
export type HydroSkimmerCueKind =
  | 'hull-wash'
  | 'foil-takeoff'
  | 'foil-singing'
  | 'foil-cavitation'
  | 'rim-cascade-spray';

/** Stereo cue direction compatible with `@arcward/ui` `audio-captions`. */
export type HydroSkimmerCueDirection = 'left' | 'center' | 'right';

/** Accessible caption cue produced for muted/deaf players (`30-accessibility.md`). */
export interface HydroSkimmerCaptionCue {
  readonly kind: HydroSkimmerCueKind;
  readonly label: string;
  readonly direction: HydroSkimmerCueDirection;
  readonly pan: number;
  readonly intensity: number;
  readonly regime: HydroSkimmerRegime;
}

/**
 * World, rotating-frame hydrofoil telemetry, and accessibility state sampled into
 * `computeHydroSkimmerTargets` and `HydroSkimmerSynth`.
 */
export interface HydroSkimmerSample {
  /** Water-relative skim speed in m/s (`0..120`). */
  speedMps: number;
  /** Water contact engagement in `[0, 1]` (`0` = airborne/dry, `1` = full water skim). */
  waterContact: number;
  /**
   * Effective rotating-frame gravity ratio `g_eff / g_0` in `[0.05, 2.0]` (`1` = 1 g).
   * Anti-spin travel lowers `gRatio`, allowing earlier foil takeoff and lighter harmonic timbre.
   */
  gRatio: number;
  /**
   * Hydrofoil cavitation safety margin in `[0, 1]`.
   * `1` = deep clean laminar flow; `< 0.25` = aerated cavitation chatter & lift drop.
   */
  cavitationMargin: number;
  /** Proximity to rim-wall waterfalls / river cascades in `[0, 1]`. */
  cascadeProximity: number;
  /** Lateral banking / turn stereo pan in `[-1, 1]`. */
  bankPan: number;
  /** Relative atmospheric density (`1` Earth sea level, `<= 0.015` strict airless silence). */
  airDensity: number;
  /** Master/a11y linear gain trim in `[0, 2]`. */
  gain: number;
  /** WCAG `prefers-reduced-motion`: calms bow-wave LFO swells and cavitation chatter rate. */
  reducedMotion: boolean;
  /** Collapse stereo output to bit-identical mono channels (`outL[i] === outR[i]`). */
  monoAudio: boolean;
  /** Deterministic non-zero uint32 PRNG seed. */
  seed: number;
}

export const DEFAULT_HYDRO_SKIMMER_SAMPLE: Readonly<HydroSkimmerSample> = {
  speedMps: 0,
  waterContact: 0,
  gRatio: 1,
  cavitationMargin: 1,
  cascadeProximity: 0,
  bankPan: 0,
  airDensity: 1,
  gain: 0.85,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x3a6f_91d5,
};

/** Clamped synthesis layer targets resolved by `computeHydroSkimmerTargets`. */
export interface HydroSkimmerTargets {
  readonly active: boolean;
  readonly regime: HydroSkimmerRegime;
  /** Effective takeoff speed in m/s adjusted for rotating-frame `gRatio`. */
  readonly effectiveTakeoffMps: number;
  /** Layer 1: Low-speed hull displacement wash level `[0, 1]`. */
  readonly hullWash: number;
  /** Layer 1: Hull displacement low-pass cutoff frequency in Hz. */
  readonly hullCutoffHz: number;
  /** Layer 2: Clean laminar hydrofoil singing hum level `[0, 1]`. */
  readonly foilHum: number;
  /** Layer 2: Hydrofoil fundamental singing frequency in Hz. */
  readonly foilFundamentalHz: number;
  /** Layer 2: Harmonic overtone richness `[0, 1]` (fifth + octave shimmer). */
  readonly foilHarmonicMix: number;
  /** Layer 2: Aerated cavitation flutter intensity `[0, 1]`. */
  readonly cavitationFlutter: number;
  /** Layer 3: Rim-cascade mist spray & skim rooster-tail spray `[0, 1]`. */
  readonly cascadeSpray: number;
  /** Layer 3: Bandpass center frequency for mist spray in Hz. */
  readonly sprayCenterHz: number;
  /** Layer 3: Slipstream air wind rush level `[0, 1]`. */
  readonly windRush: number;
  /** Stereo banking pan in `[-1, 1]`. */
  readonly bankPan: number;
  /** Master gain trim in `[0, 2]`. */
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Diagnostic telemetry snapshot returned by `HydroSkimmerSynth.getStats()`. */
export interface HydroSkimmerStats {
  readonly blocks: number;
  readonly regime: HydroSkimmerRegime;
  readonly hullEnv: number;
  readonly foilEnv: number;
  readonly sprayEnv: number;
  readonly windEnv: number;
  readonly peakAbs: number;
  readonly usingWasm: boolean;
}

function cleanZero(x: number): number {
  return x === 0 ? 0 : x;
}

function ownField<T extends object, K extends keyof T>(
  src: Readonly<Partial<T>>,
  key: K,
): T[K] | undefined {
  return Object.hasOwn(src, key) ? src[key] : undefined;
}

function smoothstep01(lo: number, hi: number, x: number): number {
  if (hi <= lo) return x >= hi ? 1 : 0;
  const t = clamp01((x - lo) / (hi - lo));
  return t * t * (3 - 2 * t);
}

/** Computes the effective foil takeoff speed in m/s scaled by rotating-frame `gRatio`. */
export function computeEffectiveTakeoffSpeedMps(gRatio: number): number {
  const safeG = clampFinite(gRatio, 0.05, 2.0, 1.0);
  // Required lift scales linearly with apparent gravity while hydrodynamic lift scales with v^2,
  // so takeoff speed scales with sqrt(gRatio) bounded to a physically stable floor.
  const clampedG = Math.max(safeG, 0.25);
  return HYDRO_SKIMMER_FOIL_TAKEOFF_MPS * Math.sqrt(clampedG);
}

export function emptyHydroSkimmerSample(): HydroSkimmerSample {
  return { ...DEFAULT_HYDRO_SKIMMER_SAMPLE };
}

/**
 * Prototype-safe (`Object.hasOwn`), `-0`-free, `NaN`/`Infinity`-safe sanitizer
 * populating `out` in place with zero heap allocations.
 */
export function sanitizeHydroSkimmerSample(
  input: Readonly<Partial<HydroSkimmerSample>> | null | undefined,
  out: HydroSkimmerSample,
): HydroSkimmerSample {
  const src =
    input && typeof input === 'object' && !Array.isArray(input)
      ? input
      : DEFAULT_HYDRO_SKIMMER_SAMPLE;
  out.speedMps = cleanZero(
    clampFinite(ownField(src, 'speedMps'), 0, 120, DEFAULT_HYDRO_SKIMMER_SAMPLE.speedMps),
  );
  out.waterContact = cleanZero(
    clampFinite(ownField(src, 'waterContact'), 0, 1, DEFAULT_HYDRO_SKIMMER_SAMPLE.waterContact),
  );
  out.gRatio = cleanZero(
    clampFinite(ownField(src, 'gRatio'), 0.05, 2.0, DEFAULT_HYDRO_SKIMMER_SAMPLE.gRatio),
  );
  out.cavitationMargin = cleanZero(
    clampFinite(
      ownField(src, 'cavitationMargin'),
      0,
      1,
      DEFAULT_HYDRO_SKIMMER_SAMPLE.cavitationMargin,
    ),
  );
  out.cascadeProximity = cleanZero(
    clampFinite(
      ownField(src, 'cascadeProximity'),
      0,
      1,
      DEFAULT_HYDRO_SKIMMER_SAMPLE.cascadeProximity,
    ),
  );
  out.bankPan = cleanZero(
    clampFinite(ownField(src, 'bankPan'), -1, 1, DEFAULT_HYDRO_SKIMMER_SAMPLE.bankPan),
  );
  out.airDensity = cleanZero(
    clampFinite(ownField(src, 'airDensity'), 0, 4, DEFAULT_HYDRO_SKIMMER_SAMPLE.airDensity),
  );
  out.gain = cleanZero(clampFinite(ownField(src, 'gain'), 0, 2, DEFAULT_HYDRO_SKIMMER_SAMPLE.gain));
  out.reducedMotion = Boolean(
    ownField(src, 'reducedMotion') ?? DEFAULT_HYDRO_SKIMMER_SAMPLE.reducedMotion,
  );
  out.monoAudio = Boolean(ownField(src, 'monoAudio') ?? DEFAULT_HYDRO_SKIMMER_SAMPLE.monoAudio);
  const rawSeed = ownField(src, 'seed');
  out.seed =
    typeof rawSeed === 'number' && Number.isFinite(rawSeed)
      ? rawSeed >>> 0 || DEFAULT_HYDRO_SKIMMER_SAMPLE.seed
      : DEFAULT_HYDRO_SKIMMER_SAMPLE.seed;
  return out;
}

/** Merges a partial patch into `target` (prototype-safe) and sanitizes all fields in place. */
export function mergeHydroSkimmerSample(
  target: HydroSkimmerSample,
  patch: Readonly<Partial<HydroSkimmerSample>> | null | undefined,
): HydroSkimmerSample {
  if (patch && typeof patch === 'object' && !Array.isArray(patch)) {
    const speedMps = ownField(patch, 'speedMps');
    if (speedMps !== undefined) target.speedMps = speedMps;
    const waterContact = ownField(patch, 'waterContact');
    if (waterContact !== undefined) target.waterContact = waterContact;
    const gRatio = ownField(patch, 'gRatio');
    if (gRatio !== undefined) target.gRatio = gRatio;
    const cavitationMargin = ownField(patch, 'cavitationMargin');
    if (cavitationMargin !== undefined) target.cavitationMargin = cavitationMargin;
    const cascadeProximity = ownField(patch, 'cascadeProximity');
    if (cascadeProximity !== undefined) target.cascadeProximity = cascadeProximity;
    const bankPan = ownField(patch, 'bankPan');
    if (bankPan !== undefined) target.bankPan = bankPan;
    const airDensity = ownField(patch, 'airDensity');
    if (airDensity !== undefined) target.airDensity = airDensity;
    const gain = ownField(patch, 'gain');
    if (gain !== undefined) target.gain = gain;
    const reducedMotion = ownField(patch, 'reducedMotion');
    if (reducedMotion !== undefined) target.reducedMotion = reducedMotion;
    const monoAudio = ownField(patch, 'monoAudio');
    if (monoAudio !== undefined) target.monoAudio = monoAudio;
    const seed = ownField(patch, 'seed');
    if (seed !== undefined) target.seed = seed;
  }
  return sanitizeHydroSkimmerSample(target, target);
}

/** Classifies the skimmer's hydrodynamic operating regime from sanitized state. */
export function classifyHydroSkimmerRegime(
  rawSample: Readonly<Partial<HydroSkimmerSample>> | null | undefined,
): HydroSkimmerRegime {
  const s = sanitizeHydroSkimmerSample(rawSample, emptyHydroSkimmerSample());
  if (s.airDensity <= HYDRO_SKIMMER_VACUUM_DENSITY) return 'idle';
  if (s.waterContact <= 0.02 || s.speedMps < 0.35) return 'idle';
  const takeoffMps = computeEffectiveTakeoffSpeedMps(s.gRatio);
  if (s.speedMps < takeoffMps * 0.82) return 'displacement';
  if (s.speedMps < takeoffMps * 1.28) {
    return s.cavitationMargin < HYDRO_SKIMMER_CAVITATION_WARN_MARGIN
      ? 'cavitating'
      : 'foil-transition';
  }
  if (s.cavitationMargin < HYDRO_SKIMMER_CAVITATION_WARN_MARGIN) return 'cavitating';
  return 'foil-laminar';
}

/**
 * Pure deterministic mapper turning a `HydroSkimmerSample` into clamped targets for:
 *  1. Low-speed hull displacement wash (fades cleanly as hull rises onto foils)
 *  2. Clean laminar hydrofoil singing hum (modulated by speed, `gRatio`, and `cavitationMargin`)
 *  3. Rim-cascade mist spray & slipstream wind rush
 */
export function computeHydroSkimmerTargets(
  rawSample: Readonly<Partial<HydroSkimmerSample>> | null | undefined,
): HydroSkimmerTargets {
  const s = sanitizeHydroSkimmerSample(rawSample, emptyHydroSkimmerSample());
  const effectiveTakeoffMps = computeEffectiveTakeoffSpeedMps(s.gRatio);
  const airless = s.airDensity <= HYDRO_SKIMMER_VACUUM_DENSITY;
  const airScale = airless ? 0 : smoothstep01(HYDRO_SKIMMER_VACUUM_DENSITY, 0.35, s.airDensity);

  if (airless || s.gain <= 1e-4) {
    return {
      active: false,
      regime: 'idle',
      effectiveTakeoffMps,
      hullWash: 0,
      hullCutoffHz: 320,
      foilHum: 0,
      foilFundamentalHz: 180,
      foilHarmonicMix: 0,
      cavitationFlutter: 0,
      cascadeSpray: 0,
      sprayCenterHz: 1_800,
      windRush: 0,
      bankPan: s.bankPan,
      masterGain: s.gain,
      reducedMotion: s.reducedMotion,
      monoAudio: s.monoAudio,
    };
  }

  const regime = classifyHydroSkimmerRegime(s);
  const contact = s.waterContact;
  const speed = s.speedMps;

  // Foil elevation ramps smoothly around `effectiveTakeoffMps` (`0.78x..1.35x` takeoff).
  const foilLift = smoothstep01(effectiveTakeoffMps * 0.78, effectiveTakeoffMps * 1.35, speed);
  // Severe cavitation partially drops the hull back into chop wash.
  const cavSeverity = 1 - smoothstep01(0.05, 0.45, s.cavitationMargin);
  const foilStability = 1 - 0.55 * cavSeverity;

  // Layer 1: Low-speed hull displacement wash (peaks near takeoff, drops cleanly on laminar foils).
  const speedWashRise = smoothstep01(0.35, Math.max(2.5, effectiveTakeoffMps * 0.75), speed);
  const hullImmersion = 1 - foilLift * 0.82 * foilStability;
  const hullWash = cleanZero(clamp01(contact * speedWashRise * hullImmersion * airScale));
  const hullCutoffHz = 260 + 520 * smoothstep01(0.5, effectiveTakeoffMps * 1.2, speed);

  // Layer 2: Laminar hydrofoil singing hum (rising pitch + harmonic shimmer above foil takeoff).
  const speedNormCruise = smoothstep01(
    effectiveTakeoffMps * 0.72,
    Math.max(effectiveTakeoffMps * 2.4, HYDRO_SKIMMER_FOIL_CRUISE_MPS * 1.8),
    speed,
  );
  const foilHum = cleanZero(
    clamp01(
      contact *
        foilLift *
        (0.35 + 0.65 * speedNormCruise) *
        (0.48 + 0.52 * foilStability) *
        airScale,
    ),
  );
  // Lower apparent gravity yields a slightly brighter, airier singing pitch; higher speed raises pitch.
  const gPitchShift = 1 + (1 - s.gRatio) * 0.16;
  const foilFundamentalHz = Math.max(
    140,
    Math.min(680, (172 + 340 * speedNormCruise) * gPitchShift),
  );
  const foilHarmonicMix = cleanZero(
    clamp01(foilLift * (0.28 + 0.62 * s.cavitationMargin) * (0.4 + 0.6 * speedNormCruise)),
  );
  const cavitationFlutter = cleanZero(
    clamp01(contact * foilLift * cavSeverity * (s.reducedMotion ? 0.5 : 1) * airScale),
  );

  // Layer 3: Rim-cascade mist spray (waterfalls + high-speed hydrofoil rooster-tail spray) + wind rush.
  const skimSpray = contact * smoothstep01(3.0, 32.0, speed) * (0.42 + 0.35 * cavSeverity);
  const cascadeLayer = s.cascadeProximity * (0.65 + 0.35 * smoothstep01(0, 28, speed));
  const cascadeSpray = cleanZero(clamp01(Math.max(skimSpray, cascadeLayer) * airScale));
  const sprayCenterHz = 1_450 + 2_200 * smoothstep01(0, 42, speed) + 450 * s.cascadeProximity;
  const windRush = cleanZero(
    clamp01(smoothstep01(4.0, 52.0, speed) * airScale * Math.min(1.25, s.airDensity)),
  );

  const active = hullWash > 1e-4 || foilHum > 1e-4 || cascadeSpray > 1e-4 || windRush > 1e-4;

  return {
    active,
    regime,
    effectiveTakeoffMps,
    hullWash,
    hullCutoffHz,
    foilHum,
    foilFundamentalHz,
    foilHarmonicMix,
    cavitationFlutter,
    cascadeSpray,
    sprayCenterHz,
    windRush,
    bankPan: s.bankPan,
    masterGain: s.gain,
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}

function directionFromPan(pan: number): HydroSkimmerCueDirection {
  if (pan < -0.18) return 'left';
  if (pan > 0.18) return 'right';
  return 'center';
}

/**
 * Generates an accessible audio caption cue for muted/deaf players (`30-accessibility.md`).
 * Evaluates physical hydrofoil & cascade sound state independently of `gain` (so muted players
 * still receive captions), while returning `null` in physical vacuum or silence.
 */
export function describeHydroSkimmerCue(
  rawSample: Readonly<Partial<HydroSkimmerSample>> | null | undefined,
): HydroSkimmerCaptionCue | null {
  const s = sanitizeHydroSkimmerSample(rawSample, emptyHydroSkimmerSample());
  if (s.airDensity <= HYDRO_SKIMMER_VACUUM_DENSITY) return null;

  // Evaluate physics at nominal unity gain so muted (`gain === 0`) players still receive captions.
  const evalSample: HydroSkimmerSample = { ...s, gain: 1 };
  const t = computeHydroSkimmerTargets(evalSample);
  if (!t.active) return null;

  const pan = s.monoAudio ? 0 : s.bankPan;
  const direction = directionFromPan(pan);

  if (s.cascadeProximity >= 0.45 && t.cascadeSpray >= 0.35) {
    return {
      kind: 'rim-cascade-spray',
      label: 'Rim-cascade mist and slipstream spray roaring',
      direction,
      pan,
      intensity: cleanZero(clamp01(t.cascadeSpray)),
      regime: t.regime,
    };
  }

  if (t.regime === 'cavitating' && t.cavitationFlutter >= 0.18) {
    return {
      kind: 'foil-cavitation',
      label: 'Hydrofoil cavitating in aerated chop',
      direction,
      pan,
      intensity: cleanZero(clamp01(Math.max(t.cavitationFlutter, t.foilHum))),
      regime: t.regime,
    };
  }

  if (t.regime === 'foil-laminar' && t.foilHum >= 0.12) {
    return {
      kind: 'foil-singing',
      label: 'Hydrofoil singing cleanly over the water',
      direction,
      pan,
      intensity: cleanZero(clamp01(t.foilHum)),
      regime: t.regime,
    };
  }

  if (t.regime === 'foil-transition' && (t.foilHum >= 0.08 || t.hullWash >= 0.1)) {
    return {
      kind: 'foil-takeoff',
      label: 'Hull lifting onto hydrofoils with rising hum',
      direction,
      pan,
      intensity: cleanZero(clamp01(Math.max(t.foilHum, t.hullWash))),
      regime: t.regime,
    };
  }

  if (t.hullWash >= 0.06) {
    return {
      kind: 'hull-wash',
      label: 'Hull displacement wash churning along the waterline',
      direction,
      pan,
      intensity: cleanZero(clamp01(t.hullWash)),
      regime: t.regime,
    };
  }

  if (t.cascadeSpray >= 0.12 || t.windRush >= 0.18) {
    return {
      kind: 'rim-cascade-spray',
      label: 'Rim-cascade mist and slipstream spray roaring',
      direction,
      pan,
      intensity: cleanZero(clamp01(Math.max(t.cascadeSpray, t.windRush))),
      regime: t.regime,
    };
  }

  return null;
}
