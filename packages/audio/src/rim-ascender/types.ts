// Public types, constants, sanitization, barometric/reentry target mapping, and WCAG
// accessible caption descriptors for the procedural rim-wall vacuum sky-track & spill-mountain
// ascender synthesizer (`packages/audio/src/rim-ascender/`, Refs #173 Mechanic #3).
//
// Zero external runtime dependencies; safe across AudioWorkletGlobalScope, browsers, and Node.
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Relative atmospheric density (`rho / rho_0 <= 0.01`) below which external air is vacuum. */
export const RIM_ASCENDER_AUDIO_VACUUM_DENSITY = 0.01;

/** Relative atmospheric density (`rho / rho_0 <= 0.65`) at which the cabin pressurizes. */
export const RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY = 0.65;

/** Maximum supported carriage / reentry speed (`m/s`). */
export const RIM_ASCENDER_AUDIO_MAX_SPEED_MPS = 12_000;

/** Track stator/sleeper spacing (`m`) driving periodic rail-pulse cadence. */
export const RIM_ASCENDER_AUDIO_SLEEPER_SPACING_M = 18;

/** Default deterministic PRNG seed (`'RIMA'`). */
export const RIM_ASCENDER_AUDIO_DEFAULT_SEED = 0x5249_4d41;

/** High-level acoustic regime of the rim-wall ascender & spill-mountain sky-track. */
export type RimAscenderRegime =
  | 'idle'
  | 'climb-rail'
  | 'thin-air-ascent'
  | 'vacuum-skytrack'
  | 'reentry-aerobrake';

/** Accessible caption category aligned with `docs/design/30-accessibility.md`. */
export type RimAscenderCueKind =
  | 'maglev-rail-climb'
  | 'thinning-air-ascent'
  | 'vacuum-skytrack-hum'
  | 'reentry-aerobrake-rush';

/** Spatial direction tag for accessible audio captions. */
export type RimAscenderCueDirection = 'left' | 'center' | 'right';

/** Real-time telemetry sample driving `RimAscenderSynth`. */
export interface RimAscenderSample {
  /** Along-track or atmospheric airspeed in `m/s` (`[0, 12000]`). */
  readonly speedMps: number;
  /** Earth-sea-level-relative atmospheric density `rho / rho_0` (`[0, 2.5]`). */
  readonly airDensity: number;
  /** Coupling to the rim-wall maglev rail `[0, 1]` (`0` = free reentry/off-rail, `1` = on-rail). */
  readonly railEngagement: number;
  /** Aerodynamic reentry deceleration load in standard Earth `g` (`[0, 8]`). */
  readonly reentryDecelG: number;
  /** Local aerodynamic Mach number (`[0, 20]`). */
  readonly machNumber: number;
  /** Lateral rim-wall stereo pan `[-1, 1]` (`-1` = north/port wall, `+1` = south/starboard wall). */
  readonly trackPan: number;
  /** Master output gain multiplier `[0, 2]` (`0` = muted audio; captions still active). */
  readonly gain: number;
  /** Accessibility reduced-motion flag: calms LFO modulation & sleeper strobe cadence. */
  readonly reducedMotion: boolean;
  /** Accessibility mono audio flag: bit-identical L/R fold-down & centered captions. */
  readonly monoAudio: boolean;
  /** Deterministic uint32 PRNG seed for noise generators. */
  readonly seed: number;
}

