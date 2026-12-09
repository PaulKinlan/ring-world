import { CIRC_QUANTUM_M, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import chordPlannerFlag, { CHORD_PLANNER_FLAG } from '../flags/chord-planner.ts';
import { attachChordPlanner, shouldIgnoreChordPlannerHotkey } from './boot.ts';
import {
  CHORD_PLANNER_STORAGE_KEY,
  computeChordPlan,
  loadChordPlannerPrefs,
  MAX_ARC_DEG,
  MIN_ARC_DEG,
  normZero,
  saveChordPlannerPrefs,
} from './planner.ts';
import { createChordPlannerUi } from './ui.ts';

function makeLiveSpec(): RingSpec {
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
  min?: string;
  max?: string;
  step?: string;
  value?: string;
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
    code: 'KeyP',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 80,
    target: null,
    ...overrides,
  };
}

describe('chord-planner physics & persistence', () => {
  it('computes chord geometry, savings vs Flycycle & Ship, sagitta, and corona/rimwall cautions', () => {
    const great60 = computeChordPlan({
      presetId: 'great',
      arcDeg: 60,
      pos: { ts0: 0, s: 1000, u: 0, h: 10 },
    });
    expect(great60.advisory).toBe('NOMINAL');
    expect(great60.coronaWarning).toBe(false);
    // For phi = 60 deg, chord = 2*R*sin(30 deg) = R
    expect(great60.chordDistM).toBeCloseTo(great60.radiusM, -3);
    expect(great60.rimArcM).toBeGreaterThan(great60.chordDistM);
    expect(great60.sagittaDropM).toBeGreaterThan(0);
    expect(great60.launchDeltaVMps).toBeGreaterThan(0);
    expect(great60.minEffectiveG).toBeCloseTo(0.866, 2);
    expect(great60.savedVsFlycycleS).toBeGreaterThan(great60.savedVsShipS);
    expect(great60.savedVsShipS).toBeGreaterThan(0);

    // High-angle hop on Great Ring enters inner solar corona hazard zone
    const great155 = computeChordPlan({
      presetId: 'great',
      arcDeg: 155,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(great155.coronaWarning).toBe(true);
    expect(great155.advisory).toBe('CORONA_CAUTION');

    // Same 155 deg arc on Bishop ring (external light) stays clear of any central star
    const bishop155 = computeChordPlan({
      presetId: 'bishop',
      arcDeg: 155,
      pos: { ts0: 0, s: 0, u: 0, h: 10 },
    });
    expect(bishop155.coronaWarning).toBe(false);
    expect(bishop155.advisory).toBe('NOMINAL');

    // Small ring near rimwall edge warns RIM_RISK
    const smallRim = computeChordPlan({
      presetId: 'small',
      arcDeg: 30,
      pos: { ts0: 0, s: 0, u: 158_500, h: 10 },
    });
    expect(smallRim.rimwallRisk).toBe(true);
    expect(smallRim.advisory).toBe('RIM_RISK');
  });

  it('clamps arc bounds, guards NaN/-0, and isolates storage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const lowClamp = computeChordPlan({ presetId: 'small', arcDeg: -10 });
    expect(lowClamp.arcDeg).toBe(MIN_ARC_DEG);

    const highClamp = computeChordPlan({ presetId: 'small', arcDeg: 300 });
    expect(highClamp.arcDeg).toBe(MAX_ARC_DEG);

    const nanSafe = computeChordPlan({
      spec: makeLiveSpec(),
      presetId: 'live',
      arcDeg: Number.NaN,
      pos: { ts0: 0, s: Number.NaN, u: -0, h: Number.POSITIVE_INFINITY },
    });
    expect(Number.isFinite(nanSafe.chordDistM)).toBe(true);
    expect(Object.is(nanSafe.lateralOffsetM, 0)).toBe(true);
    expect(nanSafe.arcDeg).toBe(45);

    expect(
      loadChordPlannerPrefs({
        getItem() {
          throw new Error('denied');
        },
      }),
    ).toEqual({ presetId: 'live', arcDeg: 45 });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveChordPlannerPrefs({ presetId: 'bishop', arcDeg: 90 }, storage);
    expect(store.get(CHORD_PLANNER_STORAGE_KEY)).toBe('{"presetId":"bishop","arcDeg":90}');
    expect(loadChordPlannerPrefs(storage)).toEqual({ presetId: 'bishop', arcDeg: 90 });
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const spec = makeLiveSpec();
    const pos = { ts0: 1, s: Math.min(CIRC_QUANTUM_M - 1, 50_000), u: 1000, h: 100 };
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          computeChordPlan({ spec, pos, presetId: 'live', arcDeg: 75 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[chord-planner] computeChordPlan=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('chord-planner UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createChordPlannerUi({
      doc: doc as unknown as Document,
      onSelectPreset: vi.fn(),
      onChangeArcDeg: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-chord-planner-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-chord-planner[hidden]');
    expect(css).toContain('html.aw-clean .aw-chord-planner');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-chord-planner');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-chord-planner')).toBe(true);
    expect(rootEl.dataset.panel).toBe('chord-planner');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-cp-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+P pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyP',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const plan = computeChordPlan({ presetId: 'small', arcDeg: 60 });
    ui.setVisible(true);
    ui.update(plan);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('Chord Dist');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-chord-planner-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreChordPlannerHotkey(
        makeKeyEvent({ isComposing: true }),
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreChordPlannerHotkey(makeKeyEvent({ altKey: false }), doc as unknown as Document),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreChordPlannerHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
      true,
    );

    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const pos = { ts0: 0, s: 1000, u: 0, h: 12 };
    const app = {
      spec: makeLiveSpec(),
      readLiveView: () => ({ pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'fly' }),
    } as unknown as App;

    const handle = attachChordPlanner(app, {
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
    handle.setArcDeg(120);
    expect(handle.ui.root.textContent).toContain('Arc 120°');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-chord-planner-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(CHORD_PLANNER_FLAG).toBe('chord-planner');
    expect(chordPlannerFlag.name).toBe('chord-planner');
    expect(chordPlannerFlag.configure).toBeUndefined();
    expect(typeof chordPlannerFlag.apply).toBe('function');
  });
});
