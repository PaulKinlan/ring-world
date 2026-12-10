// Pure-Node accessibility, CSS, ref-counted style, and lifecycle teardown tests for
// `packages/ui/src/panels/controls-hint/panel.ts` (#1955).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, {
  CONTROLS_HINT_CSS,
  CONTROLS_HINT_STYLE_ID,
  HINTS_DISMISSED_KEY,
  MAX_DISMISSED_STORAGE_CHARS,
  parseDismissedHints,
} from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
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
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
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
  prepend(...nodes: FakeNode[]): void {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (!n) continue;
      n.parent = this;
      this.children.unshift(n);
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
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  click(): void {
    for (const fn of this.listeners.get('click') ?? []) fn({});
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
  readonly defaultView = {
    location: { search: '' },
    innerWidth: 1280,
    innerHeight: 720,
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
  };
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

describe('controls-hint/panel (#1955)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and forced-colors CSS rules', () => {
    expect(CONTROLS_HINT_CSS).not.toContain('!important');
    expect(CONTROLS_HINT_CSS).toContain(':focus-visible');
    expect(CONTROLS_HINT_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(CONTROLS_HINT_CSS).toContain('html.aw-clean .aw-panel.aw-p-controls-hint');
    expect(CONTROLS_HINT_CSS).toContain('body.aw-clean .aw-panel.aw-p-controls-hint');
    expect(CONTROLS_HINT_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-controls-hint');
    expect(CONTROLS_HINT_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-controls-hint');
    expect(CONTROLS_HINT_CSS).toContain('.aw-clean .aw-panel.aw-p-controls-hint');
    expect(CONTROLS_HINT_CSS).toContain('overflow-wrap: anywhere');
    expect(CONTROLS_HINT_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = CONTROLS_HINT_CSS.slice(
      CONTROLS_HINT_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('ref-counts head styles with zero inline <style>, cleans up on dismiss-all and idempotent destroy()', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const store = new Map<string, string>();
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
      },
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

    expect(doc.head.findAll((n) => n.id === CONTROLS_HINT_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Dismissing all hints clears children cleanly and decrements style ref-count.
    const hideAll = elA.findAll((n) => n.getAttribute('data-action') === 'dismiss-all')[0];
    hideAll?.click();
    expect(elA.hidden).toBe(true);
    expect(elA.children).toHaveLength(0);
    expect(doc.getElementById(CONTROLS_HINT_STYLE_ID)).not.toBeNull();

    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(CONTROLS_HINT_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(CONTROLS_HINT_STYLE_ID)).toBeNull();
  });

  it('allow-lists dismissed hint IDs, rejects oversized storage payloads, and isolates throwing matchMedia', () => {
    expect([...parseDismissedHints('look-up, bogus, __proto__, move , look-up')]).toEqual([
      'look-up',
      'move',
    ]);
    expect([...parseDismissedHints(null)]).toEqual([]);
    expect([...parseDismissedHints('x'.repeat(MAX_DISMISSED_STORAGE_CHARS + 10))]).toEqual([]);

    const doc = new FakeDocument();
    doc.defaultView.matchMedia = () => {
      throw new Error('matchMedia blocked');
    };
    vi.stubGlobal('document', doc as unknown as Document);

    const store = new Map<string, string>([[HINTS_DISMISSED_KEY, 'look-up,unknown-garbage']]);
    const el = doc.createElement('section');
    doc.body.append(el);

    const inst = panel.mount({
      api: {
        presets: [],
        initial: BASE_STATE,
        dev: false,
        mobileLayout: true,
        storage: {
          getItem: (k: string) => store.get(k) ?? null,
          setItem: (k: string, v: string) => void store.set(k, v),
        },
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

    // Dismissing the next hint writes back only allow-listed IDs (drops unknown-garbage).
    const dismiss = el.findAll((n) => n.getAttribute('data-action') === 'dismiss')[0];
    dismiss?.click();
    expect(store.get(HINTS_DISMISSED_KEY)).toBe('look-up,move');

    expect(() => inst.destroy?.()).not.toThrow();
    expect(doc.getElementById(CONTROLS_HINT_STYLE_ID)).toBeNull();
  });

  it('surfaces Options Drawer (Alt+Shift+,), Open/Closed/3-Land 3-Window presets, and Sound & Captions discovery hints in both fresh and shared flows', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const store = new Map<string, string>();
    const makeApi = (arrival: 'fresh' | 'shared', mobileLayout = false): UiApi => ({
      presets: [],
      initial: BASE_STATE,
      dev: false,
      arrival,
      mobileLayout,
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
      },
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    });

    const elFresh = doc.createElement('section');
    doc.body.append(elFresh);
    const freshInst = panel.mount({
      api: makeApi('fresh'),
      state: BASE_STATE,
      el: elFresh as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    const textOf = (node: FakeNode) =>
      node.findAll((n) => n.attrs.get('class') === 'aw-hint-text')[0]?.textContent ?? '';
    const dismissOf = (node: FakeNode) =>
      node.findAll((n) => n.getAttribute('data-action') === 'dismiss')[0];

    expect(textOf(elFresh)).toContain('Look up');
    dismissOf(elFresh)?.click();
    expect(textOf(elFresh)).toContain('W A S D');
    dismissOf(elFresh)?.click();
    const thirdText = textOf(elFresh);
    expect(thirdText).toContain('survey');
    expect(thirdText).toContain('Alt+Shift+,');
    expect(thirdText).toContain('Options');
    expect(thirdText).toContain('Open Ring / Closed Habitat / 3-Land 3-Window');
    expect(thirdText).toContain('Sound & Captions');
    freshInst.destroy?.();

    const elShared = doc.createElement('section');
    doc.body.append(elShared);
    const sharedInst = panel.mount({
      api: makeApi('shared'),
      state: BASE_STATE,
      el: elShared as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);
    const sharedText = textOf(elShared);
    expect(sharedText).toContain('Alt+Shift+,');
    expect(sharedText).toContain('Open Ring / Closed Habitat / 3-Land 3-Window');
    expect(sharedText).toContain('Sound & Captions');
    sharedInst.destroy?.();
  });
});