/** Computed per-block DSP targets derived from a sanitized `RimAscenderSample`. */
export interface RimAscenderTargets {
  readonly active: boolean;
  readonly regime: RimAscenderRegime;
  /** Layer 1: structural maglev rail harmonic drive gain `[0, 1]` (persists into vacuum). */
  readonly maglevHum: number;
  /** Layer 1: electromagnetic drive fundamental frequency (`Hz`). */
  readonly maglevFundamentalHz: number;
  /** Layer 1: harmonic overtone richness `[0, 1]` (2nd & 3rd harmonics). */
  readonly maglevHarmonicMix: number;
  /** Layer 1: periodic track sleeper / stator-coil pulse rate (`Hz`). */
  readonly sleeperPulseHz: number;
  /** Layer 1: sleeper pulse modulation depth `[0, 1]`. */
  readonly sleeperPulseMix: number;
  /** Layer 1: pressurized-cabin life-support & sealed-hull hum `[0, 1]` (above pressurize alt). */
  readonly cabinPressurizeMix: number;
  /** Layer 2: external barometric thinning-air whisper `[0, 1]` (`0` in vacuum). */
  readonly thinAirWhisper: number;
  /** Layer 2: bandpass airflow center frequency (`Hz`, drops as atmosphere thins). */
  readonly thinAirCenterHz: number;
  /** Layer 3: spill-mountain reentry aero-brake dynamic-pressure rush `[0, 1]` (`0` in vacuum). */
  readonly reentryRush: number;
  /** Layer 3: reentry lowpass roar cutoff (`Hz`). */
  readonly reentryCutoffHz: number;
  /** Layer 3: high-Mach thermal shock turbulence & buffet intensity `[0, 1]`. */
  readonly reentryTurbulence: number;
  /** Layer 3: thermal buffeting modulation rate (`Hz`). */
  readonly reentryBuffetHz: number;
  /** Effective stereo pan `[-1, 1]` (`0` when `monoAudio` is true). */
  readonly trackPan: number;
  /** Effective master gain `[0, 2]`. */
  readonly masterGain: number;
  readonly reducedMotion: boolean;
  readonly monoAudio: boolean;
}

/** Accessible caption descriptor for deaf/hard-of-hearing or muted players (`30-accessibility.md`). */
export interface RimAscenderCaptionCue {
  readonly kind: RimAscenderCueKind;
  readonly label: string;
  readonly intensity: number;
  readonly direction: RimAscenderCueDirection;
  readonly pan: number;
}

/** Default resting sample (`idle`, sea-level air, uncoupled). */
export const DEFAULT_RIM_ASCENDER_SAMPLE: Readonly<RimAscenderSample> = Object.freeze({
  speedMps: 0,
  airDensity: 1,
  railEngagement: 0,
  reentryDecelG: 0,
  machNumber: 0,
  trackPan: 0,
  gain: 1,
  reducedMotion: false,
  monoAudio: false,
  seed: RIM_ASCENDER_AUDIO_DEFAULT_SEED,
});

function cleanZero(v: number): number {
  return v === 0 ? 0 : v;
}

function ownField<T extends object, K extends keyof T>(
  obj: Readonly<Partial<T>> | null | undefined,
  key: K,
): T[K] | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function smoothstep01(x: number): number {
  const t = clamp01(x);
  return t * t * (3 - 2 * t);
}

/** Returns a fresh default `RimAscenderSample` copy. */
export function emptyRimAscenderSample(): RimAscenderSample {
  return { ...DEFAULT_RIM_ASCENDER_SAMPLE };
}

/**
 * Sanitizes an untrusted/partial telemetry sample against prototype pollution, nullish/array
 * values, `NaN`, `±Infinity`, out-of-range magnitudes, and IEEE `-0`.
 */
