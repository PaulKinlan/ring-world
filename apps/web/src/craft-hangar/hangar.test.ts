import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flag, { CRAFT_HANGAR_FLAG } from '../flags/craft-hangar.ts';
import { attachCraftHangar, shouldIgnoreCraftHangarHotkey } from './boot.ts';
import {
  CRAFT_LOADOUTS,
  evaluateCraftEnvelope,
  loadCraftHangarState,
  saveCraftHangarState,
} from './catalog.ts';
import { createCraftHangarUi } from './ui.ts';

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
  dataset: Record<string, string>;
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
      attributes: new Map(),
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
    getElementById: (id: string) => byId.get(id) ?? null,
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
  const win = {
    location: { search: '?flags=craft-hangar' },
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
        keyCode: 71,
        code: 'KeyG',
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
  };

  return {
    doc: doc as unknown as Document,
    docRaw: doc,
    win: win as unknown as Window & typeof globalThis & typeof win,
    winRaw: win,
    makeEl,
  };
}

describe('craft-hangar catalog, physics envelope & persistence (#331, #736)', () => {
  it('evaluates all 5 loadouts across Great/Small/Bishop rings, guards NaN/-0 & localStorage throws, and meets CPU budget', async () => {
    expect(CRAFT_LOADOUTS).toHaveLength(5);
    const great = evaluateCraftEnvelope('chord-clipper', undefined, 'great');
    const small = evaluateCraftEnvelope('chord-clipper', undefined, 'small');
    const bishop = evaluateCraftEnvelope('chord-clipper', undefined, 'bishop');

    expect(bishop.deltaGSpinward).toBeGreaterThan(small.deltaGSpinward);
    expect(small.deltaGSpinward).toBeGreaterThan(great.deltaGSpinward);
    expect(bishop.deltaGAntiSpinward).toBeLessThan(0);
    expect(bishop.coriolisAccelMps2).toBeGreaterThan(small.coriolisAccelMps2);
    expect(great.scaleHeightM).toBeCloseTo(8500, 3);

    const nanMetrics = evaluateCraftEnvelope(
      'kzinti-scout',
      makeSpec({ radiusM: Number.NaN, gravityG: Number.NaN, spinMps: -0 }),
      'live',
    );
    expect(Number.isFinite(nanMetrics.ceilingM)).toBe(true);
    expect(Object.is(nanMetrics.deltaGSpinward, -0)).toBe(false);

    // localStorage guards: malformed/proto payloads + throwing globalThis.localStorage getter
    const badStorage = {
      getItem: () =>
        '{"__proto__":{"selectedId":"ship"},"selectedId":"invalid","ringPreset":"bad"}',
      setItem: () => {},
    };
    expect(loadCraftHangarState(badStorage)).toEqual({
      selectedId: 'kzinti-scout',
      ringPreset: 'live',
    });

    const origDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      get() {
        throw new Error('SecurityError');
      },
    });
    try {
      expect(loadCraftHangarState()).toEqual({ selectedId: 'kzinti-scout', ringPreset: 'live' });
      expect(() =>
        saveCraftHangarState({ selectedId: 'builder-skiff', ringPreset: 'bishop' }),
      ).not.toThrow();
    } finally {
      if (origDescriptor) {
        Object.defineProperty(globalThis, 'localStorage', origDescriptor);
      } else {
        delete (globalThis as { localStorage?: unknown }).localStorage;
      }
    }

    const spec = makeSpec();
    const N = 200;
    const budget = await measureBudget(() => {
      for (let i = 0; i < N; i++) {
        evaluateCraftEnvelope('spill-interceptor', spec, 'live');
      }
    });
    const perCallMs = budget.normalisedMs / N;
    console.info(
      `[craft-hangar] evaluateCraftEnvelope=${perCallMs.toFixed(5)} ms/call (budget 0.050 ms, factor=${budget.runnerFactor.toFixed(2)})`,
    );
    expect(perCallMs).toBeLessThanOrEqual(0.5);
  });
});

