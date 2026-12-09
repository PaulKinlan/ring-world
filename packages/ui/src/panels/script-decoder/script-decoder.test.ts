import { describe, expect, it } from 'vitest';
import { buildGlyphArcPath } from './svg.ts';
import {
  formatScriptBearing,
  formatScriptHistoryAge,
  normalizeScriptDecoderDetail,
  SCRIPT_DECODER_ACTION_EVENT,
  SCRIPT_DECODER_EVENT,
  SCRIPT_DECODER_READY_EVENT,
  UI_LORE_CONCEPT_IDS,
  UI_LORE_CONCEPT_LABELS,
} from './types.ts';

describe('ui/panels/script-decoder types & svg math (#1297)', () => {
  it('defines distinct event names and complete 24-concept labels matching worldgen-lore', () => {
    expect(
      new Set([SCRIPT_DECODER_EVENT, SCRIPT_DECODER_READY_EVENT, SCRIPT_DECODER_ACTION_EVENT]).size,
    ).toBe(3);
    expect(UI_LORE_CONCEPT_IDS).toHaveLength(24);
    for (const id of UI_LORE_CONCEPT_IDS) {
      expect(UI_LORE_CONCEPT_LABELS[id].length).toBeGreaterThan(2);
    }
  });

  it('sanitizes untrusted snapshots cleanly and formats arc paths, ages, and bearings', () => {
    expect(normalizeScriptDecoderDetail(null)).toBeNull();
    const norm = normalizeScriptDecoderDetail({
      active: true,
      ringLabel: '  amber-reach  ',
      styleFamily: 'invalid-style',
      ageBillionsY: -3,
      glyphs: [
        {
          concept: 'water',
          decoded: true,
          sightings: 4.9,
          strokes: [
            { kind: 'line', x1: -1, y1: 0.2, x2: 2, y2: 0.8 },
            { kind: 'arc', cx: 0.5, cy: 0.5, r: Number.NaN, startRad: 0, endRad: 1 },
            { kind: 'dot', cx: 0.5, cy: 0.5, r: 0.1 },
          ],
        },
        { concept: 'unknown-concept', strokes: [] },
      ],
    });
    expect(norm?.ringLabel).toBe('amber-reach');
    expect(norm?.styleFamily).toBeUndefined();
    expect(norm?.ageBillionsY).toBeUndefined();
    expect(norm?.glyphs).toHaveLength(1);
    expect(norm?.glyphs?.[0]?.sightings).toBe(4);
    expect(norm?.glyphs?.[0]?.strokes).toHaveLength(2); // NaN arc dropped cleanly!

    expect(buildGlyphArcPath(0.5, 0.5, 0.3, 0, Math.PI)).toContain('M');
    expect(buildGlyphArcPath(0.5, 0.5, 0.3, 0, Math.PI * 2)).toContain('A');
    expect(buildGlyphArcPath(0.5, 0.5, 0, 0, 1)).toBe('');

    expect(formatScriptHistoryAge(2.45)).toBe('2.45 Ga ago');
    expect(formatScriptHistoryAge(0.45)).toBe('450 Ma ago');
    expect(formatScriptBearing('spinward', 1200)).toBe('Spinward · 1,200 km');
    expect(formatScriptBearing('local', 0)).toBe('Local site');
  });
});
