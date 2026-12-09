import type { RingSpec } from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import flagModule, { RING_CODEX_FLAG } from '../flags/ring-codex.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachRingCodex } from './boot.ts';
import {
  buildRingCodex,
  CODEX_TABS,
  loadCodexBookmarks,
  RING_CODEX_TOGGLE_KEY,
  saveCodexBookmarks,
  searchCodexEntries,
  shouldIgnoreCodexHotkey,
} from './codex.ts';

class FakeElement {
  readonly tagName: string;
  readonly attrs = new Map<string, string>();
  readonly children: FakeElement[] = [];
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  parent: FakeElement | null = null;
  textContent = '';
  value = '';
  hidden = false;
  isContentEditable = false;

  readonly classList = {
    has: (name: string): boolean => (this.attrs.get('class') ?? '').split(/\s+/).includes(name),
    contains: (name: string): boolean => this.classList.has(name),
    add: (name: string): void => {
      const cur = (this.attrs.get('class') ?? '').split(/\s+/).filter(Boolean);
      if (!cur.includes(name)) cur.push(name);
      this.attrs.set('class', cur.join(' '));
    },
    remove: (name: string): void => {
      const cur = (this.attrs.get('class') ?? '').split(/\s+/).filter((c) => c !== name);
      this.attrs.set('class', cur.join(' '));
    },
  };

  constructor(tag: string) {
    this.tagName = tag.toUpperCase();
  }

  get type(): string {
    return this.attrs.get('type') ?? '';
  }

  setAttribute(name: string, val: string): void {
    this.attrs.set(name, val);
  }

  getAttribute(name: string): string | null {
    return this.attrs.get(name) ?? null;
  }

  appendChild(child: FakeElement): FakeElement {
    child.parent = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: FakeElement[]): void {
    for (const node of nodes) this.appendChild(node);
  }

  replaceChildren(...nodes: FakeElement[]): void {
    for (const c of this.children) c.parent = null;
    this.children.length = 0;
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parent) return;
    const idx = this.parent.children.indexOf(this);
    if (idx >= 0) this.parent.children.splice(idx, 1);
    this.parent = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn),
    );
  }

  dispatchKey(ev: unknown): void {
    for (const fn of [...(this.listeners.get('keydown') ?? [])]) fn(ev);
  }

  click(): void {
    for (const fn of [...(this.listeners.get('click') ?? [])]) fn({});
  }

  triggerInput(nextValue: string): void {
    this.value = nextValue;
    for (const fn of [...(this.listeners.get('input') ?? [])]) fn({});
  }

  walk(pred: (el: FakeElement) => boolean): FakeElement | null {
    if (pred(this)) return this;
    for (const child of this.children) {
      const hit = child.walk(pred);
      if (hit) return hit;
    }
    return null;
  }
}

class FakeDocument {
  readonly documentElement = new FakeElement('html');
  readonly head = new FakeElement('head');
  readonly body = new FakeElement('body');
  activeElement: FakeElement | null = null;
  dialogOpen = false;
  modalOpen = false;
  cleanPanelOpen = false;
  throwOnQuery = false;

  createElement(tag: string): FakeElement {
    return new FakeElement(tag);
  }

  querySelector(selector: string): FakeElement | null {
    if (this.throwOnQuery) {
      throw new Error('querySelector blocked');
    }
    if (selector === 'dialog[open]') return this.dialogOpen ? new FakeElement('dialog') : null;
    if (selector === '[aria-modal="true"]:not([hidden])') {
      return this.modalOpen ? new FakeElement('div') : null;
    }
    if (selector === '.aw-ui.aw-clean') {
      return this.cleanPanelOpen ? new FakeElement('div') : null;
    }
    if (selector.startsWith('.')) {
      const cls = selector.slice(1);
      return this.body.walk((el) => el.classList.has(cls));
    }
    return null;
  }
}

class FakeWindow {
  readonly listeners = new Map<string, Array<(ev: unknown) => void>>();
  location = { search: '' };

  addEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type) ?? [];
    arr.push(fn);
    this.listeners.set(type, arr);
  }

  removeEventListener(type: string, fn: (ev: unknown) => void): void {
    const arr = this.listeners.get(type);
    if (!arr) return;
    this.listeners.set(
      type,
      arr.filter((item) => item !== fn),
    );
  }

  dispatch(type: string, ev: unknown): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn(ev);
  }
}

