import { CIRC_QUANTUM_M, type RingSpec } from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import shadowSundialFlag, { SHADOW_SUNDIAL_FLAG } from '../flags/shadow-sundial.ts';
import { attachShadowSundial, shouldIgnoreShadowSundialHotkey } from './boot.ts';
import {
  loadSundialPrefs,
  normZero,
  SHADOW_SUNDIAL_STORAGE_KEY,
  sampleShadowSundial,
  saveSundialPrefs,
} from './sundial.ts';
import { createShadowSundialUi } from './ui.ts';

function makeGreatLiveSpec(): RingSpec {
  return {
    gen: 'default',
    name: 'live-great',
    seed: 7n,
    ringClass: 'great',
    radiusM: 153_000_000_000,
    widthM: 1_600_000_000,
    circumferenceM: 961_327_352_043,
    gravityG: 1,
    spinMps: 1_225_000,
    rotationS: 784_757,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: {
      kind: 'squares',
      plates: {
        count: 20,
        plateRadiusM: 32_130_000_000,
        angularLength: Math.PI / 20,
        periodS: 20 * 108_000,
        phase: 0,
      },
    },
    oceanFraction: 0.5,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
    condition: 'pristine',
    rimWallHeightM: 102_000,
  };
}

interface FakeEl {
  tagName: string;
  namespaceURI: string | null;
  className: string;
  id: string;
  children: FakeEl[];
  parentElement: FakeEl | null;
  attributes: Record<string, string>;
  dataset: Record<string, string>;
  listeners: Record<string, Array<(e: unknown) => void>>;
  hidden: boolean;
  type?: string;
  isContentEditable?: boolean;
  innerHTML?: string;
  _ownText: string;
  textContent: string;
  appendChild: (child: FakeEl) => FakeEl;
  append: (...nodes: FakeEl[]) => void;
  remove: () => void;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  removeAttribute: (k: string) => void;
  addEventListener: (ev: string, fn: (e: unknown) => void) => void;
  removeEventListener: (ev: string, fn: (e: unknown) => void) => void;
  dispatchEvent: (ev: { type: string; [k: string]: unknown }) => boolean;
  querySelector: (sel: string) => FakeEl | null;
  contains: (node: unknown) => boolean;
  classList: {
    _set: Set<string>;
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
    toggle: (c: string, force?: boolean) => boolean;
  };
}

function makeFakeElement(tag: string, namespaceURI: string | null = null): FakeEl {
  const classes = new Set<string>();
  const el: FakeEl = {
    tagName: tag.toUpperCase(),
    namespaceURI,
    className: '',
    id: '',
    children: [],
    parentElement: null,
    attributes: {},
    dataset: {},
    listeners: {},
    hidden: false,
    _ownText: '',
    get textContent() {
      if (this.children.length > 0) {
        return this.children.map((c) => c.textContent).join('');
      }
      return this._ownText;
    },
    set textContent(v: string) {
      this._ownText = String(v);
      this.children = [];
    },
    appendChild(child: FakeEl) {
      child.parentElement = this;
      this.children.push(child);
      return child;
    },
    append(...nodes: FakeEl[]) {
      for (const n of nodes) {
        this.appendChild(n);
      }
    },
    remove() {
      if (!this.parentElement) return;
      const idx = this.parentElement.children.indexOf(this);
      if (idx >= 0) {
        this.parentElement.children.splice(idx, 1);
      }
      this.parentElement = null;
    },
    setAttribute(k: string, v: string) {
      this.attributes[k] = String(v);
      if (k === 'class') {
        this.className = String(v);
        classes.clear();
        for (const cls of String(v).split(/\s+/).filter(Boolean)) {
          classes.add(cls);
        }
      }
      if (k === 'id') {
        this.id = String(v);
      }
    },
    getAttribute(k: string): string | null {
      return Object.hasOwn(this.attributes, k) ? (this.attributes[k] ?? null) : null;
    },
    removeAttribute(k: string) {
      delete this.attributes[k];
    },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      if (!this.listeners[ev]) this.listeners[ev] = [];
      this.listeners[ev].push(fn);
    },
    removeEventListener(ev: string, fn: (e: unknown) => void) {
      const list = this.listeners[ev];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchEvent(ev: { type: string; [k: string]: unknown }) {
      const list = this.listeners[ev.type] ?? [];
      for (const fn of [...list]) {
        fn(ev);
      }
      return true;
    },
    querySelector(sel: string): FakeEl | null {
      for (const child of this.children) {
        if (sel.startsWith('#') && child.id === sel.slice(1)) return child;
        if (sel.startsWith('.') && child.className.split(/\s+/).includes(sel.slice(1)))
          return child;
        if (sel.startsWith('[') && sel.endsWith(']')) {
          const inner = sel.slice(1, -1);
          const [attr, rawVal] = inner.split('=');
          if (attr && rawVal && child.attributes[attr] === rawVal.replaceAll('"', '')) {
            return child;
          }
        }
        const deep = child.querySelector(sel);
        if (deep) return deep;
      }
      return null;
    },
    contains(node: unknown): boolean {
      if (node === this) return true;
      return this.children.some((c) => c.contains(node));
    },
    classList: {
      _set: classes,
      add(...cs: string[]) {
        for (const c of cs) classes.add(c);
        el.className = [...classes].join(' ');
      },
      remove(...cs: string[]) {
        for (const c of cs) classes.delete(c);
        el.className = [...classes].join(' ');
      },
      contains(c: string) {
        return classes.has(c) || el.className.split(/\s+/).includes(c);
      },
      toggle(c: string, force?: boolean) {
        const has = classes.has(c);
        const next = force ?? !has;
        if (next) classes.add(c);
        else classes.delete(c);
        el.className = [...classes].join(' ');
        return next;
      },
    },
  };
  return el;
}

