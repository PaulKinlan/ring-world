// Pure types, coral-lagoon acoustic modes, Option B glass-bay exclusion & deterministic target
// mapper for `CoralLagoonProcessor` (`arcward-coral-lagoon`, 33rd procedural AudioWorklet).
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

export const CORAL_LAGOON_PROCESSOR_NAME = 'arcward-coral-lagoon';
export const CORAL_LAGOON_VACUUM_DENSITY = 0.005;
export const CORAL_LAGOON_MIN_PRESENCE = 0.02;
export const CORAL_LAGOON_MAX_VOICES = 6;
export const CORAL_LAGOON_BUDGET_MS = 0.05;

export const CORAL_LAGOON_MODES = ['atoll-reef', 'kelp-cove', 'tide-pool', 'biolum-shoal'] as const;
export type CoralLagoonMode = (typeof CORAL_LAGOON_MODES)[number];

export function isCoralLagoonMode(v: unknown): v is CoralLagoonMode {
  return v === 'atoll-reef' || v === 'kelp-cove' || v === 'tide-pool' || v === 'biolum-shoal';
}

export interface CoralLagoonModeProfile {
  readonly surfHz: number;
  readonly surfQ: number;
  readonly swellHz: number;
  readonly swellQ: number;
  readonly shrimpBaseHz: number;
  readonly bubbleBaseHz: number;
  readonly shrimpRateScale: number;
  readonly bubbleRateScale: number;
}

export const CORAL_LAGOON_MODE_PROFILES: Readonly<Record<CoralLagoonMode, CoralLagoonModeProfile>> =
  {
    'atoll-reef': {
      surfHz: 680,
      surfQ: 1.8,
      swellHz: 140,
      swellQ: 2.2,
      shrimpBaseHz: 3_600,
      bubbleBaseHz: 480,
      shrimpRateScale: 1.35,
      bubbleRateScale: 1.05,
    },
    'kelp-cove': {
      surfHz: 520,
      surfQ: 1.6,
      swellHz: 112,
      swellQ: 2.5,
      shrimpBaseHz: 2_850,
      bubbleBaseHz: 360,
      shrimpRateScale: 0.85,
      bubbleRateScale: 0.9,
    },
    'tide-pool': {
      surfHz: 860,
      surfQ: 2.1,
      swellHz: 165,
      swellQ: 1.9,
      shrimpBaseHz: 4_100,
      bubbleBaseHz: 640,
      shrimpRateScale: 1.15,
      bubbleRateScale: 1.3,
    },
    'biolum-shoal': {
      surfHz: 600,
      surfQ: 2.3,
      swellHz: 126,
      swellQ: 2.6,
      shrimpBaseHz: 3_250,
      bubbleBaseHz: 520,
      shrimpRateScale: 1.05,
      bubbleRateScale: 1.15,
    },
  };

/** Normalizes `number | bigint | string | undefined` seeds safely to a non-zero uint32. */
export function normalizeCoralLagoonSeed(
  raw: number | bigint | string | null | undefined,
  fallback = 0x71a4_3d95,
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

export interface CoralLagoonSample {
  /** Reef / lagoon acoustic mode shaping shallow surf wash, lagoon swell, snapping shrimp & bubbles. */
  mode: CoralLagoonMode;
  /** Shallow reef / lagoon proximity presence `[0, 1]`. */
  lagoonPresence: number;
  /** Reef biological vibrancy / warmth `[0, 1]` driving snapping-shrimp crackle & bubble activity. */
  reefVitality: number;
  /** Local crosswind / surf chop speed in m/s (`0..40`) driving shallow surf wash and wave LFO. */
  windSpeedMps: number;
  /** Dusk / twilight factor `[0, 1]` elevating crepuscular snapping-shrimp reef chorus. */
  duskFactor: number;
  /** Ambient atmospheric density (`<= 0.005` -> exact `0.0000` vacuum silence). */
  airDensity: number;
  /** True on wrecked derelict hulls (exact `0.0000` silence). */
  wrecked: boolean;
  /** True over O'Neill Option B transparent glass skylight bays (exact `0.0000` silence — no reef lagoon on glass). */
  inOptionBWindow: boolean;
  /** Master gain `[0, 2]`. */
  gain: number;
  reducedMotion: boolean;
  monoAudio: boolean;
  seed: number;
}

export type CoralLagoonSampleInput = Omit<Partial<CoralLagoonSample>, 'seed'> & {
  readonly seed?: number | bigint | string;
};

export const DEFAULT_CORAL_LAGOON_SAMPLE: Readonly<CoralLagoonSample> = {
  mode: 'atoll-reef',
  lagoonPresence: 0,
  reefVitality: 0.72,
  windSpeedMps: 6,
  duskFactor: 0.3,
  airDensity: 1,
  wrecked: false,
  inOptionBWindow: false,
  gain: 0.66,
  reducedMotion: false,
  monoAudio: false,
  seed: 0x71a4_3d95,
};

export interface CoralLagoonTargets {
  readonly active: boolean;
  readonly vacuumSilent: boolean;
  readonly optionBSilent: boolean;
  readonly surfLevel: number;
  readonly surfHz: number;
  readonly surfQ: number;
  readonly swellLevel: number;
  readonly swellHz: number;
  readonly swellQ: number;
  readonly shrimpRateHz: number;
  readonly bubbleRateHz: number;
  readonly waveLfoDepth: number;
  readonly masterGain: number;
}

export interface CoralLagoonStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly shrimpCount: number;
  readonly bubbleCount: number;
  readonly surfEnv: number;
  readonly swellEnv: number;
  readonly peakAbs: number;
}

export function emptyCoralLagoonSample(): CoralLagoonSample {
  return { ...DEFAULT_CORAL_LAGOON_SAMPLE };
}

