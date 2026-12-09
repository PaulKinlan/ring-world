import { CIRC_QUANTUM_M, type RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import sonicAltimeterFlag, { SONIC_ALTIMETER_FLAG } from '../flags/sonic-altimeter.ts';
import {
  loadAltimeterMutedPref,
  normZero,
  SONIC_ALTIMETER_STORAGE_KEY,
  sampleSonicAltimeter,
  saveAltimeterMutedPref,
} from './altimeter.ts';
import { attachSonicAltimeter, shouldIgnoreSonicAltimeterHotkey } from './boot.ts';
import { createSonicAltimeterUi } from './ui.ts';

function makeSpec(): RingSpec {
  return {
    gen: 'default',
    name: 'test-ring',
    seed: 7n,
    ringClass: 'great',
    radiusM: 5_000_000,
    widthM: 64_000,
    circumferenceM: 31_457_280,
    gravityG: 1,
    spinMps: 7000,
    rotationS: 86_400,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 86_400, phase: 0 } },
    oceanFraction: 0.3,
    atmosphere: { density: 1, tintRGB: [0.55, 0.78, 1], haze: 0.25 },
    condition: 'pristine',
    rimWallHeightM: 4000,
  };
}

function makePos(h: number, u = 0, s = 10_000) {
  return {
    ts0: 0,
    s: Math.min(CIRC_QUANTUM_M - 1, Math.max(0, s)),
    u,
    h,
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
    code: 'KeyV',
    altKey: true,
    shiftKey: true,
    ctrlKey: false,
    metaKey: false,
    repeat: false,
    defaultPrevented: false,
    isComposing: false,
    keyCode: 86,
    target: null,
    ...overrides,
  };
}

