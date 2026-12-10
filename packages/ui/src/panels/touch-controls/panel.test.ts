// Pure-Node accessibility CSS, ref-counted head style, matchMedia, and stick bounds tests for
// `packages/ui/src/panels/touch-controls/panel.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState, UiTouchStick } from '../../types.ts';
import panel, {
  MAX_STICK_RADIUS_PX,
  TOUCH_CONTROLS_CSS,
  TOUCH_CONTROLS_STYLE_ID,
} from './panel.ts';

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
  get classList() {
    return {
      add: (...t: string[]) => t.forEach((x) => void this.classes.add(x)),
      remove: (...t: string[]) => t.forEach((x) => void this.classes.delete(x)),
      toggle: (x: string, force?: boolean) => {
        if (force === undefined ? !this.classes.has(x) : force) this.classes.add(x);
        else this.classes.delete(x);
      },
      contains: (x: string) => this.classes.has(x),
    };
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') {
      this.classes.clear();
      for (const c of v.split(/\s+/).filter(Boolean)) this.classes.add(c);
    } else {
      this.attrs.set(k, v);
    }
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
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
  }
  closest(): FakeNode | null {
    return null;
  }
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
  }
  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    this.listeners.get(type)?.delete(fn);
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
    matchMedia: (): MediaQueryList => {
      throw new Error('matchMedia unavailable');
    },
    addEventListener() {},
    removeEventListener() {},
    setTimeout: () => 0,
    clearTimeout() {},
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
  addEventListener() {}
  removeEventListener() {}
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

describe('touch-controls/panel CSS hygiene & hardening', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, 5-selector Clean View, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(TOUCH_CONTROLS_CSS).not.toContain('!important');
    expect(TOUCH_CONTROLS_CSS).toContain(':focus-visible');
    expect(TOUCH_CONTROLS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(TOUCH_CONTROLS_CSS).toContain('html.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('body.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('.aw-clean .aw-panel.aw-p-touch-controls');
    expect(TOUCH_CONTROLS_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = TOUCH_CONTROLS_CSS.slice(
      TOUCH_CONTROLS_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });

  it('ref-counts head styles with zero inline <style>, isolates throwing matchMedia, and bounds drawStick radiusPx', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    // Without setVirtualAction, panel stays inert and injects zero styles.
    const offEl = doc.createElement('section');
    doc.body.append(offEl);
    panel.mount({
      api: {
        presets: [],
        initial: BASE_STATE,
        dev: false,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      state: BASE_STATE,
      el: offEl as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);
    expect(doc.getElementById(TOUCH_CONTROLS_STYLE_ID)).toBeNull();

    let stickCb: ((s: UiTouchStick) => void) | undefined;
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      setVirtualAction() {},
      subscribeTouchStick(fn) {
        stickCb = fn;
        return () => {
          stickCb = undefined;
        };
      },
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

    expect(doc.head.findAll((n) => n.id === TOUCH_CONTROLS_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    const stickEl = elB.findAll((n) => n.classes.has('aw-touch-stick'))[0] as FakeNode;
    // Valid stick draws cleanly; oversized radiusPx > MAX_STICK_RADIUS_PX and nullish payloads hide safely.
    stickCb?.({ active: true, originX: 100, originY: 200, x: 110, y: 200, radiusPx: 56 });
    expect(stickEl.hidden).toBe(false);
    expect(stickEl.style.width).toBe('112px');

    stickCb?.({
      active: true,
      originX: 100,
      originY: 200,
      x: 110,
      y: 200,
      radiusPx: MAX_STICK_RADIUS_PX + 1,
    });
    expect(stickEl.hidden).toBe(true);

    expect(() => stickCb?.(null as unknown as UiTouchStick)).not.toThrow();
    expect(stickEl.hidden).toBe(true);

    // Idempotent destroy preserves head style until the final instance tears down.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(TOUCH_CONTROLS_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(TOUCH_CONTROLS_STYLE_ID)).toBeNull();
  });
});
