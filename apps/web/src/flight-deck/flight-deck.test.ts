import {
  type CraftTelemetry,
  fromAbsS,
  type RingPos,
  type RingSpec,
  rotatingFrameAcceleration,
  STANDARD_GRAVITY_MPS2,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { FLIGHT_DECK_FLAG } from '../flags/flight-deck.ts';
import { attachFlightDeck, shouldIgnoreFlightDeckHotkey } from './boot.ts';
import {
  computeFlightDeckTelemetry,
  type FlightDeckInput,
  formatCompassCardinal,
  formatSigned,
  getFlightProfileEnvelope,
  safeFlightDeckDeltaS,
  stepBoostCharge01,
  wrapFlightDeckAbsS,
} from './telemetry.ts';
import { createFlightDeckUi, FLIGHT_DECK_CSS } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeSpec(overrides: Partial<RingSpec> = {}): RingSpec {
  return {
    gen: 'test',
    name: 'small-ring',
    seed: 7n,
    ringClass: 'small',
    radiusM: 5_000_000,
    widthM: 320_000,
    circumferenceM: 31_457_280,
    gravityG: 1,
    spinMps: 7_002,
    rotationS: 4_487,
    star: {
      starClass: 'yellow',
      luminositySun: 1,
      colorRGB: [1, 0.98, 0.94],
      angularRadiusRad: 0.0046,
    },
    light: { kind: 'orbital', orbit: { tiltRad: 0.05, dayLengthS: 4_487, phase: 0 } },
    oceanFraction: 0.4,
    atmosphere: { density: 1, tintRGB: [0.5, 0.78, 1], haze: 0.2 },
    condition: 'pristine',
    rimWallHeightM: 102_000,
    ...overrides,
  };
}

interface FakeEl {
  tagName: string;
  nodeType: number;
  namespaceURI?: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type?: string;
  contentEditable?: string;
  isContentEditable?: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attributes: Map<string, string>;
  children: FakeEl[];
  parentElement: FakeEl | null;
  listeners: Map<string, Array<(e: unknown) => void>>;
  classList: {
    add: (c: string) => void;
    remove: (c: string) => void;
    contains: (c: string) => boolean;
  };
  setAttribute(name: string, val: string): void;
  getAttribute(name: string): string | null;
  appendChild(child: FakeEl): FakeEl;
  append(...kids: FakeEl[]): void;
  addEventListener(type: string, fn: (e: unknown) => void): void;
  removeEventListener(type: string, fn: (e: unknown) => void): void;
  dispatchEvent(ev: { type: string; [k: string]: unknown }): void;
  remove(): void;
  querySelectorAll(sel: string): FakeEl[];
}

function createFakeEnv() {
  const byId = new Map<string, FakeEl>();
  const classesByEl = new WeakMap<FakeEl, Set<string>>();

  function makeEl(tag: string, ns?: string): FakeEl {
    const cls = new Set<string>();
    let ownText = '';
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      nodeType: 1,
      namespaceURI: ns,
      id: '',
      className: '',
      get textContent() {
        return el.children.length > 0
          ? `${ownText}${el.children.map((c) => c.textContent).join(' ')}`
          : ownText;
      },
      set textContent(v: string) {
        ownText = String(v ?? '');
        el.children.length = 0;
      },
      hidden: false,
      dataset: {},
      style: {},
      attributes: new Map<string, string>(),
      children: [],
      parentElement: null,
      listeners: new Map(),
      classList: {
        add(c) {
          cls.add(c);
          el.className = Array.from(cls).join(' ');
        },
        remove(c) {
          cls.delete(c);
          el.className = Array.from(cls).join(' ');
        },
        contains(c) {
          return cls.has(c) || el.className.split(/\s+/).includes(c);
        },
      },
      setAttribute(name, val) {
        if (name === 'id') {
          el.id = val;
          byId.set(val, el);
        } else if (name === 'class') {
          el.className = val;
        }
        el.attributes.set(name, String(val));
      },
      getAttribute(name) {
        if (name === 'id') return el.id || null;
        if (name === 'class') return el.className || null;
        return el.attributes.get(name) ?? null;
      },
      appendChild(child) {
        child.parentElement = el;
        el.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      append(...kids) {
        for (const k of kids) el.appendChild(k);
      },
      addEventListener(type, fn) {
        const arr = el.listeners.get(type) ?? [];
        arr.push(fn);
        el.listeners.set(type, arr);
      },
      removeEventListener(type, fn) {
        const arr = el.listeners.get(type);
        if (!arr) return;
        const idx = arr.indexOf(fn);
        if (idx >= 0) arr.splice(idx, 1);
      },
      dispatchEvent(ev) {
        const arr = el.listeners.get(ev.type) ?? [];
        for (const fn of [...arr]) fn(ev);
      },
      remove() {
        if (el.id) byId.delete(el.id);
        const parent = el.parentElement;
        if (!parent) return;
        const idx = parent.children.indexOf(el);
        if (idx >= 0) parent.children.splice(idx, 1);
        el.parentElement = null;
      },
      querySelectorAll(sel) {
        const out: FakeEl[] = [];
        const walk = (node: FakeEl) => {
          for (const c of node.children) {
            if (sel === 'svg' && c.tagName.toLowerCase() === 'svg') out.push(c);
            else if (sel === '[role="status"]' && c.getAttribute('role') === 'status') out.push(c);
            else if (sel.startsWith('.') && c.className.split(/\s+/).includes(sel.slice(1))) {
              out.push(c);
            }
            walk(c);
          }
        };
        walk(el);
        return out;
      },
    };
    classesByEl.set(el, cls);
    return el;
  }

  const documentElement = makeEl('html');
  const head = makeEl('head');
  const body = makeEl('body');
  documentElement.append(head, body);

  const doc = {
    documentElement,
    head,
    body,
    activeElement: null as FakeEl | null,
    createElement: (tag: string) => makeEl(tag),
    createElementNS: (ns: string, tag: string) => makeEl(tag, ns),
    getElementById: (id: string) => {
      if (byId.has(id)) return byId.get(id) ?? null;
      const walk = (n: FakeEl): FakeEl | null => {
        if (n.id === id) return n;
        for (const c of n.children) {
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(documentElement);
    },
    querySelector: (sel: string): FakeEl | null => {
      const walk = (n: FakeEl): FakeEl | null => {
        for (const c of n.children) {
          if (sel === 'dialog[open]' && c.tagName === 'DIALOG' && c.attributes.has('open')) {
            return c;
          }
          if (
            sel === '[aria-modal="true"]:not([hidden])' &&
            c.getAttribute('aria-modal') === 'true' &&
            !c.hidden
          ) {
            return c;
          }
          if (
            sel === '.aw-ui.aw-clean' &&
            c.classList.contains('aw-ui') &&
            c.classList.contains('aw-clean')
          ) {
            return c;
          }
          const hit = walk(c);
          if (hit) return hit;
        }
        return null;
      };
      return walk(documentElement);
    },
  };

  const winListeners = new Map<string, Array<(e: unknown) => void>>();
  let nextRafId = 1;
  const rafQueue = new Map<number, FrameRequestCallback>();
  const win = {
    location: { search: '?flags=flight-deck' },
    addEventListener(type: string, fn: (e: unknown) => void) {
      const arr = winListeners.get(type) ?? [];
      arr.push(fn);
      winListeners.set(type, arr);
    },
    removeEventListener(type: string, fn: (e: unknown) => void) {
      const arr = winListeners.get(type);
      if (!arr) return;
      const idx = arr.indexOf(fn);
      if (idx >= 0) arr.splice(idx, 1);
    },
    dispatchKey(partial: Record<string, unknown>) {
      let defaultPrevented = false;
      const ev = {
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        code: 'KeyF',
        target: body,
        get defaultPrevented() {
          return defaultPrevented;
        },
        preventDefault() {
          defaultPrevented = true;
        },
        stopPropagation() {},
        ...partial,
      };
      for (const fn of [...(winListeners.get('keydown') ?? [])]) fn(ev);
      return ev;
    },
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    flushRaf(nowMs = 100) {
      const entries = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of entries) cb(nowMs);
    },
    activeRafCount: () => rafQueue.size,
  };

  return {
    doc: doc as unknown as Document,
    docRaw: doc,
    win: win as unknown as Window & typeof globalThis & typeof win,
    winRaw: win,
    makeEl,
  };
}

describe('flight-deck physics & telemetry (#736)', () => {
  it('computes seam-safe velocity, Ringworld Coriolis, Δg, Mach & scale height cleanly', async () => {
    const spec = makeSpec();
    const tSpinward = computeFlightDeckTelemetry({
      spec,
      prevPos: fromAbsS(spec.circumferenceM - 25, spec.circumferenceM, 0, 100),
      pos: fromAbsS(75, spec.circumferenceM, 0, 110),
      prevLook: [0, 0],
      look: [0.5, 0.1],
      dtS: 1,
      profile: 'flycycle',
      boostCharge01: 0.85,
      boosting: true,
    });

    expect(tSpinward.spinwardVelMps).toBeCloseTo(100, 4);
    expect(tSpinward.verticalVelMps).toBeCloseTo(10, 4);
    expect(tSpinward.deltaCentrifugalG).toBeGreaterThan(0);
    expect(tSpinward.effectiveG).toBeGreaterThan(1);
    expect(tSpinward.coriolisTotalMps2).toBeGreaterThan(0);
    expect(tSpinward.scaleHeightM).toBeCloseTo(8500, 3);
    expect(tSpinward.mach).not.toBeNull();
    expect(tSpinward.status).toBe('boost');
    expect(tSpinward.boostChargePct).toBe(85);

    const tAntiSpinward = computeFlightDeckTelemetry({
      spec,
      prevPos: fromAbsS(75, spec.circumferenceM, 0, 500),
      pos: fromAbsS(spec.circumferenceM - 125, spec.circumferenceM, 0, 500),
      look: [-0.2, 0],
      dtS: 1,
      profile: 'ship',
    });
    expect(tAntiSpinward.spinwardVelMps).toBeCloseTo(-200, 4);
    expect(tAntiSpinward.deltaCentrifugalG).toBeLessThan(0);
    expect(tAntiSpinward.effectiveG).toBeLessThan(1);

    const tVacuum = computeFlightDeckTelemetry({
      spec,
      pos: { ts0: 0, s: 0, u: 0, h: 150_000 },
      look: [0, 0],
      profile: 'ship',
    });
    expect(tVacuum.mach).toBeNull();
    expect(tVacuum.status).toBe('vacuum');

    const tStall = computeFlightDeckTelemetry({
      spec,
      prevPos: { ts0: 0, s: 0, u: 0, h: 40 },
      pos: { ts0: 0, s: 3, u: 0, h: 40 },
      look: [0, 0],
      dtS: 1,
      profile: 'ship',
    });
    expect(tStall.status).toBe('stall');

    const tOverspeed = computeFlightDeckTelemetry({
      spec,
      prevPos: { ts0: 0, s: 0, u: 0, h: 100 },
      pos: { ts0: 0, s: 420, u: 0, h: 100 },
      look: [0, 0],
      dtS: 1,
      profile: 'flycycle',
    });
    expect(tOverspeed.status).toBe('overspeed');

    // NaN / -0 guards & CraftTelemetry sync
    const craft: CraftTelemetry = {
      tier: 'ship',
      mounted: true,
      speedMps: 500,
      velS: 500,
      velU: 0,
      velH: 20,
      altAglM: 120,
      energy: 0.62,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 0.9,
      effectiveG: 1.15,
      rollRad: 0.25,
      reducedMotion: false,
    };
    const tNaN = computeFlightDeckTelemetry({
      spec,
      pos: { ts0: 0, s: Number.NaN, u: -0, h: Number.NaN },
      look: [-0, Number.NaN],
      craft,
    });
    expect(Object.is(tNaN.headingDeg, -0)).toBe(false);
    expect(Object.is(tNaN.pitchDeg, -0)).toBe(false);
    expect(tNaN.profile).toBe('ship');
    expect(tNaN.boostChargePct).toBe(62);
    expect(formatCompassCardinal(0)).toBe('N');
    expect(formatCompassCardinal(90)).toBe('E');
    expect(formatSigned(-0, 1)).toBe('0.0');

    expect(stepBoostCharge01(0.5, true, 0.5, 'flycycle')).toBeLessThan(0.5);
    expect(stepBoostCharge01(0.5, false, 0.5, 'flycycle')).toBeGreaterThan(0.5);

    const N = 200;
    const budget = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        computeFlightDeckTelemetry({
          spec,
          prevPos: { ts0: 0, s: 100, u: 0, h: 50 },
          pos: { ts0: 0, s: 145, u: 1, h: 52 },
          prevLook: [0.1, 0],
          look: [0.12, 0.03],
          dtS: 0.016,
          profile: 'flycycle',
        });
      }
    });
    const perCallMs = budget.normalisedMs / N;
    console.info(
      `[flight-deck] computeFlightDeckTelemetry=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    // Real budget <= 0.05 ms; Rule-9 10x CI limit = 0.50 ms.
    expect(perCallMs).toBeLessThanOrEqual(0.5);
  });
});

describe('flight-deck UI, SVG ADI & #5106 accessibility (#736, #1844)', () => {
  it('renders safe-DOM SVG horizon/tape, obeys #5106 clean/reduced-motion/forced-colors & cleans up style + DOM', () => {
    const env = createFakeEnv();
    const selectedProfiles: string[] = [];
    let closed = 0;

    const ui = createFlightDeckUi({
      doc: env.doc,
      onSelectProfile: (p) => selectedProfiles.push(p),
      onRequestClose: () => {
        closed++;
      },
    });

    const style = env.doc.getElementById('aw-flight-deck-style');
    expect(style).not.toBeNull();
    const css = style?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('html.aw-clean .aw-flight-deck');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-flight-deck');
    expect(css).toContain('left: 50%');
    expect(css).toContain('bottom: 12px');
    expect(css).toContain('transform: translateX(-50%)');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('Highlight');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect(ui.root.className).toBe('aw-flight-deck');
    expect(ui.root.getAttribute('data-panel')).toBe('flight-deck');

    const svgs = (ui.root as unknown as FakeEl).querySelectorAll('svg');
    expect(svgs).toHaveLength(1);
    expect(svgs[0]?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    const statuses = (ui.root as unknown as FakeEl).querySelectorAll('[role="status"]');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.getAttribute('aria-live')).toBe('polite');

    ui.setVisible(true);
    expect(ui.isVisible()).toBe(true);
    const sample = computeFlightDeckTelemetry({
      spec: makeSpec(),
      pos: { ts0: 0, s: 1000, u: 0, h: 120 },
      prevPos: { ts0: 0, s: 900, u: 0, h: 110 },
      look: [1.57, 0.2],
      dtS: 1,
      profile: 'ship',
    });
    ui.update(sample);
    expect(ui.root.textContent).toContain('100.5 m/s');

    // Unmounted zeroed craft telemetry (tier: 'none', airDensity: 0) falls back to atmospheric spec density,
    // and leaving vacuum status clears the stale vacuum status line cleanly.
    const unmountedOnFoot = computeFlightDeckTelemetry({
      spec: makeSpec(),
      pos: { ts0: 0, s: 0, u: 0, h: 300 },
      look: [0, 0],
      dtS: 0,
      profile: 'walk',
      craft: {
        tier: 'none',
        mounted: false,
        speedMps: 0,
        velS: 0,
        velU: 0,
        velH: 0,
        altAglM: 1,
        energy: 1,
        boostActive: false,
        overWater: false,
        grounded: true,
        airDensity: 0,
        effectiveG: 1,
        rollRad: 0,
        reducedMotion: false,
      } as unknown as CraftTelemetry,
    });
    expect(unmountedOnFoot.status).toBe('nominal');
    expect(unmountedOnFoot.airDensity).toBeGreaterThan(0.9);

    ui.update(
      computeFlightDeckTelemetry({
        spec: makeSpec({ atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 } }),
        pos: { ts0: 0, s: 0, u: 0, h: 300 },
        look: [0, 0],
        dtS: 0,
        profile: 'ship',
      }),
    );
    expect(statuses[0]?.textContent).toContain('Vacuum regime');
    ui.update({ ...sample, status: 'boost', statusLabel: 'BOOST ACTIVE', boostActive: true });
    expect(statuses[0]?.textContent).toContain('Boost active');
    ui.update(sample);
    expect(statuses[0]?.textContent).toContain('Flight telemetry deck open');

    // keydown isolation: WASD stopped, Escape / Alt+Shift+F / plain H propagate
    let propCount = 0;
    const dispatchInside = (ev: Record<string, unknown>) => {
      let stopped = false;
      (ui.root as unknown as FakeEl).dispatchEvent({
        type: 'keydown',
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        stopPropagation() {
          stopped = true;
        },
        ...ev,
      });
      if (!stopped) propCount++;
    };
    dispatchInside({ code: 'KeyW' });
    expect(propCount).toBe(0);
    dispatchInside({ code: 'Escape' });
    dispatchInside({ code: 'KeyF', altKey: true, shiftKey: true });
    dispatchInside({ code: 'KeyH' });
    expect(propCount).toBe(3);

    const buttons = (ui.root as unknown as FakeEl).querySelectorAll('.aw-fd-profile-btn');
    expect(buttons).toHaveLength(3);
    buttons[2]?.dispatchEvent({ type: 'click' });
    expect(selectedProfiles).toEqual(['ship']);

    const closeBtns = (ui.root as unknown as FakeEl).querySelectorAll('.aw-fd-close');
    closeBtns[0]?.dispatchEvent({ type: 'click' });
    expect(closed).toBe(1);

    ui.destroy();
    expect(env.doc.getElementById('aw-flight-deck-style')).toBeNull();
    expect(env.docRaw.body.children).toHaveLength(0);
  });
});

describe('flight-deck hotkey guards, boot lifecycle & lazy flag (#736, #1844)', () => {
  it('enforces collision-free Alt+Shift+F guards with throwing querySelector fall-through', () => {
    const env = createFakeEnv();
    const baseKey = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 70,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyF',
      target: env.docRaw.body as unknown as EventTarget,
    };

    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(false);
    expect(shouldIgnoreFlightDeckHotkey({ ...baseKey, altKey: false }, env.doc)).toBe(true); // Shift+F
    expect(
      shouldIgnoreFlightDeckHotkey({ ...baseKey, altKey: false, shiftKey: false }, env.doc),
    ).toBe(true); // KeyF
    expect(shouldIgnoreFlightDeckHotkey({ ...baseKey, ctrlKey: true }, env.doc)).toBe(true);
    expect(shouldIgnoreFlightDeckHotkey({ ...baseKey, isComposing: true }, env.doc)).toBe(true);
    expect(shouldIgnoreFlightDeckHotkey({ ...baseKey, keyCode: 229 }, env.doc)).toBe(true);

    const shadowInput = env.makeEl('input');
    shadowInput.type = 'text';
    expect(
      shouldIgnoreFlightDeckHotkey(
        {
          ...baseKey,
          composedPath: () => [shadowInput as unknown as EventTarget],
        },
        env.doc,
      ),
    ).toBe(true);

    const textArea = env.makeEl('textarea');
    env.docRaw.activeElement = textArea;
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(true);
    env.docRaw.activeElement = null;

    env.docRaw.documentElement.classList.add('aw-clean');
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(true);
    env.docRaw.documentElement.classList.remove('aw-clean');

    const cleanEl = env.makeEl('div');
    cleanEl.classList.add('aw-ui');
    cleanEl.classList.add('aw-clean');
    env.docRaw.body.appendChild(cleanEl);
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(true);
    cleanEl.remove();

    const dialog = env.makeEl('dialog');
    dialog.setAttribute('open', '');
    env.docRaw.body.appendChild(dialog);
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(true);
    dialog.remove();

    const modal = env.makeEl('div');
    modal.setAttribute('aria-modal', 'true');
    env.docRaw.body.appendChild(modal);
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(true);
    modal.hidden = true;
    expect(shouldIgnoreFlightDeckHotkey(baseKey, env.doc)).toBe(false);

    // Throwing querySelector must fall through to editable target guard cleanly
    const throwingDoc = {
      documentElement: env.docRaw.documentElement,
      activeElement: null,
      querySelector() {
        throw new Error('selector failure');
      },
    } as unknown as Document;
    expect(shouldIgnoreFlightDeckHotkey(baseKey, throwingDoc)).toBe(false);
    expect(
      shouldIgnoreFlightDeckHotkey(
        { ...baseKey, target: shadowInput as unknown as EventTarget },
        throwingDoc,
      ),
    ).toBe(true);
  });

  it('toggles cleanly, pauses rAF when hidden, responds to sim messages, and lazy-loads flag without configure()', async () => {
    const env = createFakeEnv();
    const viewHandlers = new Set<(msg: unknown) => void>();
    const craftHandlers = new Set<(msg: unknown) => void>();
    const ringHandlers = new Set<(next: unknown) => void>();

    const app = {
      spec: makeSpec(),
      readLiveView: () => null,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 60 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      sim: {
        on(type: string, fn: (msg: unknown) => void) {
          const set = type === 'view' ? viewHandlers : craftHandlers;
          set.add(fn);
          return () => set.delete(fn);
        },
      },
      onRingChange(fn: (next: unknown) => void) {
        ringHandlers.add(fn);
        return () => ringHandlers.delete(fn);
      },
    } as unknown as App;

    const handle = attachFlightDeck(app, {
      doc: env.doc,
      win: env.win,
      initialVisible: true,
    });
    expect(handle.ui.isVisible()).toBe(true);
    expect(env.winRaw.activeRafCount()).toBe(1);

    // Toggle off via Alt+Shift+F pauses rAF
    const keyEv = env.winRaw.dispatchKey({ code: 'KeyF', altKey: true, shiftKey: true });
    expect(keyEv.defaultPrevented).toBe(true);
    expect(handle.ui.isVisible()).toBe(false);
    expect(env.winRaw.activeRafCount()).toBe(0);

    // Toggle on and close via Escape
    env.winRaw.dispatchKey({ code: 'KeyF', altKey: true, shiftKey: true });
    expect(handle.ui.isVisible()).toBe(true);
    for (const fn of craftHandlers) {
      fn({
        tier: 'ship',
        mounted: true,
        speedMps: 444,
        velS: 444,
        velU: 0,
        velH: 5,
        altAglM: 220,
        energy: 0.77,
        boostActive: false,
        overWater: false,
        grounded: false,
        airDensity: 0.92,
        effectiveG: 1.09,
        rollRad: 0.1,
        reducedMotion: false,
      });
    }
    env.winRaw.flushRaf(116);
    expect(handle.ui.root.textContent).toContain('444.0 m/s');

    env.winRaw.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    handle.stop();
    expect(viewHandlers.size).toBe(0);
    expect(craftHandlers.size).toBe(0);
    expect(ringHandlers.size).toBe(0);

    // Flag contract check: lazy-load only, zero configure(), safe post-stop abort
    expect(flag.name).toBe(FLIGHT_DECK_FLAG);
    expect(flag.configure).toBeUndefined();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    (globalThis as { document?: Document }).document = env.doc;
    (globalThis as { window?: Window }).window = env.win;
    try {
      const off = flag.apply?.(app);
      await vi.waitFor(() => {
        expect(env.doc.getElementById('aw-flight-deck-style')).not.toBeNull();
      });
      off?.();
      expect(env.doc.getElementById('aw-flight-deck-style')).toBeNull();

      // Immediate stop() before dynamic import settles must leave zero leaked DOM/style
      const offImmediate = flag.apply?.(app);
      offImmediate?.();
      await Promise.resolve();
      await Promise.resolve();
      expect(env.doc.getElementById('aw-flight-deck-style')).toBeNull();
    } finally {
      (globalThis as { document?: Document }).document = prevDoc;
      (globalThis as { window?: Window }).window = prevWin;
    }
  });

  it('computes altitude-tapered gravity, Coriolis, and microgravity envelope inside closed O’Neill cylinders (#2219)', () => {
    const islandThree = makeSpec({
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
      radiusM: 3_200,
      widthM: 32_000,
      circumferenceM: 262_144,
      gravityG: 1,
      spinMps: Math.sqrt(9.80665 * 3_200),
      rimWallHeightM: 0,
    });

    // Open ring remains strictly non-cylinder with null axial metadata
    const openTelemetry = computeFlightDeckTelemetry({
      spec: makeSpec(),
      pos: { ts0: 0, s: 0, u: 0, h: 1_600 },
      look: [0, 0],
    });
    expect(openTelemetry.isCylinder).toBe(false);
    expect(openTelemetry.cylinderAxisRadiusM).toBeNull();
    expect(openTelemetry.microgravityZone).toBeNull();
    expect(openTelemetry.effectiveG).toBeCloseTo(1, 3);

    // At hull floor (h = 0): full 1.0 g, r = 3,200 m, surface zone
    const floorT = computeFlightDeckTelemetry({
      spec: islandThree,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
      look: [Math.PI / 2, 0],
    });
    expect(floorT.isCylinder).toBe(true);
    expect(floorT.cylinderAxisRadiusM).toBeCloseTo(3_200, 1);
    expect(floorT.effectiveG).toBeCloseTo(1, 3);
    expect(floorT.microgravityZone).toBe('surface');
    expect(floorT.status).toBe('nominal');

    // Halfway to the spin axis (h = 1,600 m): 0.5 g, r = 1,600 m, exact cylinder Coriolis
    const midT = computeFlightDeckTelemetry({
      spec: islandThree,
      pos: { ts0: 0, s: 20, u: 0, h: 1_600 },
      prevPos: { ts0: 0, s: 0, u: 0, h: 1_590 },
      dtS: 1,
      look: [0, 0],
    });
    expect(midT.isCylinder).toBe(true);
    expect(midT.cylinderAxisRadiusM).toBeCloseTo(1_600, 1);
    // Exact rotating frame: a body moving +20 m/s spinward at r = 1,600 m weighs (omega r + v)^2 / r.
    const omegaMid = islandThree.spinMps / islandThree.radiusM;
    const exactMidG = (omegaMid * 1_600 + 20) ** 2 / 1_600 / 9.80665;
    expect(midT.effectiveG).toBeGreaterThan(0.5); // spinward +20 m/s increases weight above 0.5 g
    expect(midT.effectiveG).toBeCloseTo(exactMidG, 3);
    expect(midT.coriolisSpinwardMps2).toBeGreaterThan(2); // 2 * omega * 20 m/s (~2.21 m/s^2)
    expect(midT.coriolisTotalMps2).toBeGreaterThan(midT.coriolisSpinwardMps2);

    // Near central spin axis (h = 3,000 m, r = 200 m -> ~0.0625 g): MICROGRAVITY / AXIS without stall
    const axisT = computeFlightDeckTelemetry({
      spec: islandThree,
      pos: { ts0: 0, s: 4, u: 0, h: 3_000 },
      prevPos: { ts0: 0, s: 0, u: 0, h: 3_000 },
      dtS: 1,
      look: [Math.PI / 2, 0],
      profile: 'flycycle',
    });
    expect(axisT.isCylinder).toBe(true);
    expect(axisT.cylinderAxisRadiusM).toBeCloseTo(200, 1);
    expect(axisT.effectiveG).toBeLessThan(0.15);
    expect(axisT.status).toBe('microgravity');
    expect(axisT.statusLabel).toBe('MICROGRAVITY / AXIS');

    const env = createFakeEnv();
    const ui = createFlightDeckUi({ doc: env.doc });
    ui.setVisible(true);
    ui.update(axisT);
    expect(ui.root.textContent).toContain('MICROGRAVITY / AXIS');
    expect(ui.root.textContent).toContain('AXIS r 200 m');
    expect(ui.root.textContent).toContain('Microgravity axis corridor');
    ui.destroy();
  });

  it('yields above bare-/ audio-captions and toasts with 4-selector Clean View parity and zero !important', () => {
    expect(FLIGHT_DECK_CSS).not.toContain('!important');
    expect(FLIGHT_DECK_CSS).toContain(
      ':where(body:has(.aw-toast.aw-show), body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-flight-deck',
    );
    expect(FLIGHT_DECK_CSS).toContain(
      ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-flight-deck',
    );
    expect(FLIGHT_DECK_CSS).toContain('body.aw-clean .aw-flight-deck');
    expect(FLIGHT_DECK_CSS).toContain('.aw-ui.aw-clean .aw-flight-deck');
    expect(FLIGHT_DECK_CSS).toContain('.aw-clean .aw-flight-deck');
    expect(FLIGHT_DECK_CSS).toContain('100dvh');
    expect(FLIGHT_DECK_CSS).toContain('min-height: 36px;');
    expect(FLIGHT_DECK_CSS).toContain('overflow-wrap: anywhere;');
  });

  it('hardens ts0=1e305 overflow, prototype-safe profile lookup, ref-counted style lifecycle, full composedPath & visibilitychange rAF pause/resume', () => {
    // 1. Overflow-safe ts0 = 1e305 / s = 1e308 wrap & delta + prototype-safe profile lookup.
    const wrapped = wrapFlightDeckAbsS({ ts0: 1e305, s: 1e308, u: 0, h: 12 }, 262_144);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(262_144);
    const delta = safeFlightDeckDeltaS(
      { ts0: 1e305, s: 100, u: 0, h: 12 },
      { ts0: 1e305, s: 140, u: 0, h: 12 },
      262_144,
    );
    expect(delta).toBeCloseTo(40, 6);
    expect(getFlightProfileEnvelope('toString' as unknown as 'flycycle').label).toBe('Flycycle');

    const hugeTel = computeFlightDeckTelemetry({
      spec: makeSpec({ circumferenceM: 262_144 }),
      pos: { ts0: 1e305, s: 140, u: 0, h: 50 },
      prevPos: { ts0: 1e305, s: 100, u: 0, h: 50 },
      dtS: 1,
      look: [0, 0],
      profile: '__proto__' as unknown as 'flycycle',
    });
    expect(hugeTel.profile).toBe('flycycle');
    expect(hugeTel.speedMps).toBeCloseTo(40, 2);

    // 2. Full composedPath editable walk & body.aw-clean hotkey suppression.
    const cleanBodyDoc = {
      activeElement: null,
      querySelector: () => null,
      documentElement: { classList: { contains: () => false } },
      body: { classList: { contains: (c: string) => c === 'aw-clean' } },
    } as unknown as Document;
    expect(
      shouldIgnoreFlightDeckHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 70,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyF',
          target: null,
        },
        cleanBodyDoc,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreFlightDeckHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 70,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: 'KeyF',
          target: null,
          composedPath: () => [
            { tagName: 'SPAN' } as unknown as EventTarget,
            { tagName: 'INPUT', type: 'text' } as unknown as EventTarget,
          ],
        },
        {
          activeElement: null,
          querySelector: () => null,
          documentElement: { classList: { contains: () => false } },
          body: { classList: { contains: () => false } },
        } as unknown as Document,
      ),
    ).toBe(true);

    // 3. Ref-counted style lifecycle keeps style alive while a sibling UI instance remains mounted.
    const env = createFakeEnv();
    const ui1 = createFlightDeckUi({ doc: env.doc });
    const ui2 = createFlightDeckUi({ doc: env.doc });
    expect(env.doc.getElementById('aw-flight-deck-style')).not.toBeNull();
    ui1.destroy();
    expect(env.doc.getElementById('aw-flight-deck-style')).not.toBeNull();
    ui2.destroy();
    expect(env.doc.getElementById('aw-flight-deck-style')).toBeNull();

    // 4. Tab visibilitychange pauses rAF when hidden and resumes cleanly when visible again.
    let hidden = false;
    const visListeners = new Set<() => void>();
    const docWithVis = Object.create(env.doc, {
      hidden: { get: () => hidden },
      addEventListener: {
        value: (t: string, fn: () => void) => {
          if (t === 'visibilitychange') visListeners.add(fn);
        },
      },
      removeEventListener: {
        value: (t: string, fn: () => void) => {
          if (t === 'visibilitychange') visListeners.delete(fn);
        },
      },
    }) as Document;
    const app = {
      spec: makeSpec(),
      readLiveView: () => {
        throw new Error('live read error');
      },
      readCurrentView: () => ({
        pos: { ts0: 0, s: 100, u: 0, h: 60 },
        look: [0, 0] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
    } as unknown as App;
    const handle = attachFlightDeck(app, {
      doc: docWithVis,
      win: env.win,
      initialVisible: true,
    });
    expect(env.winRaw.activeRafCount()).toBe(1);
    hidden = true;
    for (const fn of visListeners) fn();
    expect(env.winRaw.activeRafCount()).toBe(0);
    hidden = false;
    for (const fn of visListeners) fn();
    expect(env.winRaw.activeRafCount()).toBe(1);
    handle.stop();
    expect(visListeners.size).toBe(0);

    // 5. Nullish / array input, spec, craft, prevLook & safeFlightDeckDeltaS never throw or leak arrays.
    const tNull = computeFlightDeckTelemetry(null as unknown as FlightDeckInput);
    expect(Number.isFinite(tNull.speedMps)).toBe(true);
    expect(tNull.profile).toBe('flycycle');
    const tArrays = computeFlightDeckTelemetry({
      spec: [] as unknown as RingSpec,
      craft: [] as unknown as CraftTelemetry,
      pos: [] as unknown as RingPos,
      prevPos: [] as unknown as RingPos,
      look: {} as unknown as readonly [number, number],
      prevLook: {} as unknown as readonly [number, number],
      dtS: 0.016,
    });
    expect(Number.isFinite(tArrays.speedMps)).toBe(true);
    expect(tArrays.profile).toBe('flycycle');
    expect(tArrays.airDensity).toBeGreaterThan(0);
    expect(safeFlightDeckDeltaS([] as unknown as RingPos, [] as unknown as RingPos, 100_000)).toBe(
      0,
    );
    expect(
      safeFlightDeckDeltaS('bad' as unknown as RingPos, { ts0: 0, s: 10, u: 0, h: 0 }, 100_000),
    ).toBe(0);
  });

  it('aligns open-ring R/2 altitude, curvature, axial zero-Coriolis, zero spin, and live view spin updates with @arcward/core (#6025)', () => {
    const R = 10_000;
    const omega = Math.sqrt(STANDARD_GRAVITY_MPS2 / R);
    const openRing = makeSpec({
      ends: 'rim',
      radiusM: R,
      circumferenceM: 2 * Math.PI * R,
      gravityG: 1,
      spinMps: omega * R,
    });
    const halfR = R * 0.5;

    // Static at h = R/2 on an open ring: gravity drops to 0.5g while caps-only cylinder metadata remains false/null.
    const openHalfStatic = computeFlightDeckTelemetry({
      spec: openRing,
      pos: { ts0: 0, s: 0, u: 0, h: halfR },
      look: [0, 0],
    });
    const coreRest = rotatingFrameAcceleration(R, omega, halfR, 0, 0);
    expect(openHalfStatic.isCylinder).toBe(false);
    expect(openHalfStatic.cylinderAxisRadiusM).toBeNull();
    expect(openHalfStatic.microgravityZone).toBeNull();
    expect(openHalfStatic.status).toBe('nominal');
    expect(openHalfStatic.effectiveG).toBeCloseTo(-coreRest.aH / STANDARD_GRAVITY_MPS2, 6);
    expect(openHalfStatic.effectiveG).toBeCloseTo(0.5, 6);
    expect(openHalfStatic.deltaCentrifugalG).toBeCloseTo(-0.5, 6);

    // Moving spinward + climbing at h = R/2 matches rotatingFrameAcceleration curvature & Coriolis terms.
    const velS = 120;
    const velH = 40;
    const openHalfMoving = computeFlightDeckTelemetry({
      spec: openRing,
      prevPos: { ts0: 0, s: 100, u: 0, h: halfR - velH },
      pos: { ts0: 0, s: 100 + velS, u: 0, h: halfR },
      dtS: 1,
      look: [0, 0],
    });
    const coreMove = rotatingFrameAcceleration(R, omega, halfR, velS, velH);
    const expectedAhDelta = coreMove.aH - coreRest.aH;
    expect(openHalfMoving.effectiveG).toBeCloseTo(-coreMove.aH / STANDARD_GRAVITY_MPS2, 6);
    expect(openHalfMoving.coriolisSpinwardMps2).toBeCloseTo(-expectedAhDelta, 6);
    expect(openHalfMoving.coriolisTotalMps2).toBeCloseTo(
      Math.hypot(coreMove.aS, expectedAhDelta),
      6,
    );

    // Purely axial flight has zero rotating-frame Coriolis on both open and closed rings.
    const axialOpen = computeFlightDeckTelemetry({
      spec: openRing,
      prevPos: { ts0: 0, s: 50, u: 0, h: halfR },
      pos: { ts0: 0, s: 50, u: 300, h: halfR },
      dtS: 1,
      look: [0, 0],
    });
    expect(axialOpen.coriolisSpinwardMps2).toBe(0);
    expect(axialOpen.coriolisTotalMps2).toBe(0);
    expect(axialOpen.effectiveG).toBeCloseTo(0.5, 6);

    // Stopped zero-spin ring stays at 0g rather than inventing 1g spin.
    const zeroSpin = makeSpec({ ends: 'rim', radiusM: R, spinMps: 0, gravityG: 0 });
    const zeroTelemetry = computeFlightDeckTelemetry({
      spec: zeroSpin,
      pos: { ts0: 0, s: 0, u: 0, h: 100 },
      look: [0, 0],
    });
    expect(zeroTelemetry.baseG).toBe(0);
    expect(zeroTelemetry.effectiveG).toBe(0);
    expect(zeroTelemetry.coriolisTotalMps2).toBe(0);
    expect(Number.isFinite(zeroTelemetry.scaleHeightM)).toBe(true);

    // Live boot tracking consumes live sim view pose + spinMps/gravityG updates.
    const env = createFakeEnv();
    const viewHandlers = new Set<(msg: unknown) => void>();
    const livePos: RingPos = { ts0: 0, s: 0, u: 0, h: halfR };
    const app = {
      spec: openRing,
      readLiveView: () => ({ tick: 10, pos: livePos, look: [0, 0] as const }),
      sim: {
        on(type: string, fn: (msg: unknown) => void) {
          if (type === 'view') viewHandlers.add(fn);
          return () => viewHandlers.delete(fn);
        },
      },
    } as unknown as App;
    const handle = attachFlightDeck(app, { doc: env.doc, win: env.win, initialVisible: true });
    expect(handle.ui.root.textContent).toContain('0.500 g');
    for (const fn of viewHandlers) {
      fn({ pos: livePos, look: [0, 0], timeS: 1, mode: 'fly', spinMps: 0, gravityG: 0 });
    }
    env.winRaw.flushRaf(116);
    expect(handle.ui.root.textContent).toContain('0.000 g');
    handle.stop();
  });
});
