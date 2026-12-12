// Public UI event and plain-data contracts for the dormant Expedition Field Journal panel
// (docs/tasks/field-journal.md, #1109). Kept decoupled from `@arcward/sim` per Layer boundaries.

/** Event dispatched on `document` by `apps/web/src/journal/boot.ts` to update the panel. */
export const FIELD_JOURNAL_EVENT = 'arcward:field-journal';

/** Event dispatched synchronously by the panel when its listener is attached (late-mount replay). */
export const FIELD_JOURNAL_READY_EVENT = 'arcward:field-journal-ready';

/** Event dispatched on `document` by the panel when the user triggers a journal action. */
export const FIELD_JOURNAL_ACTION_EVENT = 'arcward:field-journal-action';

/**
 * Synchronous request dispatched on `document` when an open journal card renders an entry without
 * inline prose. Listeners assign `detail.text` to attach transient generated text (never persisted).
 */
export const FIELD_JOURNAL_ROW_NOTE_EVENT = 'arcward:field-journal-row-note';

export type UiJournalEntryKind =
  | 'province'
  | 'survey'
  | 'postcard'
  | 'landmark'
  | 'cairn'
  | 'artifact'
  | 'marking'
  | 'lap'
  | 'journey';

export type UiJournalFieldTag =
  | 'vista'
  | 'water-source'
  | 'shelter'
  | 'builder-ruin'
  | 'glyph-sighting'
  | 'rim-view'
  | 'arch-crossing'
  | 'high-ridge'
  | 'cavern'
  | 'flora-cluster'
  | 'hazard'
  | 'camp-site';

export type UiJournalBuilderGlyph =
  | 'water'
  | 'station'
  | 'passage'
  | 'plates'
  | 'foundation'
  | 'shelter'
  | 'danger'
  | 'star';

export interface UiJournalEntry {
  readonly id: string;
  readonly seq: number;
  readonly kind: UiJournalEntryKind;
  readonly addressLabel: string;
  readonly provinceId: number;
  readonly sectorCode: string;
  readonly elevationM: number;
  readonly distanceM: number;
  readonly tags: readonly UiJournalFieldTag[];
  readonly glyph: UiJournalBuilderGlyph | null;
  readonly simTimeS: number;
  readonly pinned: boolean;
  /** Transient generated note displayed beside the entry row (never persisted). */
  readonly note?: string;
}

export interface FieldJournalRowNoteDetail {
  readonly entry: UiJournalEntry;
  text: string;
}

export interface UiJournalSummary {
  readonly ringLabel: string;
  readonly totalEntries: number;
  readonly pinnedCount: number;
  readonly visitedProvinceCount: number;
  readonly decodedGlyphCount: number;
  readonly distanceTraveledM: number;
  readonly glyphSightings: Readonly<Record<UiJournalBuilderGlyph, number>>;
}

export interface FieldJournalStatus {
  readonly kind: 'ok' | 'error' | 'info';
  readonly text: string;
}

export interface FieldJournalPanelDetail {
  readonly active: boolean;
  readonly showTrigger?: boolean;
  readonly openDialog?: boolean;
  readonly entries?: readonly UiJournalEntry[];
  readonly summary?: UiJournalSummary | null;
  readonly status?: FieldJournalStatus | null;
}

export interface UiJournalActionPos {
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
}

export type FieldJournalActionDetail =
  | {
      readonly action: 'log-entry';
      readonly kind: Exclude<UiJournalEntryKind, 'province' | 'lap' | 'journey'>;
      readonly tags: readonly UiJournalFieldTag[];
      readonly glyph: UiJournalBuilderGlyph | null;
      readonly pinned: boolean;
    }
  | {
      readonly action: 'record-lap';
      readonly lapLengthM: number;
      readonly pos?: UiJournalActionPos;
      readonly simTimeS?: number;
    }
  | {
      readonly action: 'record-journey';
      readonly pos?: UiJournalActionPos;
      readonly simTimeS?: number;
    }
  | { readonly action: 'toggle-pin'; readonly id: string }
  | { readonly action: 'remove'; readonly id: string }
  | { readonly action: 'jump'; readonly id: string }
  | { readonly action: 'copy-link'; readonly id: string }
  | { readonly action: 'clear-status' };

export const UI_JOURNAL_KIND_LABELS: Readonly<Record<UiJournalEntryKind, string>> = {
  province: 'Province',
  survey: 'Survey',
  postcard: 'Photo-Survey',
  landmark: 'Landmark',
  cairn: 'Signal Cairn',
  artifact: 'Artifact',
  marking: 'Marking',
  lap: 'Lap',
  journey: 'Journey',
};

