import { type Feature, parseFlags, TILE_BASE_M } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { WeatherSample } from '@arcward/worldgen';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import thermalRadarFlag from '../flags/thermal-radar.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachThermalRadar, shouldIgnoreThermalRadarHotkey } from './boot.ts';
import { drawThermalRadarCanvas } from './canvas.ts';
import {
  bearingDegFromOffset,
  createThermalRadarState,
  nextRadarRangeM,
  projectRadarOffset,
  sampleThermalRadar,
  THERMAL_RADAR_EVENT,
  THERMAL_RADAR_FLAG,
  THERMAL_RADAR_RANGES_M,
  THERMAL_RADAR_TOGGLE_KEY,
} from './model.ts';

interface StubNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type?: string;
  width?: number;
  height?: number;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  children: StubNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  canvasOps: string[];
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: StubNode[]): void;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: unknown): boolean;
  getContext?(kind: string): unknown;
}

function makeCanvas2dStub(ops: string[]): CanvasRenderingContext2D {
  return {
    clearRect: () => ops.push('clearRect'),
    save: () => ops.push('save'),
    restore: () => ops.push('restore'),
    beginPath: () => ops.push('beginPath'),
    closePath: () => ops.push('closePath'),
    arc: () => ops.push('arc'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
    clip: () => ops.push('clip'),
    translate: () => ops.push('translate'),
    rotate: () => ops.push('rotate'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    fillRect: () => ops.push('fillRect'),
    strokeRect: () => ops.push('strokeRect'),
    setLineDash: () => ops.push('setLineDash'),
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
  } as unknown as CanvasRenderingContext2D;
}

function makeStubNode(tagName: string): StubNode {
  const ops: string[] = [];
  const ctx2d = tagName.toLowerCase() === 'canvas' ? makeCanvas2dStub(ops) : null;
  const node: StubNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    dataset: {},
    attrs: {},
    children: [],
    listeners: new Map(),
    canvasOps: ops,
    setAttribute(name, value) {
      node.attrs[name] = String(value);
    },
    getAttribute(name) {
      return Object.hasOwn(node.attrs, name) ? (node.attrs[name] ?? null) : null;
    },
    append(...nodes) {
      node.children.push(...nodes);
    },
    remove() {
      node.attrs['data-removed'] = '1';
    },
    addEventListener(type, fn) {
      let set = node.listeners.get(type);
      if (!set) {
        set = new Set();
        node.listeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type, fn) {
      node.listeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev) {
      const type = (ev as { type?: string })?.type ?? 'click';
      const set = node.listeners.get(type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    },
    getContext: ctx2d ? () => ctx2d : undefined,
  };
  return node;
}

function makeStubDom(search = '?flags=thermal-radar') {
  const head = makeStubNode('head');
  const body = makeStubNode('body');
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const dispatched: Array<{ type: string; detail: unknown }> = [];
  const selectors = new Set<string>();
  const rootClasses = new Set<string>();
  let activeElement: unknown = null;

  const findById = (node: StubNode, id: string): StubNode | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const m = findById(child, id);
      if (m) return m;
    }
    return null;
  };

  const doc = {
    hidden: false,
    head,
    body,
    documentElement: {
      clientWidth: 1280,
      clientHeight: 720,
      classList: { contains: (name: string) => rootClasses.has(name) },
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    getElementById: (id: string) => findById(head, id) ?? findById(body, id),
    querySelector: (sel: string) => (selectors.has(sel) ? ({} as Element) : null),
    createElement: (tag: string) => makeStubNode(tag),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      docListeners.get(type)?.delete(fn);
    },
  };

  const win = {
    location: { search },
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
    addEventListener(type: string, fn: (ev: unknown) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: unknown) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: { type?: string; detail?: unknown }) {
      if (ev.type) {
        dispatched.push({ type: ev.type, detail: ev.detail });
        const set = winListeners.get(ev.type);
        if (set) for (const fn of set) fn(ev);
      }
      return true;
    },
  };

  return { doc, win, head, body, selectors, rootClasses, dispatched };
}

function makeFakeApp() {
  const { spec } = ringSpecFromName('amber-reach');
  let ringCb: ((update: unknown) => void) | undefined;
  const app = {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [THERMAL_RADAR_FLAG], look: [0, 0] },
    flags: [THERMAL_RADAR_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 12, s: 10, u: 0, h: 250 },
      look: [0.3, 0.05] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 12, s: 10, u: 0, h: 250 },
      look: [0.3, 0.05] as const,
      timeS: 42_000,
      mode: 'fly' as const,
    }),
    onRingChange: (cb: (update: unknown) => void) => {
      ringCb = cb;
      return () => {
        ringCb = undefined;
      };
    },
  };
  return {
    app: app as unknown as App,
    emitRingChange: (update: unknown) => ringCb?.(update),
  };
}

