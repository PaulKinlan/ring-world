// Types, closed vocabularies, and bounds for the Unified Audio Director & AcousticCue Bus
// (`packages/audio/src/bus/`, Lens 3 #1 + Lens 4 agent hearing).
import type { RingPos } from '@arcward/core';

/** Feature flag enabling the unified shared AudioContext director (`?flags=audio-director`). */
export const AUDIO_DIRECTOR_FLAG = 'audio-director';

/** Closed audio mix categories routed through the shared master limiter & mono fold-down bus. */
export const AUDIO_BUS_CATEGORIES = [
  'ambience',
  'soundscape',
  'weather',
  'craft',
  'fauna',
  'footsteps',
  'stings',
  'echoStones',
  'ui',
] as const;

export type AudioBusCategory = (typeof AUDIO_BUS_CATEGORIES)[number];

const CATEGORY_SET = new Set<string>(AUDIO_BUS_CATEGORIES);

/** Prototype-safe validator for `AudioBusCategory`. */
export function isAudioBusCategory(raw: unknown): raw is AudioBusCategory {
  return typeof raw === 'string' && CATEGORY_SET.has(raw);
}

/** Closed spatial acoustic cue categories feeding both WCAG 2.2 AA captions and WebMCP/MCP agents. */
export const ACOUSTIC_CUE_KINDS = [
  'waterfall',
  'storm',
  'thunder',
  'echo_stone',
  'fauna',
  'craft',
  'cairn',
  'wind',
  'footsteps',
  'chime',
  'ambient',
] as const;

export type AcousticCueKind = (typeof ACOUSTIC_CUE_KINDS)[number];

const CUE_KIND_SET = new Set<string>(ACOUSTIC_CUE_KINDS);

/** Prototype-safe validator for `AcousticCueKind`. */
export function isAcousticCueKind(raw: unknown): raw is AcousticCueKind {
  return typeof raw === 'string' && CUE_KIND_SET.has(raw);
}

/** Default linear gain per category (subtle headroom-balanced defaults, clamped `[0, 2]`). */
export const DEFAULT_CATEGORY_GAINS: Readonly<Record<AudioBusCategory, number>> = {
  ambience: 0.38,
  soundscape: 0.38,
  weather: 0.45,
  craft: 0.7,
  fauna: 0.45,
  footsteps: 0.7,
  stings: 0.55,
  echoStones: 0.75,
  ui: 0.75,
};

/** Gentle master limiter parameters preventing clipping across simultaneous audio engines. */
export interface AudioLimiterConfig {
  readonly thresholdDb: number;
  readonly kneeDb: number;
  readonly ratio: number;
  readonly attackS: number;
  readonly releaseS: number;
}

export const DEFAULT_AUDIO_LIMITER_CONFIG: Readonly<AudioLimiterConfig> = {
  thresholdDb: -6,
  kneeDb: 6,
  ratio: 12,
  attackS: 0.003,
  releaseS: 0.12,
};

/** Default master volume (linear `[0, 2]`). */
export const DEFAULT_MASTER_VOLUME = 0.65;
/** Maximum permitted linear gain on master or category buses. */
export const MAX_BUS_GAIN = 2.0;
/** Minimum permitted sidechain duck gain multiplier (prevents accidental hard-silence trap). */
export const MIN_DUCK_GAIN_SCALE = 0.05;
/** Default ring buffer capacity for `AcousticCueBus`. */
export const DEFAULT_CUE_HISTORY = 64;
/** Default lifetime for an emitted spatial `AcousticCue`, milliseconds. */
export const DEFAULT_CUE_TTL_MS = 3_500;
/** Maximum caption length retained on an `AcousticCue`, characters. */
export const MAX_CUE_CAPTION_CHARS = 160;

/** Live read-only snapshot of the director's mix state. */
export interface AudioMixState {
  readonly master: number;
  readonly muted: boolean;
  readonly mono: boolean;
  readonly categories: Readonly<Record<AudioBusCategory, number>>;
  readonly duckFactors: Readonly<Record<AudioBusCategory, number>>;
}

/** Request to duck one or more target categories (e.g. duck ambience while an Echo-Stone speaks). */
export interface SidechainDuckRequest {
  readonly id: string;
  readonly targets: readonly AudioBusCategory[];
  /** Multiplicative gain scale in `[0.05, 1.0]` applied to `targets`. */
  readonly gainScale: number;
  /** Optional automatic release delay in milliseconds; omit for manual `unduck(id)`. */
  readonly holdMs?: number;
  /** Smoothing time constant when ducking down, milliseconds. Default `45 ms`. */
  readonly attackMs?: number;
  /** Smoothing time constant when releasing, milliseconds. Default `220 ms`. */
  readonly releaseMs?: number;
}

/** Input payload for emitting a spatial acoustic cue. */
export interface AcousticCueInput {
  readonly id?: string;
  readonly kind: AcousticCueKind;
  readonly caption: string;
  /** Normalized prominence in `[0, 1]`. */
  readonly intensity: number;
  /** Optional compass bearing in degrees (`0 = +s`, `90 = +u`). */
  readonly bearingDeg?: number | null;
  /** Optional distance from listener in metres. */
  readonly distM?: number | null;
  /** Optional ring position of the sound source. */
  readonly pos?: RingPos | null;
  /** Lifetime in milliseconds before cue expires from `activeCues()`. */
  readonly ttlMs?: number;
}

/** Normalized spatial acoustic cue stored in `AcousticCueBus`. */
export interface AcousticCue {
  readonly id: string;
  readonly seq: number;
  readonly kind: AcousticCueKind;
  readonly caption: string;
  readonly intensity: number;
  readonly bearingDeg: number | null;
  readonly distM: number | null;
  readonly pos: RingPos | null;
  readonly timestampMs: number;
  readonly expiresAtMs: number;
}

/** Query filter options for `AcousticCueBus.activeCues()`. */
export interface ActiveCueQuery {
  readonly minIntensity?: number;
  readonly kinds?: readonly AcousticCueKind[];
  readonly maxCount?: number;
}

/** Minimal listener callback for real-time cue subscribers. */
export type AcousticCueListener = (cue: AcousticCue) => void;

/** Options for constructing an `AcousticCueBus`. */
export interface AcousticCueBusOptions {
  readonly nowMs?: () => number;
  readonly maxHistory?: number;
  readonly defaultTtlMs?: number;
}

/** Options for constructing an `AudioDirector`. */
export interface AudioDirectorOptions {
  /** Existing `BaseAudioContext` to bind to; if omitted, uses `createContext` or shared singleton. */
  readonly context?: BaseAudioContext | null;
  /** Custom factory for creating an `AudioContext` (useful in tests or custom sample rates). */
  readonly createContext?: () => BaseAudioContext;
  /** Initial master volume (`0..2`). Default `0.65`. */
  readonly masterVolume?: number;
  /** Initial mono fold-down state (`30-accessibility.md`). Default `false`. */
  readonly mono?: boolean;
  /** Initial mute state. Default `false`. */
  readonly muted?: boolean;
  /** Optional master compressor/limiter overrides. */
  readonly limiter?: Partial<AudioLimiterConfig>;
  /** Clock provider for `AcousticCueBus` timestamps. Default `Date.now`. */
  readonly nowMs?: () => number;
  /** Ring buffer size for `AcousticCueBus`. Default `64`. */
  readonly maxCueHistory?: number;
  /** Default cue TTL in milliseconds. Default `3500`. */
  readonly defaultCueTtlMs?: number;
}