function makeCodexKeyEvent(overrides: Record<string, unknown> = {}): KeyboardEvent {
  const ev: Record<string, unknown> = {
    type: 'keydown',
    code: RING_CODEX_TOGGLE_KEY,
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    isComposing: false,
    keyCode: 75,
    defaultPrevented: false,
    target: null,
    preventDefault() {
      ev.defaultPrevented = true;
    },
    ...overrides,
  };
  return ev as unknown as KeyboardEvent;
}

describe('ring-codex indexing, search, storage & #5106 guards', () => {
  const spec = ringSpecFromName('amber-reach', presets.small).spec;

  it('builds 4 live tabs including RingSpec physics, fauna catalog, and curated Ring-Addresses', () => {
    const codex = buildRingCodex(spec);
    expect(codex.ringName).toBe(spec.name);
    for (const tab of CODEX_TABS) {
      expect(codex.entries.some((e) => e.tab === tab.id)).toBe(true);
    }
    expect(codex.entries.some((e) => e.linkPath === '/r/amber-reach')).toBe(true);
    expect(codex.entries.some((e) => e.tab === 'ecology' && e.id.startsWith('eco-sp-'))).toBe(true);

    const searchHits = searchCodexEntries(codex.entries, 'all', 'amber reach');
    expect(searchHits.some((e) => e.id === 'lore-amber-reach')).toBe(true);
    const engHits = searchCodexEntries(codex.entries, 'engineering', 'curvature');
    expect(engHits).toHaveLength(1);
    expect(engHits[0]?.id).toBe('eng-spin');
  });

  it('persists bookmarks safely and catches throwing localStorage getters', () => {
    const store = new Map<string, string>();
    const okStorage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    expect(saveCodexBookmarks(['eng-geometry', 'eng-geometry', 'craft-flycycle'], okStorage)).toBe(
      true,
    );
    expect(loadCodexBookmarks(okStorage)).toEqual(['eng-geometry', 'craft-flycycle']);

    const origDesc = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    try {
      Object.defineProperty(globalThis, 'localStorage', {
        configurable: true,
        get() {
          throw new Error('SecurityError');
        },
      });
      expect(loadCodexBookmarks()).toEqual([]);
      expect(saveCodexBookmarks(['eng-geometry'])).toBe(false);
    } finally {
      if (origDesc) {
        Object.defineProperty(globalThis, 'localStorage', origDesc);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }
  });

  it('enforces collision-free Alt+Shift+K and all #5106 guards including querySelector throw fall-through', () => {
    const doc = new FakeDocument();
    const asDoc = doc as unknown as Document;

    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(false);
    // Plain KeyK and Shift+K must be ignored (0 collision with Share/Fauna Guide).
    expect(
      shouldIgnoreCodexHotkey(makeCodexKeyEvent({ altKey: false, shiftKey: false }), asDoc),
    ).toBe(true);
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent({ altKey: false }), asDoc)).toBe(true);
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent({ ctrlKey: true }), asDoc)).toBe(true);
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent({ isComposing: true }), asDoc)).toBe(true);
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent({ keyCode: 229 }), asDoc)).toBe(true);
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent({ repeat: true }), asDoc)).toBe(true);

    const editable = new FakeElement('input');
    editable.setAttribute('type', 'search');
    const host = new FakeElement('div');
    expect(
      shouldIgnoreCodexHotkey(
        makeCodexKeyEvent({
          target: host,
          composedPath: () => [editable, host],
        }),
        asDoc,
      ),
    ).toBe(true);

    // querySelector throw must not bypass activeElement / composedPath checks or crash.
    doc.throwOnQuery = true;
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(false);
    expect(
      shouldIgnoreCodexHotkey(
        makeCodexKeyEvent({
          target: host,
          composedPath: () => [editable, host],
        }),
        asDoc,
      ),
    ).toBe(true);
    doc.throwOnQuery = false;

    doc.cleanPanelOpen = true;
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(true);
    doc.cleanPanelOpen = false;

    doc.dialogOpen = true;
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(true);
    doc.dialogOpen = false;

    doc.modalOpen = true;
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(true);
    doc.modalOpen = false;

    doc.documentElement.classList.add('aw-clean');
    expect(shouldIgnoreCodexHotkey(makeCodexKeyEvent(), asDoc)).toBe(true);
  });
});

