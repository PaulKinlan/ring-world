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
export const MAX_ECHO_STONE_ITEMS = 256;
export const MAX_ECHO_TEXT_LEN = 160;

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
  return formatPatinaState(typeof patina === 'number' ? patina : 0);
}

const UI_ECHO_DIRECTIONS: ReadonlySet<string> = new Set(['left', 'center', 'right']);

function isPlainRecord(raw: unknown): raw is Record<string, unknown> {
  return raw !== null && typeof raw === 'object' && !Array.isArray(raw);
}

/** Reads only own keys so inherited prototype keys (`__proto__`, `toString`) never leak in. */
function own(src: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(src, key) ? src[key] : undefined;
}

function noNegZero(value: number): number {
  return value === 0 ? 0 : value;
}

function sanitizeEchoText(raw: unknown, maxLen = MAX_ECHO_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function clampUnit(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return 0;
  return noNegZero(Math.min(1, Math.max(0, raw)));
}

/** Finite non-negative distance; non-finite input becomes `NaN`, which the HUD renders as "Nearby". */
function distanceOrNaN(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return Number.NaN;
  return noNegZero(Math.max(0, raw));
}

function finiteOrUndefined(raw: unknown): number | undefined {
  return typeof raw === 'number' && Number.isFinite(raw) ? noNegZero(raw) : undefined;
}

function normalizeDirection(raw: unknown): AudioCaptionDirection {
  return typeof raw === 'string' && UI_ECHO_DIRECTIONS.has(raw)
    ? (raw as AudioCaptionDirection)
    : 'center';
}

function normalizeRingPos(raw: unknown): RingPos | null {
  if (!isPlainRecord(raw)) return null;
  const out = { ts0: 0, s: 0, u: 0, h: 0 };
  for (const key of ['ts0', 's', 'u', 'h'] as const) {
    const v = own(raw, key);
    if (typeof v !== 'number' || !Number.isFinite(v)) return null;
    out[key] = noNegZero(v);
  }
  return out;
}

function normalizePhrase(raw: unknown): UiCairnPhrase {
  if (!isPlainRecord(raw)) return { ...DEFAULT_UI_CAIRN_PHRASE };
  const candidate = {
    direction: own(raw, 'direction'),
    subject: own(raw, 'subject'),
    distance: own(raw, 'distance'),
    glyph: own(raw, 'glyph'),
  };
  return isValidUiCairnPhrase(candidate) ? candidate : { ...DEFAULT_UI_CAIRN_PHRASE };
}

/** Sanitizes one projected Echo-Stone; returns `null` for arrays, missing ids or non-finite positions. */
export function normalizeUiEchoStoneItem(raw: unknown): UiEchoStoneItem | null {
  if (!isPlainRecord(raw)) return null;
  const id = sanitizeEchoText(own(raw, 'id'), 64).trim();
  if (!id) return null;
  const pos = normalizeRingPos(own(raw, 'pos'));
  if (!pos) return null;
  const timbre = own(raw, 'timbre');
  const cadence = own(raw, 'cadence');
  const phrase = normalizePhrase(own(raw, 'phrase'));
  const rawLabel = own(raw, 'label');
  const label =
    typeof rawLabel === 'string' ? sanitizeEchoText(rawLabel) : formatUiCairnPhrase(phrase);
  const author = sanitizeEchoText(own(raw, 'author'), 64);
  return {
    id,
    pos,
    timbre: isValidUiEchoTimbre(timbre) ? timbre : DEFAULT_UI_ECHO_TIMBRE,
    cadence: isValidUiEchoCadence(cadence) ? cadence : DEFAULT_UI_ECHO_CADENCE,
    phrase,
    label,
    patina: clampUnit(own(raw, 'patina')),
    distanceM: distanceOrNaN(own(raw, 'distanceM')),
    direction: normalizeDirection(own(raw, 'direction')),
    author,
  };
}

function normalizePlayback(raw: unknown): EchoStonesPlaybackState | null {
  if (!isPlainRecord(raw)) return null;
  const stoneId = sanitizeEchoText(own(raw, 'stoneId'), 64).trim();
  const timbre = own(raw, 'timbre');
  const cadence = own(raw, 'cadence');
  const label = sanitizeEchoText(own(raw, 'label'));
  return {
    stoneId: stoneId || null,
    active: own(raw, 'active') === true,
    progress: clampUnit(own(raw, 'progress')),
    timbre: isValidUiEchoTimbre(timbre) ? timbre : null,
    cadence: isValidUiEchoCadence(cadence) ? cadence : null,
    label,
    direction: normalizeDirection(own(raw, 'direction')),
    patina: clampUnit(own(raw, 'patina')),
  };
}

function normalizeStatusMessage(raw: unknown): EchoStonesStatusMessage | null | undefined {
  if (raw === null) return null;
  if (!isPlainRecord(raw)) return undefined;
  const kind = own(raw, 'kind');
  const rawText = own(raw, 'text');
  if ((kind !== 'info' && kind !== 'error') || typeof rawText !== 'string') return undefined;
  const text = sanitizeEchoText(rawText);
  const nonce = finiteOrUndefined(own(raw, 'nonce'));
  return nonce === undefined ? { kind, text } : { kind, text, nonce };
}

/**
 * Sanitizes an untrusted `ECHO_STONES_EVENT` detail. Returns `null` for non-objects and arrays.
 * Optional fields stay absent (`undefined`) when missing or malformed, so the panel keeps its
 * previous value exactly as it does for a partial snapshot. Valid finite input passes unchanged.
 */
export function normalizeEchoStonesPanelDetail(raw: unknown): EchoStonesPanelDetail | null {
  if (!isPlainRecord(raw)) return null;
  const out: {
    -readonly [K in keyof EchoStonesPanelDetail]: EchoStonesPanelDetail[K];
  } = { active: own(raw, 'active') === true };

  const showTrigger = own(raw, 'showTrigger');
  if (typeof showTrigger === 'boolean') out.showTrigger = showTrigger;

  const openNonce = finiteOrUndefined(own(raw, 'openComposerNonce'));
  if (openNonce !== undefined) out.openComposerNonce = openNonce;

  const stonesRaw = own(raw, 'stones');
  if (Array.isArray(stonesRaw)) {
    const stones: UiEchoStoneItem[] = [];
    for (let i = 0; i < stonesRaw.length && stones.length < MAX_ECHO_STONE_ITEMS; i++) {
      const clean = normalizeUiEchoStoneItem(stonesRaw[i]);
      if (clean) stones.push(clean);
    }
    out.stones = stones;
  }

  const nearestRaw = own(raw, 'nearest');
  if (nearestRaw === null) out.nearest = null;
  else if (nearestRaw !== undefined) out.nearest = normalizeUiEchoStoneItem(nearestRaw);

  const totalCount = finiteOrUndefined(own(raw, 'totalCount'));
  if (totalCount !== undefined) out.totalCount = totalCount;
  const maxCount = finiteOrUndefined(own(raw, 'maxCount'));
  if (maxCount !== undefined) out.maxCount = maxCount;

  const policy = own(raw, 'playbackPolicy');
  if (policy === 'manual' || policy === 'auto') out.playbackPolicy = policy;

  const playbackRaw = own(raw, 'playback');
  if (playbackRaw !== undefined) out.playback = normalizePlayback(playbackRaw);

  const status = normalizeStatusMessage(own(raw, 'statusMessage'));
  if (status !== undefined) out.statusMessage = status;

  const readView = own(raw, 'readView');
  if (typeof readView === 'function') out.readView = readView as (out: ViewState) => boolean;

  return out;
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
  readonly showTrigger?: boolean;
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
