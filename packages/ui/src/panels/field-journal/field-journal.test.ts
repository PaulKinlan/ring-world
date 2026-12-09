import { describe, expect, it } from 'vitest';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  formatJournalDistance,
  UI_JOURNAL_GLYPH_LABELS,
  UI_JOURNAL_GLYPHS,
  UI_JOURNAL_KIND_LABELS,
  UI_JOURNAL_LOG_KINDS,
  UI_JOURNAL_TAG_LABELS,
  UI_JOURNAL_TAGS,
} from './types.ts';

describe('ui/panels/field-journal types (#1109)', () => {
  it('defines distinct event names and complete closed label tables', () => {
    expect(
      new Set([FIELD_JOURNAL_EVENT, FIELD_JOURNAL_READY_EVENT, FIELD_JOURNAL_ACTION_EVENT]).size,
    ).toBe(3);
    for (const k of UI_JOURNAL_LOG_KINDS)
      expect(UI_JOURNAL_KIND_LABELS[k].length).toBeGreaterThan(0);
    for (const t of UI_JOURNAL_TAGS) expect(UI_JOURNAL_TAG_LABELS[t].length).toBeGreaterThan(0);
    for (const g of UI_JOURNAL_GLYPHS) expect(UI_JOURNAL_GLYPH_LABELS[g].length).toBeGreaterThan(0);
  });

  it('formats distances cleanly across metres and kilometres', () => {
    expect(formatJournalDistance(0)).toBe('0 m');
    expect(formatJournalDistance(-5)).toBe('0 m');
    expect(formatJournalDistance(Number.NaN)).toBe('0 m');
    expect(formatJournalDistance(42.4)).toBe('42 m');
    expect(formatJournalDistance(1_450)).toBe('1.5 km');
    expect(formatJournalDistance(12_340)).toBe('12 km');
  });
});
