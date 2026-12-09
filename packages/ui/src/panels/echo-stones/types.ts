import type { RingPos, ViewState } from '@arcward/core';
import type { AudioCaptionDirection } from '../audio-captions/captions.ts';
import {
  DEFAULT_UI_CAIRN_PHRASE,
  directionLabel,
  distanceLabel,
  formatPatinaState,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  subjectLabel,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnDirection,
  type UiCairnDistance,
  type UiCairnGlyph,
  type UiCairnPhrase,
  type UiCairnSubject,
} from '../cairns/types.ts';

/** DOM event dispatched on `document` by `?flags=echo-stones` to update the echo-stones UI panel. */
export const ECHO_STONES_EVENT = 'arcward:echo-stones';

/** DOM event dispatched on `document` by the echo-stones UI panel when the player invokes an action. */
export const ECHO_STONES_ACTION_EVENT = 'arcward:echo-stones-action';

/** DOM event dispatched on `document` once the echo-stones UI panel mounts and starts listening. */
export const ECHO_STONES_READY_EVENT = 'arcward:echo-stones-ready';

/** Dataset key set on `document.documentElement.dataset` while `?flags=echo-stones` is active. */
export const ECHO_STONES_DATASET_KEY = 'awEchoStonesEnabled';

/** Maximum simultaneously projected nearby Echo-Stone screen markers. */
export const MAX_VISIBLE_ECHO_MARKERS = 8;

/** Closed resonant timbres matching `@arcward/audio` (`docs/tasks/audio-echo-stones.md`). */
export const UI_ECHO_TIMBRES = ['crystal', 'brass', 'basalt', 'reed'] as const;
export type UiEchoTimbre = (typeof UI_ECHO_TIMBRES)[number];

/** Closed harmonic cadences matching `@arcward/audio` (`docs/tasks/audio-echo-stones.md`). */
export const UI_ECHO_CADENCES = [
  'beacon',
  'welcome',
  'warning',
  'wonder',
  'farewell',
  'mystery',
] as const;
export type UiEchoCadence = (typeof UI_ECHO_CADENCES)[number];

/** Explicit press-to-play default (`'manual'`) vs opt-in proximity `'auto'` playback. */
export type UiEchoPlaybackPolicy = 'manual' | 'auto';

export const DEFAULT_UI_ECHO_TIMBRE: UiEchoTimbre = 'crystal';
export const DEFAULT_UI_ECHO_CADENCE: UiEchoCadence = 'beacon';

const TIMBRE_LABELS: ReadonlyMap<UiEchoTimbre, string> = new Map([
  ['crystal', 'Crystal'],
  ['brass', 'Brass'],
  ['basalt', 'Basalt'],
  ['reed', 'Reed'],
]);

const CADENCE_LABELS: ReadonlyMap<UiEchoCadence, string> = new Map([
  ['beacon', 'Beacon'],
  ['welcome', 'Welcome'],
  ['warning', 'Warning'],
  ['wonder', 'Wonder'],
  ['farewell', 'Farewell'],
  ['mystery', 'Mystery'],
]);

/** Prototype-pollution-safe check against the closed Echo-Stone timbre catalog. */
export function isValidUiEchoTimbre(raw: unknown): raw is UiEchoTimbre {
  return typeof raw === 'string' && TIMBRE_LABELS.has(raw as UiEchoTimbre);
}

/** Prototype-pollution-safe check against the closed Echo-Stone cadence catalog. */
export function isValidUiEchoCadence(raw: unknown): raw is UiEchoCadence {
  return typeof raw === 'string' && CADENCE_LABELS.has(raw as UiEchoCadence);
}

export function timbreLabel(value: UiEchoTimbre): string {
  return TIMBRE_LABELS.get(value) ?? 'Crystal';
}

export function cadenceLabel(value: UiEchoCadence): string {
  return CADENCE_LABELS.get(value) ?? 'Beacon';
}

export function formatEchoMotif(timbre: UiEchoTimbre, cadence: UiEchoCadence): string {
  return `${timbreLabel(timbre)} · ${cadenceLabel(cadence)}`;
}

export function formatEchoPatinaState(patina: number): 'Fresh' | 'Settled' | 'Weathered' {
  return formatPatinaState(patina);
}

export interface UiEchoStoneItem {
  readonly id: string;
  readonly pos: RingPos;
  readonly timbre: UiEchoTimbre;
  readonly cadence: UiEchoCadence;
  readonly phrase: UiCairnPhrase;
  readonly label: string;
  /** Deterministic weathering patina in `[0, 1]` (`0` = fresh, `1` = weathered). */
  readonly patina: number;
  readonly distanceM: number;
  readonly direction: AudioCaptionDirection;
  readonly author: string;
}

export interface EchoStonesPlaybackState {
  readonly stoneId: string | null;
  readonly active: boolean;
  /** Playback progress in `[0, 1]`. */
  readonly progress: number;
  readonly timbre: UiEchoTimbre | null;
  readonly cadence: UiEchoCadence | null;
  readonly label: string;
  readonly direction: AudioCaptionDirection;
  readonly patina: number;
}

export interface EchoStonesStatusMessage {
  readonly kind: 'info' | 'error';
  readonly text: string;
  readonly nonce?: number;
}

export interface EchoStonesPanelDetail {
  readonly active: boolean;
  /** Incrementing nonce requesting the composer `<dialog>` to open (e.g. from `KeyN`). */
  readonly openComposerNonce?: number;
  readonly stones?: readonly UiEchoStoneItem[];
  readonly nearest?: UiEchoStoneItem | null;
  readonly totalCount?: number;
  readonly maxCount?: number;
  readonly playbackPolicy?: UiEchoPlaybackPolicy;
  readonly playback?: EchoStonesPlaybackState | null;
  readonly statusMessage?: EchoStonesStatusMessage | null;
  /** Standalone view-state reader fallback when `?flags=ui-atlas-and-waypoints` is inactive. */
  readonly readView?: (out: ViewState) => boolean;
}

export type EchoStonesActionDetail =
  | { readonly type: 'play'; readonly id: string }
  | { readonly type: 'stop' }
  | {
      readonly type: 'preview';
      readonly timbre: UiEchoTimbre;
      readonly cadence: UiEchoCadence;
    }
  | {
      readonly type: 'place';
      readonly timbre: UiEchoTimbre;
      readonly cadence: UiEchoCadence;
      readonly phrase: UiCairnPhrase;
    }
  | { readonly type: 'remove'; readonly id: string }
  | { readonly type: 'setPolicy'; readonly policy: UiEchoPlaybackPolicy };

export {
  DEFAULT_UI_CAIRN_PHRASE,
  directionLabel,
  distanceLabel,
  formatUiCairnPhrase,
  glyphLabel,
  isValidUiCairnPhrase,
  subjectLabel,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
  type UiCairnDirection,
  type UiCairnDistance,
  type UiCairnGlyph,
  type UiCairnPhrase,
  type UiCairnSubject,
};