export const UI_JOURNAL_TAG_LABELS: Readonly<Record<UiJournalFieldTag, string>> = {
  vista: 'Vista',
  'water-source': 'Water Source',
  shelter: 'Shelter',
  'builder-ruin': 'Builder Ruin',
  'glyph-sighting': 'Glyph Sighting',
  'rim-view': 'Rim View',
  'arch-crossing': 'Arch Crossing',
  'high-ridge': 'High Ridge',
  cavern: 'Cavern',
  'flora-cluster': 'Flora Cluster',
  hazard: 'Hazard',
  'camp-site': 'Camp Site',
};

export const UI_JOURNAL_GLYPH_LABELS: Readonly<Record<UiJournalBuilderGlyph, string>> = {
  water: 'Water',
  station: 'Station',
  passage: 'Passage',
  plates: 'Plates',
  foundation: 'Foundation',
  shelter: 'Shelter',
  danger: 'Danger',
  star: 'Star',
};

export const UI_JOURNAL_LOG_KINDS: readonly Exclude<
  UiJournalEntryKind,
  'province' | 'lap' | 'journey'
>[] = ['survey', 'postcard', 'landmark', 'cairn', 'artifact', 'marking'];

export const UI_JOURNAL_TAGS: readonly UiJournalFieldTag[] = [
  'vista',
  'water-source',
  'shelter',
  'builder-ruin',
  'glyph-sighting',
  'rim-view',
  'arch-crossing',
  'high-ridge',
  'cavern',
  'flora-cluster',
  'hazard',
  'camp-site',
];

export const UI_JOURNAL_GLYPHS: readonly UiJournalBuilderGlyph[] = [
  'water',
  'station',
  'passage',
  'plates',
  'foundation',
  'shelter',
  'danger',
  'star',
];

/** Hard upper bound on journal entries accepted per snapshot payload. */
export const MAX_JOURNAL_ENTRIES = 256;

/** Hard upper bound on sanitized single-line text fields in journal payloads. */
export const MAX_JOURNAL_TEXT_LEN = 160;

/** Hard upper bound on transient generated entry note prose rendered inside journal cards (#5061). */
export const MAX_JOURNAL_NOTE_LEN = 512;

const MAX_JOURNAL_DISTANCE_M = 1_000_000_000;

function own(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

function stripControlChars(raw: string): string {
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    const code = raw.charCodeAt(i);
    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) continue;
    out += raw[i];
  }
  return out;
}

function cleanText(raw: unknown, fallback: string, maxLen = MAX_JOURNAL_TEXT_LEN): string {
  if (typeof raw !== 'string') return fallback;
  const cleaned = stripControlChars(raw).trim();
  if (cleaned.length === 0) return fallback;
  return cleaned.length > maxLen ? cleaned.slice(0, maxLen) : cleaned;
}

/** Strips ASCII/C1 control characters and caps transient entry note prose to `MAX_JOURNAL_NOTE_LEN`. */
export function sanitizeJournalNote(raw: unknown): string {
  return cleanText(raw, '', MAX_JOURNAL_NOTE_LEN);
}

export function formatJournalDistance(meters: number): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0) return '0 m';
  const clamped = Math.min(meters, MAX_JOURNAL_DISTANCE_M);
  if (clamped >= 9_950) return `${Math.round(clamped / 1000)} km`;
  if (clamped >= 999.5) return `${(Math.round(clamped / 100) / 10).toFixed(1)} km`;
  return `${Math.round(clamped)} m`;
}

function finiteNonNeg(raw: unknown, fallback = 0): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  const clamped = Math.max(0, raw);
  return clamped === 0 ? 0 : clamped;
}

function finiteIntNonNeg(raw: unknown, fallback = 0): number {
  const n = Math.round(finiteNonNeg(raw, fallback));
  return n === 0 ? 0 : n;
}

function normalizeGlyphSightings(raw: unknown): Record<UiJournalBuilderGlyph, number> {
  const src =
    raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const out = {} as Record<UiJournalBuilderGlyph, number>;
  for (const glyph of UI_JOURNAL_GLYPHS) {
    out[glyph] = Object.hasOwn(src, glyph) ? finiteIntNonNeg(src[glyph], 0) : 0;
  }
  return out;
}

