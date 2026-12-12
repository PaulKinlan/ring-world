import type { RingPos, ViewState } from '@arcward/core';

/** DOM event dispatched on `document` by `?flags=signal-cairns` to update the cairns UI panel. */
export const SIGNAL_CAIRNS_EVENT = 'arcward:signal-cairns';

/** DOM event dispatched on `document` by the cairns UI panel when the player invokes an action. */
export const SIGNAL_CAIRNS_ACTION_EVENT = 'arcward:signal-cairns-action';

/** DOM event dispatched on `document` once the cairns UI panel mounts and starts listening. */
export const SIGNAL_CAIRNS_READY_EVENT = 'arcward:signal-cairns-ready';

/** Maximum simultaneously projected cairn/beacon HUD markers (task `sim-signal-cairns`). */
export const MAX_VISIBLE_CAIRN_MARKERS = 12;
export const MAX_CAIRN_ITEMS = 256;
export const MAX_CAIRN_TEXT_LEN = 160;

/** Closed finite Tier 1 phrase wheel vocabularies (mirrors `@arcward/sim`, zero free text). */
export const UI_CAIRN_DIRECTIONS = [
  'here',
  'spinward',
  'antispinward',
  'port',
  'starboard',
  'up',
  'down',
] as const;

export const UI_CAIRN_SUBJECTS = [
  'water',
  'shelter',
  'passage',
  'overlook',
  'hatch',
  'ruin',
  'hazard',
  'camp',
  'cascade',
] as const;

export const UI_CAIRN_DISTANCES = ['near', '40m', '200m', '1km', 'far'] as const;

export const UI_CAIRN_GLYPHS = [
  'relay',
  'compass',
  'arch',
  'wave',
  'ridge',
  'star',
  'gate',
  'eye',
] as const;

export type UiCairnKind = 'trail' | 'beacon';
export type UiCairnDirection = (typeof UI_CAIRN_DIRECTIONS)[number];
export type UiCairnSubject = (typeof UI_CAIRN_SUBJECTS)[number];
export type UiCairnDistance = (typeof UI_CAIRN_DISTANCES)[number];
export type UiCairnGlyph = (typeof UI_CAIRN_GLYPHS)[number];

export interface UiCairnPhrase {
  readonly direction: UiCairnDirection;
  readonly subject: UiCairnSubject;
  readonly distance: UiCairnDistance;
  readonly glyph: UiCairnGlyph;
}

export const DEFAULT_UI_CAIRN_PHRASE: Readonly<UiCairnPhrase> = Object.freeze({
  direction: 'here',
  subject: 'overlook',
  distance: 'near',
  glyph: 'compass',
});

const DIRECTION_LABELS: ReadonlyMap<UiCairnDirection, string> = new Map([
  ['here', 'Here'],
  ['spinward', 'Spinward'],
  ['antispinward', 'Anti-spinward'],
  ['port', 'Port rimward'],
  ['starboard', 'Starboard rimward'],
  ['up', 'Higher up'],
  ['down', 'Lower down'],
]);

const SUBJECT_LABELS: ReadonlyMap<UiCairnSubject, string> = new Map([
  ['water', 'Fresh water'],
  ['shelter', 'Shelter'],
  ['passage', 'Clear passage'],
  ['overlook', 'Overlook'],
  ['hatch', 'Buried hatch'],
  ['ruin', 'Builder ruin'],
  ['hazard', 'Steep hazard'],
  ['camp', 'Rest spot'],
  ['cascade', 'Cascade'],
]);

const DISTANCE_LABELS: ReadonlyMap<UiCairnDistance, string> = new Map([
  ['near', 'Nearby'],
  ['40m', '40 m'],
  ['200m', '200 m'],
  ['1km', '1 km'],
  ['far', 'Far ahead'],
]);

const GLYPH_LABELS: ReadonlyMap<UiCairnGlyph, string> = new Map([
  ['relay', 'Relay'],
  ['compass', 'Compass'],
  ['arch', 'Arch'],
  ['wave', 'Wave'],
  ['ridge', 'Ridge'],
  ['star', 'Star'],
  ['gate', 'Gate'],
  ['eye', 'Eye'],
]);

export function directionLabel(value: UiCairnDirection): string {
  return DIRECTION_LABELS.get(value) ?? 'Here';
}

