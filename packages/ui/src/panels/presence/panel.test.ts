// Pure-Node accessibility, pointer-lock release, focus restoration, dormant-mode zero-style,
// and ref-counted style tests for `packages/ui/src/panels/presence/panel.ts` (#1923).
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { PanelContext, UiApi, UiState } from '../../types.ts';
import panel, { PRESENCE_CSS, PRESENCE_STYLE_ID } from './panel.ts';
import { SKY_ARCH_BEACONS_EVENT } from './types.ts';

class FakeNode {
  readonly ownerDocument: FakeDocument;
  readonly children: FakeNode[] = [];
  readonly attrs = new Map<string, string>();
  readonly dataset: Record<string, string> = {};
  readonly style: Record<string, string> = {};
  readonly listeners = new Map<string, Set<(ev: FakeEvent) => void>>();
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
  prepend(...nodes: FakeNode[]): void {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      if (!n) continue;
      n.parent = this;
      this.children.unshift(n);
    }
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
    let cur: FakeNode | null = this;
    while (cur && !ev.propagationStopped) {
      for (const fn of cur.listeners.get(ev.type) ?? []) fn(ev);
      if (!ev.bubbles) break;
      cur = cur.parent;
    }
    return !ev.defaultPrevented;
  }
  click(): void {
    this.dispatchEvent(new FakeEvent('click'));
  }
  focus(): void {
    this.ownerDocument.activeElement = this;
    this.dispatchEvent(new FakeEvent('focus'));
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
  readonly detail: unknown;
  readonly code: string;
  defaultPrevented = false;
  propagationStopped = false;
  bubbles = false;
  constructor(type: string, init?: { detail?: unknown; code?: string; bubbles?: boolean }) {
    this.type = type;
    this.detail = init?.detail;
    this.code = init?.code ?? '';
    this.bubbles = Boolean(init?.bubbles);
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
  readonly defaultView = {
    innerWidth: 1280,
    innerHeight: 720,
    requestAnimationFrame: () => 1,
    cancelAnimationFrame() {},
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
  createDocumentFragment(): FakeNode {
    return new FakeNode(this, '#fragment');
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
  dispatchEvent(ev: FakeEvent): boolean {
    for (const fn of this.docListeners.get(ev.type) ?? []) fn(ev);
    return !ev.defaultPrevented;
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
      circumferenceM: 598_787_559,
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

describe('presence/panel (#1923)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('includes zero-!important focus-visible, Clean View, HUD-yield, prefers-reduced-motion, and complete forced-colors CSS rules', () => {
    expect(PRESENCE_CSS).not.toContain('!important');
    expect(PRESENCE_CSS).toContain(':focus-visible');
    expect(PRESENCE_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(PRESENCE_CSS).toContain('html.aw-clean .aw-panel.aw-p-presence');
    expect(PRESENCE_CSS).toContain('body.aw-clean .aw-panel.aw-p-presence');
    expect(PRESENCE_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-presence');
    expect(PRESENCE_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-presence');
    expect(PRESENCE_CSS).toContain('calc(100dvh - 328px)');
    expect(PRESENCE_CSS).toContain('@media (forced-colors: active)');
    const fcBlock = PRESENCE_CSS.slice(PRESENCE_CSS.indexOf('@media (forced-colors: active)'));
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('ButtonFace');
    expect(fcBlock).toContain('ButtonText');
    expect(fcBlock).toContain('HighlightText');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain(
      '.aw-ui button.aw-presence-chip[aria-pressed="true"]:hover:not(:disabled)',
    );
    expect(fcBlock).toContain('.aw-presence-beacon[data-arch="false"] .aw-presence-glint');
  });

  it('injects zero styles while dormant, releases pointer lock on popover/beacon open, restores Close focus, and ref-counts styles', () => {
    const doc = new FakeDocument();
    vi.stubGlobal('document', doc as unknown as Document);
    vi.stubGlobal('CustomEvent', FakeEvent as unknown as typeof CustomEvent);

    const exitPointerLock = vi.fn();
    const releaseGameInput = vi.fn();
    const state = makeTestState();
    const api: UiApi = {
      presets: [],
      initial: state,
      dev: false,
      setTimeScale() {},
      setTimeOfDay() {},
      setMode() {},
      exitPointerLock,
      releaseGameInput,
    };

    const hostA = doc.createElement('div');
    hostA.className = 'aw-ui';
    const elA = doc.createElement('section');
    hostA.append(elA);

    const hostB = doc.createElement('div');
    hostB.className = 'aw-ui';
    const elB = doc.createElement('section');
    hostB.append(elB);
    doc.body.append(hostA, hostB);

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

    // Dormant panel stays hidden with zero injected stylesheets.
    expect(elA.hidden).toBe(true);
    expect(doc.getElementById(PRESENCE_STYLE_ID)).toBeNull();

    // Activate with one visible beacon right ahead in view.
    doc.dispatchEvent(
      new FakeEvent(SKY_ARCH_BEACONS_EVENT, {
        detail: {
          active: true,
          totalExplorers: 1,
          overlayVisible: true,
          readView: (out: {
            ts0: number;
            s: number;
            u: number;
            h: number;
            yaw: number;
            pitch: number;
            fovRad: number;
          }) => {
            out.ts0 = 0;
            out.s = 0;
            out.u = 0;
            out.h = 5;
            out.yaw = 0;
            out.pitch = 0;
            out.fovRad = 1;
            return true;
          },
          beacons: [
            {
              id: 'b1',
              sector: 'kalo',
              count: 2,
              repPos: { ts0: 0, s: 120, u: 0, h: 5 },
              phiRad: 0.01,
              chordDistanceM: 120,
              primaryActivity: 'exploring',
              isOverheadArch: false,
              hasRally: false,
              canJump: true,
            },
          ],
        },
      }),
    );

    expect(doc.head.findAll((n) => n.id === PRESENCE_STYLE_ID)).toHaveLength(1);
    expect(elA.findAll((n) => n.tagName === 'STYLE')).toHaveLength(0);

    // Opening popover releases pointer lock + game input.
    const toggleBtn = elA.querySelector('.aw-presence-toggle');
    toggleBtn?.click();
    expect(exitPointerLock).toHaveBeenCalledTimes(1);
    expect(releaseGameInput).toHaveBeenCalledTimes(1);
    toggleBtn?.click();

    // Clicking beacon releases pointer lock + game input, and Close restores focus to beacon (not body).
    const beaconBtn = hostA.querySelector('[data-beacon-id="b1"]');
    expect(beaconBtn).not.toBeNull();
    beaconBtn?.click();
    expect(exitPointerLock).toHaveBeenCalledTimes(2);
    expect(releaseGameInput).toHaveBeenCalledTimes(2);

    const card = elA.querySelector('.aw-presence-card');
    const closeCardBtn = elA.querySelector('[aria-label="Close beacon card"]');
    expect(card?.hidden).toBe(false);
    closeCardBtn?.focus();
    closeCardBtn?.click();
    expect(card?.hidden).toBe(true);
    expect(doc.activeElement).toBe(beaconBtn);

    // Ref-counted style stays until last mounted active instance destroys cleanly.
    instA.destroy?.();
    instA.destroy?.();
    expect(doc.getElementById(PRESENCE_STYLE_ID)).not.toBeNull();
    instB.destroy?.();
    expect(doc.getElementById(PRESENCE_STYLE_ID)).toBeNull();
    expect(doc.docListeners.get(SKY_ARCH_BEACONS_EVENT)?.size ?? 0).toBe(0);
  });
});
