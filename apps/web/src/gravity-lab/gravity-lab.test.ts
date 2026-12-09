import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import gravityLabFlag, { GRAVITY_LAB_FLAG } from '../flags/gravity-lab.ts';
import { attachGravityLab, shouldIgnoreGravityLabHotkey } from './boot.ts';
import {
  GRAVITY_LAB_STORAGE_KEY,
  loadGravityLabPrefs,
  normZero,
  sampleGravityLab,
  saveGravityLabPrefs,
} from './centrifuge.ts';
import { createGravityLabUi } from './ui.ts';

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
    code: 'KeyY',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 89,
    target: null,
    ...overrides,
  };
}

describe('gravity-lab physics & persistence', () => {
  it('computes sqrt(g*r), centrifuge effective-g, zero-g anti-spinward balance, Coriolis drift, and craft vectors', () => {
    const great = sampleGravityLab({ presetId: 'great' });
    expect(great.band).toBe('EARTHLIKE');
    expect(great.spinVelocityMps).toBeCloseTo(1_224_915, -2); // ~1,225 km/s
    expect(great.effectiveG).toBeCloseTo(1, 3);
    expect(great.craftVectors.map((v) => v.label)).toEqual(['Walk', 'Flycycle', 'Ship']);

    const bishop = sampleGravityLab({ presetId: 'bishop', dropHeightM: 100 });
    expect(bishop.spinVelocityMps).toBeCloseTo(3_131.55, 1); // ~3.13 km/s
    expect(bishop.coriolisDriftM).toBeGreaterThan(0.5); // ~0.94 m at 100 m drop
    expect(bishop.coriolisDriftM).toBeGreaterThan(great.coriolisDriftM);

    // Anti-spinward travel at exact zero-g threshold -> MICRO_G (~0 g)
    const zeroG = sampleGravityLab({
      presetId: 'small',
      spinwardOffsetMps: -sampleGravityLab({ presetId: 'small' }).spinVelocityMps,
    });
    expect(zeroG.band).toBe('MICRO_G');
    expect(zeroG.effectiveG).toBeCloseTo(0, 6);

    // Fast spinward travel -> HEAVY_G (4.0 g at +vSpin)
    const smallBase = sampleGravityLab({ presetId: 'small' });
    const heavyG = sampleGravityLab({
      presetId: 'small',
      spinwardOffsetMps: smallBase.spinVelocityMps,
    });
    expect(heavyG.band).toBe('HEAVY_G');
    expect(heavyG.effectiveG).toBeCloseTo(4, 3);
  });

  it('guards NaN/-0 inputs and isolates localStorage failures', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const res = sampleGravityLab({
      spec: makeGreatLiveSpec(),
      presetId: 'live',
      spinwardOffsetMps: Number.NaN,
      dropHeightM: -0,
    });
    expect(Number.isFinite(res.effectiveG)).toBe(true);
    expect(Object.is(res.spinwardVelMps, 0)).toBe(true);

    expect(
      loadGravityLabPrefs({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toEqual({ presetId: 'live', spinwardOffsetMps: 0 });

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveGravityLabPrefs({ presetId: 'bishop', spinwardOffsetMps: -500 }, storage);
    expect(store.get(GRAVITY_LAB_STORAGE_KEY)).toBe(
      '{"presetId":"bishop","spinwardOffsetMps":-500}',
    );
    expect(loadGravityLabPrefs(storage)).toEqual({ presetId: 'bishop', spinwardOffsetMps: -500 });
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const spec = makeGreatLiveSpec();
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          sampleGravityLab({ spec, presetId: 'live', spinwardOffsetMps: 600 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[gravity-lab] sampleGravityLab=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; Rule-9 10x CI cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('gravity-lab UI, hotkeys, & lazy flag', () => {
  it('enforces #5106 CSS rules, createElementNS SVG, stopPropagation, and teardown', () => {
    const doc = makeFakeDoc();
    const ui = createGravityLabUi({
      doc: doc as unknown as Document,
      onSelectPreset: vi.fn(),
      onChangeOffsetFraction: vi.fn(),
      onRequestClose: vi.fn(),
    });

    const styleEl = doc.head.querySelector('#aw-gravity-lab-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-gravity-lab[hidden]');
    expect(css).toContain('html.aw-clean .aw-gravity-lab');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-gravity-lab');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-gravity-lab')).toBe(true);
    expect(rootEl.dataset.panel).toBe('gravity-lab');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-gl-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+Y pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyY',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const sample = sampleGravityLab({ presetId: 'bishop' });
    ui.setVisible(true);
    ui.update(sample, 0);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('Flycycle (90m/s)');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-gravity-lab-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });

  it('guards Alt+Shift+Y hotkeys, pauses rAF while hidden, and cleans up on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    expect(
      shouldIgnoreGravityLabHotkey(makeKeyEvent({ isComposing: true }), doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreGravityLabHotkey(
        makeKeyEvent({ altKey: false }), // Shift+Y belongs to sky-patrol
        doc as unknown as Document,
      ),
    ).toBe(true);

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreGravityLabHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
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

    const handle = attachGravityLab(app, {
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
    handle.setOffsetFraction(-1);
    expect(handle.ui.root.textContent).toContain('MICRO_G');

    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    handle.stop();
    expect(doc.head.querySelector('#aw-gravity-lab-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(GRAVITY_LAB_FLAG).toBe('gravity-lab');
    expect(gravityLabFlag.name).toBe('gravity-lab');
    expect(gravityLabFlag.configure).toBeUndefined();
    expect(typeof gravityLabFlag.apply).toBe('function');
  });
});