function makeFakeDoc(opts?: { queryThrowSelectors?: string[] }) {
  const head = makeFakeElement('head');
  const body = makeFakeElement('body');
  const documentElement = makeFakeElement('html');
  documentElement.appendChild(head);
  documentElement.appendChild(body);
  const matchesMap = new Map<string, FakeEl | null>();

  return {
    head,
    body,
    documentElement,
    activeElement: body as unknown as Element | null,
    createElement(tag: string) {
      return makeFakeElement(tag, null) as unknown as HTMLElement;
    },
    createElementNS(ns: string, tag: string) {
      return makeFakeElement(tag, ns) as unknown as Element;
    },
    getElementById(id: string) {
      return documentElement.querySelector(`#${id}`) as unknown as HTMLElement | null;
    },
    querySelector(sel: string) {
      if (opts?.queryThrowSelectors?.includes(sel)) {
        throw new Error(`Unsupported selector: ${sel}`);
      }
      if (matchesMap.has(sel)) {
        return (matchesMap.get(sel) ?? null) as unknown as Element | null;
      }
      return documentElement.querySelector(sel) as unknown as Element | null;
    },
    _setMatch(sel: string, el: FakeEl | null) {
      matchesMap.set(sel, el);
    },
  };
}

function makeFakeWin() {
  const listeners: Record<string, Array<(e: unknown) => void>> = {};
  return {
    location: { search: '' },
    addEventListener(ev: string, fn: (e: unknown) => void) {
      if (!listeners[ev]) listeners[ev] = [];
      listeners[ev].push(fn);
    },
    removeEventListener(ev: string, fn: (e: unknown) => void) {
      const list = listeners[ev];
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
    dispatchKey(e: Record<string, unknown>) {
      for (const fn of [...(listeners.keydown ?? [])]) {
        fn(e);
      }
    },
  };
}

function makeKeyEvent(
  overrides: Partial<KeyboardEvent> & { composedPath?: () => readonly EventTarget[] } = {},
) {
  return {
    code: 'KeyU',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 85,
    target: null,
    ...overrides,
  };
}

describe('shadow-sundial physics & persistence', () => {
  it('computes UMBRA, DAWN, DAYLIGHT, DUSK, plate transit, and Arch twilight lux across presets', () => {
    const umbra = sampleShadowSundial({
      presetId: 'great',
      timeS: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(umbra.phase).toBe('UMBRA');
    expect(umbra.plateIndex).toBe(0);
    expect(umbra.plateCount).toBe(20);
    expect(umbra.sunVisible).toBe(0);
    expect(umbra.irradianceWm2).toBe(0);
    expect(umbra.nextTransitionLabel).toBe('Dawn');
    expect(umbra.nextTransitionS).toBeGreaterThan(0);

    const dawn = sampleShadowSundial({
      presetId: 'great',
      timeS: 27_000, // 0.25 of 108_000s day
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(dawn.phase).toBe('DAWN');

    const noon = sampleShadowSundial({
      presetId: 'great',
      timeS: 54_000, // 0.50 of 108_000s day
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(noon.phase).toBe('DAYLIGHT');
    expect(noon.irradianceWm2).toBeGreaterThan(1300);
    expect(noon.nextTransitionLabel).toBe('Dusk');

    const dusk = sampleShadowSundial({
      presetId: 'great',
      timeS: 81_000, // 0.75 of 108_000s day
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(dusk.phase).toBe('DUSK');
    expect(dusk.nextTransitionLabel).toBe('Umbra');

    // Bishop ring (wider apparent arch overhead) reflects far brighter Arch twilight lux than Great Ring
    const bishopMidnight = sampleShadowSundial({
      presetId: 'bishop',
      timeS: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(bishopMidnight.plateIndex).toBeNull();
    expect(bishopMidnight.archTwilightLux).toBeGreaterThan(umbra.archTwilightLux);
  });

  it('guards NaN/-0 inputs and isolates localStorage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const res = sampleShadowSundial({
      spec: makeGreatLiveSpec(),
      presetId: 'live',
      timeS: Number.NaN,
      scrubOffsetS: -0,
      pos: { ts0: 0, s: Number.NaN, u: -0, h: Number.POSITIVE_INFINITY },
    });
    expect(Number.isFinite(res.dayFraction)).toBe(true);
    expect(Number.isFinite(res.irradianceWm2)).toBe(true);

    expect(
      loadSundialPrefs({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toEqual({ presetId: 'live', scrubOffsetS: 0 });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveSundialPrefs({ presetId: 'small', scrubOffsetS: 1200 }, storage);
    expect(store.get(SHADOW_SUNDIAL_STORAGE_KEY)).toBe('{"presetId":"small","scrubOffsetS":1200}');
    expect(loadSundialPrefs(storage)).toEqual({ presetId: 'small', scrubOffsetS: 1200 });
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const spec = makeGreatLiveSpec();
    const pos = { ts0: 1, s: Math.min(CIRC_QUANTUM_M - 1, 50_000), u: 1000, h: 100 };
    const out = createLightSample();
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          sampleShadowSundial({ spec, pos, timeS: 54_000, presetId: 'live' }, out);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[shadow-sundial] sampleShadowSundial=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('shadow-sundial UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createShadowSundialUi({
      doc: doc as unknown as Document,
      onSelectPreset: vi.fn(),
      onScrubStep: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-shadow-sundial-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-shadow-sundial[hidden]');
    expect(css).toContain('html.aw-clean .aw-shadow-sundial');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-shadow-sundial');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-shadow-sundial')).toBe(true);
    expect(rootEl.dataset.panel).toBe('shadow-sundial');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-sd-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+U pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyU',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const sample = sampleShadowSundial({ presetId: 'great', timeS: 54_000 });
    ui.setVisible(true);
    ui.update(sample);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('DAYLIGHT');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-shadow-sundial-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards Alt+Shift+U hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreShadowSundialHotkey(
        makeKeyEvent({ isComposing: true }),
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreShadowSundialHotkey(
        makeKeyEvent({ altKey: false }), // Shift+U belongs to system-space
        doc as unknown as Document,
      ),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreShadowSundialHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
      true,
    );

    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const pos = { ts0: 0, s: 1000, u: 0, h: 12 };
    const app = {
      spec: makeGreatLiveSpec(),
      readLiveView: () => ({ pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 54_000, mode: 'fly' }),
    } as unknown as App;

    const handle = attachShadowSundial(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: false,
      raf: (cb) => {
        rafId += 1;
        rafCbs.set(rafId, cb);
        return rafId;
      },
      cancelRaf: (id) => {
        rafCbs.delete(id);
      },
    });

    expect(rafCbs.size).toBe(0);

    win.dispatchKey({ ...makeKeyEvent(), preventDefault: vi.fn() });
    expect(handle.ui.isVisible()).toBe(true);
    expect(rafCbs.size).toBe(1);

    handle.setPreset('bishop');
    handle.setScrubOffsetS(500);
    expect(handle.ui.root.textContent).toContain('orbital');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-shadow-sundial-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(SHADOW_SUNDIAL_FLAG).toBe('shadow-sundial');
    expect(shadowSundialFlag.name).toBe('shadow-sundial');
    expect(shadowSundialFlag.configure).toBeUndefined();
    expect(typeof shadowSundialFlag.apply).toBe('function');
  });
});
