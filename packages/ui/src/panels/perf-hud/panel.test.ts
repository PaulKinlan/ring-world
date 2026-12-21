// Pure-Node accessibility, CSS, pointer-lock release on clipboard fallback, Escape restore, and
// ref-counted style tests for `packages/ui/src/panels/perf-hud/panel.ts` (#1955).
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UI_CSS } from '../../style.ts';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { PERF_HUD_CSS, PERF_HUD_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly classes = new Set<string>();
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';
  value = '';
  selected = false;
  width = 0;
  height = 0;
  clientWidth = 200;
  clientHeight = 60;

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
  get className(): string {
    return [...this.classes].join(' ');
  }
  set className(v: string) {
    this.classes.clear();
    for (const c of v.split(/\s+/).filter(Boolean)) this.classes.add(c);
  }
  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }
  get classList() {
    return {
      toggle: (cls: string, force?: boolean) => {
        if (force === undefined) {
          if (this.classes.has(cls)) this.classes.delete(cls);
          else this.classes.add(cls);
        } else if (force) this.classes.add(cls);
        else this.classes.delete(cls);
      },
    };
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') this.className = v;
    else this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  getContext = vi.fn((_type: string, _options?: CanvasRenderingContext2DSettings) => null);
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') this.textContent += n;
      else {
        n.parent = this;
        this.children.push(n);
      }
    }
  }
  insertBefore(node: FakeNode, ref: FakeNode | null): void {
    const idx = ref ? this.children.indexOf(ref) : -1;
    node.parent = this;
    if (idx < 0) this.children.push(node);
    else this.children.splice(idx, 0, node);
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
  dispatchEvent(ev: FakeEvent): boolean {
    for (const fn of this.listeners.get(ev.type) ?? []) fn(ev);
    return !ev.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent('click'));
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
  }
  select(): void {
    this.selected = true;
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
  querySelector(selector: string): FakeNode | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : selector;
    return this.findAll((n) => n.classes.has(cls))[0] ?? null;
  }
}

class FakeEvent {
  readonly type: string;
  readonly key: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented = false;
  propagationStopped = false;
  constructor(type: string, init?: { key?: string; isComposing?: boolean; keyCode?: number }) {
    this.type = type;
    this.key = init?.key ?? '';
    this.isComposing = Boolean(init?.isComposing);
    this.keyCode = init?.keyCode ?? 0;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  activeElement: FakeNode | null = null;
  pointerLockElement: unknown = null;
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

describe('perf-hud/panel (#1955)', () => {
  it('ships HUD layout with the conditional panel, not onboarding (#7234)', () => {
    for (const selector of ['.aw-hud-head', '.aw-hud-tier', '.aw-bar-row .aw-name']) {
      expect(UI_CSS).not.toContain(selector);
      expect(PERF_HUD_CSS).toContain(selector);
    }
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(PERF_HUD_CSS).not.toContain('!important');
    expect(PERF_HUD_CSS).toContain(':focus-visible');
    expect(PERF_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(PERF_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-perf-hud');
    expect(PERF_HUD_CSS).toContain('body.aw-clean .aw-panel.aw-p-perf-hud');
    expect(PERF_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-perf-hud');
    expect(PERF_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-perf-hud');
    expect(PERF_HUD_CSS).toContain('.aw-clean .aw-panel.aw-p-perf-hud');
    expect(PERF_HUD_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = PERF_HUD_CSS.slice(PERF_HUD_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Field');
    expect(fcBlock).toContain('FieldText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('stays zero-style when hidden, releases pointer lock on fallback copyBox open, restores Escape focus, and ref-counts styles', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    vi.stubGlobal('requestAnimationFrame', () => 1);
    vi.stubGlobal('cancelAnimationFrame', () => {});

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      copyText: () => Promise.reject(new Error('denied')),
      exitPointerLock,
      releaseGameInput,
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

    // Toggled panel stays style-free until revealed.
    expect(doc.getElementById(PERF_HUD_STYLE_ID)).toBeNull();

    const graph = elA.findAll((n) => n.tagName === 'CANVAS')[0];
    expect(graph?.getContext).not.toHaveBeenCalled();
    instA.setVisible?.(true);
    // The first request determines the canvas backing, including during warm-up (#7156).
    expect(graph?.getContext).toHaveBeenNthCalledWith(1, '2d', { willReadFrequently: true });
    instB.setVisible?.(true);
    expect(doc.head.findAll((n) => n.id === PERF_HUD_STYLE_ID)).toHaveLength(1);

    const copyBtn = elA.querySelector('.aw-hud-copy');
    const copyBox = elA.querySelector('.aw-link');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copyBox?.hidden).toBe(false);
    expect(copyBox?.selected).toBe(true);
    expect(doc.activeElement).toBe(copyBox);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // IME composition (isComposing / keyCode 229) must not dismiss copyBox on Escape.
    copyBox?.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', isComposing: true }));
    expect(copyBox?.hidden).toBe(false);
    copyBox?.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', keyCode: 229 }));
    expect(copyBox?.hidden).toBe(false);

    const esc = new FakeEvent('keydown', { key: 'Escape' });
    copyBox?.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.propagationStopped).toBe(true);
    expect(copyBox?.hidden).toBe(true);
    expect(doc.activeElement).toBe(copyBtn);

    // Non-array records never crash even when a metric row is selected.
    instA.records?.([
      { t: 1000, th: 'render', k: 'hist', n: 'gpu.sky', count: 1, p50: 1, p95: 2, p99: 2, max: 2 },
    ]);
    instA.render?.(new Set());
    const rowBtn = elA.findAll((n) => n.classes.has('aw-bar-row'))[0];
    rowBtn?.click();
    expect(() => instA.records?.(null as unknown as never[])).not.toThrow();

    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(PERF_HUD_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(PERF_HUD_STYLE_ID)).toBeNull();
  });
});