export function subjectLabel(value: UiCairnSubject): string {
  return SUBJECT_LABELS.get(value) ?? 'Overlook';
}

export function distanceLabel(value: UiCairnDistance): string {
  return DISTANCE_LABELS.get(value) ?? 'Near';
}

export function glyphLabel(value: UiCairnGlyph): string {
  return GLYPH_LABELS.get(value) ?? 'Compass';
}

/** True only for plain non-array objects (rejects `null`, primitives, and arrays). */
function isRecord(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw);
}

/** Reads `key` only when it is an own property (never inherited prototype keys). */
function own(r: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(r, key) ? r[key] : undefined;
}

/** Finite number clamped to `[min, max]` with `-0` normalized to `0`; `fallback` otherwise. */
function finiteClamp(raw: unknown, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(min, Math.min(max, raw));
  return clamped === 0 ? 0 : clamped;
}

function sanitizeCairnText(raw: unknown, maxLen = MAX_CAIRN_TEXT_LEN): string {
  if (typeof raw !== 'string') return '';
  let out = '';
  for (let i = 0; i < raw.length && out.length < maxLen; i++) {
    const code = raw.charCodeAt(i);
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

/** Validates that `raw` is strictly a closed-enum Tier 1 phrase (immune to prototype keys). */
export function isValidUiCairnPhrase(raw: unknown): raw is UiCairnPhrase {
  if (!isRecord(raw)) return false;
  for (const key of ['direction', 'subject', 'distance', 'glyph']) {
    if (!Object.hasOwn(raw, key)) return false;
  }
  const r = raw;
  return (
    typeof r.direction === 'string' &&
    DIRECTION_LABELS.has(r.direction as UiCairnDirection) &&
    typeof r.subject === 'string' &&
    SUBJECT_LABELS.has(r.subject as UiCairnSubject) &&
    typeof r.distance === 'string' &&
    DISTANCE_LABELS.has(r.distance as UiCairnDistance) &&
    typeof r.glyph === 'string' &&
    GLYPH_LABELS.has(r.glyph as UiCairnGlyph)
  );
}

/** Deterministic readable Tier 1 phrase label matching `@arcward/sim`'s `formatCairnPhrase`. */
export function formatUiCairnPhrase(phrase: Readonly<UiCairnPhrase>): string {
  const p = isValidUiCairnPhrase(phrase) ? phrase : DEFAULT_UI_CAIRN_PHRASE;
  return `${directionLabel(p.direction)} · ${subjectLabel(p.subject)} · ${distanceLabel(p.distance)} · [${glyphLabel(p.glyph)}]`;
}

export interface UiCairnItem {
  readonly id: string;
  readonly kind: UiCairnKind;
  readonly pos: RingPos;
  readonly phrase: UiCairnPhrase;
  readonly label: string;
  /** Deterministic weathering patina in `[0, 1]` (`0` = freshly placed/recharged, `1` = weathered). */
  readonly patina: number;
  readonly distanceM: number;
  readonly permalink: string;
  readonly author: string;
}

export interface SignalCairnsCounts {
  readonly trail: number;
  readonly maxTrail: number;
  readonly beacon: number;
  readonly maxBeacon: number;
}

export interface SignalCairnsStatusMessage {
  readonly kind: 'info' | 'error';
  readonly text: string;
  readonly nonce?: number;
}

export interface SignalCairnsArrivalPreview {
  readonly kind: UiCairnKind;
  readonly label: string;
}

export interface SignalCairnsPanelDetail {
  readonly active: boolean;
  /** Whether the bottom-left bar launcher button is shown at rest (defaults to `true`). */
  readonly showTrigger?: boolean;
  /** Incrementing nonce requesting the composer `<dialog>` to open (e.g. from `KeyB`). */
  readonly openComposerNonce?: number;
  readonly cairns?: readonly UiCairnItem[];
  readonly counts?: SignalCairnsCounts;
  readonly statusMessage?: SignalCairnsStatusMessage | null;
  readonly arrivalPreview?: SignalCairnsArrivalPreview | null;
  /**
   * Optional lock-free view-pose reader supplied by `?flags=signal-cairns` so projected
   * cairn markers work standalone even when `api.readViewSnapshot` (attached by
   * `?flags=ui-atlas-and-waypoints`) is omitted.
   */
  readonly readView?: ((out: ViewState) => boolean) | null;
}

export type SignalCairnsActionDetail =
  | {
      readonly type: 'place';
      readonly kind: UiCairnKind;
      readonly phrase: UiCairnPhrase;
    }
  | {
      readonly type: 'remove';
      readonly id: string;
    }
  | {
      readonly type: 'track';
      readonly id: string;
      readonly pos: RingPos;
      readonly label: string;
    }
  | {
      readonly type: 'copyPermalink';
      readonly id: string;
      readonly permalink: string;
    };

/** Human-readable weathering state derived from deterministic `[0, 1]` patina. */
export function formatPatinaState(patina: number): 'Fresh' | 'Settled' | 'Weathered' {
  const clamped = finiteClamp(patina, 0, 0, 1);
  if (clamped < 0.34) return 'Fresh';
  if (clamped < 0.75) return 'Settled';
  return 'Weathered';
}

/**
 * Maps deterministic weathering patina `[0, 1]` to projected marker opacity while preserving
 * WCAG legibility (`[0.72, 1.0]` for beacons, `[0.68, 1.0]` for trail cairns).
 */
export function markerOpacityForPatina(patina: number, kind: UiCairnKind): number {
  const clamped = finiteClamp(patina, 0, 0, 1);
  const floor = kind === 'beacon' ? 0.72 : 0.68;
  return Math.round((1 - (1 - floor) * clamped) * 100) / 100;
}

/** Default trail/beacon counters shown before the first `SIGNAL_CAIRNS_EVENT` with counts. */
export const DEFAULT_SIGNAL_CAIRNS_COUNTS: Readonly<SignalCairnsCounts> = Object.freeze({
  trail: 0,
  maxTrail: 64,
  beacon: 0,
  maxBeacon: 16,
});

/** Integer-valued patina percentage in `[0, 100]` (never `NaN` or `-0`). */
export function formatPatinaPercent(patina: number): number {
  const pct = Math.round(finiteClamp(patina, 0, 0, 1) * 100);
  return pct === 0 ? 0 : pct;
}

function normalizeRingPos(raw: unknown): RingPos | null {
  if (!isRecord(raw)) return null;
  const ts0 = own(raw, 'ts0');
  const s = own(raw, 's');
  const u = own(raw, 'u');
  const h = own(raw, 'h');
  if (
    typeof ts0 !== 'number' ||
    !Number.isFinite(ts0) ||
    typeof s !== 'number' ||
    !Number.isFinite(s) ||
    typeof u !== 'number' ||
    !Number.isFinite(u) ||
    typeof h !== 'number' ||
    !Number.isFinite(h)
  ) {
    return null;
  }
  return {
    ts0: ts0 === 0 ? 0 : ts0,
    s: s === 0 ? 0 : s,
    u: u === 0 ? 0 : u,
    h: h === 0 ? 0 : h,
  };
}

/**
 * Validates one untrusted cairn item: rejects arrays/non-objects, items without an own
 * non-empty `id`, or without a finite own `pos`; reads only own keys; falls back to the
 * default phrase, clamps `patina` into `[0, 1]`, and normalizes `-0` everywhere.
 * Non-finite `distanceM` stays `NaN` so the inspector renders `—`.
 */
export function normalizeUiCairnItem(raw: unknown): UiCairnItem | null {
  if (!isRecord(raw)) return null;
  const id = sanitizeCairnText(own(raw, 'id'), 64).trim();
  if (!id) return null;
  const pos = normalizeRingPos(own(raw, 'pos'));
  if (!pos) return null;
  const rawPhrase = own(raw, 'phrase');
  const src = isValidUiCairnPhrase(rawPhrase) ? rawPhrase : DEFAULT_UI_CAIRN_PHRASE;
  const phrase: UiCairnPhrase = {
    direction: src.direction,
    subject: src.subject,
    distance: src.distance,
    glyph: src.glyph,
  };
  const label = sanitizeCairnText(own(raw, 'label'));
  const distanceM = own(raw, 'distanceM');
  const permalink = sanitizeCairnText(own(raw, 'permalink'), 512);
  const author = sanitizeCairnText(own(raw, 'author'), 64);
  return {
    id,
    kind: own(raw, 'kind') === 'beacon' ? 'beacon' : 'trail',
    pos,
    phrase,
    label: label.length > 0 ? label : formatUiCairnPhrase(phrase),
    patina: finiteClamp(own(raw, 'patina'), 0, 0, 1),
    distanceM: finiteClamp(distanceM, Number.NaN, 0, Number.MAX_VALUE),
    permalink,
    author,
  };
}

function normalizeCounts(raw: unknown): SignalCairnsCounts | undefined {
  if (!isRecord(raw)) return undefined;
  const d = DEFAULT_SIGNAL_CAIRNS_COUNTS;
  const max = Number.MAX_SAFE_INTEGER;
  return {
    trail: finiteClamp(own(raw, 'trail'), d.trail, 0, max),
    maxTrail: finiteClamp(own(raw, 'maxTrail'), d.maxTrail, 0, max),
    beacon: finiteClamp(own(raw, 'beacon'), d.beacon, 0, max),
    maxBeacon: finiteClamp(own(raw, 'maxBeacon'), d.maxBeacon, 0, max),
  };
}

function normalizeStatusMessage(raw: unknown): SignalCairnsStatusMessage | null | undefined {
  if (raw === null) return null;
  if (!isRecord(raw)) return undefined;
  const text = sanitizeCairnText(own(raw, 'text'));
  const nonce = own(raw, 'nonce');
  const out: { kind: 'info' | 'error'; text: string; nonce?: number } = {
    kind: own(raw, 'kind') === 'error' ? 'error' : 'info',
    text,
  };
  if (typeof nonce === 'number' && Number.isFinite(nonce)) out.nonce = nonce === 0 ? 0 : nonce;
  return out;
}

function normalizeArrivalPreview(raw: unknown): SignalCairnsArrivalPreview | null | undefined {
  if (raw === undefined) return undefined;
  if (!isRecord(raw)) return null;
  const label = sanitizeCairnText(own(raw, 'label'));
  return {
    kind: own(raw, 'kind') === 'beacon' ? 'beacon' : 'trail',
    label,
  };
}

/**
 * Validates an untrusted `SIGNAL_CAIRNS_EVENT` detail. Returns `null` for arrays and
 * non-objects. Optional keys that are absent or malformed stay `undefined` (meaning
 * "keep the previous value"), matching the panel's incremental-update contract; only
 * own keys are read, NaN/Infinity fall back to safe values and `-0` becomes `0`.
 */
export function normalizeSignalCairnsPanelDetail(raw: unknown): SignalCairnsPanelDetail | null {
  if (!isRecord(raw)) return null;
  const out: {
    active: boolean;
    showTrigger?: boolean;
    openComposerNonce?: number;
    cairns?: readonly UiCairnItem[];
    counts?: SignalCairnsCounts;
    statusMessage?: SignalCairnsStatusMessage | null;
    arrivalPreview?: SignalCairnsArrivalPreview | null;
    readView?: ((out: ViewState) => boolean) | null;
  } = { active: own(raw, 'active') === true };

  const showTrigger = own(raw, 'showTrigger');
  if (typeof showTrigger === 'boolean') out.showTrigger = showTrigger;

  const nonce = own(raw, 'openComposerNonce');
  if (typeof nonce === 'number' && Number.isFinite(nonce)) {
    out.openComposerNonce = nonce === 0 ? 0 : nonce;
  }

  const rawCairns = own(raw, 'cairns');
  if (Array.isArray(rawCairns)) {
    const cairns: UiCairnItem[] = [];
    for (let i = 0; i < rawCairns.length && cairns.length < MAX_CAIRN_ITEMS; i++) {
      const clean = normalizeUiCairnItem(rawCairns[i]);
      if (clean) cairns.push(clean);
    }
    out.cairns = cairns;
  }

  const counts = normalizeCounts(own(raw, 'counts'));
  if (counts) out.counts = counts;

  const status = normalizeStatusMessage(own(raw, 'statusMessage'));
  if (status !== undefined) out.statusMessage = status;

  const arrival = normalizeArrivalPreview(own(raw, 'arrivalPreview'));
  if (arrival !== undefined) out.arrivalPreview = arrival;

  const readView = own(raw, 'readView');
  if (readView === null) out.readView = null;
  else if (typeof readView === 'function') {
    out.readView = readView as (out: ViewState) => boolean;
  }

  return out;
}