export function sanitizeRimAscenderSample(
  input: Readonly<Partial<RimAscenderSample>> | null | undefined,
  fallback: Readonly<RimAscenderSample> = DEFAULT_RIM_ASCENDER_SAMPLE,
): RimAscenderSample {
  const rawSpeed = ownField(input, 'speedMps');
  const rawDensity = ownField(input, 'airDensity');
  const rawRail = ownField(input, 'railEngagement');
  const rawDecel = ownField(input, 'reentryDecelG');
  const rawMach = ownField(input, 'machNumber');
  const rawPan = ownField(input, 'trackPan');
  const rawGain = ownField(input, 'gain');
  const rawReduced = ownField(input, 'reducedMotion');
  const rawMono = ownField(input, 'monoAudio');
  const rawSeed = ownField(input, 'seed');

  const speedMps = cleanZero(
    typeof rawSpeed === 'number'
      ? clampFinite(rawSpeed, 0, RIM_ASCENDER_AUDIO_MAX_SPEED_MPS, fallback.speedMps)
      : fallback.speedMps,
  );
  const airDensity = cleanZero(
    typeof rawDensity === 'number'
      ? clampFinite(rawDensity, 0, 2.5, fallback.airDensity)
      : fallback.airDensity,
  );
  const railEngagement = cleanZero(
    typeof rawRail === 'number'
      ? clampFinite(rawRail, 0, 1, fallback.railEngagement)
      : fallback.railEngagement,
  );
  const reentryDecelG = cleanZero(
    typeof rawDecel === 'number'
      ? clampFinite(rawDecel, 0, 8, fallback.reentryDecelG)
      : fallback.reentryDecelG,
  );
  const machNumber = cleanZero(
    typeof rawMach === 'number'
      ? clampFinite(rawMach, 0, 20, fallback.machNumber)
      : fallback.machNumber,
  );
  const trackPan = cleanZero(
    typeof rawPan === 'number' ? clampFinite(rawPan, -1, 1, fallback.trackPan) : fallback.trackPan,
  );
  const gain = cleanZero(
    typeof rawGain === 'number' ? clampFinite(rawGain, 0, 2, fallback.gain) : fallback.gain,
  );
  const reducedMotion = typeof rawReduced === 'boolean' ? rawReduced : fallback.reducedMotion;
  const monoAudio = typeof rawMono === 'boolean' ? rawMono : fallback.monoAudio;

  let seed = fallback.seed >>> 0;
  if (typeof rawSeed === 'number' && Number.isFinite(rawSeed)) {
    const candidate = Math.trunc(rawSeed) >>> 0;
    if (candidate !== 0) seed = candidate;
  }
  if (seed === 0) seed = RIM_ASCENDER_AUDIO_DEFAULT_SEED;

  return {
    speedMps,
    airDensity,
    railEngagement,
    reentryDecelG,
    machNumber,
    trackPan,
    gain,
    reducedMotion,
    monoAudio,
    seed,
  };
}

/** Merges a partial telemetry patch onto a base sample with full sanitization. */
export function mergeRimAscenderSample(
  base: Readonly<RimAscenderSample>,
  patch: Readonly<Partial<RimAscenderSample>> | null | undefined,
): RimAscenderSample {
  return sanitizeRimAscenderSample(patch, base);
}

/** Classifies the instantaneous acoustic regime of a rim-wall ascender / sky-track carriage. */
export function classifyRimAscenderRegime(
  input: Readonly<Partial<RimAscenderSample>> | null | undefined,
): RimAscenderRegime {
  const s = sanitizeRimAscenderSample(input);
  const inVacuum = s.airDensity <= RIM_ASCENDER_AUDIO_VACUUM_DENSITY;
  const hasReentry = !inVacuum && (s.reentryDecelG >= 0.25 || s.machNumber >= 1.2);
  if (hasReentry) return 'reentry-aerobrake';

  const onRail =
    s.railEngagement > 0.02 &&
    (s.speedMps > 0.5 || s.airDensity <= RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY);
  if (onRail) {
    if (inVacuum) return 'vacuum-skytrack';
    if (s.airDensity <= RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY) return 'thin-air-ascent';
    return 'climb-rail';
  }

  if (!inVacuum && s.speedMps > 6) {
    return s.airDensity <= RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY ? 'thin-air-ascent' : 'climb-rail';
  }
  return 'idle';
}

/**
 * Computes normalized DSP targets for all three acoustic layers from a telemetry sample:
 * 1. Maglev rail harmonic hum + stator sleeper pulse cadence + pressurized cabin bed (works in vacuum)
 * 2. Barometric thinning-air & vacuum transition whisper (smoothly attenuates to `0` at vacuum)
 * 3. Spill-mountain reentry aero-brake rush & high-Mach thermal turbulence (`0` in vacuum)
 */
