// Pure-Node accessibility CSS, ref-counted head style, and lifecycle teardown tests for
// `packages/ui/src/panels/reticle/panel.ts`.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { RETICLE_CSS, RETICLE_STYLE_ID } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly classes = new Set<string>();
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
  get classList() {
    return {
      toggle: (x: string, force?: boolean) => {
        if (force === undefined ? !this.classes.has(x) : force) this.classes.add(x);
        else this.classes.delete(x);
      },
      contains: (x: string) => this.classes.has(x),
    };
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
  remove(): void {
    if (!this.parent) return;
    const i = this.parent.children.indexOf(this);
    if (i >= 0) this.parent.children.splice(i, 1);
    this.parent = null;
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
  createElementNS(_ns: string, tag: string): FakeNode {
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

describe('reticle/panel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important 5-selector Clean View, prefers-reduced-motion, and complete forced-colors CSS', () => {
    expect(RETICLE_CSS).not.toContain('!important');
    expect(RETICLE_CSS).toContain('html.aw-clean .aw-panel.aw-p-reticle');
    expect(RETICLE_CSS).toContain('body.aw-clean .aw-panel.aw-p-reticle');
    expect(RETICLE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-reticle');
    expect(RETICLE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-reticle');
    expect(RETICLE_CSS).toContain('.aw-clean .aw-panel.aw-p-reticle');
    expect(RETICLE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(RETICLE_CSS).toContain('@media (forced-colors: active)');
    const fc = RETICLE_CSS.slice(RETICLE_CSS.indexOf('@media (forced-colors: active)'));
    expect(fc).toContain('forced-color-adjust: auto');
    expect(fc).toContain('Canvas');
    expect(fc).toContain('CanvasText');
    expect(fc).toContain('Highlight');
  });

  it('ref-counts head styles with zero inline <style>, isolates throwing hooks, and ignores post-destroy callbacks', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    let fireAiming: ((a: boolean) => void) | undefined;
    let throwAiming = false;
    const invalidateA = vi.fn();
    const apiA: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      isAiming() {
        if (throwAiming) throw new Error('aiming probe failed');
        return true;
      },
      subscribeAiming(fn) {
        fireAiming = fn;
        return () => {
          throw new Error('unsubscribe failed');
        };
      },
    };
    const elA = doc.createElement('section');
    const elB = doc.createElement('section');
    doc.body.append(elA, elB);

    const instA = panel.mount({
      api: apiA,
      state: BASE_STATE,
      el: elA as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate: invalidateA,
    } as unknown as PanelContext);
    const instB = panel.mount({
      api: {
        presets: [],
        initial: BASE_STATE,
        dev: false,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      state: BASE_STATE,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    expect(doc.head.findAll((n) => n.id === RETICLE_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Throwing isAiming degrades cleanly to hidden.
    throwAiming = true;
    expect(() => fireAiming?.(true)).not.toThrow();
    expect(elA.hidden).toBe(true);

    // destroy() isolates throwing unsubscribe, is idempotent, and blocks post-destroy callbacks.
    expect(() => instA.destroy?.()).not.toThrow();
    instA.destroy?.();
    throwAiming = false;
    invalidateA.mockClear();
    fireAiming?.(true);
    expect(elA.hidden).toBe(true);
    expect(invalidateA).not.toHaveBeenCalled();

    expect(doc.getElementById(RETICLE_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(RETICLE_STYLE_ID)).toBeNull();
  });
});