describe('thermal-radar deterministic sampler, Canvas 2D scope, and #5106 HUD', () => {
  it('samples seam-wrapped thermals, weather cells, and terminator bands deterministically', () => {
    const { spec } = ringSpecFromName('amber-reach');
    const tilesAround = Math.floor(spec.circumferenceM / TILE_BASE_M);
    const obsPos = { ts0: tilesAround - 2, s: 20, u: 50, h: 240 };

    const peakFeature: Feature = {
      id: 'radar-spire-1',
      kind: 'peak',
      pos: { ts0: 4, s: 10, u: 300, h: 120 },
      sizeM: 600,
      score: 0.95,
      placeName: 'Spire Alpha',
    } as unknown as Feature;

    const weatherSampler = (_pos: typeof obsPos, _t: number, out: WeatherSample): WeatherSample => {
      out.precipKind = 'rain';
      out.precipRate = 0.65;
      out.cloudCover = 0.85;
      out.stormCellDistM = 1_400;
      return out;
    };

    const s1 = createThermalRadarState();
    const s2 = createThermalRadarState();
    const snapA = sampleThermalRadar(s1, {
      spec,
      observerPos: obsPos,
      yawRad: 0,
      timeS: 42_000,
      rangeM: 8_000,
      orientation: 'spinward-up',
      groundElevationM: 40,
      ctx: null,
      featuresOverride: [peakFeature],
      sampleWeatherAt: weatherSampler,
    });
    const snapB = sampleThermalRadar(s2, {
      spec,
      observerPos: obsPos,
      yawRad: 0,
      timeS: 42_000,
      rangeM: 8_000,
      orientation: 'spinward-up',
      groundElevationM: 40,
      ctx: null,
      featuresOverride: [peakFeature],
      sampleWeatherAt: weatherSampler,
    });

    expect(snapA).not.toBeNull();
    expect(snapA).toEqual(snapB);
    expect(snapA?.thermals.some((t) => t.id.includes('radar-spire-1'))).toBe(true);
    expect(snapA?.weatherCells.length).toBeGreaterThan(0);
    expect(snapA?.nearestStormM).toBe(1_400);

    // Extreme ts0 wraps cleanly and invalid spec returns null.
    const extreme = sampleThermalRadar(s1, {
      spec,
      observerPos: { ts0: 1e14, s: 5, u: 0, h: 100 },
      yawRad: 0.5,
      timeS: 42_000,
      rangeM: 2_000,
      orientation: 'heading-up',
      ctx: null,
      featuresOverride: [],
    });
    expect(extreme).not.toBeNull();
    expect(Number.isFinite(extreme?.aglM ?? Number.NaN)).toBe(true);

    expect(
      sampleThermalRadar(s1, {
        spec: { ...spec, widthM: 0 },
        observerPos: obsPos,
        yawRad: 0,
        timeS: 0,
        rangeM: 8_000,
        orientation: 'heading-up',
      }),
    ).toBeNull();
    expect(
      sampleThermalRadar(s1, {
        spec,
        observerPos: { ts0: Number.NaN, s: 0, u: 0, h: 0 },
        yawRad: 0,
        timeS: 0,
        rangeM: 8_000,
        orientation: 'heading-up',
      }),
    ).toBeNull();
  });

  it('computes heading-up vs spinward-up coordinates, cycles 2/8/25 km rings, and draws Canvas 2D', () => {
    expect(nextRadarRangeM(2_000)).toBe(8_000);
    expect(nextRadarRangeM(8_000)).toBe(25_000);
    expect(nextRadarRangeM(25_000)).toBe(2_000);

    expect(projectRadarOffset(4_000, 0, 8_000, 'spinward-up', 1.2)).toEqual([0, -0.5]);
    const [hx, hy] = projectRadarOffset(0, 4_000, 8_000, 'heading-up', Math.PI * 0.5);
    expect(hx).toBeCloseTo(0, 5);
    expect(hy).toBeCloseTo(-0.5, 5);
    expect(bearingDegFromOffset(0, 100)).toBeCloseTo(90, 5);

    const { spec } = ringSpecFromName('amber-reach');
    const state = createThermalRadarState();
    const snap = sampleThermalRadar(state, {
      spec,
      observerPos: { ts0: 10, s: 0, u: 0, h: 200 },
      yawRad: 0,
      timeS: 42_000,
      rangeM: THERMAL_RADAR_RANGES_M[1],
      orientation: 'heading-up',
      ctx: null,
      featuresOverride: [
        {
          id: 'c-1',
          kind: 'peak',
          pos: { ts0: 25, s: 0, u: 400, h: 100 },
          sizeM: 500,
          score: 0.8,
        } as unknown as Feature,
      ],
    });
    expect(snap).not.toBeNull();
    const ops: string[] = [];
    const ctx2d = makeCanvas2dStub(ops);
    if (snap) {
      drawThermalRadarCanvas(ctx2d, snap, 168, 168, { reducedMotion: false, sweepPhaseRad: 0.8 });
    }
    expect(ops).toContain('clearRect');
    expect(ops).toContain('arc');
    expect(ops).toContain('strokeRect');
  });

  it('registers ?flags=thermal-radar off bare `/` and passes full #5106 UI & teardown checks', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(THERMAL_RADAR_FLAG);
    const bare = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bare).not.toContain(THERMAL_RADAR_FLAG);
    const all = allFlags();
    expect(all.filter((f) => f.name === THERMAL_RADAR_FLAG)).toHaveLength(1);
    expect(flagsOn(bare, all).some((f) => f.name === THERMAL_RADAR_FLAG)).toBe(false);
    expect(thermalRadarFlag.configure).toBeUndefined();

    const { doc, win, head, body, selectors, rootClasses, dispatched } = makeStubDom();
    const { app, emitRingChange } = makeFakeApp();
    let clockMs = 1_000;
    const ctrl = attachThermalRadar(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nowMs: () => clockMs,
      ctxOverride: null,
      featuresOverride: [],
      groundElevationM: 40,
    });

    const styleEl = head.children.find((n) => n.id === 'aw-thermal-radar-css');
    expect(styleEl).toBeDefined();
    expect(styleEl?.textContent).toContain(':focus-visible');
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
    expect(styleEl?.textContent).toContain('.aw-thermal-radar-hud[hidden]');
    expect(styleEl?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleEl?.textContent).not.toContain('!important');

    const hud = body.children.find((n) => n.dataset.thermalRadar === 'hud');
    expect(hud?.getAttribute('role')).toBe('region');
    expect(dispatched.some((e) => e.type === THERMAL_RADAR_EVENT)).toBe(true);

    expect(ctrl.rangeM).toBe(8_000);
    expect(ctrl.cycleRange()).toBe(25_000);
    expect(ctrl.toggleOrientation()).toBe('spinward-up');

    // Ring hot-swap refreshes ringKey cleanly.
    const { spec: cinderSpec } = ringSpecFromName('cinder-band');
    emitRingChange({
      spec: cinderSpec,
      spawn: { ts0: 2, s: 10, u: 0, h: 120 },
      timeS: 42_500,
    });
    expect(ctrl.getSnapshot()?.ringKey).toBe(ringKey(cinderSpec));

    // HUD keydown boundary stops Space/arrows from bubbling to game jump while passing Escape & Shift+T.
    let spaceStopped = false;
    hud?.dispatchEvent({
      type: 'keydown',
      code: 'Space',
      shiftKey: false,
      stopPropagation: () => {
        spaceStopped = true;
      },
    } as unknown as KeyboardEvent);
    expect(spaceStopped).toBe(true);

    let toggleStopped = false;
    hud?.dispatchEvent({
      type: 'keydown',
      code: THERMAL_RADAR_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation: () => {
        toggleStopped = true;
      },
    } as unknown as KeyboardEvent);
    expect(toggleStopped).toBe(false);

    // Shift+T toggles HUD visibility cleanly.
    let prevented = false;
    win.dispatchEvent({
      type: 'keydown',
      code: THERMAL_RADAR_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      preventDefault: () => {
        prevented = true;
      },
      composedPath: () => [],
    } as unknown as KeyboardEvent);
    expect(prevented).toBe(true);
    expect(ctrl.visible).toBe(false);

    // Clean View hides HUD cleanly; hotkey guards block modals/IME/Shadow DOM inputs.
    selectors.add('.aw-ui.aw-clean');
    clockMs += 150;
    ctrl.sampleNow();
    expect(hud?.hidden).toBe(true);
    selectors.clear();

    const validKey = {
      code: THERMAL_RADAR_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      repeat: false,
      isComposing: false,
      defaultPrevented: false,
      target: null,
      composedPath: () => [],
    } as unknown as KeyboardEvent;
    expect(shouldIgnoreThermalRadarHotkey(validKey, doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreThermalRadarHotkey({ ...validKey, shiftKey: false }, doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreThermalRadarHotkey(
        { ...validKey, isComposing: true },
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreThermalRadarHotkey(
        {
          ...validKey,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    selectors.add('[aria-modal="true"]:not([hidden])');
    expect(shouldIgnoreThermalRadarHotkey(validKey, doc as unknown as Document)).toBe(true);
    selectors.clear();
    rootClasses.add('aw-clean');
    expect(shouldIgnoreThermalRadarHotkey(validKey, doc as unknown as Document)).toBe(true);

    ctrl.stop();
    ctrl.stop();
    expect(ctrl.sampleNow()).toBeNull();
    expect(hud?.attrs['data-removed']).toBe('1');
    expect(styleEl?.attrs['data-removed']).toBe('1');

    // ?benchShot=1 skips mount completely.
    const benchDom = makeStubDom('?flags=thermal-radar&benchShot=1');
    const benchCtrl = attachThermalRadar(app, {
      doc: benchDom.doc as unknown as Document,
      win: benchDom.win as unknown as Window,
    });
    expect(benchCtrl.visible).toBe(false);
    expect(benchDom.body.children).toHaveLength(0);
  });
});
