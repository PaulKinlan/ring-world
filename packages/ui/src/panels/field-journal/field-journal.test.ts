import { describe, expect, it } from 'vitest';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  formatJournalDistance,
  normalizeFieldJournalDetail,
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
    expect(formatJournalDistance(-0)).toBe('0 m');
    expect(formatJournalDistance(Number.NaN)).toBe('0 m');
    expect(formatJournalDistance(Number.POSITIVE_INFINITY)).toBe('0 m');
    expect(formatJournalDistance(42.4)).toBe('42 m');
    expect(formatJournalDistance(1_450)).toBe('1.5 km');
    expect(formatJournalDistance(12_340)).toBe('12 km');
  });

  it('normalizes untrusted field-journal snapshots and blocks prototype keys, arrays, and NaN', () => {
    expect(normalizeFieldJournalDetail(null)).toBeNull();
    expect(normalizeFieldJournalDetail([])).toBeNull();

    const norm = normalizeFieldJournalDetail({
      active: 1,
      openDialog: 'yes',
      entries: [
        { id: '', kind: 'survey' },
        { id: 'bad-proto', kind: '__proto__' },
        [],
        {
          id: 'e-1',
          seq: Number.NaN,
          kind: 'survey',
          addressLabel: '  ',
          provinceId: -0,
          elevationM: -0,
          distanceM: Number.POSITIVE_INFINITY,
          tags: ['vista', 'toString', 'vista', 'hazard'],
          glyph: 'constructor',
          simTimeS: Number.NaN,
          pinned: 1,
        },
      ],
      summary: {
        ringLabel: '   ',
        totalEntries: Number.NaN,
        pinnedCount: -3,
        visitedProvinceCount: Number.POSITIVE_INFINITY,
        decodedGlyphCount: -0,
        distanceTraveledM: Number.NaN,
        glyphSightings: { water: Number.NaN, star: 2.6, toString: 99 },
      },
      status: { kind: '__proto__', text: 'Saved locally' },
    });

    expect(norm).not.toBeNull();
    expect(norm?.active).toBe(true);
    expect(norm?.openDialog).toBeUndefined();
    expect(norm?.entries).toHaveLength(1);
    expect(norm?.entries?.[0]?.addressLabel).toBe('Survey Site');
    expect(Object.is(norm?.entries?.[0]?.elevationM, 0)).toBe(true);
    expect(norm?.entries?.[0]?.tags).toEqual(['vista', 'hazard']);
    expect(norm?.entries?.[0]?.glyph).toBeNull();
    expect(norm?.summary?.ringLabel).toBe('Current Ring');
    expect(norm?.summary?.glyphSightings.water).toBe(0);
    expect(norm?.summary?.glyphSightings.star).toBe(3);
    expect(norm?.status).toEqual({ kind: 'info', text: 'Saved locally' });

    const badEntries = normalizeFieldJournalDetail({ active: true, entries: 'not-an-array' });
    expect(badEntries?.entries).toEqual([]);
  });
});
