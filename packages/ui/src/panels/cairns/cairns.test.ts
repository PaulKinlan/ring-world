import { describe, expect, it } from 'vitest';
import {
  DEFAULT_UI_CAIRN_PHRASE,
  formatPatinaState,
  formatUiCairnPhrase,
  isValidUiCairnPhrase,
  MAX_VISIBLE_CAIRN_MARKERS,
  markerOpacityForPatina,
  SIGNAL_CAIRNS_ACTION_EVENT,
  SIGNAL_CAIRNS_EVENT,
  SIGNAL_CAIRNS_READY_EVENT,
  UI_CAIRN_DIRECTIONS,
  UI_CAIRN_DISTANCES,
  UI_CAIRN_GLYPHS,
  UI_CAIRN_SUBJECTS,
} from './types.ts';

describe('ui/panels/cairns helpers', () => {
  it('exports stable event names and marker cap', () => {
    expect(SIGNAL_CAIRNS_EVENT).toBe('arcward:signal-cairns');
    expect(SIGNAL_CAIRNS_ACTION_EVENT).toBe('arcward:signal-cairns-action');
    expect(SIGNAL_CAIRNS_READY_EVENT).toBe('arcward:signal-cairns-ready');
    expect(MAX_VISIBLE_CAIRN_MARKERS).toBe(12);
  });

  it('validates closed Tier 1 phrase enums and rejects free text or prototype keys', () => {
    expect(isValidUiCairnPhrase(DEFAULT_UI_CAIRN_PHRASE)).toBe(true);
    expect(
      formatUiCairnPhrase({
        direction: 'spinward',
        subject: 'water',
        distance: '200m',
        glyph: 'wave',
      }),
    ).toBe('Spinward · Fresh water · 200 m · [Wave]');

    expect(isValidUiCairnPhrase(null)).toBe(false);
    expect(isValidUiCairnPhrase('hello')).toBe(false);
    expect(
      isValidUiCairnPhrase({
        direction: 'toString',
        subject: 'water',
        distance: 'near',
        glyph: 'wave',
      }),
    ).toBe(false);
    expect(
      isValidUiCairnPhrase({
        direction: 'here',
        subject: '<script>alert(1)</script>',
        distance: 'near',
        glyph: 'wave',
      }),
    ).toBe(false);

    // Confirm vocabulary cardinality matches @arcward/sim Tier 1 phrase wheel.
    expect(UI_CAIRN_DIRECTIONS.length).toBe(7);
    expect(UI_CAIRN_SUBJECTS.length).toBe(9);
    expect(UI_CAIRN_DISTANCES.length).toBe(5);
    expect(UI_CAIRN_GLYPHS.length).toBe(8);
  });

  it('formats patina tiers and preserves WCAG legibility floor on weathered markers', () => {
    expect(formatPatinaState(0)).toBe('Fresh');
    expect(formatPatinaState(0.33)).toBe('Fresh');
    expect(formatPatinaState(0.5)).toBe('Settled');
    expect(formatPatinaState(0.95)).toBe('Weathered');
    expect(formatPatinaState(Number.NaN)).toBe('Fresh');

    expect(markerOpacityForPatina(0, 'trail')).toBe(1);
    expect(markerOpacityForPatina(1, 'trail')).toBe(0.68);
    expect(markerOpacityForPatina(0, 'beacon')).toBe(1);
    expect(markerOpacityForPatina(1, 'beacon')).toBe(0.72);
    expect(markerOpacityForPatina(Number.NaN, 'beacon')).toBe(1);
  });
});
