import { describe, expect, it } from 'vitest';
import { mountScriptDecoderPanel, SCRIPT_DECODER_CSS } from './panel.ts';
import { buildGlyphArcPath, renderGlyphSvg } from './svg.ts';
import {
  formatScriptBearing,
  formatScriptHistoryAge,
  MAX_SCRIPT_DECODER_TEXT_LEN,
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
    expect(formatScriptHistoryAge(Number.NaN)).toBe('Present');
    expect(formatScriptHistoryAge(-0)).toBe('Present');
    expect(formatScriptBearing('spinward', 1200)).toBe('Spinward · 1,200 km');
    expect(formatScriptBearing('local', 0)).toBe('Local site');
    expect(formatScriptBearing('spinward', Number.NaN)).toBe('Local site');
    expect(formatScriptBearing('__proto__' as 'spinward', 1200)).toBe('Local site');
  });

  it('rejects array payloads and renders fallback SVG diamond for malformed strokes', () => {
    expect(normalizeScriptDecoderDetail([])).toBeNull();
    const norm = normalizeScriptDecoderDetail({
      active: true,
      ageBillionsY: -0,
      glyphs: [[], { concept: '__proto__' }],
      inscriptions: [
        [],
        { siteId: 's1', tokens: [[]], bearing: '__proto__', distanceKm: Number.NaN },
      ],
      events: [[], { id: 'e1', headline: 'h', concept: 'water', yearsAgoB: -0 }],
    });
    expect(Object.is(norm?.ageBillionsY, 0)).toBe(true);
    expect(norm?.glyphs).toEqual([]);
    expect(norm?.inscriptions?.[0]?.bearing).toBe('local');
    expect(norm?.inscriptions?.[0]?.distanceKm).toBe(0);
    expect(Object.is(norm?.events?.[0]?.yearsAgoB, 0)).toBe(true);

    const created: { tag: string; attrs: Record<string, string> }[] = [];
    const stubDoc = {
      createElementNS(_ns: string, tag: string) {
        const attrs: Record<string, string> = {};
        const node = {
          tag,
          attrs,
          setAttribute(k: string, v: string) {
            attrs[k] = v;
          },
          append() {},
        };
        created.push(node);
        return node;
      },
    } as unknown as Document;

    renderGlyphSvg(stubDoc, null as unknown as [], { sizePx: Number.NaN });
    expect(created[0]?.tag).toBe('svg');
    expect(created[0]?.attrs.width).toBeUndefined();
    expect(created.some((n) => n.tag === 'polygon')).toBe(true);
  });

  it('does not steal focus onto the Script button when openDialog:false arrives while closed', () => {
    const focusCalls: string[] = [];
    const makeEl = (tag: string): Record<string, unknown> => {
      const attrs = new Map<string, string>();
      const classes = new Set<string>();
      const el: Record<string, unknown> = {
        tagName: tag.toUpperCase(),
        hidden: false,
        textContent: '',
        id: '',
        type: '',
        dataset: {} as Record<string, string>,
        style: {} as Record<string, string>,
        open: false,
        classList: {
          add: (...c: string[]) => {
            for (const x of c) classes.add(x);
          },
          contains: (c: string) => classes.has(c),
        },
        getAttribute: (k: string) => attrs.get(k) ?? null,
        setAttribute: (k: string, v: string) => {
          attrs.set(k, v);
          if (k === 'open') el.open = true;
        },
        hasAttribute: (k: string) => attrs.has(k),
        removeAttribute: (k: string) => {
          attrs.delete(k);
          if (k === 'open') el.open = false;
        },
        addEventListener: () => {},
        removeEventListener: () => {},
        append: () => {},
        replaceChildren: () => {},
        focus: () => focusCalls.push(String(attrs.get('class') || el.tagName)),
      };
      if (tag === 'dialog') {
        el.showModal = () => {
          attrs.set('open', '');
          el.open = true;
        };
        el.close = () => {
          attrs.delete('open');
          el.open = false;
        };
      }
      return el;
    };

    const target = new EventTarget();
    const head = makeEl('head');
    const stubDoc = {
      head,
      documentElement: makeEl('html'),
      activeElement: null,
      contains: () => false,
      getElementById: () => null,
      createElement: (tag: string) => makeEl(tag),
      createElementNS: (_ns: string, tag: string) => makeEl(tag),
      createTextNode: (t: string) => ({ nodeType: 3, textContent: t }),
      createDocumentFragment: () => makeEl('fragment'),
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    } as unknown as Document;

    const host = makeEl('div');
    host.ownerDocument = stubDoc;
    const origDocument = globalThis.document;
    globalThis.document = stubDoc;
    try {
      const handle = mountScriptDecoderPanel(host as unknown as HTMLElement);

      handle.applySnapshot({ active: true, openDialog: false, glyphs: [] });
      handle.applySnapshot({ active: false });
      expect(focusCalls).toHaveLength(0);

      handle.applySnapshot({ active: true, openDialog: true, glyphs: [] });
      handle.applySnapshot({ active: true, openDialog: false, glyphs: [] });
      expect(focusCalls.length).toBeGreaterThanOrEqual(1);
      handle.destroy();
    } finally {
      globalThis.document = origDocument;
    }
  });

  it('ships zero-!important Clean View, #3053/#3088 HUD-yield & forced-colors hover/pressed specificity CSS', () => {
    expect(SCRIPT_DECODER_CSS).not.toContain('!important');
    expect(SCRIPT_DECODER_CSS).toContain('body.aw-clean .aw-panel.aw-p-script-decoder');
    expect(SCRIPT_DECODER_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-decoder-dialog',
    );
    const fcBlock = SCRIPT_DECODER_CSS.slice(
      SCRIPT_DECODER_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-decoder-open:hover:not(:disabled)');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-decoder-tab[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-ui button.aw-decoder-card[data-decoded="true"]');
    expect(fcBlock).toContain('button.aw-decoder-open:focus-visible');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('fixes formatScriptHistoryAge rounding/overflow, blocks prototype-inherited fields, strips control chars & ships 5th Clean View + 100dvw clamp', () => {
    expect(formatScriptHistoryAge(0.9994)).toBe('999 Ma ago');
    expect(formatScriptHistoryAge(0.9996)).toBe('1.00 Ga ago');
    expect(formatScriptHistoryAge(1e308)).toBe('1000000.00 Ga ago');
    expect(formatScriptBearing('spinward', 1e308)).toBe('Spinward · 1,000,000,000,000 km');

    const protoDetail = Object.create({
      active: true,
      openDialog: true,
      ringLabel: 'Inherited Ring',
      styleFamily: 'lattice',
      ageBillionsY: 2.5,
      glyphs: [{ concept: 'water', decoded: true, sightings: 5, strokes: [] }],
      inscriptions: [{ siteId: 'proto-site', tokens: [] }],
      events: [{ id: 'ev-proto', headline: 'Proto', concept: 'water', yearsAgoB: 1 }],
    });
    expect(normalizeScriptDecoderDetail(protoDetail)).toEqual({
      active: false,
      openDialog: undefined,
      ringLabel: undefined,
      styleFamily: undefined,
      ageBillionsY: undefined,
      glyphs: undefined,
      inscriptions: undefined,
      events: undefined,
    });

    const cleaned = normalizeScriptDecoderDetail({
      active: true,
      ringLabel: `Amber\u0007\u001b ${'R'.repeat(60)}`,
      glyphs: [
        {
          concept: 'water',
          decoded: true,
          sightings: 3,
          signature: 'sig\u0000\u007f01',
          strokes: [{ kind: 'arc', cx: 0.5, cy: 0.5, r: 0.3, startRad: -0, endRad: -0 }],
        },
      ],
      inscriptions: [
        {
          siteId: 'site\u0008-1',
          targetKind: 'station\u009b',
          bearing: 'spinward',
          distanceKm: -0,
          tokens: [],
        },
      ],
      events: [
        {
          id: 'ev\u0000-1',
          yearsAgoB: 1.5,
          headline: `Epoch\u0007 ${'H'.repeat(MAX_SCRIPT_DECODER_TEXT_LEN + 20)}`,
          concept: 'water',
        },
      ],
    });
    expect(cleaned?.ringLabel?.length).toBe(48);
    expect(cleaned?.ringLabel).not.toContain('\u0007');
    expect(cleaned?.glyphs?.[0]?.signature).toBe('sig01');
    const arc = cleaned?.glyphs?.[0]?.strokes[0];
    expect(arc?.kind === 'arc' && Object.is(arc.startRad, 0)).toBe(true);
    expect(cleaned?.inscriptions?.[0]?.siteId).toBe('site-1');
    expect(cleaned?.inscriptions?.[0]?.targetKind).toBe('station');
    expect(Object.is(cleaned?.inscriptions?.[0]?.distanceKm, 0)).toBe(true);
    expect(cleaned?.events?.[0]?.id).toBe('ev-1');
    expect(cleaned?.events?.[0]?.headline.length).toBe(MAX_SCRIPT_DECODER_TEXT_LEN);

    expect(SCRIPT_DECODER_CSS).toContain('.aw-clean .aw-panel.aw-p-script-decoder');
    expect(SCRIPT_DECODER_CSS).toContain('width: min(720px, calc(100dvw - 24px));');
  });
});
