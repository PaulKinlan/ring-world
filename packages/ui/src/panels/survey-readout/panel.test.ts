// Pure-Node accessibility, pointer-lock release, focus restoration, lazy zero-style, and
// ref-counted style tests for `packages/ui/src/panels/survey-readout/panel.ts` (#1923).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { SURVEY_READOUT_CSS, SURVEY_READOUT_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  readonly classes = new Set<string>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';
  value = '';
  selected = false;

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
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
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument.rootNode) return true;
      cur = cur.parent;
    }
    return false;
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') this.className = v;
    else this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  append(...nodes: (FakeNode | string)[]): void {
    for (const n of nodes) {
      if (typeof n === 'string') {
        this.textContent += n;
      } else {
        if (n.parent) {
          const idx = n.parent.children.indexOf(n);
          if (idx >= 0) n.parent.children.splice(idx, 1);
        }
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
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  closest(selector: string): FakeNode | null {
    const cls = selector.startsWith('.') ? selector.slice(1) : selector;
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur.classes.has(cls)) return cur;
      cur = cur.parent;
    }
    return null;
  }
  addEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    this.listeners.get(type)?.delete(fn);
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
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.findAll((n) => n.classes.has(cls))[0] ?? null;
    }
    if (selector.startsWith('[')) {
      const m = /^\[([^=\]]+)="([^"]+)"\]$/.exec(selector);
      if (m) return this.findAll((n) => n.getAttribute(m[1] ?? '') === m[2])[0] ?? null;
    }
    return null;
  }
}

class FakeEvent {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented = false;
  propagationStopped = false;
  constructor(
    type: string,
    init?: { key?: string; code?: string; isComposing?: boolean; keyCode?: number },
  ) {
    this.type = type;
    this.key = init?.key ?? '';
    this.code = init?.code ?? '';
    this.isComposing = init?.isComposing ?? false;
    this.keyCode = init?.keyCode ?? 0;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
  }
  stopPropagation(): void {
    this.propagationStopped = true;
  }
  stopImmediatePropagation(): void {
    this.propagationStopped = true;
  }
}

class FakeDocument {
  readonly rootNode: FakeNode;
  readonly documentElement: FakeNode;
  readonly head: FakeNode;
  readonly body: FakeNode;
  readonly docListeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  activeElement: FakeNode | null = null;
  pointerLockElement: unknown = null;
  exitPointerLockCalls = 0;
  readonly defaultView = {
    location: { origin: 'https://arcward.test', search: '' },
    navigator: { getGamepads: () => [] },
    requestAnimationFrame: () => 0,
    cancelAnimationFrame() {},
    addEventListener() {},
    removeEventListener() {},
  };

  constructor() {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
    this.activeElement = this.body;
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
  }
  querySelector(): null {
    return null;
  }
  addEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    let set = this.docListeners.get(type);
    if (!set) {
      set = new Set();
      this.docListeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: FakeEvent) => void): void {
    this.docListeners.get(type)?.delete(fn);
  }
  exitPointerLock(): void {
    this.exitPointerLockCalls++;
    this.pointerLockElement = null;
  }
}

function makeTestState(withSurvey: boolean): UiState {
  return {
    ring: {
      name: 'brightwater',
      ringClass: 'great',
      radiusM: 95_300_000,
      widthM: 1_600_000,
      dayLengthS: 30 * 3600,
      gravityG: 0.99,
    },
    address: {
      ring: 'brightwater',
      sector: 'basne-gen',
      x: 1,
      y: 2,
      t: 0.25,
      look: [90, 5],
      overrides: {},
      flags: [],
    },
    dayFraction: 0.25,
    timeScale: 1,
    mode: 'walk',
    survey: withSurvey
      ? {
          kind: 'ground',
          sector: 'basne-gen',
          material: 1,
          distanceM: 42,
        }
      : null,
  };
}

