// Closed vocabulary validators and display metadata for the Expedition Field Journal
// (docs/tasks/field-journal.md, #1109). Prototype-safe `Map`/`Set` lookups only.
import {
  JOURNAL_BUILDER_GLYPHS,
  JOURNAL_ENTRY_KINDS,
  JOURNAL_FIELD_TAGS,
  JOURNAL_GLYPH_DECODE_THRESHOLD,
  type JournalBuilderGlyph,
  type JournalEntryKind,
  type JournalFieldTag,
  MAX_JOURNAL_TAGS_PER_ENTRY,
} from './types.ts';

export interface JournalLabelMeta<T extends string> {
  readonly id: T;
  readonly label: string;
}

const KIND_SET: ReadonlySet<string> = new Set<string>(JOURNAL_ENTRY_KINDS);
const TAG_SET: ReadonlySet<string> = new Set<string>(JOURNAL_FIELD_TAGS);
const GLYPH_SET: ReadonlySet<string> = new Set<string>(JOURNAL_BUILDER_GLYPHS);

const SECTOR_CODE_RE = /^[a-z]+(?:-[a-z]+){0,3}$/;

export const JOURNAL_ENTRY_KIND_META: readonly JournalLabelMeta<JournalEntryKind>[] = [
  { id: 'province', label: 'Province' },
  { id: 'survey', label: 'Survey' },
  { id: 'postcard', label: 'Photo-Survey' },
  { id: 'landmark', label: 'Landmark' },
  { id: 'cairn', label: 'Signal Cairn' },
  { id: 'artifact', label: 'Artifact' },
  { id: 'marking', label: 'Surface Marking' },
  { id: 'lap', label: 'Lap' },
  { id: 'journey', label: 'Journey' },
];

export const JOURNAL_FIELD_TAG_META: readonly JournalLabelMeta<JournalFieldTag>[] = [
  { id: 'vista', label: 'Vista' },
  { id: 'water-source', label: 'Water Source' },
  { id: 'shelter', label: 'Shelter' },
  { id: 'builder-ruin', label: 'Builder Ruin' },
  { id: 'glyph-sighting', label: 'Glyph Sighting' },
  { id: 'rim-view', label: 'Rim View' },
  { id: 'arch-crossing', label: 'Arch Crossing' },
  { id: 'high-ridge', label: 'High Ridge' },
  { id: 'cavern', label: 'Cavern' },
  { id: 'flora-cluster', label: 'Flora Cluster' },
  { id: 'hazard', label: 'Hazard' },
  { id: 'camp-site', label: 'Camp Site' },
];

export const JOURNAL_BUILDER_GLYPH_META: readonly JournalLabelMeta<JournalBuilderGlyph>[] = [
  { id: 'water', label: 'Water' },
  { id: 'station', label: 'Station' },
  { id: 'passage', label: 'Passage' },
  { id: 'plates', label: 'Shadow Plates' },
  { id: 'foundation', label: 'Foundation' },
  { id: 'shelter', label: 'Shelter' },
  { id: 'danger', label: 'Danger' },
  { id: 'star', label: 'Central Star' },
];

export function isValidJournalEntryKind(raw: unknown): raw is JournalEntryKind {
  return typeof raw === 'string' && KIND_SET.has(raw);
}

export function isValidJournalFieldTag(raw: unknown): raw is JournalFieldTag {
  return typeof raw === 'string' && TAG_SET.has(raw);
}

export function isValidJournalBuilderGlyph(raw: unknown): raw is JournalBuilderGlyph {
  return typeof raw === 'string' && GLYPH_SET.has(raw);
}

/** Validates a safe sector token (lowercase ASCII hyphen-separated words, <= 40 chars). */
export function sanitizeJournalSectorCode(raw: unknown): string {
  if (typeof raw !== 'string') return '';
  const trimmed = raw.trim().toLowerCase();
  if (trimmed.length === 0 || trimmed.length > 40) return '';
  return SECTOR_CODE_RE.test(trimmed) ? trimmed : '';
}

/** Deduplicates and caps closed field tags in deterministic insertion order. */
export function sanitizeJournalTags(raw: unknown): readonly JournalFieldTag[] {
  if (!Array.isArray(raw)) return [];
  const out: JournalFieldTag[] = [];
  for (const item of raw) {
    if (!isValidJournalFieldTag(item)) continue;
    if (out.includes(item)) continue;
    out.push(item);
    if (out.length >= MAX_JOURNAL_TAGS_PER_ENTRY) break;
  }
  return out;
}

/** Deterministic `[0, 1]` local decoding progress for one builder-script glyph concept. */
export function glyphDecodeProgress(sightings: number): number {
  if (!Number.isFinite(sightings) || sightings <= 0) return 0;
  return Math.min(1, Math.floor(sightings) / JOURNAL_GLYPH_DECODE_THRESHOLD);
}