describe('sonic-altimeter math & persistence', () => {
  it('computes CRUISE, LOW, TERRAIN (low AGL & high descent TTI), and RIMWALL advisories', () => {
    const spec = makeSpec();

    const cruise = sampleSonicAltimeter({
      spec,
      pos: makePos(3200, 0),
      prevPos: makePos(3200, 0),
      dtS: 0.5,
    });
    expect(cruise.band).toBe('CRUISE');
    expect(cruise.altAglM).toBeGreaterThanOrEqual(450);
    expect(cruise.ttiSec).toBeNull();
    expect(cruise.rimwallSide).toBe('center');
    expect(cruise.airMarginPct).toBeLessThan(100);

    const groundM = cruise.altMslM - cruise.altAglM;

    const low = sampleSonicAltimeter({
      spec,
      pos: makePos(groundM + 30, 0),
      prevPos: makePos(groundM + 30, 0),
      dtS: 1,
    });
    expect(low.band).toBe('LOW');

    const terrainAgl = sampleSonicAltimeter({
      spec,
      pos: makePos(groundM + 12, 0),
      prevPos: makePos(groundM + 20, 0),
      dtS: 1,
    });
    expect(terrainAgl.band).toBe('TERRAIN');

    // Descending fast from 600 m AGL at 120 m/s -> TTI = 5 s -> TERRAIN even at higher AGL
    const terrainTti = sampleSonicAltimeter({
      spec,
      pos: makePos(groundM + 600, 0),
      prevPos: makePos(groundM + 720, 0),
      dtS: 1,
    });
    expect(terrainTti.band).toBe('TERRAIN');
    expect(terrainTti.climbRateMps).toBe(-120);
    expect(terrainTti.ttiSec).toBe(5);

    const rimwall = sampleSonicAltimeter({
      spec,
      pos: makePos(groundM + 900, 31_600),
      prevPos: makePos(groundM + 900, 31_600),
      dtS: 1,
    });
    expect(rimwall.band).toBe('RIMWALL');
    expect(rimwall.rimwallSide).toBe('north');
    expect(rimwall.rimwallDistM).toBe(400);
  });

  it('guards NaN and -0 inputs and persists mute preference safely', () => {
    expect(Object.is(normZero(-0), 0)).toBe(true);
    expect(normZero(Number.NaN)).toBe(0);

    const spec = makeSpec();
    const res = sampleSonicAltimeter({
      spec,
      pos: { ts0: 0, s: Number.NaN, u: -0, h: Number.POSITIVE_INFINITY },
      dtS: Number.NaN,
    });
    expect(Number.isFinite(res.altAglM)).toBe(true);
    expect(Object.is(res.climbRateMps, 0)).toBe(true);

    expect(loadAltimeterMutedPref(null)).toBe(true);
    expect(
      loadAltimeterMutedPref({
        getItem() {
          throw new Error('blocked');
        },
      }),
    ).toBe(true);
    expect(
      loadAltimeterMutedPref({
        getItem() {
          return '["not-object"]';
        },
      }),
    ).toBe(true);

    const store = new Map<string, string>();
    const storage = {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
    };
    saveAltimeterMutedPref(false, storage);
    expect(store.get(SONIC_ALTIMETER_STORAGE_KEY)).toBe('{"muted":false}');
    expect(loadAltimeterMutedPref(storage)).toBe(false);
  });

  it('meets <= 0.05 ms/call CPU budget (10x CI cap 0.50 ms)', async () => {
    const spec = makeSpec();
    const pos = makePos(1500, 12_000, 50_000);
    const prev = makePos(1520, 11_980, 49_900);
    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i += 1) {
          sampleSonicAltimeter({ spec, pos, prevPos: prev, dtS: 0.016 });
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perCallMs = stats.normalisedMs / N;
    console.info(
      `[sonic-altimeter] sampleSonicAltimeter=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${stats.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms/call; CI 10x cap <= 0.50 ms/call
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('sonic-altimeter UI & a11y', () => {
  it('follows #5106 CSS rules, safe SVG creation, stopPropagation, and full teardown', () => {
    const doc = makeFakeDoc();
    const onToggleMute = vi.fn();
    const onRequestClose = vi.fn();
    const ui = createSonicAltimeterUi({
      doc: doc as unknown as Document,
      onToggleMute,
      onRequestClose,
    });

    const styleEl = doc.head.querySelector('#aw-sonic-altimeter-style');
    expect(styleEl).not.toBeNull();
    const css = styleEl?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-sonic-altimeter[hidden]');
    expect(css).toContain('html.aw-clean .aw-sonic-altimeter');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-sonic-altimeter');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('forced-colors: active');
    expect(css).toContain('Highlight');
    expect(css).toContain('prefers-reduced-motion: reduce');

    const rootEl = ui.root as unknown as FakeEl;
    expect(rootEl.classList.contains('aw-ui')).toBe(false);
    expect(rootEl.classList.contains('aw-sonic-altimeter')).toBe(true);
    expect(rootEl.dataset.panel).toBe('sonic-altimeter');
    expect(rootEl.dataset.open).toBe('false');
    expect(rootEl.innerHTML).toBeUndefined();
    const svg = rootEl.querySelector('.aw-sa-svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Keyboard isolation: regular key stops propagation; Escape/KeyH/Alt+Shift+V pass
    const stopA = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'KeyW', stopPropagation: stopA });
    expect(stopA).toHaveBeenCalledTimes(1);

    const stopEsc = vi.fn();
    rootEl.dispatchEvent({ type: 'keydown', code: 'Escape', stopPropagation: stopEsc });
    expect(stopEsc).not.toHaveBeenCalled();

    const stopToggle = vi.fn();
    rootEl.dispatchEvent({
      type: 'keydown',
      code: 'KeyV',
      altKey: true,
      shiftKey: true,
      stopPropagation: stopToggle,
    });
    expect(stopToggle).not.toHaveBeenCalled();

    const sample = sampleSonicAltimeter({
      spec: makeSpec(),
      pos: makePos(3500, 0),
    });
    ui.setVisible(true);
    ui.update(sample, false);
    expect(ui.isVisible()).toBe(true);
    expect(rootEl.dataset.open).toBe('true');
    expect(rootEl.textContent).toContain('Cue: Armed');

    const status = rootEl.querySelector('[role="status"]');
    expect(status?.getAttribute('aria-live')).toBe('polite');

    ui.destroy();
    expect(doc.head.querySelector('#aw-sonic-altimeter-style')).toBeNull();
    expect(doc.body.children.length).toBe(0);
  });
});

describe('sonic-altimeter boot & hotkeys', () => {
  it('ignores IME/inputs/ShadowDOM/aw-clean/modals and handles querySelector failures', () => {
    const doc = makeFakeDoc();
    expect(
      shouldIgnoreSonicAltimeterHotkey(
        makeKeyEvent({ isComposing: true }),
        doc as unknown as Document,
      ),
    ).toBe(true);

    expect(
      shouldIgnoreSonicAltimeterHotkey(makeKeyEvent({ altKey: false }), doc as unknown as Document),
    ).toBe(true);

    const shadowInput = makeFakeElement('input');
    expect(
      shouldIgnoreSonicAltimeterHotkey(
        makeKeyEvent({ composedPath: () => [shadowInput as unknown as EventTarget] }),
        doc as unknown as Document,
      ),
    ).toBe(true);

    doc.documentElement.classList.add('aw-clean');
    expect(shouldIgnoreSonicAltimeterHotkey(makeKeyEvent(), doc as unknown as Document)).toBe(true);
    doc.documentElement.classList.remove('aw-clean');

    const modalDoc = makeFakeDoc({ queryThrowSelectors: ['[aria-modal="true"]:not([hidden])'] });
    modalDoc._setMatch('dialog[open]', makeFakeElement('dialog'));
    expect(shouldIgnoreSonicAltimeterHotkey(makeKeyEvent(), modalDoc as unknown as Document)).toBe(
      true,
    );

    expect(shouldIgnoreSonicAltimeterHotkey(makeKeyEvent(), doc as unknown as Document)).toBe(
      false,
    );
  });

  it('stays muted by default, creates WebAudio only when unmuted in alert band, and closes on stop()', () => {
    const doc = makeFakeDoc();
    const win = makeFakeWin();
    const spec = makeSpec();
    const pos = makePos(3500, 31_600); // RIMWALL alert
    let rafId = 0;
    const rafCbs = new Map<number, (t: number) => void>();
    const flushRaf = (t: number) => {
      const entries = [...rafCbs.entries()];
      rafCbs.clear();
      for (const [, cb] of entries) {
        cb(t);
      }
    };

    const audioClose = vi.fn().mockResolvedValue(undefined);
    const oscStart = vi.fn();
    const oscStop = vi.fn();
    const createAudioContext = vi.fn(() => ({
      state: 'running',
      currentTime: 0,
      destination: {},
      createOscillator: () => ({
        type: 'sine',
        frequency: { value: 0 },
        connect: vi.fn(),
        start: oscStart,
        stop: oscStop,
      }),
      createGain: () => ({
        gain: { setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() },
        connect: vi.fn(),
      }),
      close: audioClose,
    }));

    const app = {
      spec,
      readLiveView: () => ({ pos, look: [0, 0] as const }),
      readCurrentView: () => ({ pos, look: [0, 0] as const, timeS: 0, mode: 'fly' }),
    } as unknown as App;

    const handle = attachSonicAltimeter(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window & typeof globalThis,
      storage: null,
      initialVisible: false,
      createAudioContext: createAudioContext as unknown as () => AudioContext,
      raf: (cb) => {
        rafId += 1;
        rafCbs.set(rafId, cb);
        return rafId;
      },
      cancelRaf: (id) => {
        rafCbs.delete(id);
      },
    });

    // Hidden initially -> no rAF scheduled
    expect(rafCbs.size).toBe(0);

    // Alt+Shift+V opens HUD and schedules rAF, still muted -> no AudioContext
    win.dispatchKey({
      ...makeKeyEvent(),
      preventDefault: vi.fn(),
    });
    expect(handle.ui.isVisible()).toBe(true);
    expect(handle.isMuted()).toBe(true);
    expect(createAudioContext).not.toHaveBeenCalled();

    // Unmute -> step from CRUISE to RIMWALL via rAF to trigger lazy WebAudio cue
    let currentPos = makePos(3500, 0);
    (
      app as { readLiveView: () => { pos: typeof pos; look: readonly [number, number] } }
    ).readLiveView = () => ({ pos: currentPos, look: [0, 0] as const });
    flushRaf(1000);
    handle.setMuted(false);
    currentPos = pos;
    flushRaf(1016);
    expect(createAudioContext).toHaveBeenCalledTimes(1);
    expect(oscStart).toHaveBeenCalledTimes(1);

    // Escape closes HUD and pauses rAF
    win.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    expect(rafCbs.size).toBe(0);

    // stop() closes AudioContext and removes DOM/styles
    handle.stop();
    expect(audioClose).toHaveBeenCalledTimes(1);
    expect(doc.head.querySelector('#aw-sonic-altimeter-style')).toBeNull();
  });

  it('registers lazy flag metadata without eager configure()', () => {
    expect(SONIC_ALTIMETER_FLAG).toBe('sonic-altimeter');
    expect(sonicAltimeterFlag.name).toBe('sonic-altimeter');
    expect(sonicAltimeterFlag.configure).toBeUndefined();
    expect(typeof sonicAltimeterFlag.apply).toBe('function');
  });
});
