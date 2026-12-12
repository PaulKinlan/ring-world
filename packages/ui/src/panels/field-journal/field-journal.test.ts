import { describe, expect, it } from 'vitest';
import panel, { FIELD_JOURNAL_CSS } from './panel.ts';
import {
  FIELD_JOURNAL_ACTION_EVENT,
  FIELD_JOURNAL_EVENT,
  FIELD_JOURNAL_READY_EVENT,
  FIELD_JOURNAL_ROW_NOTE_EVENT,
  formatJournalDistance,
  MAX_JOURNAL_ENTRIES,
  MAX_JOURNAL_NOTE_LEN,
  MAX_JOURNAL_TEXT_LEN,
  normalizeFieldJournalDetail,
  sanitizeJournalNote,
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
      new Set([
        FIELD_JOURNAL_EVENT,
        FIELD_JOURNAL_READY_EVENT,
        FIELD_JOURNAL_ACTION_EVENT,
        FIELD_JOURNAL_ROW_NOTE_EVENT,
      ]).size,
    ).toBe(4);
    for (const k of UI_JOURNAL_LOG_KINDS)
      expect(UI_JOURNAL_KIND_LABELS[k].length).toBeGreaterThan(0);
    expect(UI_JOURNAL_KIND_LABELS.lap).toBe('Lap');
    expect(UI_JOURNAL_KIND_LABELS.journey).toBe('Journey');
    expect(UI_JOURNAL_LOG_KINDS).not.toContain('province');
    expect(UI_JOURNAL_LOG_KINDS).not.toContain('lap');
    expect(UI_JOURNAL_LOG_KINDS).not.toContain('journey');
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

    const withLap = normalizeFieldJournalDetail({
      active: true,
      entries: [
        {
          id: 'j-lap-1',
          seq: 1,
          kind: 'lap',
          addressLabel: '/r/amber-hollow/tavu/0,0',
          distanceM: 20_480,
          pinned: true,
        },
      ],
    });
    expect(withLap?.entries).toHaveLength(1);
    expect(withLap?.entries?.[0]?.kind).toBe('lap');
    expect(withLap?.entries?.[0]?.pinned).toBe(true);

    const withJourney = normalizeFieldJournalDetail({
      active: true,
      entries: [
        {
          id: 'j-jou-1',
          seq: 2,
          kind: 'journey',
          addressLabel: '/r/amber-hollow/tavu/0,0',
          elevationM: 12,
          pinned: true,
        },
      ],
    });
    expect(withJourney?.entries).toHaveLength(1);
    expect(withJourney?.entries?.[0]?.kind).toBe('journey');
    expect(withJourney?.entries?.[0]?.pinned).toBe(true);
  });

  it('does not steal focus onto the Journal button when openDialog:false arrives while closed', () => {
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
      addEventListener: target.addEventListener.bind(target),
      removeEventListener: target.removeEventListener.bind(target),
      dispatchEvent: target.dispatchEvent.bind(target),
    } as unknown as Document;

    const host = makeEl('div');
    host.ownerDocument = stubDoc;
    const origCustomEvent = globalThis.CustomEvent;
    const origDocument = globalThis.document;
    globalThis.document = stubDoc;
    try {
      const handle = panel.mount({
        el: host as unknown as HTMLElement,
        api: {},
      } as unknown as Parameters<typeof panel.mount>[0]);

      stubDoc.dispatchEvent(
        new origCustomEvent(FIELD_JOURNAL_EVENT, {
          detail: { active: true, openDialog: false, entries: [] },
        }),
      );
      stubDoc.dispatchEvent(
        new origCustomEvent(FIELD_JOURNAL_EVENT, { detail: { active: false } }),
      );
      expect(focusCalls).toHaveLength(0);

      stubDoc.dispatchEvent(
        new origCustomEvent(FIELD_JOURNAL_EVENT, {
          detail: { active: true, openDialog: true, entries: [] },
        }),
      );
      stubDoc.dispatchEvent(
        new origCustomEvent(FIELD_JOURNAL_EVENT, {
          detail: { active: true, openDialog: false, entries: [] },
        }),
      );
      expect(focusCalls.length).toBeGreaterThanOrEqual(1);
      handle.destroy?.();
    } finally {
      globalThis.document = origDocument;
    }
  });

  it('ships zero-!important, WCAG AA hover contrast, Clean View, #3053/#3088 HUD-yield & forced-colors CSS', () => {
    expect(FIELD_JOURNAL_CSS).not.toContain('!important');
    expect(FIELD_JOURNAL_CSS).not.toContain('#0284c7');
    expect(FIELD_JOURNAL_CSS).toContain('background: #075985;');
    expect(FIELD_JOURNAL_CSS).toContain('background: #0369a1;');
    expect(FIELD_JOURNAL_CSS).toContain('body.aw-clean .aw-p-field-journal');
    expect(FIELD_JOURNAL_CSS).toContain(
      ':where(body:has(.aw-oneill-pill:not([hidden])):has(.aw-first-light:not([hidden]))) dialog.aw-journal-dialog',
    );
    const fcBlock = FIELD_JOURNAL_CSS.slice(
      FIELD_JOURNAL_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('.aw-ui button.aw-journal-open-btn:hover');
    expect(fcBlock).toContain('.aw-ui button.aw-journal-chip[aria-pressed="true"]:hover');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('guards formatJournalDistance rounding/overflow, blocks prototype-inherited fields, caps entries/text, strips control chars & ships 5th Clean View + ref-counted style', () => {
    expect(formatJournalDistance(999.4)).toBe('999 m');
    expect(formatJournalDistance(999.6)).toBe('1.0 km');
    expect(formatJournalDistance(9_949)).toBe('9.9 km');
    expect(formatJournalDistance(9_999.9)).toBe('10 km');
    expect(formatJournalDistance(1e308)).toBe('1000000 km');

    const protoDetail = Object.create({
      active: true,
      openDialog: true,
      entries: [{ id: 'inherited', kind: 'survey' }],
      summary: { ringLabel: 'Inherited Ring', totalEntries: 9 },
      status: { kind: 'error', text: 'Inherited Error' },
    });
    const cleanProto = normalizeFieldJournalDetail(protoDetail);
    expect(cleanProto).toEqual({
      active: false,
      openDialog: undefined,
      entries: undefined,
      summary: undefined,
      status: undefined,
    });

    const protoEntry = Object.create({
      id: 'proto-id',
      kind: 'survey',
      addressLabel: 'Proto Site',
      pinned: true,
    });
    const overEntries = [
      protoEntry,
      ...Array.from({ length: MAX_JOURNAL_ENTRIES + 12 }, (_, i) => ({
        id: `e-${i}\u0007\u001b`,
        kind: 'survey',
        addressLabel: `Site\u0000 ${'A'.repeat(MAX_JOURNAL_TEXT_LEN + 20)}`,
        sectorCode: 'sec\u007f01',
      })),
    ];
    const capped = normalizeFieldJournalDetail({
      active: true,
      entries: overEntries,
      summary: { ringLabel: `Ring\u0000\u009b ${'X'.repeat(MAX_JOURNAL_TEXT_LEN + 10)}` },
      status: { kind: 'ok', text: `Saved\u0008 ${'Y'.repeat(MAX_JOURNAL_TEXT_LEN + 10)}` },
    });
    expect(capped?.entries).toHaveLength(MAX_JOURNAL_ENTRIES);
    expect(capped?.entries?.[0]?.id).toBe('e-0');
    expect(capped?.entries?.[0]?.addressLabel.length).toBe(MAX_JOURNAL_TEXT_LEN);
    expect(capped?.entries?.[0]?.addressLabel).not.toContain('\u0000');
    expect(capped?.entries?.[0]?.sectorCode).toBe('sec01');
    expect(capped?.summary?.ringLabel.length).toBe(MAX_JOURNAL_TEXT_LEN);
    expect(capped?.status?.text.length).toBe(MAX_JOURNAL_TEXT_LEN);

    expect(FIELD_JOURNAL_CSS).toContain('.aw-clean .aw-p-field-journal');
    expect(FIELD_JOURNAL_CSS).toContain('.aw-journal-note');
    expect(FIELD_JOURNAL_CSS).toContain('width: min(680px, calc(100dvw - 24px));');

    // Transient generated entry notes (#5061): preserves multi-sentence text up to MAX_JOURNAL_NOTE_LEN,
    // strips control characters, ignores empty/non-string/inherited notes.
    expect(sanitizeJournalNote(null)).toBe('');
    expect(sanitizeJournalNote('   \u0000  ')).toBe('');
    const longNote = `Note\u0007 ${'B'.repeat(MAX_JOURNAL_NOTE_LEN + 25)}`;
    expect(sanitizeJournalNote(longNote).length).toBe(MAX_JOURNAL_NOTE_LEN);
    expect(sanitizeJournalNote(longNote)).not.toContain('\u0007');
    const noteProto = Object.assign(Object.create({ note: 'inherited note' }), {
      id: 'p-1',
      kind: 'postcard',
    });
    const normNotes = normalizeFieldJournalDetail({
      active: true,
      entries: [
        noteProto,
        { id: 'p-2', kind: 'postcard', note: '  Clear dusk\u0000 by the arch.  ' },
      ],
    });
    expect(normNotes?.entries?.[0]?.note).toBeUndefined();
    expect(normNotes?.entries?.[1]?.note).toBe('Clear dusk by the arch.');

    // Panel rendering isolates throwing FIELD_JOURNAL_ROW_NOTE_EVENT dispatchers.
    const origDoc = globalThis.document;
    try {
      const target = new EventTarget();
      const mkNode = (tag: string) => {
        const node: Record<string, unknown> = {
          tagName: tag.toUpperCase(),
          style: {},
          dataset: {},
          children: [] as unknown[],
          className: '',
          textContent: '',
          hidden: false,
          open: false,
          setAttribute() {},
          hasAttribute: () => false,
          removeAttribute() {},
          addEventListener() {},
          append(...kids: unknown[]) {
            (this.children as unknown[]).push(...kids);
          },
          replaceChildren(...kids: unknown[]) {
            this.children = [...kids];
          },
          focus() {},
          showModal() {
            this.open = true;
          },
          close() {
            this.open = false;
          },
        };
        return node;
      };
      const stubDoc = {
        activeElement: null,
        body: { append() {} },
        head: { append() {} },
        contains: () => false,
        getElementById: () => null,
        createElement: (tag: string) => mkNode(tag),
        addEventListener: target.addEventListener.bind(target),
        removeEventListener: target.removeEventListener.bind(target),
        dispatchEvent(ev: Event) {
          if (ev.type === FIELD_JOURNAL_ROW_NOTE_EVENT) throw new Error('row note dispatch boom');
          return target.dispatchEvent(ev);
        },
      };
      globalThis.document = stubDoc as unknown as Document;
      const rootEl = mkNode('section');
      rootEl.ownerDocument = stubDoc;
      const handle = panel.mount({
        el: rootEl as unknown as HTMLElement,
        api: { getOverlayMode: () => 'full' },
      } as never);
      expect(() =>
        target.dispatchEvent(
          new CustomEvent(FIELD_JOURNAL_EVENT, {
            detail: {
              active: true,
              openDialog: true,
              entries: [{ id: 'p-1', kind: 'postcard' }],
            },
          }),
        ),
      ).not.toThrow();
      target.dispatchEvent(
        new CustomEvent(FIELD_JOURNAL_EVENT, {
          detail: { active: true, showTrigger: false, openDialog: false },
        }),
      );
      expect(rootEl.hidden).toBe(true);
      target.dispatchEvent(
        new CustomEvent(FIELD_JOURNAL_EVENT, {
          detail: { active: true, showTrigger: false, openDialog: true },
        }),
      );
      expect(rootEl.hidden).toBe(false);
      handle.destroy?.();
    } finally {
      globalThis.document = origDoc;
    }
  });
});
