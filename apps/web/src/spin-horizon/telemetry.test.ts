import {
  type CraftTelemetry,
  type RingSpec,
  rotatingFrameAcceleration,
  STANDARD_GRAVITY_MPS2,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import spinHorizonFlag, { SPIN_HORIZON_FLAG } from '../flags/spin-horizon.ts';
import { attachSpinHorizon, shouldIgnoreSpinHorizonHotkey } from './boot.ts';
import {
  loadSpinHorizonPrefs,
  MAX_SPIN_HORIZON_PREFS_BYTES,
  normZero,
  resolveHorizonPreset,
  SPIN_HORIZON_STORAGE_KEY,
  type SpinHorizonInput,
  type SpinHorizonPresetId,
  sampleSpinHorizon,
  saveSpinHorizonPrefs,
} from './telemetry.ts';
import { createSpinHorizonUi, SPIN_HORIZON_CSS } from './ui.ts';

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

function makeCraft(overrides: Partial<CraftTelemetry> = {}): CraftTelemetry {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 90,
    velS: 90,
    velU: 0,
    velH: 0,
    altAglM: 120,
    energy: 0.9,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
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
    code: 'KeyH',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 72,
    target: null,
    ...overrides,
  };
}

describe('spin-horizon telemetry & persistence', () => {
  it('computes spinward vs antispinward g, Coriolis bank, boost G-load, dyn pressure, and stall warnings', () => {
    const spinShip = sampleSpinHorizon({
      presetId: 'bishop',
      craft: makeCraft({ tier: 'ship', speedMps: 600, velS: 600, velH: 60 }),
      look: [0.3, 0.1],
    });
    expect(spinShip.direction).toBe('SPINWARD');
    expect(spinShip.spinwardG).toBeGreaterThan(spinShip.antiSpinwardG);
    expect(spinShip.effectiveG).toBeCloseTo(spinShip.spinwardG, 5);
    expect(spinShip.coriolisBankDeg).toBeGreaterThan(0);
    expect(spinShip.dynPressurePa).toBeGreaterThan(100_000);
    expect(spinShip.stallMarginPct).toBeGreaterThan(100);
    expect(spinShip.regime).toBe('NOMINAL');

    // Antispinward slow flycycle below 22 m/s stall threshold -> STALL_WARN
    const stall = sampleSpinHorizon({
      presetId: 'small',
      craft: makeCraft({ speedMps: 12, velS: -12, airDensity: 1 }),
    });
    expect(stall.direction).toBe('ANTISPINWARD');
    expect(stall.regime).toBe('STALL_WARN');
    expect(stall.stallMarginPct).toBeLessThan(0);

    // High boost pull-up rate -> boostGLoad > 2.8 -> CAUTION
    const highG = sampleSpinHorizon({
      presetId: 'great',
      craft: makeCraft({ speedMps: 600, velS: 600, velH: 200 }),
      dtS: 0.1,
      prevPitchDeg: -10,
    });
    expect(highG.boostGLoad).toBeGreaterThan(2.8);
    expect(highG.regime).toBe('CAUTION');
  });

  it('guards NaN/-0 inputs and isolates localStorage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const res = sampleSpinHorizon({
      spec: makeGreatLiveSpec(),
      presetId: 'live',
      craft: makeCraft({
        speedMps: Number.NaN,
        velS: -0,
        velU: Number.NaN,
        velH: Number.POSITIVE_INFINITY,
        airDensity: Number.NaN,
      }),
      look: [Number.NaN, -0],
      dtS: Number.NaN,
    });
    expect(Number.isFinite(res.effectiveG)).toBe(true);
    expect(Object.is(res.spinwardVelMps, 0)).toBe(true);

    expect(
      loadSpinHorizonPrefs({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toEqual({ presetId: 'live' });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveSpinHorizonPrefs({ presetId: 'bishop' }, storage);
    expect(store.get(SPIN_HORIZON_STORAGE_KEY)).toBe('{"presetId":"bishop"}');
    expect(loadSpinHorizonPrefs(storage)).toEqual({ presetId: 'bishop' });
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const spec = makeGreatLiveSpec();
    const craft = makeCraft({ tier: 'ship', speedMps: 600, velS: 600, velH: 40 });
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          sampleSpinHorizon({
            spec,
            craft,
            look: [0.25, 0.05],
            presetId: 'live',
            dtS: 0.016,
            prevPitchDeg: 3,
          });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[spin-horizon] sampleSpinHorizon=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('spin-horizon UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createSpinHorizonUi({
      doc: doc as unknown as Document,
      onSelectPreset: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-spin-horizon-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-spin-horizon[hidden]');
    expect(css).toContain('html.aw-clean .aw-spin-horizon');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-spin-horizon');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-spin-horizon')).toBe(true);
    expect(rootEl.dataset.panel).toBe('spin-horizon');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-sh-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+H pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyH',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const sample = sampleSpinHorizon({ presetId: 'bishop', craft: makeCraft() });
    ui.setVisible(true);
    ui.update(sample);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('SPINWARD');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-spin-horizon-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards Alt+Shift+H hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreSpinHorizonHotkey(
        makeKeyEvent({ isComposing: true }),
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSpinHorizonHotkey(
        makeKeyEvent({ altKey: false, shiftKey: false }), // KeyH = Clean View / chord-drive
        doc as unknown as Document,
      ),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreSpinHorizonHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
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

    const handle = attachSpinHorizon(app, {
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
    expect(handle.ui.root.textContent).toContain('NOMINAL');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-spin-horizon-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(SPIN_HORIZON_FLAG).toBe('spin-horizon');
    expect(spinHorizonFlag.name).toBe('spin-horizon');
    expect(spinHorizonFlag.configure).toBeUndefined();
    expect(typeof spinHorizonFlag.apply).toBe('function');
  });

  it('guards prototype presets, extreme velS overflow, negative stall-margin display, visibilitychange rAF & ref-counted style', () => {
    // Prototype-key preset & nullish/array inputs never throw.
    expect(resolveHorizonPreset('toString' as unknown as SpinHorizonPresetId).label).toBe(
      'Great Ring',
    );
    expect(Number.isFinite(sampleSpinHorizon(null as unknown as SpinHorizonInput).effectiveG)).toBe(
      true,
    );
    const extreme = sampleSpinHorizon({
      presetId: 'constructor' as unknown as SpinHorizonPresetId,
      spec: [] as unknown as RingSpec,
      craft: makeCraft({ velS: 1e200, velU: 1e200, velH: 1e200, speedMps: 1e200 }),
    });
    expect(Number.isFinite(extreme.airspeedMps)).toBe(true);
    expect(Number.isFinite(extreme.effectiveG)).toBe(true);
    expect(Number.isFinite(extreme.dynPressurePa)).toBe(true);
    expect(Number.isFinite(extreme.boostGLoad)).toBe(true);

    // Oversized prefs payload rejected cleanly.
    const bigRaw = `{"presetId":"bishop","pad":"${'x'.repeat(MAX_SPIN_HORIZON_PREFS_BYTES)}"}`;
    expect(loadSpinHorizonPrefs({ getItem: () => bigRaw })).toEqual({ presetId: 'live' });

    // Negative stall margin renders "-45%" (not "+-45%"), and 999.6 Pa rounds to "1.0 kPa".
    const doc = makeFakeDoc();
    const ui = createSpinHorizonUi({ doc: doc as unknown as Document });
    const stallSample = sampleSpinHorizon({
      presetId: 'small',
      craft: makeCraft({ speedMps: 12, velS: -12, airDensity: 1 }),
    });
    ui.update({ ...stallSample, dynPressurePa: 999.6 });
    expect(ui.root.textContent).not.toContain('+-');
    expect(ui.root.textContent).toContain('1.0 kPa');
    ui.destroy();

    // 5 Clean View selectors + mobile 100dvw/100dvh/36px before forced-colors.
    expect(SPIN_HORIZON_CSS).toContain('body.aw-clean .aw-spin-horizon');
    expect(SPIN_HORIZON_CSS).toContain('.aw-ui.aw-clean .aw-spin-horizon');
    expect(SPIN_HORIZON_CSS).toContain('100dvw');
    expect(SPIN_HORIZON_CSS).toContain('100dvh');
    expect(SPIN_HORIZON_CSS.indexOf('@media (max-width: 680px)')).toBeGreaterThan(-1);
    expect(SPIN_HORIZON_CSS.indexOf('@media (max-width: 680px)')).toBeLessThan(
      SPIN_HORIZON_CSS.indexOf('@media (forced-colors: active)'),
    );

    // Full composedPath walk & ref-counted style lifecycle.
    expect(
      shouldIgnoreSpinHorizonHotkey(
        makeKeyEvent({
          composedPath: () => [
            { tagName: 'SPAN' } as unknown as EventTarget,
            { tagName: 'INPUT', type: 'search' } as unknown as EventTarget,
          ],
        }),
        doc as unknown as Document,
      ),
    ).toBe(true);
    const ui1 = createSpinHorizonUi({ doc: doc as unknown as Document });
    const ui2 = createSpinHorizonUi({ doc: doc as unknown as Document });
    ui1.destroy();
    expect(doc.head.querySelector('#aw-spin-horizon-style')).not.toBeNull();
    ui2.destroy();
    expect(doc.head.querySelector('#aw-spin-horizon-style')).toBeNull();

    // Tab visibilitychange pauses rAF when hidden and resumes cleanly on visible.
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
    const handle = attachSpinHorizon(app, {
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
    hidden = true;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(0);
    hidden = false;
    for (const fn of visListeners) fn();
    expect(rafCbs.size).toBe(1);
    handle.stop();
    expect(visListeners.size).toBe(0);
  });

  it('removes axial Coriolis, respects zero spin & open-ring R/2 frame, and tracks live view pose/spin (#6025)', () => {
    const R = 10_000;
    const omega = Math.sqrt(STANDARD_GRAVITY_MPS2 / R);
    const openRing: RingSpec = {
      ...makeGreatLiveSpec(),
      ends: 'rim',
      radiusM: R,
      circumferenceM: 2 * Math.PI * R,
      gravityG: 1,
      spinMps: omega * R,
    };

    // Purely axial flight (velU != 0, velS = 0, velH = 0) has zero rotating-frame Coriolis.
    const axial = sampleSpinHorizon({
      spec: openRing,
      presetId: 'live',
      craft: makeCraft({ tier: 'ship', speedMps: 400, velS: 0, velU: 400, velH: 0 }),
    });
    expect(axial.coriolisBankDeg).toBe(0);
    expect(axial.boostGLoad).toBeCloseTo(axial.effectiveG, 6);
    expect(axial.direction).toBe('CROSSRING');

    // Open ring at h = R/2 matches @arcward/core rotatingFrameAcceleration at rest and in climb.
    const halfR = R * 0.5;
    const openHalfStatic = sampleSpinHorizon({
      spec: openRing,
      presetId: 'live',
      pos: { ts0: 0, s: 0, u: 0, h: halfR },
    });
    const coreRest = rotatingFrameAcceleration(R, omega, halfR, 0, 0);
    expect(openHalfStatic.effectiveG).toBeCloseTo(-coreRest.aH / STANDARD_GRAVITY_MPS2, 6);
    expect(openHalfStatic.effectiveG).toBeCloseTo(0.5, 6);

    const velS = 120;
    const velH = 40;
    const openHalfMove = sampleSpinHorizon({
      spec: openRing,
      presetId: 'live',
      pos: { ts0: 0, s: 0, u: 0, h: halfR },
      craft: makeCraft({ tier: 'ship', speedMps: Math.hypot(velS, velH), velS, velU: 0, velH }),
    });
    const coreMove = rotatingFrameAcceleration(R, omega, halfR, velS, velH);
    const expectedEffMs2 = -coreMove.aH;
    const expectedBankDeg = (Math.atan2(coreMove.aS, expectedEffMs2) * 180) / Math.PI;
    expect(openHalfMove.effectiveG).toBeCloseTo(expectedEffMs2 / STANDARD_GRAVITY_MPS2, 6);
    expect(openHalfMove.coriolisBankDeg).toBeCloseTo(expectedBankDeg, 6);

    // Zero-spin ring is never clamped up to 0.05 g.
    const stoppedSpec: RingSpec = { ...openRing, spinMps: 0, gravityG: 0 };
    expect(resolveHorizonPreset('live', stoppedSpec).gravityG).toBe(0);
    const stoppedSample = sampleSpinHorizon({ spec: stoppedSpec, presetId: 'live' });
    expect(stoppedSample.spinVelocityMps).toBe(0);
    expect(stoppedSample.omegaRadS).toBe(0);
    expect(stoppedSample.effectiveG).toBe(0);
    expect(stoppedSample.coriolisBankDeg).toBe(0);

    // attachSpinHorizon tracks live view altitude/velocity and live sim spin updates.
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    const viewHandlers = new Set<(msg: unknown) => void>();
    const livePos = { ts0: 0, s: 0, u: 0, h: halfR };
    const app = {
      spec: openRing,
      readLiveView: () => ({ tick: 12, pos: livePos, look: [0, 0] as const }),
      sim: {
        on(type: string, fn: (msg: unknown) => void) {
          if (type === 'view') viewHandlers.add(fn);
          return () => viewHandlers.delete(fn);
        },
      },
    } as unknown as App;
    const handle = attachSpinHorizon(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: true,
    });
    expect(handle.ui.root.textContent).toContain('0.50g');
    for (const fn of viewHandlers) {
      fn({ pos: livePos, look: [0, 0], timeS: 1, mode: 'fly', spinMps: 0, gravityG: 0 });
    }
    expect(handle.ui.root.textContent).toContain('0.00g');
    handle.stop();
  });
});