export function mergeCoralLagoonSample(
  target: CoralLagoonSample,
  patch: Readonly<CoralLagoonSampleInput> | null | undefined,
): CoralLagoonSample {
  if (!patch || typeof patch !== 'object') return target;
  if (isCoralLagoonMode(patch.mode)) target.mode = patch.mode;
  if (patch.lagoonPresence !== undefined) target.lagoonPresence = clamp01(patch.lagoonPresence);
  if (patch.reefVitality !== undefined) target.reefVitality = clamp01(patch.reefVitality);
  if (patch.windSpeedMps !== undefined) {
    target.windSpeedMps = clampFinite(patch.windSpeedMps, 0, 40, target.windSpeedMps);
  }
  if (patch.duskFactor !== undefined) target.duskFactor = clamp01(patch.duskFactor);
  if (patch.airDensity !== undefined) {
    target.airDensity = clampFinite(patch.airDensity, 0, 4, target.airDensity);
  }
  if (patch.wrecked !== undefined) target.wrecked = Boolean(patch.wrecked);
  if (patch.inOptionBWindow !== undefined) target.inOptionBWindow = Boolean(patch.inOptionBWindow);
  if (patch.gain !== undefined) target.gain = clampFinite(patch.gain, 0, 2, target.gain);
  if (patch.reducedMotion !== undefined) target.reducedMotion = Boolean(patch.reducedMotion);
  if (patch.monoAudio !== undefined) target.monoAudio = Boolean(patch.monoAudio);
  if (patch.seed !== undefined) target.seed = normalizeCoralLagoonSeed(patch.seed, target.seed);
  return target;
}

/**
 * Computes smoothed acoustic DSP targets from a `CoralLagoonSample`.
 * Guarantees exact `0.0000` silence in vacuum (`airDensity <= 0.005`), on `'wrecked'` hulks,
 * over O'Neill Option B transparent glass bays (`inOptionBWindow === true`), or when
 * `lagoonPresence < 0.02` / `gain <= 0`.
 */
export function computeCoralLagoonTargets(sample: Readonly<CoralLagoonSample>): CoralLagoonTargets {
  const mode = isCoralLagoonMode(sample.mode) ? sample.mode : 'atoll-reef';
  const profile = CORAL_LAGOON_MODE_PROFILES[mode];
  const airDensity = clampFinite(sample.airDensity, 0, 4, 0);
  const wrecked = Boolean(sample.wrecked);
  const inOptionBWindow = Boolean(sample.inOptionBWindow);
  const vacuumSilent = wrecked || airDensity <= CORAL_LAGOON_VACUUM_DENSITY;
  const optionBSilent = inOptionBWindow;
  const gain = clampFinite(sample.gain, 0, 2, 0);
  const presence = clamp01(sample.lagoonPresence);

  if (vacuumSilent || optionBSilent || presence < CORAL_LAGOON_MIN_PRESENCE || gain <= 1e-4) {
    return {
      active: false,
      vacuumSilent,
      optionBSilent,
      surfLevel: 0,
      surfHz: profile.surfHz,
      surfQ: profile.surfQ,
      swellLevel: 0,
      swellHz: profile.swellHz,
      swellQ: profile.swellQ,
      shrimpRateHz: 0,
      bubbleRateHz: 0,
      waveLfoDepth: 0,
      masterGain: 0,
    };
  }

  const vitality = clamp01(sample.reefVitality);
  const windNorm = clampFinite(sample.windSpeedMps, 0, 40, 0) / 40;
  const dusk = clamp01(sample.duskFactor);
  const reducedMotion = Boolean(sample.reducedMotion);
  const airScale = Math.min(1.25, Math.sqrt(airDensity));

  // Shallow surf wash rises smoothly with reef proximity and wind chop.
  const surfLevel = clamp01(presence * (0.16 + 0.44 * windNorm + 0.1 * vitality) * airScale);
  const surfHz = clampFinite(profile.surfHz * (0.85 + 0.55 * windNorm), 260, 2_200, profile.surfHz);
  const surfQ = clampFinite(profile.surfQ * (1 - 0.25 * windNorm), 0.9, 4.5, profile.surfQ);

  // Warm shallow lagoon swell peaks smoothly in open atolls and kelp coves.
  const swellLevel = clamp01(
    presence * (0.14 + 0.28 * windNorm + 0.12 * (1 - windNorm)) * airScale,
  );
  const swellHz = clampFinite(profile.swellHz * (0.92 + 0.22 * windNorm), 70, 280, profile.swellHz);
  const swellQ = profile.swellQ;

  // Snapping shrimp chorus intensifies at dusk/twilight and on vital tropical reefs.
  const motionScale = reducedMotion ? 0.5 : 1;
  const rawShrimpRate =
    presence *
    (0.45 + 1.85 * vitality) *
    (0.75 + 0.65 * dusk) *
    profile.shrimpRateScale *
    motionScale;
  const shrimpRateHz = clampFinite(rawShrimpRate, 0, 3.6, 0);

  // Rising Minnaert reef bubble pops track vitality and shallow water agitation.
  const rawBubbleRate =
    presence * (0.2 + 0.85 * vitality + 0.3 * windNorm) * profile.bubbleRateScale * motionScale;
  const bubbleRateHz = clampFinite(rawBubbleRate, 0, 1.8, 0);

  const waveLfoDepth = reducedMotion ? 0 : clamp01(0.18 + 0.24 * windNorm);

  return {
    active: true,
    vacuumSilent: false,
    optionBSilent: false,
    surfLevel,
    surfHz,
    surfQ,
    swellLevel,
    swellHz,
    swellQ,
    shrimpRateHz,
    bubbleRateHz,
    waveLfoDepth,
    masterGain: gain,
  };
}
