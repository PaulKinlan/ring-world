import type { RingPos, ViewState } from '@arcward/core';

/** DOM event dispatched on `document` by `?flags=signal-cairns` to update the cairns UI panel. */
export const SIGNAL_CAIRNS_EVENT = 'arcward:signal-cairns';

/** DOM event dispatched on `document` by the cairns UI panel when the player invokes an action. */
export const SIGNAL_CAIRNS_ACTION_EVENT = 'arcward:signal-cairns-action';

/** DOM event dispatched on `document` once the cairns UI panel mounts and starts listening. */
export const SIGNAL_CAIRNS_READY_EVENT = 'arcward:signal-cairns-ready';

/** Maximum simultaneously projected cairn/beacon HUD markers (task `sim-signal-cairns`). */
export const MAX_VISIBLE_CAIRN_MARKERS = 12;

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

/** Validates that `raw` is strictly a closed-enum Tier 1 phrase (immune to prototype keys). */
export function isValidUiCairnPhrase(raw: unknown): raw is UiCairnPhrase {
  if (typeof raw !== 'object' || raw === null) return false;
  const r = raw as Record<string, unknown>;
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
  return `${directionLabel(phrase.direction)} · ${subjectLabel(phrase.subject)} · ${distanceLabel(phrase.distance)} · [${glyphLabel(phrase.glyph)}]`;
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
  const clamped = Number.isFinite(patina) ? Math.min(1, Math.max(0, patina)) : 0;
  if (clamped < 0.34) return 'Fresh';
  if (clamped < 0.75) return 'Settled';
  return 'Weathered';
}

/**
 * Maps deterministic weathering patina `[0, 1]` to projected marker opacity while preserving
 * WCAG legibility (`[0.72, 1.0]` for beacons, `[0.68, 1.0]` for trail cairns).
 */
export function markerOpacityForPatina(patina: number, kind: UiCairnKind): number {
  const clamped = Number.isFinite(patina) ? Math.min(1, Math.max(0, patina)) : 0;
  const floor = kind === 'beacon' ? 0.72 : 0.68;
  return Math.round((1 - (1 - floor) * clamped) * 100) / 100;
}
