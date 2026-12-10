// Pure-Node accessibility, pointer-lock release, focus restoration, CSS, and ref-counted style
// tests for `packages/ui/src/panels/mobile-menu/panel.ts` (#1923).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, {
  buildQualityNavigationPath,
  buildQualityPresetNavigationPath,
  currentQuality,
  currentQualityPreset,
  MOBILE_MENU_CSS,
  MOBILE_MENU_STYLE_ID,
} from './panel.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
  readonly tagName: string;
  parent: FakeNode | null = null;
  textContent = '';
  readonly classes = new Set<string>();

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
  get open(): boolean {
    return this.attrs.has('open');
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
      add: (...tokens: string[]) => tokens.forEach((t) => void this.classes.add(t)),
      remove: (...tokens: string[]) => tokens.forEach((t) => void this.classes.delete(t)),
      contains: (cls: string) => this.classes.has(cls),
    };
  }
  setAttribute(k: string, v: string): void {
    if (k === 'class') this.className = v;
    else this.attrs.set(k, v);
  }
  getAttribute(k: string): string | null {
    return this.attrs.get(k) ?? null;
  }
  removeAttribute(k: string): void {
    this.attrs.delete(k);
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
  replaceWith(node: FakeNode): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx < 0) return;
    node.parent = this.parent;
    this.parent.children.splice(idx, 1, node);
    this.parent = null;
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
  showModal(): void {
    this.attrs.set('open', '');
  }
  close(): void {
    this.attrs.delete('open');
    this.dispatchEvent(new FakeEvent('close'));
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
    return null;
  }
}