export function computeRimAscenderTargets(
  input: Readonly<Partial<RimAscenderSample>> | null | undefined,
): RimAscenderTargets {
  const s = sanitizeRimAscenderSample(input);
  const regime = classifyRimAscenderRegime(s);
  const pan = s.monoAudio ? 0 : s.trackPan;

  // Atmospheric coupling factor: strictly 0 at or below vacuum threshold (<= 0.01), smooth up to 1+.
  const inVacuum = s.airDensity <= RIM_ASCENDER_AUDIO_VACUUM_DENSITY;
  const airFactor = inVacuum
    ? 0
    : smoothstep01(
        (s.airDensity - RIM_ASCENDER_AUDIO_VACUUM_DENSITY) /
          (1 - RIM_ASCENDER_AUDIO_VACUUM_DENSITY),
      );
  // Extra dynamic-pressure scaling for dense atmospheres (> 1.0) capped cleanly.
  const densityBoost = inVacuum ? 0 : Math.min(1.35, Math.sqrt(Math.max(0, s.airDensity)));

  // Pressurized cabin seal engages smoothly as air thins below pressurization threshold (0.65).
  const cabinPressurize =
    s.railEngagement > 0.02
      ? smoothstep01(
          (RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY - s.airDensity) /
            Math.max(
              0.05,
              RIM_ASCENDER_AUDIO_PRESSURIZE_DENSITY - RIM_ASCENDER_AUDIO_VACUUM_DENSITY,
            ),
        ) * s.railEngagement
      : 0;

  // --- Layer 1: Maglev rail harmonic hum, sleeper pulse cadence & pressurized cabin bed ---
  const speedNorm = clamp01(Math.sqrt(s.speedMps / 900));
  const movingRail = smoothstep01((s.speedMps - 0.4) / 22);
  const railDrive =
    s.railEngagement * (0.16 * cabinPressurize + 0.84 * movingRail * (0.28 + 0.72 * speedNorm));
  const maglevHum = s.railEngagement > 0.02 ? clamp01(railDrive) : 0;
  const maglevFundamentalHz = 68 + 312 * clamp01(Math.log1p(s.speedMps * 0.045) / Math.log1p(120));
  const maglevHarmonicMix = clamp01(0.2 + 0.72 * speedNorm) * s.railEngagement;
  const rawSleeperHz = s.speedMps / RIM_ASCENDER_AUDIO_SLEEPER_SPACING_M;
  const sleeperPulseHz = clampFinite(
    s.reducedMotion ? rawSleeperHz * 0.5 : rawSleeperHz,
    1.2,
    s.reducedMotion ? 16 : 42,
    4,
  );
  const sleeperPulseMix =
    s.railEngagement > 0.02 && s.speedMps > 1.5
      ? clamp01(0.15 + 0.55 * smoothstep01((s.speedMps - 2) / 140)) *
        (s.reducedMotion ? 0.45 : 1) *
        s.railEngagement
      : 0;
  const cabinPressurizeMix = clamp01(cabinPressurize);

  // --- Layer 2: Barometric thinning-air & vacuum transition whisper ---
  // Smoothly drops both gain and center frequency as atmospheric density approaches vacuum.
  const airflowSpeed = smoothstep01((s.speedMps - 4) / 160);
  const cabinAtten = 1 - 0.28 * cabinPressurizeMix;
  const thinAirWhisper = inVacuum ? 0 : clamp01(airFactor * airflowSpeed * 0.92 * cabinAtten);
  // Cutoff/center frequency falls from ~1650 Hz (dense air) down to ~240 Hz near vacuum boundary.
  const thinAirCenterHz =
    240 + (1160 + 480 * clamp01(s.speedMps / 400)) * Math.max(0, airFactor) ** 0.75;

  // --- Layer 3: Spill-mountain reentry aero-brake rush & thermal turbulence ---
  const decelNorm = smoothstep01((s.reentryDecelG - 0.08) / 2.6);
  const machNorm = smoothstep01((s.machNumber - 0.85) / 5.5);
  const reentryIntensity = inVacuum ? 0 : clamp01(Math.max(decelNorm, machNorm * 0.88));
  const reentryRush = inVacuum
    ? 0
    : clamp01(reentryIntensity * (0.28 + 0.72 * Math.sqrt(airFactor)) * densityBoost);
  const reentryTurbulence = inVacuum
    ? 0
    : clamp01(reentryRush * (0.35 + 0.65 * Math.max(machNorm, decelNorm)));
  const reentryCutoffHz = 210 + 2150 * clamp01(0.3 * airFactor + 0.7 * reentryTurbulence);
  const reentryBuffetHz = s.reducedMotion ? 0.9 : 1.8 + 4.7 * reentryTurbulence;

  const anyLayer =
    maglevHum > 1e-4 || cabinPressurizeMix > 1e-4 || thinAirWhisper > 1e-4 || reentryRush > 1e-4;
  const active = anyLayer && s.gain > 1e-4;

  return {
    active,
    regime: anyLayer ? regime : 'idle',
    maglevHum: cleanZero(maglevHum),
    maglevFundamentalHz: cleanZero(maglevFundamentalHz),
    maglevHarmonicMix: cleanZero(maglevHarmonicMix),
    sleeperPulseHz: cleanZero(sleeperPulseHz),
    sleeperPulseMix: cleanZero(sleeperPulseMix),
    cabinPressurizeMix: cleanZero(cabinPressurizeMix),
    thinAirWhisper: cleanZero(thinAirWhisper),
    thinAirCenterHz: cleanZero(thinAirCenterHz),
    reentryRush: cleanZero(reentryRush),
    reentryCutoffHz: cleanZero(reentryCutoffHz),
    reentryTurbulence: cleanZero(reentryTurbulence),
    reentryBuffetHz: cleanZero(reentryBuffetHz),
    trackPan: cleanZero(pan),
    masterGain: cleanZero(s.gain),
    reducedMotion: s.reducedMotion,
    monoAudio: s.monoAudio,
  };
}

