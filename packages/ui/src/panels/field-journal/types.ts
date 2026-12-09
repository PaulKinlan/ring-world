// Public UI event and plain-data contracts for the dormant Expedition Field Journal panel
// (docs/tasks/field-journal.md, #1109). Kept decoupled from `@arcward/sim` per Layer boundaries.

/** Event dispatched on `document` by `apps/web/src/journal/boot.ts` to update the panel. */
export const FIELD_JOURNAL_EVENT = 'arcward:field-journal';

/** Event dispatched synchronously by the panel when its listener is attached (late-mount replay). */
export const FIELD_JOURNAL_READY_EVENT = 'arcward:field-journal-ready';

/** Event dispatched on `document` by the panel when the user triggers a journal action. */
export const FIELD_JOURNAL_ACTION_EVENT = 'arcward:field-journal-action';

export type UiJournalEntryKind =
  | 'province'
  | 'survey'
  | 'postcard'
  | 'landmark'
  | 'cairn'
  | 'artifact'
  | 'marking';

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
  readonly openDialog?: boolean;
  readonly entries?: readonly UiJournalEntry[];
  readonly summary?: UiJournalSummary | null;
  readonly status?: FieldJournalStatus | null;
}

export type FieldJournalActionDetail =
  | {
      readonly action: 'log-entry';
      readonly kind: Exclude<UiJournalEntryKind, 'province'>;
      readonly tags: readonly UiJournalFieldTag[];
      readonly glyph: UiJournalBuilderGlyph | null;
      readonly pinned: boolean;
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

export const UI_JOURNAL_LOG_KINDS: readonly Exclude<UiJournalEntryKind, 'province'>[] = [
  'survey',
  'postcard',
  'landmark',
  'cairn',
  'artifact',
  'marking',
];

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

export function formatJournalDistance(meters: number): string {
  if (typeof meters !== 'number' || !Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 10_000) return `${Math.round(meters / 1000)} km`;
  if (meters >= 1000) return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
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
  if (typeof e.id !== 'string' || e.id.length === 0) return null;
  if (typeof e.kind !== 'string' || !Object.hasOwn(UI_JOURNAL_KIND_LABELS, e.kind)) return null;
  const tagsRaw = Array.isArray(e.tags) ? e.tags : [];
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
  const glyph =
    typeof e.glyph === 'string' && Object.hasOwn(UI_JOURNAL_GLYPH_LABELS, e.glyph)
      ? (e.glyph as UiJournalBuilderGlyph)
      : null;
  const elevRaw =
    typeof e.elevationM === 'number' && Number.isFinite(e.elevationM) ? e.elevationM : 0;
  return {
    id: e.id,
    seq: finiteIntNonNeg(e.seq, 0),
    kind: e.kind as UiJournalEntryKind,
    addressLabel:
      typeof e.addressLabel === 'string' && e.addressLabel.trim().length > 0
        ? e.addressLabel.trim()
        : 'Survey Site',
    provinceId: finiteIntNonNeg(e.provinceId, 0),
    sectorCode: typeof e.sectorCode === 'string' ? e.sectorCode : '',
    elevationM: elevRaw === 0 ? 0 : elevRaw,
    distanceM: finiteNonNeg(e.distanceM, 0),
    tags,
    glyph,
    simTimeS: finiteNonNeg(e.simTimeS, 0),
    pinned: Boolean(e.pinned),
  };
}

export function normalizeFieldJournalDetail(raw: unknown): FieldJournalPanelDetail | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const d = raw as Record<string, unknown>;

  let entries: UiJournalEntry[] | undefined;
  if ('entries' in d && d.entries !== undefined) {
    entries = Array.isArray(d.entries)
      ? d.entries.map(sanitizeJournalEntry).filter((x): x is UiJournalEntry => x !== null)
      : [];
  }

  let summary: UiJournalSummary | null | undefined;
  if ('summary' in d && d.summary !== undefined) {
    if (d.summary === null) {
      summary = null;
    } else if (typeof d.summary === 'object' && !Array.isArray(d.summary)) {
      const s = d.summary as Record<string, unknown>;
      summary = {
        ringLabel:
          typeof s.ringLabel === 'string' && s.ringLabel.trim().length > 0
            ? s.ringLabel.trim()
            : 'Current Ring',
        totalEntries: finiteIntNonNeg(s.totalEntries, entries?.length ?? 0),
        pinnedCount: finiteIntNonNeg(s.pinnedCount, 0),
        visitedProvinceCount: finiteIntNonNeg(s.visitedProvinceCount, 0),
        decodedGlyphCount: finiteIntNonNeg(s.decodedGlyphCount, 0),
        distanceTraveledM: finiteNonNeg(s.distanceTraveledM, 0),
        glyphSightings: normalizeGlyphSightings(s.glyphSightings),
      };
    } else {
      summary = null;
    }
  }

  let status: FieldJournalStatus | null | undefined;
  if ('status' in d && d.status !== undefined) {
    if (d.status === null) {
      status = null;
    } else if (typeof d.status === 'object' && !Array.isArray(d.status)) {
      const st = d.status as Record<string, unknown>;
      if (typeof st.text === 'string') {
        const kind =
          st.kind === 'ok' || st.kind === 'error' || st.kind === 'info' ? st.kind : 'info';
        status = { kind, text: st.text };
      } else {
        status = null;
      }
    } else {
      status = null;
    }
  }

  return {
    active: Boolean(d.active),
    openDialog: typeof d.openDialog === 'boolean' ? d.openDialog : undefined,
    entries,
    summary,
    status,
  };
}
