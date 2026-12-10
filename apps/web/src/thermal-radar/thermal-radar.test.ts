import type { Feature, RingPos, RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { createThermalSample, type ThermalColumn } from '@arcward/sim';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import thermalRadarFlag, { THERMAL_RADAR_FLAG } from '../flags/thermal-radar.ts';
import {
  attachThermalRadar,
  hasBlockingModal,
  hasCleanModeActive,
  shouldIgnoreThermalRadarHotkey,
} from './boot.ts';
import {
  cardinalForBearingDeg,
  computeThermalRadarSnapshot,
  DEFAULT_RADAR_RANGE_M,
  formatBearingDeg,
  formatDistanceM,
  formatLiftMps,
  nextRadarFilterKind,
  nextRadarRangeM,
  safeRadarDeltaS,
  THERMAL_RADAR_HOTKEY_CODE,
  THERMAL_RADAR_HOTKEY_LABEL,
} from './model.ts';
import { createThermalRadarUi, THERMAL_RADAR_CSS } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeFeature(
  id: number,
  kind: Feature['kind'],
  pos: RingPos,
  score: number,
  sizeM: number,
): Feature {
  return { id, kind, pos, score, sizeM, nameSeed: id };
}

interface FakeNode {
  tagName: string;
  namespaceURI: string;
  id: string;
  className: string;
  textContent: string;
  type: string;
  dataset: Record<string, string>;
  children: FakeNode[];
  parentNode: FakeNode | null;
  readonly firstChild: FakeNode | null;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(child: FakeNode): FakeNode;
  removeChild(child: FakeNode): FakeNode;
  contains(target: unknown): boolean;
  addEventListener(type: string, fn: (e: Event) => void): void;
  removeEventListener(type: string, fn: (e: Event) => void): void;
  click(): void;
  remove(): void;
  readonly listeners: Map<string, Set<(e: Event) => void>>;
}

function createFakeDom(opts: { querySelector?: (sel: string) => unknown } = {}) {
  const styles = new Map<string, FakeNode>();
  const docListeners = new Map<string, Set<(e: Event) => void>>();
  const winListeners = new Map<string, Set<(e: Event) => void>>();
  const docClasses = new Set<string>();
  const bodyClasses = new Set<string>();
  const rafQueue = new Map<number, (time: number) => void>();
  let nextRafId = 1;
  let removedRoots = 0;

  const makeNode = (tag: string, ns = 'http://www.w3.org/1999/xhtml'): FakeNode => {
    const attrs = new Map<string, string>();
    const listeners = new Map<string, Set<(e: Event) => void>>();
    const node: FakeNode = {
      tagName: ns === 'http://www.w3.org/1999/xhtml' ? tag.toUpperCase() : tag,
      namespaceURI: ns,
      id: '',
      className: '',
      textContent: '',
      type: '',
      dataset: {},
      children: [],
      parentNode: null,
      get firstChild() {
        return node.children[0] ?? null;
      },
      setAttribute(k, v) {
        attrs.set(k, v);
      },
      getAttribute(k) {
        return attrs.get(k) ?? null;
      },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        if (child.tagName === 'STYLE' && child.id) {
          styles.set(child.id, child);
        }
        return child;
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) {
          node.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },
      contains(target) {
        if (target === node) return true;
        for (const c of node.children) {
          if (c.contains(target)) return true;
        }
        return false;
      },
      addEventListener(type, fn) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type, fn) {
        listeners.get(type)?.delete(fn);
      },
      click() {
        const set = listeners.get('click');
        if (set) {
          for (const fn of set) fn({ type: 'click' } as Event);
        }
      },
      remove() {
        if (node.tagName === 'ASIDE') removedRoots++;
        if (node.id && styles.get(node.id) === node) {
          styles.delete(node.id);
        }
        node.parentNode?.removeChild(node);
      },
      listeners,
    };
    return node;
  };

  const head = makeNode('head');
  const body = makeNode('body');
  let activeElement: unknown = body;
  let visibilityState: 'visible' | 'hidden' = 'visible';

  const doc = {
    head,
    body,
    documentElement: {
      classList: {
        add: (c: string) => docClasses.add(c),
        remove: (c: string) => docClasses.delete(c),
        contains: (c: string) => docClasses.has(c),
      },
      appendChild: (c: FakeNode) => body.appendChild(c),
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(v: 'visible' | 'hidden') {
      visibilityState = v;
    },
    get hidden() {
      return visibilityState === 'hidden';
    },
    getElementById: (id: string) => styles.get(id) ?? null,
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (ns: string, tag: string) => makeNode(tag, ns),
    querySelector: opts.querySelector ?? (() => null),
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      const set = docListeners.get(ev.type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    },
  } as unknown as Document;

  Object.defineProperty(body, 'classList', {
    value: {
      add: (c: string) => bodyClasses.add(c),
      remove: (c: string) => bodyClasses.delete(c),
      contains: (c: string) => bodyClasses.has(c),
    },
  });

  const win = {
    addEventListener(type: string, fn: (e: Event) => void) {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (e: Event) => void) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKeydown(ev: Partial<KeyboardEvent>) {
      const full = {
        type: 'keydown',
        defaultPrevented: false,
        repeat: false,
        isComposing: false,
        keyCode: 0,
        altKey: false,
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        code: '',
        key: '',
        target: null,
        preventDefault() {
          (full as { defaultPrevented: boolean }).defaultPrevented = true;
        },
        stopPropagation() {},
        ...ev,
      } as unknown as KeyboardEvent;
      for (const fn of winListeners.get('keydown') ?? []) fn(full);
      return full;
    },
    requestAnimationFrame(cb: (t: number) => void) {
      const id = nextRafId++;
      rafQueue.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafQueue.delete(id);
    },
    flushRaf(timeMs: number) {
      const pending = [...rafQueue.entries()];
      rafQueue.clear();
      for (const [, cb] of pending) cb(timeMs);
    },
    matchMedia: () => ({ matches: false }),
  } as unknown as Window & {
    dispatchKeydown: (ev: Partial<KeyboardEvent>) => KeyboardEvent;
    flushRaf: (t: number) => void;
  };

  return {
    doc,
    win,
    styles,
    docClasses,
    bodyClasses,
    docListeners,
    winListeners,
    rafQueue,
    getRemovedRoots: () => removedRoots,
  };
}