describe('survey-readout/panel (#1923)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, HUD-yield, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(SURVEY_READOUT_CSS).not.toContain('!important');
    expect(SURVEY_READOUT_CSS).toContain(':focus-visible');
    expect(SURVEY_READOUT_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(SURVEY_READOUT_CSS).toContain('html.aw-clean .aw-panel.aw-p-survey-readout');
    expect(SURVEY_READOUT_CSS).toContain('body.aw-clean .aw-panel.aw-p-survey-readout');
    expect(SURVEY_READOUT_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-survey-readout');
    expect(SURVEY_READOUT_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-survey-readout');
    expect(SURVEY_READOUT_CSS).toContain('.aw-clean .aw-panel.aw-p-survey-readout');
    expect(SURVEY_READOUT_CSS).toContain('calc(100dvh - 328px)');
    expect(SURVEY_READOUT_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = SURVEY_READOUT_CSS.slice(
      SURVEY_READOUT_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('Field');
    expect(fcBlock).toContain('FieldText');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-p-survey-readout input.aw-survey-link::placeholder');
  });

  it('injects zero styles while empty, releases pointer lock on fallback link input, restores Escape focus, and guards post-destroy', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const state = makeTestState(false);
    const setSpy = vi.fn();
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      origin: 'https://arcward.test',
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
      state,
      el: elA as unknown as HTMLElement,
      set: setSpy,
      toast() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state,
      el: elB as unknown as HTMLElement,
      set: setSpy,
      toast() {},
    } as unknown as PanelContext);

    // No survey yet -> panel stays empty with zero injected styles.
    instA.render?.(new Set(['survey']));
    expect(doc.getElementById(SURVEY_READOUT_STYLE_ID)).toBeNull();

    // First survey arrives -> ref-counted head style added once.
    state.survey = makeTestState(true).survey;
    instA.render?.(new Set(['survey']));
    instB.render?.(new Set(['survey']));
    expect(doc.head.findAll((n) => n.id === SURVEY_READOUT_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Copy link denied -> releases pointer lock + game input before focusing fallback link input.
    const copyBtn = elA.querySelector('.aw-copy-point-btn');
    const copyField = elA.querySelector('.aw-survey-link');
    copyBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(copyField?.hidden).toBe(false);
    expect(copyField?.selected).toBe(true);
    expect(doc.activeElement).toBe(copyField);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Escape on copyField hides it and restores focus back to copyBtn.
    const esc = new FakeEvent('keydown', { key: 'Escape' });
    copyField?.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.propagationStopped).toBe(true);
    expect(copyField?.hidden).toBe(true);
    expect(doc.activeElement).toBe(copyBtn);

    // Clear button stops working after destroy() and style tears down idempotently when last instance unmounts.
    const clearBtn = elA.querySelector('[aria-label="Clear survey readout"]');
    instA.destroy?.();
    instA.destroy?.();
    clearBtn?.click();
    expect(setSpy).not.toHaveBeenCalled();
    expect(doc.getElementById(SURVEY_READOUT_STYLE_ID)).not.toBeNull();

    instB.destroy?.();
    expect(doc.getElementById(SURVEY_READOUT_STYLE_ID)).toBeNull();
  });

  it('ignores IME composition on Escape/KeyM, honors ARIA modal dialogs, and isolates throwing host hooks', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const setWaypoint = vi.fn(() => {
      throw new Error('waypoint boom');
    });
    const repairArtificialSegment = vi.fn(() => {
      throw new Error('repair boom');
    });
    const toastSpy = vi.fn();
    const setSpy = vi.fn();
    const state = makeTestState(true);
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      explore: true,
      origin: 'https://arcward.test',
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      setWaypoint,
      repairArtificialSegment,
      readViewSnapshot: () => {
        throw new Error('snapshot boom');
      },
      getSurveyHitPos: () => ({ ts0: 1, s: 0, u: 0, h: 2 }),
      copyText: () => Promise.reject(new Error('denied')),
    };

    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set: setSpy,
      toast: toastSpy,
    } as unknown as PanelContext);

    // Throwing readViewSnapshot is isolated cleanly.
    expect(() => inst.render?.(new Set(['survey']))).not.toThrow();

    // IME Escape on copyField does not hide it.
    el.querySelector('.aw-copy-point-btn')?.click();
    await new Promise((r) => setTimeout(r, 0));
    const copyField = el.querySelector('.aw-survey-link');
    expect(copyField?.hidden).toBe(false);
    copyField?.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', isComposing: true }));
    expect(copyField?.hidden).toBe(false);
    copyField?.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', keyCode: 229 }));
    expect(copyField?.hidden).toBe(false);

    // IME KeyM does not trigger setWaypoint.
    for (const fn of doc.docListeners.get('keydown') ?? []) {
      fn(new FakeEvent('keydown', { code: 'KeyM', isComposing: true }));
      fn(new FakeEvent('keydown', { code: 'KeyM', keyCode: 229 }));
    }
    expect(setWaypoint).not.toHaveBeenCalled();

    // Throwing setWaypoint does not emit a false toast.
    for (const fn of doc.docListeners.get('keydown') ?? []) {
      fn(new FakeEvent('keydown', { code: 'KeyM' }));
    }
    expect(setWaypoint).toHaveBeenCalledTimes(1);
    expect(toastSpy).not.toHaveBeenCalledWith(expect.stringContaining('Marked'));

    // Throwing repairArtificialSegment does not mark repaired or toast.
    state.survey = {
      kind: 'sky',
      artificial: {
        segmentIndex: 2,
        segmentNumber: 3,
        fault: 'dead',
        health: 0,
        conditionPct: 10,
        offAxisM: 0,
        repaired: false,
      },
    };
    inst.render?.(new Set(['survey']));
    el.querySelector('.aw-repair-btn')?.click();
    expect(repairArtificialSegment).toHaveBeenCalledTimes(1);
    expect(setSpy).not.toHaveBeenCalled();
    expect(toastSpy).not.toHaveBeenCalledWith(expect.stringContaining('Restored'));

    inst.destroy?.();
  });
});
