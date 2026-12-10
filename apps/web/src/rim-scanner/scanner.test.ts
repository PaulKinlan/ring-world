import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import rimScannerFlag, { RIM_SCANNER_FLAG } from '../flags/rim-scanner.ts';
import { attachRimScanner, shouldIgnoreRimScannerHotkey } from './boot.ts';
import {
  DEFAULT_SCAN_RANGE_M,
  loadRimScannerPrefs,
  MAX_RIM_SCANNER_PREFS_BYTES,
  normZero,
  RIM_SCAN_COUNT,
  RIM_SCANNER_STORAGE_KEY,
  type RimScannerInput,
  type RimScannerPresetId,
  resolveRimPreset,
  sampleRimProfile,
  saveRimScannerPrefs,
  wrapRimScannerAbsS,
} from './profiler.ts';
import { createRimScannerUi, RIM_SCANNER_CSS } from './ui.ts';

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
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 86_400, phase: 0 } },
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
    code: 'KeyI',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 73,
    target: null,
    ...overrides,
  };
}

describe('rim-scanner profile & persistence', () => {
  it('computes 48 forward samples, Rule-7 curvature rise d^2/(2R), biomes, and horizon crest', () => {
    const great = sampleRimProfile({
      presetId: 'great',
      rangeM: 25_000,
      pos: { ts0: 0, s: 1000, u: 0, h: 12 },
    });
    expect(great.samples.length).toBe(RIM_SCAN_COUNT);
    // 25 km^2 / (2 * 153e9) = 0.00204 m
    expect(great.endCurvatureRiseM).toBeCloseTo(0.00204, 4);

    const bishop = sampleRimProfile({
      presetId: 'bishop',
      rangeM: 25_000,
      pos: { ts0: 0, s: 1000, u: 0, h: 12 },
    });
    expect(bishop.samples.length).toBe(RIM_SCAN_COUNT);
    // 25 km^2 / (2 * 1e6) = 312.5 m
    expect(bishop.endCurvatureRiseM).toBeCloseTo(312.5, 3);
    expect(bishop.horizonCrestDistM).toBeGreaterThan(0);

    // Custom live heightAt exercises SPILL_PEAK & grade calculation cleanly
    const peakProf = sampleRimProfile({
      presetId: 'small',
      rangeM: 10_000,
      pos: { ts0: 0, s: 0, u: 0, h: 50 },
      heightAt: (s) => (s > 4000 ? 2500 : 10),
    });
    expect(peakProf.horizonCrestBiome).toBe('SPILL_PEAK');
    expect(peakProf.steepestGradePct).toBeGreaterThan(100);

    // Heading directly into Rimwall edge flags RIMWALL biome
    const rimProf = sampleRimProfile({
      presetId: 'small',
      rangeM: 5_000,
      headingRad: Math.PI / 2,
      pos: { ts0: 0, s: 0, u: 158_500, h: 100 },
    });
    expect(rimProf.samples[rimProf.samples.length - 1]?.biome).toBe('RIMWALL');
  });

  it('guards NaN/-0 inputs and isolates localStorage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const res = sampleRimProfile({
      spec: makeGreatLiveSpec(),
      presetId: 'live',
      rangeM: Number.NaN,
      headingRad: Number.NaN,
      pos: { ts0: 0, s: Number.NaN, u: -0, h: Number.POSITIVE_INFINITY },
    });
    expect(res.rangeM).toBe(DEFAULT_SCAN_RANGE_M);
    expect(Number.isFinite(res.endCurvatureRiseM)).toBe(true);

    expect(
      loadRimScannerPrefs({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toEqual({ presetId: 'live', rangeM: DEFAULT_SCAN_RANGE_M });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveRimScannerPrefs({ presetId: 'bishop', rangeM: 15_000 }, storage);
    expect(store.get(RIM_SCANNER_STORAGE_KEY)).toBe('{"presetId":"bishop","rangeM":15000}');
    expect(loadRimScannerPrefs(storage)).toEqual({ presetId: 'bishop', rangeM: 15_000 });
  });

  it('meets <= 0.15 ms/call CPU budget for 48-sample sweep (10x CI cap 1.50 ms)', async () => {
    const spec = makeGreatLiveSpec();
    const pos = { ts0: 0, s: 1000, u: 0, h: 200 };
    const N = 100;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          sampleRimProfile({ spec, pos, presetId: 'live', rangeM: 25_000, headingRad: 0.4 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[rim-scanner] sampleRimProfile(48)=${perCallMs.toFixed(5)} ms/call (budget 0.150 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.15 ms/call; Rule-9 10x CI cap <= 1.50 ms/call
    expect(perCallMs).toBeLessThan(1.5);
  });
});

describe('rim-scanner UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createRimScannerUi({
      doc: doc as unknown as Document,
      onSelectPreset: vi.fn(),
      onSelectRangeM: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-rim-scanner-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-rim-scanner[hidden]');
    expect(css).toContain('html.aw-clean .aw-rim-scanner');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-rim-scanner');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-rim-scanner')).toBe(true);
    expect(rootEl.dataset.panel).toBe('rim-scanner');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-rs-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+I pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyI',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const prof = sampleRimProfile({ presetId: 'bishop', rangeM: 25_000 });
    ui.setVisible(true);
    ui.update(prof);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('312 m');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-rim-scanner-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards Alt+Shift+I hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreRimScannerHotkey(makeKeyEvent({ isComposing: true }), doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreRimScannerHotkey(
        makeKeyEvent({ altKey: false, shiftKey: false }), // KeyI belongs to survey-callouts
        doc as unknown as Document,
      ),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreRimScannerHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
      true,
    );

    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const pos = { ts0: 0, s: 1000, u: 0, h: 12 };
    const app = {
      spec: makeGreatLiveSpec(),
      readLiveView: () => ({ pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'fly' }),
    } as unknown as App;

    const handle = attachRimScanner(app, {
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
    handle.setRangeM(25_000);
    expect(handle.ui.root.textContent).toContain('312 m');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-rim-scanner-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(RIM_SCANNER_FLAG).toBe('rim-scanner');
    expect(rimScannerFlag.name).toBe('rim-scanner');
    expect(rimScannerFlag.configure).toBeUndefined();
    expect(typeof rimScannerFlag.apply).toBe('function');
  });

  it('guards prototype presets, extreme ts0=1e305 wrap, non-bigint seed, visibilitychange rAF & ref-counted style', () => {
    // Prototype-key preset & non-bigint seed never throw or leak Object.prototype.
    expect(resolveRimPreset('toString' as unknown as RimScannerPresetId).label).toBe('Great Ring');
    const badSeedSpec = { ...makeGreatLiveSpec(), seed: 'not-bigint' as unknown as bigint };
    expect(resolveRimPreset('live', badSeedSpec).seedFactor).toBe(1);

    // Extreme ts0 = 1e305 & s = 1e308 stay finite; throwing heightAt & null input are isolated.
    expect(
      Number.isFinite(wrapRimScannerAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 0 }, 31_457_280)),
    ).toBe(true);
    const extreme = sampleRimProfile({
      presetId: 'toString' as unknown as RimScannerPresetId,
      spec: [] as unknown as RingSpec,
      pos: { ts0: 1e305, s: 1e308, u: 0, h: 12 },
      heightAt: () => {
        throw new Error('height boom');
      },
    });
    expect(extreme.samples).toHaveLength(RIM_SCAN_COUNT);
    expect(Number.isFinite(extreme.endCurvatureRiseM)).toBe(true);
    expect(sampleRimProfile(null as unknown as RimScannerInput).samples).toHaveLength(
      RIM_SCAN_COUNT,
    );

    // Oversized prefs payload rejected cleanly.
    const bigRaw = `{"presetId":"bishop","pad":"${'x'.repeat(MAX_RIM_SCANNER_PREFS_BYTES)}"}`;
    expect(loadRimScannerPrefs({ getItem: () => bigRaw })).toEqual({
      presetId: 'live',
      rangeM: DEFAULT_SCAN_RANGE_M,
    });

    // 5 Clean View selectors + mobile 100dvw/100dvh/36px before forced-colors.
    expect(RIM_SCANNER_CSS).toContain('body.aw-clean .aw-rim-scanner');
    expect(RIM_SCANNER_CSS).toContain('.aw-ui.aw-clean .aw-rim-scanner');
    expect(RIM_SCANNER_CSS).toContain('100dvw');
    expect(RIM_SCANNER_CSS).toContain('100dvh');
    expect(RIM_SCANNER_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(RIM_SCANNER_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      RIM_SCANNER_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Full composedPath walk blocks nested editable input at index > 0.
    const doc = makeFakeDoc();
    expect(
      shouldIgnoreRimScannerHotkey(
        makeKeyEvent({
          composedPath: () => [
            { tagName: 'SPAN' } as unknown as EventTarget,
            { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
          ],
        }),
        doc as unknown as Document,
      ),
    ).toBe(true);

    // Ref-counted style stays alive while a second instance remains mounted.
    const ui1 = createRimScannerUi({ doc: doc as unknown as Document });
    const ui2 = createRimScannerUi({ doc: doc as unknown as Document });
    ui1.destroy();
    expect(doc.head.querySelector('#aw-rim-scanner-style')).not.toBeNull();
    ui2.destroy();
    expect(doc.head.querySelector('#aw-rim-scanner-style')).toBeNull();

    // Tab visibilitychange pauses rAF when hidden and resumes on visible; Escape respects IME.
    let hidden = false;
    const visListeners = new Set<() => void>();
    const docVis = Object.assign(makeFakeDoc(), {
      addEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') visListeners.add(fn);
      },
      removeEventListener(type: string, fn: () => void) {
        if (type === 'visibilitychange') visListeners.delete(fn);
      },
    });
    Object.defineProperty(docVis, 'hidden', { get: () => hidden, configurable: true });
    const win = makeFakeWin();
    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const app = {
      spec: makeGreatLiveSpec(),
      readLiveView: () => {
        throw new Error('live boom');
      },
    } as unknown as App;
    const handle = attachRimScanner(app, {
      doc: docVis as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: true,
      raf: (cb) => {
        rafId += 1;
        rafCbs.set(rafId, cb);
        return rafId;
      },
      cancelRaf: (id) => {
        rafCbs.delete(id);
      },
    });
    expect(rafCbs.size).toBe(1);
    win.dispatchKey({ code: 'Escape', isComposing: true });
    expect(handle.ui.isVisible()).toBe(true);
    hidden = true;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(0);
    hidden = false;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(1);
    handle.stop();
    expect(visListeners.size).toBe(0);
  });
});