describe('thermal-radar 2D polar/chord sweep & #5106 HUD (#2330)', () => {
  it('projects spire, waterfall, and cascade blips with heading-up rotation and ts0=1e308 / s=0 seam wrap', () => {
    const { spec } = ringSpecFromName('thermal-radar-test', { ringClass: 'great' });
    const C = spec.circumferenceM;

    const seamPos: RingPos = { ts0: 0, s: C - 80, u: 0, h: 40 };
    const features: Feature[] = [
      makeFeature(1, 'peak', { ts0: 0, s: 120, u: 0, h: 10 }, 0.9, 250),
      makeFeature(2, 'waterfall', { ts0: 0, s: C - 80, u: 400, h: 20 }, 0.85, 80),
    ];

    const yaw0 = computeThermalRadarSnapshot({
      spec,
      pos: seamPos,
      yawRad: 0,
      rangeM: 1500,
      featuresOverride: features,
    });
    expect(yaw0.valid).toBe(true);
    expect(yaw0.vacuum).toBe(false);
    expect(yaw0.spireCount).toBe(1);
    expect(yaw0.waterfallCount).toBe(1);
    expect(yaw0.nearest?.kind).toBe('spire');
    expect(yaw0.nearest?.dsM).toBeCloseTo(200, 3);
    expect(yaw0.nearest?.horizontalDistM).toBeCloseTo(200, 3);
    expect(yaw0.nearest?.bearingDeg).toBeCloseTo(0, 3);
    expect(yaw0.nearest?.normX).toBeCloseTo(0, 4);
    expect(yaw0.nearest?.normY ?? 0).toBeLessThan(0);

    const wfYaw0 = yaw0.blips.find((b) => b.kind === 'waterfall');
    expect(wfYaw0).toBeDefined();
    expect(wfYaw0?.bearingDeg).toBeCloseTo(90, 2);
    expect(wfYaw0?.normX ?? 0).toBeGreaterThan(0.2);
    expect(Math.abs(wfYaw0?.normY ?? 1)).toBeLessThan(0.01);

    // Rotate viewer +90° (facing +u): waterfall moves straight ahead (-normY), spire moves left (-normX).
    const yaw90 = computeThermalRadarSnapshot({
      spec,
      pos: seamPos,
      yawRad: Math.PI * 0.5,
      rangeM: 1500,
      featuresOverride: features,
    });
    const spireYaw90 = yaw90.blips.find((b) => b.kind === 'spire');
    const wfYaw90 = yaw90.blips.find((b) => b.kind === 'waterfall');
    expect(wfYaw90?.normY ?? 0).toBeLessThan(-0.2);
    expect(Math.abs(wfYaw90?.normX ?? 1)).toBeLessThan(0.01);
    expect(spireYaw90?.normX ?? 0).toBeLessThan(-0.1);
    expect(Math.abs(spireYaw90?.normY ?? 1)).toBeLessThan(0.01);

    // Extreme ts0 = 1e308 seam delta stays finite and free of -0 / NaN.
    const dExtreme = safeRadarDeltaS(
      { ts0: 1e308, s: 10, u: 0, h: 0 },
      { ts0: 1e308, s: 15, u: 0, h: 0 },
      C,
    );
    expect(Number.isFinite(dExtreme)).toBe(true);
    expect(dExtreme).toBeCloseTo(5, 4);
    const dNegZero = safeRadarDeltaS(
      { ts0: 0, s: 0, u: 0, h: 0 },
      { ts0: 0, s: -0, u: 0, h: 0 },
      C,
    );
    expect(Object.is(dNegZero, -0)).toBe(false);

    expect(nextRadarRangeM(1500)).toBe(3000);
    expect(nextRadarRangeM(3000)).toBe(6000);
    expect(nextRadarRangeM(6000)).toBe(1500);
    expect(nextRadarFilterKind('all')).toBe('spire');
    expect(nextRadarFilterKind('spire')).toBe('cascade');
    expect(nextRadarFilterKind('cascade')).toBe('waterfall');
    expect(nextRadarFilterKind('waterfall')).toBe('all');

    const onlyWf = computeThermalRadarSnapshot({
      spec,
      pos: seamPos,
      rangeM: 1500,
      filterKind: 'waterfall',
      featuresOverride: features,
    });
    expect(onlyWf.blips.length).toBe(1);
    expect(onlyWf.blips[0]?.kind).toBe('waterfall');
    expect(onlyWf.spireCount).toBe(1);
  });

  it('honors vacuum rings, O’Neill Option B skylight bays, and rejects malformed geometry cleanly', () => {
    const { spec: orbitSpec } = ringSpecFromName('vacuum-ring', { ringClass: 'orbital' });
    const vacuumSpec: RingSpec = {
      ...orbitSpec,
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    };
    const vacSnap = computeThermalRadarSnapshot({
      spec: vacuumSpec,
      pos: { ts0: 0, s: 100, u: 0, h: 50 },
      rangeM: DEFAULT_RADAR_RANGE_M,
      featuresOverride: [makeFeature(7, 'peak', { ts0: 0, s: 350, u: 0, h: 0 }, 0.9, 200)],
    });
    expect(vacSnap.valid).toBe(true);
    expect(vacSnap.vacuum).toBe(true);
    expect(vacSnap.liftMps).toBe(0);
    expect(vacSnap.statusLabel).toContain('Vacuum ring');

    const { spec: oneillBase } = ringSpecFromName('cyl-optb', { ringClass: 'cylinder' });
    const optBSpec: RingSpec = {
      ...oneillBase,
      ends: 'caps',
      bands: 6,
      generator: 'oneill-banded-v1',
    };
    const bandWidthM = optBSpec.widthM / 6;
    const windowU = -optBSpec.widthM * 0.5 + bandWidthM * 1.5;
    const optBSnap = computeThermalRadarSnapshot({
      spec: optBSpec,
      pos: { ts0: 0, s: 500, u: windowU, h: 30 },
      rangeM: 1500,
      featuresOverride: [makeFeature(9, 'peak', { ts0: 0, s: 700, u: windowU, h: 0 }, 0.95, 200)],
    });
    expect(optBSnap.valid).toBe(true);
    expect(optBSnap.inOptionBWindow).toBe(true);
    expect(optBSnap.liftMps).toBe(0);
    expect(optBSnap.blips.length).toBe(0);
    expect(optBSnap.statusLabel).toContain('Skylight bay');

    // Open high-ocean ring emits deterministic Rim-Cascade blips along the rim wall belt.
    const { spec: cascadeBase } = ringSpecFromName('rim-cascade-ring', { ringClass: 'great' });
    const cascadeSpec: RingSpec = { ...cascadeBase, oceanFraction: 0.45 };
    const rimPos: RingPos = { ts0: 0, s: 12_000, u: cascadeSpec.widthM * 0.5 - 1_400, h: 80 };
    const cascSnap = computeThermalRadarSnapshot({
      spec: cascadeSpec,
      pos: rimPos,
      rangeM: 6_000,
      featuresOverride: [],
    });
    expect(cascSnap.cascadeCount).toBeGreaterThan(0);
    expect(cascSnap.blips.some((b) => b.kind === 'cascade')).toBe(true);

    const bad = computeThermalRadarSnapshot({
      spec: { ...vacuumSpec, circumferenceM: Number.NaN },
      pos: { ts0: 0, s: Number.NaN, u: -0, h: 0 },
    });
    expect(bad.valid).toBe(false);
    expect(Object.is(bad.liftMps, -0)).toBe(false);
    expect(formatBearingDeg(359.9)).toBe('000°');
    expect(formatLiftMps(-0)).toBe('0.0 m/s');
    expect(formatLiftMps(4.24)).toBe('+4.2 m/s');
    expect(formatLiftMps(-2.5)).toBe('-2.5 m/s');
    expect(formatDistanceM(-5)).toBe('--');
    expect(cardinalForBearingDeg(90)).toBe('+U');
  });

  it('builds safe #5106 SVG/DOM HUD with refcounted CSS, Clean View, and forced-colors/reduced-motion', () => {
    expect(THERMAL_RADAR_CSS).not.toContain('!important');
    expect(THERMAL_RADAR_CSS).not.toContain('.aw-ui[hidden]');
    for (const sel of [
      'html.aw-clean .aw-thermal-radar',
      'body.aw-clean .aw-thermal-radar',
      '.aw-clean .aw-thermal-radar',
      '.aw-ui.aw-clean .aw-thermal-radar',
      'body:has(.aw-ui.aw-clean) .aw-thermal-radar',
      '@media (prefers-reduced-motion: reduce)',
      '@media (forced-colors: active)',
      '@media (max-width: 600px)',
    ]) {
      expect(THERMAL_RADAR_CSS).toContain(sel);
    }

    const dom = createFakeDom();
    const { spec } = ringSpecFromName('ui-test', { ringClass: 'great' });
    const snap = computeThermalRadarSnapshot({
      spec,
      pos: { ts0: 0, s: 1000, u: 0, h: 50 },
      rangeM: 3000,
      featuresOverride: [
        makeFeature(1, 'peak', { ts0: 0, s: 1400, u: 120, h: 0 }, 0.9, 200),
        makeFeature(2, 'waterfall', { ts0: 0, s: 900, u: -300, h: 0 }, 0.8, 90),
      ],
    });

    const ui1 = createThermalRadarUi({ doc: dom.doc });
    const ui2 = createThermalRadarUi({ doc: dom.doc });
    expect(dom.styles.size).toBe(1);
    expect(ui1.svg.namespaceURI).toBe('http://www.w3.org/2000/svg');
    expect(ui1.statusEl.getAttribute('role')).toBe('status');
    expect(ui1.statusEl.getAttribute('aria-live')).toBe('polite');
    expect(ui1.toggleBtn.getAttribute('aria-keyshortcuts')).toBe(THERMAL_RADAR_HOTKEY_LABEL);

    ui1.update(snap, 45);
    const svgTags = Array.from(ui1.svg.children).map((c) => c.tagName);
    expect(svgTags).toContain('circle');
    expect(svgTags).toContain('polygon');
    expect(svgTags).toContain('line');

    ui1.destroy();
    expect(dom.styles.has('aw-thermal-radar-style')).toBe(true);
    ui2.destroy();
    expect(dom.styles.has('aw-thermal-radar-style')).toBe(false);
  });

  it('enforces collision-free Alt+Shift+. guards, scoped Escape, visibility pause/resume, ring swap, and teardown', async () => {
    const dom = createFakeDom();
    const { spec: specA } = ringSpecFromName('radar-a', { ringClass: 'great' });
    const { spec: specBBase } = ringSpecFromName('radar-b', { ringClass: 'orbital' });
    const specB: RingSpec = {
      ...specBBase,
      atmosphere: { density: 0, tintRGB: [0, 0, 0], haze: 0 },
    };

    let curPos: RingPos = { ts0: 0, s: 200, u: 0, h: 40 };
    const ringListeners: Array<(u: AppRingUpdate) => void> = [];
    const unsubRing = vi.fn(() => {
      ringListeners.length = 0;
    });

    const fakeApp: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> = {
      spec: specA,
      readLiveView: () => ({ tick: 1, pos: curPos, look: [0, 0] }),
      readCurrentView: () => ({ pos: curPos, look: [0, 0], timeS: 300, mode: 'fly' }),
      onRingChange: (fn) => {
        ringListeners.push(fn);
        return unsubRing;
      },
    };

    const ctrl = attachThermalRadar(fakeApp, {
      doc: dom.doc,
      win: dom.win,
      featuresOverride: [makeFeature(3, 'peak', { ts0: 0, s: 550, u: 0, h: 10 }, 0.9, 220)],
      getGroundHeightM: () => 0,
    });

    expect(ctrl.open).toBe(true);
    expect(dom.rafQueue.size).toBe(1);

    dom.win.dispatchKeydown({ code: THERMAL_RADAR_HOTKEY_CODE });
    expect(ctrl.open).toBe(true);
    dom.win.dispatchKeydown({
      code: THERMAL_RADAR_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      ctrlKey: true,
    });
    expect(ctrl.open).toBe(true);
    dom.win.dispatchKeydown({
      code: THERMAL_RADAR_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
      isComposing: true,
      keyCode: 229,
    });
    expect(ctrl.open).toBe(true);

    const editableInput = { tagName: 'INPUT', isContentEditable: false };
    expect(
      shouldIgnoreThermalRadarHotkey(
        {
          defaultPrevented: false,
          repeat: false,
          isComposing: false,
          keyCode: 0,
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          code: THERMAL_RADAR_HOTKEY_CODE,
          target: editableInput as unknown as EventTarget,
        },
        dom.doc,
      ),
    ).toBe(true);

    const throwingDoc = createFakeDom({
      querySelector: () => {
        throw new Error('bad selector engine');
      },
    }).doc;
    expect(hasCleanModeActive(throwingDoc)).toBe(false);
    expect(hasBlockingModal(throwingDoc)).toBe(false);

    dom.docClasses.add('aw-clean');
    dom.win.dispatchKeydown({ code: THERMAL_RADAR_HOTKEY_CODE, altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    dom.docClasses.delete('aw-clean');

    const evClose = dom.win.dispatchKeydown({
      code: THERMAL_RADAR_HOTKEY_CODE,
      altKey: true,
      shiftKey: true,
    });
    expect(evClose.defaultPrevented).toBe(true);
    expect(ctrl.open).toBe(false);
    expect(dom.rafQueue.size).toBe(0);

    dom.win.dispatchKeydown({ code: THERMAL_RADAR_HOTKEY_CODE, altKey: true, shiftKey: true });
    expect(ctrl.open).toBe(true);
    expect(dom.rafQueue.size).toBe(1);

    // Scoped Escape collapses only when widget contains focus and guards IME/Clean View/modals.
    dom.win.dispatchKeydown({ code: 'Escape', key: 'Escape' });
    expect(ctrl.open).toBe(true);
    const asideNode = (dom.doc.body as unknown as FakeNode).children.find(
      (n) => n.dataset.panel === 'thermal-radar',
    );
    expect(asideNode).toBeDefined();
    (dom.doc as unknown as { activeElement: unknown }).activeElement =
      asideNode?.children[0] ?? asideNode;
    dom.win.dispatchKeydown({ code: 'Escape', key: 'Escape', isComposing: true, keyCode: 229 });
    expect(ctrl.open).toBe(true);
    dom.win.dispatchKeydown({ code: 'Escape', key: 'Escape' });
    expect(ctrl.open).toBe(false);

    ctrl.setOpen(true);
    expect(dom.rafQueue.size).toBe(1);
    (dom.doc as unknown as { visibilityState: 'visible' | 'hidden' }).visibilityState = 'hidden';
    dom.doc.dispatchEvent({ type: 'visibilitychange' } as Event);
    expect(dom.rafQueue.size).toBe(0);
    (dom.doc as unknown as { visibilityState: 'visible' | 'hidden' }).visibilityState = 'visible';
    dom.doc.dispatchEvent({ type: 'visibilitychange' } as Event);
    expect(dom.rafQueue.size).toBe(1);

    expect(ringListeners.length).toBe(1);
    curPos = { ts0: 0, s: 100, u: 0, h: 40 };
    for (const listener of [...ringListeners]) {
      listener({
        spec: specB,
        address: {} as AppRingUpdate['address'],
        spawn: curPos,
        look: [0, 0],
        timeS: 0,
        mode: 'fly',
        fromClass: 'great',
        toClass: 'orbital',
        keepView: true,
      });
    }
    expect(ctrl.lastSnapshot?.vacuum).toBe(true);

    ctrl.stop();
    ctrl.stop();
    expect(unsubRing).toHaveBeenCalledTimes(1);
    expect(dom.rafQueue.size).toBe(0);
    expect(dom.getRemovedRoots()).toBe(1);
    expect(dom.styles.size).toBe(0);

    expect(thermalRadarFlag.name).toBe(THERMAL_RADAR_FLAG);
    expect(thermalRadarFlag.task).toBe('feat-ringworld-exploration-pack');
    const stopFlag = thermalRadarFlag.apply?.(fakeApp as unknown as App);
    stopFlag?.();
    await Promise.resolve();
  });

  it('meets tight CPU budget for sweep snapshot computation', async () => {
    const { spec } = ringSpecFromName('budget-ring', { ringClass: 'great' });
    const pos: RingPos = { ts0: 0, s: 4000, u: 0, h: 80 };
    const cols: ThermalColumn[] = [];
    const scratch = createThermalSample();
    const features: Feature[] = [
      makeFeature(1, 'peak', { ts0: 0, s: 4500, u: 200, h: 0 }, 0.92, 220),
      makeFeature(2, 'waterfall', { ts0: 0, s: 3700, u: -400, h: 0 }, 0.8, 80),
    ];

    const res = await measureBudget(
      () => {
        for (let i = 0; i < 10; i++) {
          computeThermalRadarSnapshot({
            spec,
            pos,
            yawRad: 0.4,
            aglM: 60,
            timeS: 1200,
            columns: cols,
            collectColumns: true,
            sampleScratch: scratch,
            rangeM: 3000,
            featuresOverride: features,
          });
        }
      },
      { rounds: 5, warmups: 2 },
    );
    expect(res.normalisedMs).toBeLessThan(20);
  });
});
