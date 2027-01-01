// Pure-Node accessibility, pointer-lock release, focus restoration, forced-colors, and ref-counted
// style tests for `packages/ui/src/panels/share/panel.ts` (#1908).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import { liveShareUrl } from './actions.ts';
import { SHARE_CSS } from './css.ts';
import panel, { SHARE_STYLE_ID, shareUrl } from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  disabled = false;
  value = '';
  textContent = '';
  selected = false;

  constructor(doc: FakeDocument, tagName: string) {
    this.ownerDocument = doc;
    this.tagName = tagName.toUpperCase();
  }

  get hidden(): boolean {
    return this.attrs.has('hidden');
  }
  set hidden(v: boolean) {
    if (v) this.attrs.set('hidden', '');
    else this.attrs.delete('hidden');
  }

  get id(): string {
    return this.attrs.get('id') ?? '';
  }
  set id(v: string) {
    this.setAttribute('id', v);
  }
  get className(): string {
    return this.attrs.get('class') ?? '';
  }
  set className(v: string) {
    this.setAttribute('class', v);
  }
  get isConnected(): boolean {
    let cur: FakeNode | null = this;
    while (cur) {
      if (cur === this.ownerDocument.rootNode) return true;
      cur = cur.parent;
    }
    return false;
  }
  get classList() {
    return {
      contains: (cls: string) =>
        (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean).includes(cls),
    };
  }
  setAttribute(k: string, v: string): void {
    this.attrs.set(k, v);
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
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
  replaceChildren(...nodes: (FakeNode | string)[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    if (nodes.length > 0) this.append(...nodes);
  }
  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }
  contains(target: FakeNode | null): boolean {
    let cur = target;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parent;
    }
    return false;
  }
  closest(): null {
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
    let cur: FakeNode | null = this;
    while (cur && !ev.propagationStopped) {
      for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
      if (!ev.bubbles) break;
      cur = cur.parent;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent('click', { bubbles: true }));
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
  querySelectorAll(selector: string): FakeNode[] {
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.findAll((n) => n.classList.contains(cls));
    }
    return this.findAll((n) => n.tagName.toLowerCase() === selector.toLowerCase());
  }
  querySelector(selector: string): FakeNode | null {
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

class FakeEvent {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly bubbles: boolean;
  readonly isComposing: boolean;
  readonly keyCode: number;
  defaultPrevented = false;
  propagationStopped = false;
  constructor(
    type: string,
    init?: {
      key?: string;
      code?: string;
      bubbles?: boolean;
      isComposing?: boolean;
      keyCode?: number;
    },
  ) {
    this.type = type;
    this.key = init?.key ?? '';
    this.code = init?.code ?? '';
    this.bubbles = Boolean(init?.bubbles);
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
  readonly docListeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  activeElement: FakeNode | null = null;
  pointerLockElement: unknown = null;
  exitPointerLockCalls = 0;
  readonly defaultView = { location: { origin: 'https://arcward.test', search: '' } };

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
  createElementNS(_ns: string, tag: string): FakeNode {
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

function makeTestState(): UiState {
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
      sector: 'kalo',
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
    survey: null,
  };
}

describe('share/panel (#1908)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, HUD-yield, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(SHARE_CSS).not.toContain('!important');
    expect(SHARE_CSS).toContain(':focus-visible');
    expect(SHARE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(SHARE_CSS).toContain('html.aw-clean .aw-panel.aw-p-share');
    expect(SHARE_CSS).toContain('body.aw-clean .aw-panel.aw-p-share');
    expect(SHARE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-share');
    expect(SHARE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-share');
    expect(SHARE_CSS).toContain('.aw-clean .aw-panel.aw-p-share');
    expect(SHARE_CSS).toContain('calc(100dvh - 328px)');
    expect(SHARE_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = SHARE_CSS.slice(SHARE_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('Canvas');
    expect(fcBlock).toContain('CanvasText');
    expect(fcBlock).toContain('Field');
    expect(fcBlock).toContain('FieldText');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('.aw-p-share input.aw-bm-note::placeholder');
    expect(fcBlock).toContain('.aw-p-share .aw-share-live[aria-pressed="true"]');
    expect(
      liveShareUrl('https://arcward.test', {
        ring: 'amber-hollow',
        sector: 'kalo',
        x: 1,
        y: -2,
        t: 0.38,
        look: [90, 5],
        overrides: {},
        flags: [],
      }),
    ).toBe(
      'https://arcward.test/w/amber-hollow/kalo/1,-2?t=0.38&look=90,5&flags=live-presence,shared-edits',
    );
  });

  it('releases pointer lock/input on drawer & fallback-link open, restores focus on Escape, and ref-counts styles', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const state = makeTestState();
    const store = new Map<string, string>();
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      origin: 'https://arcward.test',
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
      },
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
      set() {},
      toast() {},
    } as unknown as PanelContext);
    const instB = panel.mount({
      api,
      state,
      el: elB as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);

    // Style ref-counted in head with zero inline <style> tags on panel elements.
    expect(doc.head.findAll((n) => n.id === SHARE_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Opening Saved Vistas drawer marks role="region", releases pointer lock + held input, and handles Escape.
    const bmToggle = elA.querySelector('.aw-bm-toggle');
    const drawer = elA.querySelector('.aw-bm-drawer');
    const noteInput = elA.querySelector('.aw-bm-note');
    expect(drawer?.getAttribute('role')).toBe('region');
    expect(drawer?.getAttribute('aria-label')).toBe('Saved vistas');
    expect(drawer?.hidden).toBe(true);

    bmToggle?.focus();
    bmToggle?.click();
    expect(drawer?.hidden).toBe(false);
    expect(bmToggle?.getAttribute('aria-expanded')).toBe('true');
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);

    // Focus inside noteInput -> Escape closes drawer, stops propagation, and restores focus to bmToggle.
    noteInput?.focus();
    const esc = new FakeEvent('keydown', { key: 'Escape', bubbles: true });
    noteInput?.dispatchEvent(esc);
    expect(esc.defaultPrevented).toBe(true);
    expect(esc.propagationStopped).toBe(true);
    expect(drawer?.hidden).toBe(true);
    expect(doc.activeElement).toBe(bmToggle);

    // Clipboard denial opens fallback link input, releases pointer lock + held input, and selects URL.
    const shareBtn = elA.querySelector('.aw-share-btn');
    shareBtn?.click();
    await new Promise((r) => setTimeout(r, 0));
    const linkField = elA.querySelector('.aw-link');
    expect(linkField?.hidden).toBe(false);
    expect(linkField?.selected).toBe(true);
    expect(doc.activeElement).toBe(linkField);
    expect(exitPointerLock).toHaveBeenCalledTimes(2);
    expect(releaseGameInput).toHaveBeenCalledTimes(2);

    // Escape on linkField hides it and restores focus to shareBtn.
    linkField?.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true }));
    expect(linkField?.hidden).toBe(true);
    expect(doc.activeElement).toBe(shareBtn);

    // Keydown listener & ref-counted style clean up cleanly when last instance destroys.
    expect(doc.docListeners.get('keydown')?.size ?? 0).toBe(2);
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.docListeners.get('keydown')?.size ?? 0).toBe(1);
    expect(doc.getElementById(SHARE_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.docListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(doc.getElementById(SHARE_STYLE_ID)).toBeNull();
  });

  it('ignores KeyB in body.aw-clean / aria-modal overlays and falls back cleanly on invalid shareUrl origins', async () => {
    const addr = makeTestState().address;
    expect(shareUrl('not-a-url', addr)).toBe('/r/brightwater/kalo/1,2?t=0.25&look=90,5');
    expect(shareUrl('javascript:alert(1)', addr)).toBe('/r/brightwater/kalo/1,2?t=0.25&look=90,5');
    expect(liveShareUrl('not-a-url', addr)).toBe(
      '/w/brightwater/kalo/1,2?t=0.25&look=90,5&flags=live-presence,shared-edits',
    );

    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const state = makeTestState();
    const store = new Map<string, string>();
    const toasts: string[] = [];
    let onToast!: () => void;
    const toastReceived = new Promise<void>((resolve) => {
      onToast = resolve;
    });
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      origin: 'https://arcward.test',
      storage: {
        getItem: (k) => store.get(k) ?? null,
        setItem: (k, v) => void store.set(k, v),
      },
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
    };
    const el = doc.createElement('section');
    doc.body.append(el);
    const inst = panel.mount({
      api,
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast(msg: string) {
        toasts.push(msg);
        onToast();
      },
    } as unknown as PanelContext);

    // body.aw-clean blocks KeyB shortcut.
    doc.body.className = 'aw-clean';
    for (const fn of doc.docListeners.get('keydown') ?? []) {
      fn(new FakeEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true }));
    }
    expect(toasts).toEqual([]);

    // Removing body.aw-clean allows KeyB when no modal is open.
    doc.body.className = '';
    // IME composition (isComposing or keyCode 229) must not trigger KeyB or Enter/Escape in noteInput.
    for (const fn of doc.docListeners.get('keydown') ?? []) {
      fn(new FakeEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, isComposing: true }));
      fn(new FakeEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true, keyCode: 229 }));
    }
    expect(toasts).toEqual([]);

    const bmToggle = el.querySelector('.aw-bm-toggle');
    const drawer = el.querySelector('.aw-bm-drawer');
    const noteInput = el.querySelector('.aw-bm-note');
    bmToggle?.click();
    expect(drawer?.hidden).toBe(false);
    if (noteInput) noteInput.value = 'IME draft';
    noteInput?.dispatchEvent(
      new FakeEvent('keydown', { key: 'Enter', bubbles: true, isComposing: true }),
    );
    expect(toasts).toEqual([]);
    expect(noteInput?.value).toBe('IME draft');
    noteInput?.dispatchEvent(
      new FakeEvent('keydown', { key: 'Escape', bubbles: true, keyCode: 229 }),
    );
    expect(drawer?.hidden).toBe(false);

    // Malformed address.flags (non-array) must not crash KeyB handler, and nullish addresses degrade safely.
    state.address = { ...state.address, flags: null as unknown as string[] };
    expect(shareUrl('https://arcward.test', null as never)).toBe('/');
    expect(liveShareUrl('https://arcward.test', [] as never)).toBe('/');

    const keyB = new FakeEvent('keydown', { key: 'b', code: 'KeyB', bubbles: true });
    for (const fn of doc.docListeners.get('keydown') ?? []) fn(keyB);
    expect(keyB.defaultPrevented).toBe(true);
    await toastReceived;
    expect(toasts).toEqual([expect.stringMatching(/^Saved /)]);
    inst.destroy?.();
  });

  it('skips blocking native navigator.share in standalone live fallback when webdriver is true (#5225)', async () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    const prevNav = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
    const shareMock = vi.fn(async () => new Promise<void>(() => {}));
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { webdriver: true, share: shareMock },
    });
    try {
      const toasts: string[] = [];
      const copied: string[] = [];
      const el = doc.createElement('section');
      doc.body.append(el);
      const state = makeTestState();
      const api: UiApi = {
        presets: [],
        initial: state,
        dev: false,
        origin: 'https://arcward.test',
        copyText: async (text) => {
          copied.push(text);
        },
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      };
      const inst = panel.mount({
        api,
        state,
        el: el as unknown as HTMLElement,
        set() {},
        toast(msg: string) {
          toasts.push(msg);
        },
      } as unknown as PanelContext);

      const liveBtn = el.querySelector('.aw-share-live');
      liveBtn?.click();
      await new Promise((r) => setTimeout(r, 15));
      expect(shareMock).not.toHaveBeenCalled();
      expect(copied).toHaveLength(1);
      expect(toasts).toContain('Live /w/ link copied');
      expect(liveBtn?.disabled).toBe(false);
      inst.destroy?.();
    } finally {
      if (prevNav) Object.defineProperty(globalThis, 'navigator', prevNav);
      vi.unstubAllGlobals();
    }
  });
});