describe('ring-codex controller, UI isolation & flag lifecycle', () => {
  function makeTestApp() {
    const ringListeners = new Set<() => void>();
    let currentSpec: RingSpec = ringSpecFromName('amber-reach', presets.small).spec;
    const app = {
      get spec() {
        return currentSpec;
      },
      onRingChange(cb: () => void) {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
      triggerRingSwap(nextSpec = ringSpecFromName('dawn-channel', presets.great).spec) {
        currentSpec = nextSpec;
        for (const cb of [...ringListeners]) cb();
      },
    } as unknown as App & { triggerRingSwap(nextSpec?: RingSpec): void };
    return { app, ringListeners };
  }

  it('mounts safe-DOM UI, handles Alt+Shift+K / Escape / Space isolation / search / bookmarks, and cleans up on stop()', () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    const { app, ringListeners } = makeTestApp();
    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };

    const ctrl = attachRingCodex(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
      storage,
    });

    expect(doc.head.children).toHaveLength(1);
    const root = doc.querySelector('.aw-codex-root');
    const drawer = doc.querySelector('.aw-codex-drawer');
    const status = doc.querySelector('.aw-codex-status');
    expect(root).not.toBeNull();
    expect(drawer?.hidden).toBe(true);
    expect(status?.getAttribute('aria-live')).toBe('polite');
    expect(status?.children).toHaveLength(0);

    // Alt+Shift+K opens codex.
    win.dispatch('keydown', makeCodexKeyEvent());
    expect(ctrl.snapshot().open).toBe(true);
    expect(drawer?.hidden).toBe(false);

    // Space inside root stops propagation; Escape and Alt+Shift+K pass through.
    let spaceStopped = false;
    root?.dispatchKey({
      code: 'Space',
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation() {
        spaceStopped = true;
      },
    });
    expect(spaceStopped).toBe(true);

    for (const ev of [
      { code: 'Escape', shiftKey: false, altKey: false },
      { code: RING_CODEX_TOGGLE_KEY, shiftKey: true, altKey: true },
    ]) {
      let stopped = false;
      root?.dispatchKey({
        ...ev,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stopped = true;
        },
      });
      expect(stopped).toBe(false);
    }

    // Search input and bookmark toggle update snapshot cleanly.
    const searchInput = doc.querySelector('.aw-codex-search');
    searchInput?.triggerInput('Scale Height');
    expect(ctrl.snapshot().query).toBe('Scale Height');
    expect(ctrl.snapshot().entries.some((e) => e.id === 'eng-containment')).toBe(true);
    expect(ctrl.toggleBookmark('eng-containment')).toBe(true);
    expect(ctrl.snapshot().bookmarks).toContain('eng-containment');

    // Escape closes open drawer.
    win.dispatch('keydown', makeCodexKeyEvent({ code: 'Escape', altKey: false, shiftKey: false }));
    expect(ctrl.snapshot().open).toBe(false);

    // Ring swap updates codex ring metadata.
    app.triggerRingSwap(ringSpecFromName('kulnon-berosrus', presets.great).spec);
    expect(ctrl.snapshot().ringName).toBe('kulnon-berosrus');

    // stop() cleans style, DOM, listeners, and ignores post-stop mutations.
    ctrl.stop();
    ctrl.stop();
    expect(doc.head.children).toHaveLength(0);
    expect(doc.querySelector('.aw-codex-root')).toBeNull();
    expect(win.listeners.get('keydown') ?? []).toHaveLength(0);
    expect(ringListeners.size).toBe(0);
    ctrl.setOpen(true);
    ctrl.selectTab('craft');
    expect(ctrl.snapshot().open).toBe(false);
    expect(ctrl.snapshot().activeTab).toBe('all');
  });

  it('skips mounting during ?benchShot=1 and registers cleanly as opt-in flag', async () => {
    const doc = new FakeDocument();
    const win = new FakeWindow();
    win.location.search = '?flags=ring-codex&benchShot=1';
    const { app } = makeTestApp();
    const ctrl = attachRingCodex(app, {
      document: doc as unknown as Document,
      window: win as unknown as Window,
    });
    expect(doc.querySelector('.aw-codex-root')).toBeNull();
    ctrl.stop();

    expect(flagModule.name).toBe(RING_CODEX_FLAG);
    expect(flagModule.configure).toBeUndefined();
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(RING_CODEX_FLAG);
    const all = allFlags();
    expect(all.some((f) => f.name === RING_CODEX_FLAG)).toBe(true);
    expect(flagsOn([RING_CODEX_FLAG], all).map((f) => f.name)).toContain(RING_CODEX_FLAG);

    const stop = flagModule.apply?.(app);
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
  });
});
