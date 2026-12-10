// Pure-Node accessibility, pointer-lock release, focus restoration, CSS, and ref-counted style
// tests for `packages/ui/src/panels/mobile-menu/panel.ts` (#1923).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { MOBILE_MENU_CSS, MOBILE_MENU_STYLE_ID } from './panel.ts';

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
  defaultPrevented = false;
  constructor(type: string, init?: { key?: string; code?: string }) {
    this.type = type;
    this.key = init?.key ?? '';
    this.code = init?.code ?? '';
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

  it('includes zero-!important focus-visible, Clean View, HUD-yield, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(MOBILE_MENU_CSS).not.toContain('!important');
    expect(MOBILE_MENU_CSS).toContain(':focus-visible');
    expect(MOBILE_MENU_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(MOBILE_MENU_CSS).toContain('html.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('body.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-mobile-menu');
    expect(MOBILE_MENU_CSS).toContain('calc(100dvh - 328px)');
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
});
