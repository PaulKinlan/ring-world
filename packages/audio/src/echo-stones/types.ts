// Closed acoustic catalog, constants, and zero-allocation parameter sanitization for
// Procedural Resonance Echo-Stones (`docs/tasks/audio-echo-stones.md`, Refs #193).
// Rule: zero DOM, `@arcward/sim`, or `@arcward/worldgen` imports; zero allocations in sanitizers.
import type { SoundscapeCueDirection } from '../soundscape/cues.ts';
import { clamp01, clampFinite } from '../soundscape/dsp.ts';

/** Query flag that activates Resonance Echo-Stones: `?flags=echo-stones`. */
export const ECHO_STONES_FLAG = 'echo-stones';

/** Closed acoustic resonator timbres for procedural Echo-Stones. */
export const ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type EchoTimbre = (typeof ECHO_TIMBRES)[number];

/** Closed 4-note resonant melodic/formant cadences for procedural Echo-Stones. */
export const ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type EchoCadence = (typeof ECHO_CADENCES)[number];

/** Maximum audible range (m) for Echo-Stone cadence playback. */
export const ECHO_AUDIBLE_RANGE_M = 64;

/** Maximum range (m) for the subtle continuous spatial proximity hum. */
export const ECHO_PROXIMITY_HUM_RANGE_M = 48;

/** Fixed deterministic cadence duration in seconds. */
export const ECHO_PLAYBACK_DURATION_S = 3.8;

/** Click-free fadeout duration in seconds when `stop()` is called mid-playback. */
export const ECHO_STOP_FADE_S = 0.06;

/** Maximum simultaneous polyphonic struck notes inside `EchoStoneVoice`. */
export const ECHO_STRIKE_MAX_VOICES = 16;

/** Minimum/maximum pitch (Hz) accepted for a struck Echo-Stone note. */
export const ECHO_STRIKE_MIN_HZ = 20;
export const ECHO_STRIKE_MAX_HZ = 20_000;

/** Snappy click-free strike attack (s) for responsive keyboard playing (< 30 ms). */
export const ECHO_STRIKE_ATTACK_S = 0.008;

/** Resonant decay time constant (s) while a struck note is held. */
export const ECHO_STRIKE_HOLD_TAU_S = 1.4;

/** Maximum held ring duration (s) before an unreleased strike fades cleanly to idle. */
export const ECHO_STRIKE_MAX_HOLD_S = 8.0;

/** Click-free damped release duration (s) when a struck note is released. */
export const ECHO_STRIKE_RELEASE_S = 0.16;

/** Target ambient-wind linear gain multiplier while an Echo-Stone cadence is playing. */
export const ECHO_DUCK_GAIN = 0.42;

/** Smooth ducking attack duration in seconds (`1.0 -> ECHO_DUCK_GAIN`). */
export const ECHO_DUCK_ATTACK_S = 0.25;

/** Smooth ducking release duration in seconds (`ECHO_DUCK_GAIN -> 1.0`). */
export const ECHO_DUCK_RELEASE_S = 0.6;

/** Low-pass warmth filter cutoff (Hz) at `patina = 0` (freshly placed Echo-Stone). */
export const ECHO_PATINA_BRIGHT_HZ = 6_000;

/** Low-pass warmth filter cutoff (Hz) at `patina = 1` (fully weathered Echo-Stone). */
export const ECHO_PATINA_AGED_HZ = 1_800;

/** Peak linear proximity hum ceiling (`0.026` ≈ `-31.7 dBFS`, strictly `<= -30 dBFS`). */
export const ECHO_HUM_MAX_LINEAR = 0.026;

/** Spatial, acoustic, and accessibility parameters consumed by `EchoStoneVoice`. */
export interface EchoStonePlaybackParams {
  /** Whether a nearby Echo-Stone is present for subtle proximity hum (`0..48 m`). */
  active: boolean;
  /** Resonator timbre from the closed catalog. */
  timbre: EchoTimbre;
  /** Melodic/formant cadence motif from the closed catalog. */
  cadence: EchoCadence;
  /** Deterministic uint32 seed (`>= 1`) for per-stone pitch & shimmer character. */
  seed: number;
  /** Weathering age patina in `[0, 1]` (`0` fresh bright -> `1` warm weathered). */
  patina: number;
  /** Distance from listener to Echo-Stone in metres (`>= ECHO_AUDIBLE_RANGE_M` is silent). */
  distanceM: number;
  /** Stereo pan in `[-1, 1]` (`-1` left, `0` center, `1` right). */
  pan: number;
  /** Relative local air density in `[0, 4]` (`0` = vacuum ring -> exact silence). */
  airDensity: number;
  /** Collapse stereo output to bit-identical mono channels (`30-accessibility.md`). */
  mono: boolean;
  /** Linear gain trim in `[0, 1]`. */
  gain: number;
}

