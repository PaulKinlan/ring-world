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
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters >= 10_000) return `${Math.round(meters / 1000)} km`;
  if (meters >= 1000) return `${(Math.round(meters / 100) / 10).toFixed(1)} km`;
  return `${Math.round(meters)} m`;
}
