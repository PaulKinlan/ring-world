// Pure-Node accessibility, CSS, ref-counted style, and teardown tests for
// `packages/ui/src/panels/mode/panel.ts` (#1955).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { MODE_CSS, MODE_STYLE_ID } from './panel.ts';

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
  addEventListener(type: string, fn: (ev: unknown) => void): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add(fn);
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
  readonly winListeners = new Map<string, Set<(ev: unknown) => void>>();
  readonly defaultView = {
    addEventListener: (t: string, fn: (ev: unknown) => void) => {
      let s = this.winListeners.get(t);
      if (!s) {
        s = new Set();
        this.winListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener: (t: string, fn: (ev: unknown) => void) => {
      this.winListeners.get(t)?.delete(fn);
    },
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
  querySelectorImpl: ((sel: string) => FakeNode | null) | null = null;
  querySelector(sel: string): FakeNode | null {
    return this.querySelectorImpl ? this.querySelectorImpl(sel) : null;
  }
  dispatchWin(type: string, ev: unknown): void {
    for (const fn of this.winListeners.get(type) ?? []) fn(ev);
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

describe('mode/panel (#1955)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, HUD-yield, prefers-reduced-motion, and forced-colors CSS rules', () => {
    expect(MODE_CSS).not.toContain('!important');
    expect(MODE_CSS).toContain(':focus-visible');
    expect(MODE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(MODE_CSS).toContain('html.aw-clean .aw-panel.aw-p-mode');
    expect(MODE_CSS).toContain('body.aw-clean .aw-panel.aw-p-mode');
    expect(MODE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mode');
    expect(MODE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-mode');
    expect(MODE_CSS).toContain('.aw-clean .aw-panel.aw-p-mode');
    expect(MODE_CSS).toContain('calc(100dvh - 328px)');
    expect(MODE_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = MODE_CSS.slice(MODE_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('.aw-p-mode button:hover:not(:disabled)');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('ref-counts styles and cleans window listeners idempotently across multiple mounts', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const api: UiApi = {
      presets: [],
      initial: BASE_STATE,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      setFlySpeedLog10() {},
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

    expect(doc.head.findAll((n) => n.id === MODE_STYLE_ID)).toHaveLength(1);
    expect(doc.winListeners.get('keydown')?.size ?? 0).toBe(2);

    instA.destroy?.();
    instA.destroy?.();
    expect(doc.winListeners.get('keydown')?.size ?? 0).toBe(1);
    expect(doc.getElementById(MODE_STYLE_ID)).not.toBeNull();

    instB.destroy?.();
    expect(doc.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(doc.getElementById(MODE_STYLE_ID)).toBeNull();
  });

  it('guards speed-preset wheel/key clearing against open aria-modals, IME 229, Clean View, textbox roles, and nullish address', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    let modalOpen = true;
    let bodyClean = false;
    (doc.body as unknown as { classList: { contains: (c: string) => boolean } }).classList = {
      contains: (c: string) => c === 'aw-clean' && bodyClean,
    };
    doc.querySelectorImpl = (sel: string) => {
      if (modalOpen && sel.includes('aria-modal="true"')) return doc.createElement('div');
      return null;
    };

    const setCalls: Partial<UiState>[] = [];
    const state: UiState = {
      ...BASE_STATE,
      mode: 'fly',
      flySpeedLog10: 4,
      address: null as unknown as UiState['address'],
    };
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      setFlySpeedLog10() {},
    };

    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set(patch: Partial<UiState>) {
        Object.assign(state, patch);
        setCalls.push(patch);
      },
      toast() {},
      invalidate() {},
    } as unknown as PanelContext);

    inst.render?.(new Set());

    // Open aria-modal="true" blocks both wheel and keydown from wiping selected fly speed.
    doc.dispatchWin('wheel', {});
    doc.dispatchWin('keydown', { code: 'BracketLeft', keyCode: 219, target: { tagName: 'BODY' } });
    expect(setCalls).toHaveLength(0);

    // IME 229, role="textbox", and body.aw-clean all preserve selected fly speed.
    modalOpen = false;
    doc.dispatchWin('keydown', {
      code: 'BracketLeft',
      keyCode: 229,
      isComposing: true,
      target: { tagName: 'BODY' },
    });
    doc.dispatchWin('keydown', {
      code: 'BracketRight',
      keyCode: 221,
      target: { tagName: 'DIV', getAttribute: (k: string) => (k === 'role' ? 'textbox' : null) },
    });
    bodyClean = true;
    doc.dispatchWin('wheel', {});
    doc.dispatchWin('keydown', { code: 'BracketLeft', keyCode: 219, target: { tagName: 'BODY' } });
    expect(setCalls).toHaveLength(0);

    // Once modal & Clean View close, plain wheel clears the selected preset normally.
    bodyClean = false;
    doc.dispatchWin('wheel', {});
    expect(setCalls).toEqual([{ flySpeedLog10: undefined }]);

    // Prototype-inherited address.sector must not leak into mode readout, and throwing host hooks are isolated.
    state.address = Object.create({ sector: 'proto-sector' }) as UiState['address'];
    inst.render?.(new Set(['address']));
    const readout = el.findAll((n) => n.getAttribute('data-role') === 'mode-readout')[0];
    expect(readout?.textContent).not.toContain('proto-sector');

    inst.destroy?.();
  });
});