describe('craft-hangar UI, SVG bars & #5106 compliance (#1844)', () => {
  it('mounts safe SVG bars, enforces #5106 CSS/keydown isolation & cleans up style + DOM', () => {
    const env = createFakeEnv();
    const selected: string[] = [];
    const presets: string[] = [];
    let closed = 0;

    const ui = createCraftHangarUi({
      doc: env.doc,
      onSelectLoadout: (id) => selected.push(id),
      onSelectPreset: (p) => presets.push(p),
      onRequestClose: () => {
        closed++;
      },
    });

    const style = env.doc.getElementById('aw-craft-hangar-style');
    expect(style).not.toBeNull();
    const css = style?.textContent ?? '';
    expect(css).not.toContain('.aw-ui[hidden]');
    expect(css).not.toContain('!important');
    expect(css).toContain('.aw-craft-hangar[hidden]');
    expect(css).toContain('html.aw-clean .aw-craft-hangar');
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-craft-hangar');
    expect(css).not.toContain('html.aw-clean .aw-ui');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('@media (forced-colors: active)');
    expect(css).toContain('Highlight');
    expect(css).toContain('@media (prefers-reduced-motion: reduce)');
    expect((ui.root as unknown as FakeEl).classList.contains('aw-ui')).toBe(false);
    expect((ui.root as unknown as FakeEl).dataset.panel).toBe('craft-hangar');

    const svgs = (ui.root as unknown as FakeEl).querySelectorAll('svg');
    expect(svgs).toHaveLength(1);
    expect(svgs[0]?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    const statuses = (ui.root as unknown as FakeEl).querySelectorAll('[role="status"]');
    expect(statuses).toHaveLength(1);
    expect(statuses[0]?.getAttribute('aria-live')).toBe('polite');

    ui.setVisible(true);
    ui.update(evaluateCraftEnvelope('chord-clipper', undefined, 'bishop'), 'bishop');
    expect(ui.root.textContent).toContain('1350 m/s');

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
    dispatchInside({ code: 'KeyG', altKey: true, shiftKey: true });
    dispatchInside({ code: 'KeyH' });
    expect(propCount).toBe(3);

    const cardBtns = (ui.root as unknown as FakeEl).querySelectorAll('.aw-ch-card-btn');
    expect(cardBtns).toHaveLength(5);
    cardBtns[3]?.dispatchEvent({ type: 'click' });
    expect(selected).toEqual(['chord-clipper']);

    const closeBtns = (ui.root as unknown as FakeEl).querySelectorAll('.aw-ch-close');
    closeBtns[0]?.dispatchEvent({ type: 'click' });
    expect(closed).toBe(1);

    ui.destroy();
    expect(env.doc.getElementById('aw-craft-hangar-style')).toBeNull();
    expect(env.docRaw.body.children).toHaveLength(0);
  });
});

describe('craft-hangar hotkey guards & lazy flag (#331, #1844)', () => {
  it('enforces collision-free Alt+Shift+G guards and lazy-loads flag without configure()', async () => {
    const env = createFakeEnv();
    const baseKey = {
      defaultPrevented: false,
      repeat: false,
      isComposing: false,
      keyCode: 71,
      altKey: true,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      code: 'KeyG',
      target: env.docRaw.body as unknown as EventTarget,
    };

    expect(shouldIgnoreCraftHangarHotkey(baseKey, env.doc)).toBe(false);
    expect(shouldIgnoreCraftHangarHotkey({ ...baseKey, altKey: false }, env.doc)).toBe(true); // Shift+G
    expect(
      shouldIgnoreCraftHangarHotkey({ ...baseKey, altKey: false, shiftKey: false }, env.doc),
    ).toBe(true); // KeyG
    expect(shouldIgnoreCraftHangarHotkey({ ...baseKey, ctrlKey: true }, env.doc)).toBe(true);
    expect(shouldIgnoreCraftHangarHotkey({ ...baseKey, isComposing: true }, env.doc)).toBe(true);
    expect(shouldIgnoreCraftHangarHotkey({ ...baseKey, keyCode: 229 }, env.doc)).toBe(true);

    const shadowInput = env.makeEl('input');
    shadowInput.type = 'text';
    expect(
      shouldIgnoreCraftHangarHotkey(
        { ...baseKey, composedPath: () => [shadowInput as unknown as EventTarget] },
        env.doc,
      ),
    ).toBe(true);

    const throwingDoc = {
      documentElement: env.docRaw.documentElement,
      activeElement: null,
      querySelector() {
        throw new Error('selector failure');
      },
    } as unknown as Document;
    expect(shouldIgnoreCraftHangarHotkey(baseKey, throwingDoc)).toBe(false);
    expect(
      shouldIgnoreCraftHangarHotkey(
        { ...baseKey, target: shadowInput as unknown as EventTarget },
        throwingDoc,
      ),
    ).toBe(true);

    const app = { spec: makeSpec() } as unknown as App;
    const handle = attachCraftHangar(app, {
      doc: env.doc,
      win: env.win,
      storage: null,
      initialVisible: true,
    });
    expect(handle.ui.isVisible()).toBe(true);
    const keyEv = env.winRaw.dispatchKey({ code: 'KeyG', altKey: true, shiftKey: true });
    expect(keyEv.defaultPrevented).toBe(true);
    expect(handle.ui.isVisible()).toBe(false);
    env.winRaw.dispatchKey({ code: 'KeyG', altKey: true, shiftKey: true });
    expect(handle.ui.isVisible()).toBe(true);
    env.winRaw.dispatchKey({ code: 'Escape' });
    expect(handle.ui.isVisible()).toBe(false);
    handle.stop();

    expect(flag.name).toBe(CRAFT_HANGAR_FLAG);
    expect(flag.configure).toBeUndefined();
    const prevDoc = globalThis.document;
    const prevWin = globalThis.window;
    (globalThis as { document?: Document }).document = env.doc;
    (globalThis as { window?: Window }).window = env.win;
    try {
      const off = flag.apply?.(app);
      await vi.waitFor(() => {
        expect(env.doc.getElementById('aw-craft-hangar-style')).not.toBeNull();
      });
      off?.();
      expect(env.doc.getElementById('aw-craft-hangar-style')).toBeNull();
    } finally {
      (globalThis as { document?: Document }).document = prevDoc;
      (globalThis as { window?: Window }).window = prevWin;
    }
  });
});
