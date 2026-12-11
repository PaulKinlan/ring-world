// Types and limits for the Expedition Field Journal & Ring-Scale Photo-Survey Logbook
// (docs/tasks/field-journal.md, #1109). Zero wall-clock timestamps and zero free-text fields.
import type { RingKey, RingPos } from '@arcward/core';

/** Feature flag token gating all Field Journal behaviour (`?flags=field-journal`). */
export const FIELD_JOURNAL_FLAG = 'field-journal';

/** Snapshot schema version for atomic per-ring OPFS/IDB persistence. */
export const FIELD_JOURNAL_SNAPSHOT_VERSION = 1;

/** Author tag for local single-player journal entries (`docs/design/22-multiplayer.md`). */
export const JOURNAL_AUTHOR_LOCAL = 'local';

/** Maximum stored journal entries per ring before oldest unpinned entries roll off. */
export const MAX_JOURNAL_ENTRIES_PER_RING = 512;

/** Maximum closed expedition tags attached to one journal entry. */
export const MAX_JOURNAL_TAGS_PER_ENTRY = 4;

/** Maximum tracked distinct province IDs per ring snapshot. */
export const MAX_VISITED_PROVINCES_PER_RING = 256;

/** Sightings of a builder glyph concept required to reach full (`1.0`) local decoding familiarity. */
export const JOURNAL_GLYPH_DECODE_THRESHOLD = 3;

/** Per-tick travel jumps above this distance (metres) are treated as teleports and excluded from odometer. */
export const JOURNAL_TELEPORT_SKIP_M = 500;

/** Maximum finite magnitude allowed for ring coordinates / elevation / distance fields. */
export const JOURNAL_MAX_COORD_M = 1e15;

/** Curated closed entry kinds unifying exploration, surveying, photography, and world discoveries. */
export const JOURNAL_ENTRY_KINDS = [
  'province',
  'survey',
  'postcard',
  'landmark',
  'cairn',
  'artifact',
  'marking',
  'lap',
  'journey',
] as const;

export type JournalEntryKind = (typeof JOURNAL_ENTRY_KINDS)[number];

/** Curated closed expedition field-note tags (zero free-text moderation surface, MP2). */
export const JOURNAL_FIELD_TAGS = [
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
] as const;

export type JournalFieldTag = (typeof JOURNAL_FIELD_TAGS)[number];

/** Eight builders' script concepts tracked for decoding progression (`28-lore-and-discovery.md` LO3). */
export const JOURNAL_BUILDER_GLYPHS = [
  'water',
  'station',
  'passage',
  'plates',
  'foundation',
  'shelter',
  'danger',
  'star',
] as const;

export type JournalBuilderGlyph = (typeof JOURNAL_BUILDER_GLYPHS)[number];

/** Structured, deterministic field journal record anchored to a normalised float64 `RingPos`. */
export interface FieldJournalEntry {
  readonly id: string;
  readonly seq: number;
  readonly kind: JournalEntryKind;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad: number;
  /** Deterministic province identifier (`>= 0` when known, `-1` when unknown/off-grid). */
  readonly provinceId: number;
  /** Validated lowercase sector address token (empty string when outside a named sector). */
  readonly sectorCode: string;
  /** Elevation above ring foundation datum, metres. */
  readonly elevationM: number;
  /** Surveyed target distance in metres (`0` when self-located). */
  readonly distanceM: number;
  /** Up to `MAX_JOURNAL_TAGS_PER_ENTRY` unique closed expedition tags. */
  readonly tags: readonly JournalFieldTag[];
  /** Optional builder-script glyph concept observed at this site (`null` when none). */
  readonly glyph: JournalBuilderGlyph | null;
  /** Star elevation fraction in `[-1, 1]` at observation time (`0` when unknown). */
  readonly starHeightFrac: number;
  /** Simulation clock time in seconds (never `Date.now()`). */
  readonly simTimeS: number;
  /** Pinned entries stay protected when the ring entry cap rolls over. */
  readonly pinned: boolean;
  readonly author: string;
}

/** Input payload for creating a new journal entry. */
export interface RecordJournalEntryRequest {
  readonly kind: JournalEntryKind;
  readonly pos: RingPos;
  readonly yawRad?: number;
  readonly pitchRad?: number;
  readonly provinceId?: number;
  readonly sectorCode?: string;
  readonly elevationM?: number;
  readonly distanceM?: number;
  readonly tags?: readonly JournalFieldTag[];
  readonly glyph?: JournalBuilderGlyph | null;
  readonly starHeightFrac?: number;
  readonly simTimeS: number;
  readonly pinned?: boolean;
  readonly author?: string;
}

export type JournalRejectReason =
  | 'invalid-kind'
  | 'invalid-pos'
  | 'invalid-time'
  | 'ring-full-pinned'
  | 'not-found'
  | 'disabled';

export type RecordJournalEntryOutcome =
  | { readonly ok: true; readonly entry: FieldJournalEntry; readonly evictedId: string | null }
  | { readonly ok: false; readonly reason: JournalRejectReason };

/** Filter and ordering options for querying entries from a `FieldJournalLog`. */
export interface FieldJournalQuery {
  readonly kind?: JournalEntryKind;
  readonly provinceId?: number;
  readonly tag?: JournalFieldTag;
  readonly glyph?: JournalBuilderGlyph;
  readonly pinnedOnly?: boolean;
  readonly maxDistM?: number;
  readonly sort?: 'newest' | 'nearest';
  readonly limit?: number;
}

/** Journal entry paired with seam-safe distance from a query origin. */
export interface FieldJournalQueryResult {
  readonly entry: FieldJournalEntry;
  readonly distanceM: number;
}

/** Aggregated exploration & builders'-script decoding summary for one ring. */
export interface FieldJournalSummary {
  readonly ringKey: RingKey;
  readonly totalEntries: number;
  readonly pinnedCount: number;
  readonly visitedProvinceCount: number;
  readonly visitedProvinces: readonly number[];
  readonly countsByKind: Readonly<Record<JournalEntryKind, number>>;
  readonly glyphSightings: Readonly<Record<JournalBuilderGlyph, number>>;
  readonly decodedGlyphCount: number;
  readonly distanceTraveledM: number;
}

/** Versioned serialisable snapshot persisted privately per `RingKey` in OPFS/IDB. */
export interface FieldJournalSnapshot {
  readonly version: typeof FIELD_JOURNAL_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly distanceTraveledM: number;
  readonly visitedProvinces: readonly number[];
  readonly entries: readonly FieldJournalEntry[];
}