/** Per-block acoustic telemetry and accessibility direction frame emitted by `EchoStoneVoice`. */
export interface EchoStoneRenderFrame {
  /** Smooth ambient-wind ducking multiplier in `[ECHO_DUCK_GAIN, 1]`. */
  duckGain: number;
  /** Peak proximity hum amplitude observed in the latest block (`<= ECHO_HUM_MAX_LINEAR`). */
  humLevel: number;
  /** Active cadence playback progress in `[0, 1]` (`0` when idle). */
  activeProgress: number;
  /** Accessible discrete direction derived from spatial pan (`'left' | 'center' | 'right'`). */
  direction: SoundscapeCueDirection;
}

export const DEFAULT_ECHO_STONE_PARAMS: Readonly<EchoStonePlaybackParams> = {
  active: false,
  timbre: 'crystal',
  cadence: 'beacon',
  seed: 1,
  patina: 0,
  distanceM: ECHO_AUDIBLE_RANGE_M,
  pan: 0,
  airDensity: 1,
  mono: false,
  gain: 1,
};

const TIMBRE_INDEX = new Map<string, number>(ECHO_TIMBRES.map((name, i) => [name, i]));
const CADENCE_INDEX = new Map<string, number>(ECHO_CADENCES.map((name, i) => [name, i]));

/** Prototype-pollution safe validator for closed `EchoTimbre` identifiers. */
export function isEchoTimbre(raw: unknown): raw is EchoTimbre {
  return typeof raw === 'string' && TIMBRE_INDEX.has(raw);
}

/** Prototype-pollution safe validator for closed `EchoCadence` identifiers. */
export function isEchoCadence(raw: unknown): raw is EchoCadence {
  return typeof raw === 'string' && CADENCE_INDEX.has(raw);
}

/** Resolves a timbre name to its index in `ECHO_TIMBRES` (`0..3`), defaulting to `0` (`'crystal'`). */
export function resolveEchoTimbreId(raw: unknown): number {
  if (typeof raw !== 'string') return 0;
  return TIMBRE_INDEX.get(raw) ?? 0;
}

/** Resolves a cadence name to its index in `ECHO_CADENCES` (`0..5`), defaulting to `0` (`'beacon'`). */
export function resolveEchoCadenceId(raw: unknown): number {
  if (typeof raw !== 'string') return 0;
  return CADENCE_INDEX.get(raw) ?? 0;
}

/** Normalizes any numeric seed into a deterministic non-zero unsigned 32-bit integer. */
export function sanitizeEchoSeed(seed: number | undefined): number {
  if (typeof seed !== 'number' || !Number.isFinite(seed)) return 1;
  const u = Math.trunc(seed) >>> 0;
  return u === 0 ? 1 : u;
}

/**
 * Normalizes strike velocity to `[0, 1]`. Values in `[0, 1]` stay normalized; values in
 * `(1, 127+]` are scaled from MIDI velocity (`raw / 127`). Zero heap allocations.
 */
export function normalizeEchoStrikeVelocity(raw: number | undefined, fallback = 0.8): number {
  if (raw === undefined) return fallback;
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  if (raw <= 0) return 0;
  if (raw <= 1) return raw;
  return Math.min(1, raw / 127);
}

/**
 * Validates and clamps a struck note pitch into `[ECHO_STRIKE_MIN_HZ, ECHO_STRIKE_MAX_HZ]`,
 * returning `0` for non-positive or non-finite values. Zero heap allocations.
 */
export function sanitizeEchoStrikeHz(raw: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  if (raw < ECHO_STRIKE_MIN_HZ) return ECHO_STRIKE_MIN_HZ;
  if (raw > ECHO_STRIKE_MAX_HZ) return ECHO_STRIKE_MAX_HZ;
  return raw;
}

/** Allocates a fresh `EchoStonePlaybackParams` initialized to safe idle defaults. */
export function emptyEchoStoneParams(): EchoStonePlaybackParams {
  return {
    active: DEFAULT_ECHO_STONE_PARAMS.active,
    timbre: DEFAULT_ECHO_STONE_PARAMS.timbre,
    cadence: DEFAULT_ECHO_STONE_PARAMS.cadence,
    seed: DEFAULT_ECHO_STONE_PARAMS.seed,
    patina: DEFAULT_ECHO_STONE_PARAMS.patina,
    distanceM: DEFAULT_ECHO_STONE_PARAMS.distanceM,
    pan: DEFAULT_ECHO_STONE_PARAMS.pan,
    airDensity: DEFAULT_ECHO_STONE_PARAMS.airDensity,
    mono: DEFAULT_ECHO_STONE_PARAMS.mono,
    gain: DEFAULT_ECHO_STONE_PARAMS.gain,
  };
}