function directionFromPan(pan: number): RimAscenderCueDirection {
  if (pan <= -0.18) return 'left';
  if (pan >= 0.18) return 'right';
  return 'center';
}

/**
 * Produces a WCAG accessible caption descriptor (`docs/design/30-accessibility.md`) for the
 * dominant rim-wall ascender / sky-track acoustic event. Evaluated with nominal `gain: 1` so
 * muted or deaf/hard-of-hearing players continue receiving accurate captions.
 */
export function describeRimAscenderCue(
  input: Readonly<Partial<RimAscenderSample>> | null | undefined,
): RimAscenderCaptionCue | null {
  const s = sanitizeRimAscenderSample(input);
  const t = computeRimAscenderTargets({ ...s, gain: 1 });
  if (!t.active) return null;

  const pan = t.monoAudio ? 0 : t.trackPan;
  const direction = directionFromPan(pan);

  if (t.regime === 'reentry-aerobrake' && t.reentryRush >= 0.14) {
    const label =
      t.reentryTurbulence >= 0.6
        ? '[Intense spill-mountain reentry aero-brake roar]'
        : '[Atmospheric reentry aero-brake rush]';
    return {
      kind: 'reentry-aerobrake-rush',
      label,
      intensity: cleanZero(clamp01(t.reentryRush)),
      direction,
      pan: cleanZero(pan),
    };
  }

  if (t.regime === 'vacuum-skytrack') {
    const intensity = clamp01(Math.max(t.maglevHum, t.cabinPressurizeMix * 0.55));
    if (intensity < 0.04) return null;
    return {
      kind: 'vacuum-skytrack-hum',
      label: '[Pressurized cabin and vacuum sky-track maglev hum]',
      intensity: cleanZero(intensity),
      direction,
      pan: cleanZero(pan),
    };
  }

  if (t.regime === 'thin-air-ascent') {
    const intensity = clamp01(Math.max(t.maglevHum, t.thinAirWhisper, t.cabinPressurizeMix * 0.5));
    if (intensity < 0.04) return null;
    return {
      kind: 'thinning-air-ascent',
      label: '[Thinning upper-air whisper and pressurized rail hum]',
      intensity: cleanZero(intensity),
      direction,
      pan: cleanZero(pan),
    };
  }

  const intensity = clamp01(Math.max(t.maglevHum, t.thinAirWhisper));
  if (intensity < 0.04) return null;
  return {
    kind: 'maglev-rail-climb',
    label: '[Rim-wall maglev ascender hum and sleeper cadence]',
    intensity: cleanZero(intensity),
    direction,
    pan: cleanZero(pan),
  };
}