function sanitizeJournalEntry(raw: unknown): UiJournalEntry | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const e = raw as Record<string, unknown>;
  const id = cleanText(own(e, 'id'), '');
  if (id.length === 0) return null;
  const rawKind = own(e, 'kind');
  if (typeof rawKind !== 'string' || !Object.hasOwn(UI_JOURNAL_KIND_LABELS, rawKind)) return null;
  const rawTags = own(e, 'tags');
  const tagsRaw = Array.isArray(rawTags) ? rawTags : [];
  const tags: UiJournalFieldTag[] = [];
  for (const tag of tagsRaw) {
    if (
      typeof tag === 'string' &&
      Object.hasOwn(UI_JOURNAL_TAG_LABELS, tag) &&
      !tags.includes(tag as UiJournalFieldTag)
    ) {
      tags.push(tag as UiJournalFieldTag);
    }
  }
  const rawGlyph = own(e, 'glyph');
  const glyph =
    typeof rawGlyph === 'string' && Object.hasOwn(UI_JOURNAL_GLYPH_LABELS, rawGlyph)
      ? (rawGlyph as UiJournalBuilderGlyph)
      : null;
  const rawElev = own(e, 'elevationM');
  const elevRaw = typeof rawElev === 'number' && Number.isFinite(rawElev) ? rawElev : 0;
  const note = sanitizeJournalNote(own(e, 'note'));
  return {
    id,
    seq: finiteIntNonNeg(own(e, 'seq'), 0),
    kind: rawKind as UiJournalEntryKind,
    addressLabel: cleanText(own(e, 'addressLabel'), 'Survey Site'),
    provinceId: finiteIntNonNeg(own(e, 'provinceId'), 0),
    sectorCode: cleanText(own(e, 'sectorCode'), ''),
    elevationM: elevRaw === 0 ? 0 : elevRaw,
    distanceM: finiteNonNeg(own(e, 'distanceM'), 0),
    tags,
    glyph,
    simTimeS: finiteNonNeg(own(e, 'simTimeS'), 0),
    pinned: Boolean(own(e, 'pinned')),
    ...(note.length > 0 ? { note } : {}),
  };
}

export function normalizeFieldJournalDetail(raw: unknown): FieldJournalPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;

  let entries: UiJournalEntry[] | undefined;
  const rawEntries = own(d, 'entries');
  if (rawEntries !== undefined) {
    if (Array.isArray(rawEntries)) {
      entries = [];
      for (const item of rawEntries) {
        if (entries.length >= MAX_JOURNAL_ENTRIES) break;
        const clean = sanitizeJournalEntry(item);
        if (clean) entries.push(clean);
      }
    } else {
      entries = [];
    }
  }

  let summary: UiJournalSummary | null | undefined;
  const rawSummary = own(d, 'summary');
  if (rawSummary !== undefined) {
    if (rawSummary === null) {
      summary = null;
    } else if (typeof rawSummary === 'object' && !Array.isArray(rawSummary)) {
      const s = rawSummary as Record<string, unknown>;
      summary = {
        ringLabel: cleanText(own(s, 'ringLabel'), 'Current Ring'),
        totalEntries: finiteIntNonNeg(own(s, 'totalEntries'), entries?.length ?? 0),
        pinnedCount: finiteIntNonNeg(own(s, 'pinnedCount'), 0),
        visitedProvinceCount: finiteIntNonNeg(own(s, 'visitedProvinceCount'), 0),
        decodedGlyphCount: finiteIntNonNeg(own(s, 'decodedGlyphCount'), 0),
        distanceTraveledM: finiteNonNeg(own(s, 'distanceTraveledM'), 0),
        glyphSightings: normalizeGlyphSightings(own(s, 'glyphSightings')),
      };
    } else {
      summary = null;
    }
  }

  let status: FieldJournalStatus | null | undefined;
  const rawStatus = own(d, 'status');
  if (rawStatus !== undefined) {
    if (rawStatus === null) {
      status = null;
    } else if (typeof rawStatus === 'object' && !Array.isArray(rawStatus)) {
      const st = rawStatus as Record<string, unknown>;
      const rawText = own(st, 'text');
      if (typeof rawText === 'string') {
        const rawKind = own(st, 'kind');
        const kind =
          rawKind === 'ok' || rawKind === 'error' || rawKind === 'info' ? rawKind : 'info';
        status = { kind, text: cleanText(rawText, '') };
      } else {
        status = null;
      }
    } else {
      status = null;
    }
  }

  const rawOpen = own(d, 'openDialog');
  const rawShowTrigger = own(d, 'showTrigger');
  return {
    active: Boolean(own(d, 'active')),
    ...(typeof rawShowTrigger === 'boolean' ? { showTrigger: rawShowTrigger } : {}),
    openDialog: typeof rawOpen === 'boolean' ? rawOpen : undefined,
    entries,
    summary,
    status,
  };
}