/** Allocates a fresh `EchoStoneRenderFrame` initialized to silent idle defaults. */
export function emptyEchoStoneRenderFrame(): EchoStoneRenderFrame {
  return {
    duckGain: 1,
    humLevel: 0,
    activeProgress: 0,
    direction: 'center',
  };
}

/**
 * Smooth log-frequency age-patina warmth filter cutoff in Hz:
 * darkens monotonically from `6_000 Hz` (`patina = 0`) to `1_800 Hz` (`patina = 1`).
 */
export function patinaCutoffHz(patina: number): number {
  const p = clampFinite(patina, 0, 1, 0);
  return ECHO_PATINA_BRIGHT_HZ * (ECHO_PATINA_AGED_HZ / ECHO_PATINA_BRIGHT_HZ) ** p;
}

/**
 * Smooth monotonic distance attenuation in `[0, 1]`:
 * `1` at `0 m`, smooth inverse-distance rolloff landing at exact `0` for `distanceM >= maxRangeM`
 * or non-finite inputs.
 */
export function echoDistanceAttenuation(
  distanceM: number,
  maxRangeM = ECHO_AUDIBLE_RANGE_M,
): number {
  if (!Number.isFinite(distanceM) || !Number.isFinite(maxRangeM) || maxRangeM <= 0) return 0;
  if (distanceM <= 0) return 1;
  if (distanceM >= maxRangeM) return 0;
  const norm = distanceM / maxRangeM;
  const rem = 1 - norm;
  const inv = 1 / (1 + distanceM * 0.12);
  return clamp01(inv * rem * rem * (1 + norm));
}

/**
 * Sanitizes all fields of `input` into `out` in place with zero heap allocations.
 * Non-finite distances default to `ECHO_AUDIBLE_RANGE_M` (inaudible); non-finite gains default to `0`.
 */
export function sanitizeEchoStoneParams(
  input: Readonly<Partial<EchoStonePlaybackParams>>,
  out: EchoStonePlaybackParams,
): EchoStonePlaybackParams {
  const src: Readonly<Partial<EchoStonePlaybackParams>> =
    input && typeof input === 'object' ? input : DEFAULT_ECHO_STONE_PARAMS;
  out.active = Boolean(src.active ?? DEFAULT_ECHO_STONE_PARAMS.active);
  out.timbre = isEchoTimbre(src.timbre) ? src.timbre : DEFAULT_ECHO_STONE_PARAMS.timbre;
  out.cadence = isEchoCadence(src.cadence) ? src.cadence : DEFAULT_ECHO_STONE_PARAMS.cadence;
  out.seed = sanitizeEchoSeed(src.seed);
  out.patina = clampFinite(src.patina, 0, 1, DEFAULT_ECHO_STONE_PARAMS.patina);
  out.distanceM =
    src.distanceM === undefined
      ? DEFAULT_ECHO_STONE_PARAMS.distanceM
      : clampFinite(src.distanceM, 0, 1_000_000, ECHO_AUDIBLE_RANGE_M);
  out.pan = clampFinite(src.pan, -1, 1, DEFAULT_ECHO_STONE_PARAMS.pan);
  out.airDensity = clampFinite(src.airDensity, 0, 4, DEFAULT_ECHO_STONE_PARAMS.airDensity);
  out.mono = Boolean(src.mono ?? DEFAULT_ECHO_STONE_PARAMS.mono);
  out.gain =
    src.gain === undefined ? DEFAULT_ECHO_STONE_PARAMS.gain : clampFinite(src.gain, 0, 1, 0);
  return out;
}

/** Copies defined fields from `patch` into `target` and sanitizes all fields in place. */
export function mergeEchoStoneParams(
  target: EchoStonePlaybackParams,
  patch: Readonly<Partial<EchoStonePlaybackParams>>,
): EchoStonePlaybackParams {
  if (!patch || typeof patch !== 'object') return sanitizeEchoStoneParams(target, target);
  if (patch.active !== undefined) target.active = patch.active;
  if (patch.timbre !== undefined) target.timbre = patch.timbre;
  if (patch.cadence !== undefined) target.cadence = patch.cadence;
  if (patch.seed !== undefined) target.seed = patch.seed;
  if (patch.patina !== undefined) target.patina = patch.patina;
  if (patch.distanceM !== undefined) target.distanceM = patch.distanceM;
  if (patch.pan !== undefined) target.pan = patch.pan;
  if (patch.airDensity !== undefined) target.airDensity = patch.airDensity;
  if (patch.mono !== undefined) target.mono = patch.mono;
  if (patch.gain !== undefined) target.gain = patch.gain;
  return sanitizeEchoStoneParams(target, target);
}
