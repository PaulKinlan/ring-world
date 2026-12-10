// Pure-Node accessibility, CSS, ref-counted lazy style, and teardown tests for
// `packages/ui/src/panels/errors/panel.ts` (#1955).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, {
  ERRORS_CSS,
  ERRORS_KEPT,
  ERRORS_STYLE_ID,
  MAX_ERROR_MSG_LEN,
  MAX_ERROR_THREAD_LEN,
  normalizeErrorRecord,
} from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<() => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }
  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.attrs.set('id', v);
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument.rootNode) return true;
      cur = cur.parent;
    }
    return false;
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') this.textContent += n;
      else {
        if (n.parent) {
          const i = n.parent.children.indexOf(n);
          if (i >= 0) n.parent.children.splice(i, 1);
        }
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    if (nodes.length > 0) this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  addEventListener(type: string, fn: () => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn();
  }
  findAll(pred: (n: FakeNode) => boolean): FakeNode[] {
    const out: FakeNode[] = [];
    const visit = (n: FakeNode) => {
      if (pred(n)) out.push(n);
      for (const c of n.children) visit(c);
    };
    visit(this);
    return out;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  constructor() {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
}

const BASE_STATE: UiState = {
  ring: {
    name: 'amber-reach',
    ringClass: 'great',
    radiusM: 95_300_000,
    widthM: 1_600_000,
    dayLengthS: 30 * 3600,
    gravityG: 0.99,
  },
  address: { ring: 'amber-reach', overrides: {}, look: [0, 0], flags: [] },
  dayFraction: 0.25,
  timeScale: 1,
  mode: 'walk',
  survey: null,
};

describe('errors/panel (#1955)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and forced-colors CSS rules', () => {
    expect(ERRORS_CSS).not.toContain('!important');
    expect(ERRORS_CSS).toContain(':focus-visible');
    expect(ERRORS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(ERRORS_CSS).toContain('html.aw-clean .aw-panel.aw-p-errors');
    expect(ERRORS_CSS).toContain('body.aw-clean .aw-panel.aw-p-errors');
    expect(ERRORS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-errors');
    expect(ERRORS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-errors');
    expect(ERRORS_CSS).toContain('.aw-clean .aw-panel.aw-p-errors');
    expect(ERRORS_CSS).toContain('overflow-wrap: anywhere');
    expect(ERRORS_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = ERRORS_CSS.slice(ERRORS_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('injects zero styles when empty, ref-counts when errors arrive, and releases on Clear / destroy()', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: true,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };
    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api,
      state: BASE_STATE,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state: BASE_STATE,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    instA.render?.(new Set());
    expect(doc.getElementById(ERRORS_STYLE_ID)).toBeNull();
    expect(elA.children).toHaveLength(0);

    instA.records?.([{ t: 0, th: 'sim', k: 'error', msg: 'boom' }]);
    instA.render?.(new Set());
    instB.records?.([{ t: 0, th: 'sim', k: 'error', msg: 'boom2' }]);
    instB.render?.(new Set());
    expect(doc.head.findAll((n) => n.id === ERRORS_STYLE_ID)).toHaveLength(1);

    const clearBtn = elA.findAll((n) => n.tagName === 'BUTTON')[0];
    clearBtn?.click();
    instA.render?.(new Set());
    expect(elA.children).toHaveLength(0);
    expect(doc.getElementById(ERRORS_STYLE_ID)).not.toBeNull();

    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(ERRORS_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(ERRORS_STYLE_ID)).toBeNull();
  });

  it('sanitizes malformed/prototype/oversized error records and bounds retained entries', () => {
    expect(normalizeErrorRecord(null)).toBeNull();
    expect(normalizeErrorRecord([])).toBeNull();
    expect(
      normalizeErrorRecord(Object.create({ k: 'error', th: 'sim', msg: 'leaked' })),
    ).toBeNull();

    const inheritedFields = Object.assign(Object.create({ th: 'proto', msg: 'proto-msg' }), {
      k: 'error',
    });
    expect(normalizeErrorRecord(inheritedFields)).toEqual({
      th: 'unknown',
      msg: 'Unknown error',
    });

    const sanitized = normalizeErrorRecord({
      k: 'error',
      th: ` \u0007sim\t${'x'.repeat(MAX_ERROR_THREAD_LEN + 20)} `,
      msg: `line1\n\u001b[31mboom\u007f${'y'.repeat(MAX_ERROR_MSG_LEN + 50)}`,
    });
    expect(sanitized).not.toBeNull();
    expect(sanitized?.th.length).toBeLessThanOrEqual(MAX_ERROR_THREAD_LEN);
    expect(sanitized?.msg.length).toBeLessThanOrEqual(MAX_ERROR_MSG_LEN);
    expect(sanitized?.th).not.toContain('\u0007');
    expect(sanitized?.msg).not.toContain('\u001b');
    expect(sanitized?.msg).not.toContain('\u007f');

    // Surrogate-pair truncation avoids splitting a high surrogate at MAX_ERROR_THREAD_LEN.
    const emojiTh = normalizeErrorRecord({
      k: 'error',
      th: `${'a'.repeat(MAX_ERROR_THREAD_LEN - 1)}🪐tail`,
      msg: 'ok',
    });
    expect(emojiTh?.th.length).toBe(MAX_ERROR_THREAD_LEN - 1);

    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api: {
        presets: [],
        initial: BASE_STATE,
        dev: true,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      state: BASE_STATE,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    // Non-array input and malformed entries never throw.
    expect(() => inst.records?.(null as unknown as never[])).not.toThrow();
    const batch = [
      null,
      [],
      Object.create({ k: 'error', th: 'bad', msg: 'bad' }),
      ...Array.from({ length: ERRORS_KEPT + 10 }, (_, i) => ({
        t: i,
        th: 'render',
        k: 'error',
        msg: `err-${i}`,
      })),
    ];
    inst.records?.(batch as unknown as never[]);
    inst.render?.(new Set());

    const items = el.findAll((n) => n.tagName === 'LI');
    expect(items).toHaveLength(ERRORS_KEPT);
    const heading = el.findAll((n) => n.tagName === 'H2')[0];
    expect(heading?.textContent).toBe(`${ERRORS_KEPT + 10} errors`);

    inst.destroy?.();
  });
});
