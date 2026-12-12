import { describe, expect, it } from 'vitest';
import { CAIRNS_CSS } from './panel.ts';
import {
  DEFAULT_SIGNAL_CAIRNS_COUNTS,
  DEFAULT_UI_CAIRN_PHRASE,
  formatPatinaPercent,
  formatPatinaState,
  formatUiCairnPhrase,
  isValidUiCairnPhrase,
  MAX_VISIBLE_CAIRN_MARKERS,
  markerOpacityForPatina,
  normalizeSignalCairnsPanelDetail,
  normalizeUiCairnItem,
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

  it('rejects arrays, prototype keys, NaN/Infinity, and -0 in cairn payloads and formatters', () => {
    expect(isValidUiCairnPhrase([])).toBe(false);
    const inherited = Object.create({ ...DEFAULT_UI_CAIRN_PHRASE }) as unknown;
    expect(isValidUiCairnPhrase(inherited)).toBe(false);
    expect(formatUiCairnPhrase(null as never)).toBe(formatUiCairnPhrase(DEFAULT_UI_CAIRN_PHRASE));
    expect(formatPatinaState(null as never)).toBe('Fresh');
    expect(formatPatinaState(Number.POSITIVE_INFINITY)).toBe('Fresh');
    expect(markerOpacityForPatina(-0, 'trail')).toBe(1);
    expect(Object.is(formatPatinaPercent(-0), 0)).toBe(true);
    expect(formatPatinaPercent(Number.NaN)).toBe(0);
    expect(formatPatinaPercent(0.456)).toBe(46);

    expect(normalizeSignalCairnsPanelDetail(null)).toBeNull();
    expect(normalizeSignalCairnsPanelDetail([])).toBeNull();
    expect(normalizeSignalCairnsPanelDetail('x')).toBeNull();
    // Prototype-only `active` must not activate the panel.
    expect(normalizeSignalCairnsPanelDetail(Object.create({ active: true }))?.active).toBe(false);

    expect(normalizeUiCairnItem([])).toBeNull();
    expect(normalizeUiCairnItem({ id: 'a', pos: [] })).toBeNull();
    expect(
      normalizeUiCairnItem({ id: 'a', pos: { ts0: 0, s: Number.NaN, u: 0, h: 0 } }),
    ).toBeNull();
    expect(
      normalizeUiCairnItem(Object.create({ id: 'p', pos: { ts0: 0, s: 0, u: 0, h: 0 } })),
    ).toBeNull();

    const readView = (): boolean => true;
    const weird = normalizeSignalCairnsPanelDetail({
      active: true,
      openComposerNonce: Number.NaN,
      readView,
      counts: { trail: Number.NaN, maxTrail: Number.POSITIVE_INFINITY, beacon: -0, maxBeacon: 4 },
      statusMessage: { kind: '__proto__', text: 7, nonce: -0 },
      arrivalPreview: [],
      cairns: [
        [],
        null,
        {
          id: 'c1',
          kind: 'toString',
          pos: { ts0: -0, s: 12, u: 0, h: 2 },
          phrase: { direction: 'constructor', subject: 'water', distance: 'near', glyph: 'wave' },
          patina: Number.NaN,
          distanceM: Number.POSITIVE_INFINITY,
          permalink: 5,
        },
      ],
    });
    expect(weird?.active).toBe(true);
    expect(weird?.openComposerNonce).toBeUndefined();
    expect(weird?.readView).toBe(readView);
    expect(weird?.counts).toEqual({ ...DEFAULT_SIGNAL_CAIRNS_COUNTS, maxBeacon: 4 });
    expect(Object.is(weird?.counts?.beacon, 0)).toBe(true);
    expect(weird?.statusMessage).toEqual({ kind: 'info', text: '', nonce: 0 });
    expect(weird?.arrivalPreview).toBeNull();
    expect(weird?.cairns).toHaveLength(1);
    const item = weird?.cairns?.[0];
    expect(item?.kind).toBe('trail');
    expect(Object.is(item?.pos.ts0, 0)).toBe(true);
    expect(item?.phrase).toEqual(DEFAULT_UI_CAIRN_PHRASE);
    expect(item?.label).toBe(formatUiCairnPhrase(DEFAULT_UI_CAIRN_PHRASE));
    expect(item?.patina).toBe(0);
    expect(Number.isNaN(item?.distanceM)).toBe(true);
    expect(item?.permalink).toBe('');

    // Absent or malformed optional keys stay undefined ("keep previous" contract).
    const sparse = normalizeSignalCairnsPanelDetail({ active: true, cairns: 'nope', counts: [] });
    expect(sparse?.cairns).toBeUndefined();
    expect(sparse?.counts).toBeUndefined();
    expect(sparse?.statusMessage).toBeUndefined();
    expect(sparse?.readView).toBeUndefined();
    expect(normalizeSignalCairnsPanelDetail({ active: true, readView: null })?.readView).toBeNull();
  });

  it('passes valid finite cairn payloads through unchanged', () => {
    const valid = {
      id: 'trail.12ab',
      kind: 'beacon' as const,
      pos: { ts0: 1, s: 20, u: -3.5, h: 2 },
      phrase: { direction: 'spinward', subject: 'water', distance: '200m', glyph: 'wave' } as const,
      label: 'Spinward · Water · 200 m · [Wave]',
      patina: 0.42,
      distanceM: 74,
      permalink: 'https://arcward.app/r/amber-reach/a0/0,0?cairn=trail.12ab',
      author: 'local',
    };
    expect(normalizeUiCairnItem(valid)).toEqual(valid);
    const counts = { trail: 3, maxTrail: 64, beacon: 1, maxBeacon: 16 };
    const status = { kind: 'error' as const, text: 'Too close', nonce: 3 };
    const detail = normalizeSignalCairnsPanelDetail({
      active: true,
      openComposerNonce: 2,
      cairns: [valid],
      counts,
      statusMessage: status,
      arrivalPreview: { kind: 'beacon', label: 'Camp' },
    });
    expect(detail).toEqual({
      active: true,
      openComposerNonce: 2,
      cairns: [valid],
      counts,
      statusMessage: status,
      arrivalPreview: { kind: 'beacon', label: 'Camp' },
    });
  });

  it('ships zero-!important Clean View, #3053/#3088 HUD-yield & complete forced-colors ButtonFace CSS', () => {
    expect(CAIRNS_CSS).not.toContain('!important');
    expect(CAIRNS_CSS).toContain('body.aw-clean .aw-panel.aw-p-cairns');
    expect(CAIRNS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-cairn-markers-layer');
    expect(CAIRNS_CSS).toContain('.aw-clean .aw-panel.aw-p-cairns');
    expect(CAIRNS_CSS).toContain('.aw-clean .aw-cairn-markers-layer');
    expect(CAIRNS_CSS).toContain('.aw-panel.aw-p-cairns[hidden]');
    expect(CAIRNS_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-cairn-dialog',
    );
    const fcBlock = CAIRNS_CSS.slice(CAIRNS_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('.aw-ui button.aw-cairn-marker:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-cairn-marker[data-kind="beacon"]');
    expect(fcBlock).toContain('background: ButtonFace;');
    expect(fcBlock).toContain('.aw-cairn-field select');
    expect(fcBlock).toContain('background: Field;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('caps oversized cairn arrays and strips C0/DEL/C1 control characters from text fields', () => {
    const ctrl = `${String.fromCharCode(0x00)}Cairn${String.fromCharCode(0x7f, 0x85)}One\n`;
    const detail = normalizeSignalCairnsPanelDetail({
      active: true,
      cairns: Array.from({ length: 270 }, (_, i) => ({
        id: `${String.fromCharCode(0x07)}c-${i}`,
        kind: 'trail',
        pos: { ts0: 0, s: i, u: 0, h: 0 },
        label: ctrl,
        author: ctrl,
        permalink: `https://arcward.app/r/a${String.fromCharCode(0x0a)}`,
      })),
      statusMessage: { kind: 'info', text: ctrl },
      arrivalPreview: { kind: 'beacon', label: ctrl },
    });
    expect(detail?.cairns).toHaveLength(256);
    expect(detail?.cairns?.[0]?.id).toBe('c-0');
    expect(detail?.cairns?.[0]?.label).toBe('CairnOne');
    expect(detail?.cairns?.[0]?.permalink).toBe('https://arcward.app/r/a');
    expect(detail?.statusMessage?.text).toBe('CairnOne');
    expect(detail?.arrivalPreview?.label).toBe('CairnOne');

    expect(
      normalizeSignalCairnsPanelDetail({ active: true, showTrigger: false })?.showTrigger,
    ).toBe(false);
    expect(
      normalizeSignalCairnsPanelDetail({ active: true, showTrigger: 'no' })?.showTrigger,
    ).toBeUndefined();
  });
});