class FakeEvent {
  readonly type: string;
  readonly key: string;
  readonly code: string;
  readonly target: FakeNode | null;
  readonly isComposing: boolean;
  readonly keyCode: number;
  readonly repeat: boolean;
  defaultPrevented: boolean;
  constructor(
    type: string,
    init?: {
      key?: string;
      code?: string;
      target?: FakeNode | null;
      isComposing?: boolean;
      keyCode?: number;
      repeat?: boolean;
      defaultPrevented?: boolean;
    },
  ) {
    this.type = type;
    this.key = init?.key ?? '';
    this.code = init?.code ?? '';
    this.target = init?.target ?? null;
    this.isComposing = init?.isComposing ?? false;
    this.keyCode = init?.keyCode ?? 0;
    this.repeat = init?.repeat ?? false;
    this.defaultPrevented = init?.defaultPrevented ?? false;
  }
  preventDefault(): void {
    this.defaultPrevented = true;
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
  readonly defaultView: {
    innerWidth: number;
    innerHeight: number;
    location: { href: string; search: string };
    matchMedia: (q: string) => { matches: boolean };
    addEventListener: () => void;
    removeEventListener: () => void;
  };

  constructor(phoneViewport = true) {
    this.rootNode = new FakeNode(this, 'html');
    this.documentElement = this.rootNode;
    this.head = new FakeNode(this, 'head');
    this.body = new FakeNode(this, 'body');
    this.rootNode.append(this.head, this.body);
    this.activeElement = this.body;
    this.defaultView = {
      innerWidth: phoneViewport ? 390 : 1280,
      innerHeight: phoneViewport ? 844 : 800,
      location: { href: 'https://arcward.test/r/amber-reach', search: '' },
      matchMedia: (q: string) => ({ matches: q.includes('coarse') && phoneViewport }),
      addEventListener() {},
      removeEventListener() {},
    };
  }
  createElement(tag: string): FakeNode {
    return new FakeNode(this, tag);
  }
  createComment(text: string): FakeNode {
    const c = new FakeNode(this, '#comment');
    c.textContent = text;
    return c;
  }
  getElementById(id: string): FakeNode | null {
    return this.rootNode.findAll((n) => n.id === id)[0] ?? null;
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
}

describe('mobile-menu/panel (#1923)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, full-100dvh modal sheet, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(MOBILE_MENU_CSS).not.toContain('!important');
    expect(MOBILE_MENU_CSS).toContain(':focus-visible');
    expect(MOBILE_MENU_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(MOBILE_MENU_CSS).toContain('html.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('body.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-mobile-menu');
    // Top-layer modal `.aw-sheet` keeps full 100dvh height and never yields to underlying toasts/captions.
    expect(MOBILE_MENU_CSS).toContain('height: 100dvh;');
    expect(MOBILE_MENU_CSS).toContain('max-height: 100dvh;');
    expect(MOBILE_MENU_CSS).not.toContain('calc(100dvh - 196px)');
    expect(MOBILE_MENU_CSS).not.toContain('calc(100dvh - 248px)');
    expect(MOBILE_MENU_CSS).not.toContain('calc(100dvh - 300px)');
    expect(MOBILE_MENU_CSS).not.toContain('calc(100dvh - 328px)');
    expect(MOBILE_MENU_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = MOBILE_MENU_CSS.slice(
      MOBILE_MENU_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('Highlight');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('Field');
    expect(fcBlock).toContain('FieldText');
    expect(fcBlock).toContain('color: GrayText;');
  });

  it('stays inert when mobileLayout is disabled and releases pointer lock + ref-counts styles when active', () => {
    const doc = new FakeDocument(true);
    vi.stubGlobal('document', doc as unknown as Document);

    const state = makeTestState();
    const offEl = doc.createElement('section');
    doc.body.append(offEl);
    const offInst = panel.mount({
      api: {
        presets: [],
        initial: state,
        dev: false,
        mobileLayout: false,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
      },
      state,
      el: offEl as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    expect(offInst).toEqual({});
    expect(doc.getElementById(MOBILE_MENU_STYLE_ID)).toBeNull();

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const hostA = doc.createElement('div');
    hostA.className = 'aw-ui';
    const elA = doc.createElement('section');
    hostA.append(elA);

    const hostB = doc.createElement('div');
    hostB.className = 'aw-ui';
    const elB = doc.createElement('section');
    hostB.append(elB);
    doc.body.append(hostA, hostB);

    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      mobileLayout: true,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      exitPointerLock,
      releaseGameInput,
    };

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

    expect(doc.head.findAll((n) => n.id === MOBILE_MENU_STYLE_ID)).toHaveLength(1);
    expect(hostA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    instA.render?.(new Set());
    const menuBtn = hostA.querySelector('.aw-menu-btn');
    const closeBtn = hostA.querySelector('.aw-sheet-close');
    const sheet = hostA.querySelector('.aw-sheet');
    expect(menuBtn).not.toBeNull();

    // Open sheet: exits pointer lock + releases input, moves focus to Close button.
    menuBtn?.focus();
    menuBtn?.click();
    expect(sheet?.open).toBe(true);
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);
    expect(doc.activeElement).toBe(closeBtn);

    // Close sheet: restores focus cleanly back to menuBtn.
    closeBtn?.click();
    expect(sheet?.open).toBe(false);
    expect(doc.activeElement).toBe(menuBtn);

    // Style stays until final instance destroys idempotently.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(MOBILE_MENU_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(MOBILE_MENU_STYLE_ID)).toBeNull();
  });

  it('sanitizes quality navigation URLs and parses quality query parameters safely', () => {
    expect(buildQualityNavigationPath('https://arcward.app/r/amber?foo=1#cam', 'low')).toBe(
      '/r/amber?foo=1&q=low#cam',
    );
    expect(buildQualityNavigationPath('http://localhost:5173/w/shared?q=low', 'high')).toBe(
      '/w/shared?q=high',
    );
    // Protocol-relative pathnames collapse to a single leading slash so assign/navigate stays same-origin.
    expect(buildQualityNavigationPath('https://arcward.app//evil.example/hijack?x=1', 'low')).toBe(
      '/evil.example/hijack?x=1&q=low',
    );
    expect(buildQualityNavigationPath('https://arcward.app///triple/path', 'high')).toBe(
      '/triple/path?q=high',
    );
    // Rejects non-http(s) and malformed URLs without throwing.
    expect(buildQualityNavigationPath('about:srcdoc', 'low')).toBeNull();
    expect(buildQualityNavigationPath('javascript:alert(1)', 'high')).toBeNull();
    expect(buildQualityNavigationPath('data:text/html,hi', 'low')).toBeNull();
    expect(buildQualityNavigationPath('not a url', 'low')).toBeNull();
    expect(buildQualityNavigationPath(undefined, 'low')).toBeNull();
    expect(
      buildQualityNavigationPath('https://arcward.app/', 'ultra' as unknown as 'low'),
    ).toBeNull();

    expect(currentQuality('?q=low')).toBe('low');
    expect(currentQuality('?foo=1&q=HIGH')).toBe('high');
    expect(currentQuality('?q=medium')).toBeNull();
    expect(currentQuality('')).toBeNull();
    expect(currentQuality(undefined)).toBeNull();
  });

  it('guards mobile-menu hotkeys, IME Escape, ARIA modals, Clean View roots, and quality clicks', () => {
    expect(MOBILE_MENU_CSS).toContain('.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('.aw-clean .aw-ui.aw-phone dialog.aw-sheet');

    const doc = new FakeDocument(true);
    let modalOpen = false;
    (doc as unknown as { querySelector?: (sel: string) => FakeNode | null }).querySelector = (
      sel: string,
    ) => (sel.includes('aria-modal') && modalOpen ? doc.createElement('div') : null);
    vi.stubGlobal('document', doc as unknown as Document);

    const state = makeTestState();
    const host = doc.createElement('div');
    host.className = 'aw-ui';
    const el = doc.createElement('section');
    host.append(el);
    doc.body.append(host);

    const navigate = vi.fn();
    const inst = panel.mount({
      api: {
        presets: [],
        initial: state,
        dev: false,
        mobileLayout: true,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
        navigate,
      },
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    inst.render?.(new Set());

    const sheet = host.querySelector('.aw-sheet') as FakeNode;
    const fireDocKey = (ev: FakeEvent) => {
      for (const fn of doc.docListeners.get('keydown') ?? []) fn(ev);
    };

    // Blocked by defaultPrevented, IME composing, keyCode 229, ARIA textbox, contenteditable.
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT', defaultPrevented: true }));
    expect(sheet.open).toBe(false);
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT', isComposing: true }));
    expect(sheet.open).toBe(false);
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT', keyCode: 229 }));
    expect(sheet.open).toBe(false);

    const textbox = doc.createElement('div');
    textbox.setAttribute('role', 'textbox');
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT', target: textbox }));
    expect(sheet.open).toBe(false);

    const ce = doc.createElement('div');
    ce.setAttribute('contenteditable', 'true');
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT', target: ce }));
    expect(sheet.open).toBe(false);

    // Blocked by html.aw-clean, body.aw-clean, and [aria-modal="true"] dialogs.
    doc.documentElement.classList.add('aw-clean');
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT' }));
    expect(sheet.open).toBe(false);
    doc.documentElement.classList.remove('aw-clean');

    doc.body.classList.add('aw-clean');
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT' }));
    expect(sheet.open).toBe(false);
    doc.body.classList.remove('aw-clean');

    modalOpen = true;
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT' }));
    expect(sheet.open).toBe(false);
    modalOpen = false;

    // Unobstructed hotkey opens sheet cleanly.
    fireDocKey(new FakeEvent('keydown', { code: 'KeyT' }));
    expect(sheet.open).toBe(true);

    // Escape during IME composition must not close the sheet.
    sheet.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', isComposing: true }));
    expect(sheet.open).toBe(true);
    sheet.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', keyCode: 229 }));
    expect(sheet.open).toBe(true);

    // Quality click builds safe relative path and ignores invalid hrefs without throwing.
    const lowBtn = sheet.findAll((n) => n.attrs.get('data-quality') === 'low')[0] as FakeNode;
    doc.defaultView.location.href = 'https://arcward.test//evil.example/r/amber-reach';
    lowBtn.click();
    expect(navigate).toHaveBeenCalledWith('/evil.example/r/amber-reach?q=low');

    navigate.mockClear();
    doc.defaultView.location.href = 'about:srcdoc';
    expect(() => lowBtn.click()).not.toThrow();
    expect(navigate).not.toHaveBeenCalled();

    // Real Escape closes the sheet, and post-destroy events stay inert.
    sheet.dispatchEvent(new FakeEvent('keydown', { key: 'Escape' }));
    expect(sheet.open).toBe(false);

    inst.destroy?.();
    doc.defaultView.location.href = 'https://arcward.test/r/amber-reach';
    lowBtn.click();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('supports 4-tier qualityPreset selector in mobile-menu when setQualityPreset is wired (#4603)', () => {
    expect(currentQualityPreset('?q=medium')).toBe('medium');
    expect(currentQualityPreset('?q=ULTRA')).toBe('ultra');
    expect(currentQualityPreset('?q=invalid')).toBeNull();
    expect(buildQualityPresetNavigationPath('https://arcward.test/r/a', 'medium')).toBe(
      '/r/a?q=medium',
    );
    expect(buildQualityPresetNavigationPath('about:srcdoc', 'ultra')).toBeNull();

    const doc = new FakeDocument(true);
    vi.stubGlobal('document', doc as unknown as Document);
    const state = { ...makeTestState(), qualityPreset: 'medium' as const };
    const host = doc.createElement('div');
    host.className = 'aw-ui';
    const el = doc.createElement('section');
    host.append(el);
    doc.body.append(host);

    const presetCalls: string[] = [];
    const inst = panel.mount({
      api: {
        presets: [],
        initial: state,
        dev: false,
        mobileLayout: true,
        setTimeScale() {},
        setTimeOfDay() {},
        setMode() {},
        setQualityPreset: (p: string) => presetCalls.push(p),
      },
      state,
      el: el as unknown as HTMLElement,
      set() {},
      toast() {},
    } as unknown as PanelContext);
    inst.render?.(new Set());

    const sheet = host.querySelector('.aw-sheet') as FakeNode;
    const presetBtns = sheet.findAll((n) => n.attrs.has('data-quality-preset'));
    expect(presetBtns.map((b) => b.attrs.get('data-quality-preset'))).toEqual([
      'low',
      'medium',
      'high',
      'ultra',
    ]);
    expect(presetBtns[1]?.getAttribute('aria-pressed')).toBe('true');

    presetBtns[3]?.click();
    expect(presetCalls).toEqual(['ultra']);
    expect(presetBtns[3]?.getAttribute('aria-pressed')).toBe('true');
    expect(presetBtns[1]?.getAttribute('aria-pressed')).toBe('false');

    state.qualityPreset = 'low' as unknown as 'medium';
    inst.render?.(new Set(['qualityPreset']));
    expect(presetBtns[0]?.getAttribute('aria-pressed')).toBe('true');

    inst.destroy?.();
    presetBtns[2]?.click();
    expect(presetCalls).toEqual(['ultra']);
  });
});
