import {
  cloneBindings,
  defaultBindings,
  type LiveInputTarget,
  PAD,
  padCode,
  rebindAction,
} from '@arcward/input';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  attachBindingsEditorOptions,
  BINDINGS_EDITOR_SECTION_ATTR,
  BINDINGS_EDITOR_SECTION_VALUE,
  BINDINGS_EDITOR_STYLE_ID,
  CUSTOM_BINDINGS_CHANGE_EVENT,
  CUSTOM_BINDINGS_OPTION_KEY,
  clearStoredCustomBindings,
  describeRebindOutcome,
  formatActionBindingSummary,
  MAX_SHARED_OPTIONS_BYTES,
  mountBindingsEditorSection,
  OPTIONS_STORAGE_KEY,
  readStoredCustomBindings,
  saveStoredCustomBindings,
} from './bindings-editor.ts';

class MockElement {
  readonly tagName: string;
  readonly style = { removeProperty: vi.fn() };
  readonly dataset: Record<string, string> = {};
  readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, Set<{ fn: (ev: unknown) => void; capture: boolean }>>();
  readonly children: MockElement[] = [];
  parentNode: MockElement | null = null;
  className = '';
  id = '';
  type = '';
  textContent = '';
  hidden = false;
  disabled = false;
  open = true;
  readonly ownerDocument: MockDocument;

  constructor(tagName: string, ownerDocument: MockDocument) {
    this.tagName = tagName.toLowerCase();
    this.ownerDocument = ownerDocument;
  }

  setAttribute(k: string, v: string): void {
    this.attributes.set(k, v);
    if (k === 'id') this.id = v;
  }

  getAttribute(k: string): string | null {
    return this.attributes.get(k) ?? null;
  }

  appendChild(child: MockElement): MockElement {
    child.parentNode = this;
    this.children.push(child);
    return child;
  }

  append(...nodes: MockElement[]): void {
    for (const n of nodes) this.appendChild(n);
  }

  insertBefore(node: MockElement, ref: MockElement | null): MockElement {
    if (!ref) return this.appendChild(node);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    this.children.splice(idx, 0, node);
    return node;
  }

  remove(): void {
    if (!this.parentNode) return;
    const idx = this.parentNode.children.indexOf(this);
    if (idx >= 0) this.parentNode.children.splice(idx, 1);
    this.parentNode = null;
  }

  addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add({ fn, capture: Boolean(capture) });
  }

  removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === fn && entry.capture === Boolean(capture)) {
        set.delete(entry);
      }
    }
  }

  dispatchEvent(ev: { type: string; target?: unknown; [k: string]: unknown }): void {
    const event = { target: this, preventDefault: vi.fn(), stopPropagation: vi.fn(), ...ev };
    for (const entry of [...(this.listeners.get(ev.type) ?? [])]) {
      entry.fn(event);
    }
    if (this.parentNode && (ev.type === 'click' || ev.type === 'pointerdown')) {
      this.parentNode.dispatchEvent({ ...event, type: ev.type, target: event.target });
    }
  }

  closest(selector: string): MockElement | null {
    let cur: MockElement | null = this;
    while (cur) {
      if (matchesSimpleSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelectorAll(selector: string): MockElement[] {
    const out: MockElement[] = [];
    const walk = (node: MockElement) => {
      for (const c of node.children) {
        if (matchesSimpleSelector(c, selector)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }

  querySelector(selector: string): MockElement | null {
    if (selector.startsWith(':scope > ')) {
      const sub = selector.slice(':scope > '.length);
      return this.children.find((c) => matchesSimpleSelector(c, sub)) ?? null;
    }
    return this.querySelectorAll(selector)[0] ?? null;
  }
}

function matchesSimpleSelector(el: MockElement, selector: string): boolean {
  if (selector === '*') return true;
  if (selector.startsWith('[') && selector.endsWith(']')) {
    const inner = selector.slice(1, -1);
    const eq = inner.indexOf('=');
    if (eq >= 0) {
      const attr = inner.slice(0, eq);
      const val = inner.slice(eq + 1).replace(/^"|"$/g, '');
      return el.getAttribute(attr) === val;
    }
    return el.attributes.has(inner);
  }
  if (selector.startsWith('.')) {
    const cls = selector.slice(1);
    return el.className.split(/\s+/).includes(cls);
  }
  if (selector === 'dialog') return el.tagName === 'dialog';
  if (selector === 'dialog.aw-opt-dialog') {
    return el.tagName === 'dialog' && el.className.split(/\s+/).includes('aw-opt-dialog');
  }
  return el.tagName === selector;
}

class MockDocument {
  readonly head: MockElement;
  readonly body: MockElement;
  readonly defaultView: MockWindow;
  readonly listeners = new Map<string, Set<(ev: unknown) => void>>();

  constructor(win: MockWindow) {
    this.defaultView = win;
    this.head = new MockElement('head', this);
    this.body = new MockElement('body', this);
  }

  createElement(tag: string): MockElement {
    return new MockElement(tag, this);
  }

  getElementById(id: string): MockElement | null {
    return (
      this.head.querySelectorAll('*').find((e) => e.id === id) ??
      this.body.querySelectorAll('*').find((e) => e.id === id) ??
      null
    );
  }

  querySelectorAll(selector: string): MockElement[] {
    return this.body.querySelectorAll(selector);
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

  dispatchEvent(ev: { type: string }): void {
    for (const fn of [...(this.listeners.get(ev.type) ?? [])]) fn(ev);
  }
}

class MockWindow {
  readonly listeners = new Map<string, Set<{ fn: (ev: unknown) => void; capture: boolean }>>();
  readonly rafQueue: Array<{ id: number; cb: () => void }> = [];
  nextRafId = 1;
  pads: Array<Gamepad | null> = [];
  readonly CustomEvent = class {
    readonly type: string;
    readonly detail: unknown;
    constructor(type: string, init?: { detail?: unknown }) {
      this.type = type;
      this.detail = init?.detail;
    }
  };
  readonly navigator = {
    getGamepads: () => this.pads,
  };

  requestAnimationFrame = (cb: () => void): number => {
    const id = this.nextRafId++;
    this.rafQueue.push({ id, cb });
    return id;
  };

  cancelAnimationFrame = (id: number): void => {
    const idx = this.rafQueue.findIndex((r) => r.id === id);
    if (idx >= 0) this.rafQueue.splice(idx, 1);
  };

  flushNextRaf(): void {
    const item = this.rafQueue.shift();
    item?.cb();
  }

  addEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    let set = this.listeners.get(type);
    if (!set) {
      set = new Set();
      this.listeners.set(type, set);
    }
    set.add({ fn, capture: Boolean(capture) });
  }

  removeEventListener(type: string, fn: (ev: unknown) => void, capture = false): void {
    const set = this.listeners.get(type);
    if (!set) return;
    for (const entry of set) {
      if (entry.fn === fn && entry.capture === Boolean(capture)) {
        set.delete(entry);
      }
    }
  }

  dispatchEvent(ev: { type: string; [k: string]: unknown }): void {
    const event = { preventDefault: vi.fn(), stopPropagation: vi.fn(), ...ev };
    for (const entry of [...(this.listeners.get(ev.type) ?? [])]) {
      entry.fn(event);
    }
  }
}

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    map,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
  };
}

function makePad(pressedIndices: readonly number[]): Gamepad {
  const buttons = Array.from({ length: 16 }, (_, i) => ({
    pressed: pressedIndices.includes(i),
    touched: pressedIndices.includes(i),
    value: pressedIndices.includes(i) ? 1 : 0,
  }));
  return {
    id: 'test-pad',
    index: 0,
    connected: true,
    mapping: 'standard',
    axes: [0, 0, 0, 0],
    buttons,
    timestamp: 0,
  } as unknown as Gamepad;
}

describe('options-drawer key & gamepad rebinding UI (Refs #4857)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads/saves customBindings in arcward.options.v1 without clobbering foreign keys or accepting polluted/oversized blobs', () => {
    expect(readStoredCustomBindings(null)).toBeNull();
    expect(readStoredCustomBindings({ getItem: () => '{bad' })).toBeNull();
    expect(
      readStoredCustomBindings({
        getItem: () => {
          throw new Error('blocked');
        },
      }),
    ).toBeNull();
    expect(
      readStoredCustomBindings({
        getItem: () => JSON.stringify({ pad: 'a'.repeat(MAX_SHARED_OPTIONS_BYTES + 10) }),
      }),
    ).toBeNull();

    const pollutedStorage = makeMemoryStorage({
      [OPTIONS_STORAGE_KEY]:
        '{"fovDeg":90,"__proto__":{"polluted":true},"customBindings":{"version":1,"bindings":{"__proto__":["KeyZ"],"jump":["KeyF"]}}}',
    });
    expect(readStoredCustomBindings(pollutedStorage)).toBeNull();

    const store = makeMemoryStorage({
      [OPTIONS_STORAGE_KEY]: JSON.stringify({
        fovDeg: 95,
        quality: 'high',
        uiScale: 1.15,
        showPerfHud: true,
        flagOverrides: { weather: true },
      }),
    });

    const rebound = rebindAction(defaultBindings, 'jump', 'KeyF');
    expect(rebound.ok).toBe(true);
    if (!rebound.ok) return;

    expect(saveStoredCustomBindings(rebound.bindings, store)).toBe(true);
    const savedObj = JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(savedObj.fovDeg).toBe(95);
    expect(savedObj.quality).toBe('high');
    expect(savedObj.uiScale).toBe(1.15);
    expect(savedObj.showPerfHud).toBe(true);
    expect(savedObj.flagOverrides).toEqual({ weather: true });
    expect(savedObj[CUSTOM_BINDINGS_OPTION_KEY]).toBeTruthy();

    const reloaded = readStoredCustomBindings(store);
    expect(reloaded?.jump).toContain('KeyF');
    expect(reloaded?.flyToggle).toContain('Space');

    // Resetting to defaults deletes customBindings cleanly while keeping foreign keys intact.
    expect(clearStoredCustomBindings(store)).toBe(true);
    const afterClear = JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}') as Record<
      string,
      unknown
    >;
    expect(afterClear.fovDeg).toBe(95);
    expect(Object.hasOwn(afterClear, CUSTOM_BINDINGS_OPTION_KEY)).toBe(false);
  });

  it('hydrates saved bindings onto InputHandle on attach and stays untouched when default', () => {
    const win = new MockWindow();
    const doc = new MockDocument(win);
    const setBindings = vi.fn();
    const input: LiveInputTarget = { setBindings };

    // 1. No saved customBindings -> do not overwrite startup bindings (e.g. keyboardLookBindings).
    const emptyStore = makeMemoryStorage();
    const stopDefault = attachBindingsEditorOptions({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: emptyStore,
      input,
    });
    expect(setBindings).not.toHaveBeenCalled();
    stopDefault();

    // 2. Saved customBindings -> pushes immediately to live InputHandle.
    const custom = rebindAction(defaultBindings, 'jump', 'KeyF');
    expect(custom.ok).toBe(true);
    if (!custom.ok) return;
    const savedStore = makeMemoryStorage();
    saveStoredCustomBindings(custom.bindings, savedStore);

    const stopHydrated = attachBindingsEditorOptions({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: savedStore,
      input,
    });
    expect(setBindings).toHaveBeenCalledTimes(1);
    expect(setBindings.mock.calls[0]?.[0]?.jump).toContain('KeyF');
    stopHydrated();
  });

  it('mounts inside Options dialogs, supports keyboard/mouse/gamepad capture, Esc dialog guard, conflict swaps, Reset & clean teardown', () => {
    const win = new MockWindow();
    const doc = new MockDocument(win);
    const dialog = doc.createElement('dialog');
    dialog.className = 'aw-opt-dialog';
    const statusFooter = doc.createElement('div');
    statusFooter.className = 'aw-opt-status';
    dialog.appendChild(statusFooter);
    doc.body.appendChild(dialog);

    const store = makeMemoryStorage({
      [OPTIONS_STORAGE_KEY]: JSON.stringify({ fovDeg: 100 }),
    });
    const setBindings = vi.fn();
    const events: unknown[] = [];
    win.addEventListener(CUSTOM_BINDINGS_CHANGE_EVENT, (ev) => events.push(ev));

    const stop = attachBindingsEditorOptions({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      storage: store,
      input: { setBindings },
    });

    const section = dialog.querySelector(
      `[${BINDINGS_EDITOR_SECTION_ATTR}="${BINDINGS_EDITOR_SECTION_VALUE}"]`,
    );
    expect(section).not.toBeNull();
    expect(doc.getElementById(BINDINGS_EDITOR_STYLE_ID)?.textContent).toContain(
      '@media (forced-colors: active)',
    );
    expect(dialog.children.indexOf(section as MockElement)).toBeLessThan(
      dialog.children.indexOf(statusFooter),
    );

    const jumpKeyBtn = section?.querySelector('[data-rebind-action="jump"]') as MockElement;
    const allActionBtns =
      section?.querySelectorAll('[data-rebind-action="jump"]') ?? ([] as MockElement[]);
    const jumpPadBtn = allActionBtns.find(
      (b) => b.getAttribute('data-rebind-device') === 'gamepad',
    ) as MockElement;
    const captureBar = section?.querySelector('[data-rebind-capture-bar]') as MockElement;
    const mousePadBtn = section?.querySelector('[data-rebind-mouse-pad]') as MockElement;
    const statusEl = section?.querySelector('[data-rebind-status]') as MockElement;
    const resetJumpBtn = section?.querySelector('[data-rebind-reset="jump"]') as MockElement;
    const resetAllBtn = section?.querySelector('[data-rebind-reset-all]') as MockElement;

    expect(jumpKeyBtn.textContent).toBe('Space');
    expect(resetAllBtn.disabled).toBe(true);

    // 1. Enter capture, then press Escape -> cancels capture AND prevents dialog close!
    jumpKeyBtn.dispatchEvent({ type: 'click' });
    expect(captureBar.hidden).toBe(false);
    expect(jumpKeyBtn.dataset.listening).toBe('true');

    const escEv = {
      type: 'keydown',
      code: 'Escape',
      key: 'Escape',
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      stopPropagation: vi.fn(),
    };
    win.dispatchEvent(escEv);
    expect(escEv.preventDefault).toHaveBeenCalledOnce();
    expect(escEv.stopImmediatePropagation).toHaveBeenCalledOnce();
    expect(captureBar.hidden).toBe(true);
    expect(statusEl.textContent).toBe('Rebind canceled.');

    // Native <dialog> cancel event during capture is also intercepted safely.
    jumpKeyBtn.dispatchEvent({ type: 'click' });
    const cancelEv = {
      type: 'cancel',
      preventDefault: vi.fn(),
      stopImmediatePropagation: vi.fn(),
      stopPropagation: vi.fn(),
    };
    dialog.dispatchEvent(cancelEv);
    expect(cancelEv.preventDefault).toHaveBeenCalledOnce();
    expect(captureBar.hidden).toBe(true);

    // 2. Capture KeyF for jump -> live swaps Space -> flyToggle cleanly!
    jumpKeyBtn.dispatchEvent({ type: 'click' });
    win.dispatchEvent({ type: 'keydown', code: 'KeyF', key: 'f' });
    expect(jumpKeyBtn.textContent).toBe('F');
    expect(jumpPadBtn.textContent).toBe('Pad: A / Cross'); // gamepad untouched!
    expect(statusEl.dataset.tone).toBe('swap');
    expect(statusEl.textContent).toContain('swapped Space to Toggle Walk / Fly');
    expect(resetJumpBtn.disabled).toBe(false);
    expect(resetAllBtn.disabled).toBe(false);
    expect(setBindings).toHaveBeenCalled();
    expect(events.length).toBeGreaterThanOrEqual(1);
    expect(readStoredCustomBindings(store)?.jump).toContain('KeyF');
    expect(JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}').fovDeg).toBe(100);

    // 3. Mouse button capture on capture pad -> captures Mouse2 (Right Click).
    jumpKeyBtn.dispatchEvent({ type: 'click' });
    mousePadBtn.dispatchEvent({ type: 'pointerdown', button: 2 });
    expect(jumpKeyBtn.textContent).toBe('Right Click');
    expect(readStoredCustomBindings(store)?.jump).toContain('Mouse2');

    // 4. Gamepad capture ignores initially held buttons, binds fresh button edge on RAF.
    win.pads = [makePad([PAD.a])]; // A held before clicking
    jumpPadBtn.dispatchEvent({ type: 'click' });
    expect(win.rafQueue.length).toBe(1);
    win.flushNextRaf(); // still only held A -> stays listening
    expect(captureBar.hidden).toBe(false);
    win.pads = [makePad([PAD.a, PAD.rb])]; // fresh RB edge
    win.flushNextRaf();
    expect(captureBar.hidden).toBe(true);
    expect(jumpPadBtn.textContent).toBe('Pad: RB / R1');
    expect(readStoredCustomBindings(store)?.jump).toContain(padCode(PAD.rb));

    // 5. Per-action reset restores jump, Reset All clears customBindings cleanly.
    resetJumpBtn.dispatchEvent({ type: 'click' });
    expect(jumpPadBtn.textContent).toBe('Pad: A / Cross');
    resetAllBtn.dispatchEvent({ type: 'click' });
    expect(resetAllBtn.disabled).toBe(true);
    expect(readStoredCustomBindings(store)).toBeNull();
    expect(JSON.parse(store.getItem(OPTIONS_STORAGE_KEY) ?? '{}').fovDeg).toBe(100);

    // 6. Teardown removes section, listeners, RAF, and style element.
    stop();
    expect(
      dialog.querySelector(`[${BINDINGS_EDITOR_SECTION_ATTR}="${BINDINGS_EDITOR_SECTION_VALUE}"]`),
    ).toBeNull();
    expect(doc.getElementById(BINDINGS_EDITOR_STYLE_ID)).toBeNull();
    expect(win.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(win.rafQueue.length).toBe(0);
  });

  it('formats action summaries and swap notices cleanly for all edge cases', () => {
    expect(
      formatActionBindingSummary(cloneBindings(defaultBindings), 'lookUp', 'pointer-key'),
    ).toBe('Unbound');
    expect(
      describeRebindOutcome('jump', 'KeyF', {
        ok: false,
        reason: 'conflict',
        conflicts: ['flyToggle'],
      }),
    ).toEqual({
      text: 'Could not bind Jump / Climb to F (conflict).',
      tone: 'warn',
    });

    // Direct mountBindingsEditorSection smoke check for .aw-opt-grid host.
    const win = new MockWindow();
    const doc = new MockDocument(win);
    const grid = doc.createElement('div');
    grid.className = 'aw-opt-grid';
    doc.body.appendChild(grid);
    const noopStop = mountBindingsEditorSection({
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      host: grid as unknown as HTMLElement,
      controller: {
        getBindings: () => cloneBindings(defaultBindings),
        attach: () => {},
        rebind: () => ({ ok: true, bindings: defaultBindings, swapped: [], conflicts: [] }),
        unbind: () => defaultBindings,
        clearAction: () => defaultBindings,
        resetAction: () => defaultBindings,
        resetAll: () => defaultBindings,
        applyPreset: () => defaultBindings,
        exportJson: () => '{}',
        importJson: () => ({ ok: true, bindings: defaultBindings }),
        subscribe: () => () => {},
      },
    });
    expect(grid.children.length).toBe(1);
    noopStop.stop();
    expect(grid.children.length).toBe(0);
  });
});
