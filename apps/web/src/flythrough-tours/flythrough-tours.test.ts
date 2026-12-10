// Node unit tests for `?flags=flythrough-tours` (#2330, #5106): curated loop math across Great,
// Small, Bishop & O'Neill worlds, ts0=1e308 & s=0 seam wrap, manual takeover, /w/ guard, Shift+Z.
import type { RingSpec } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import flythroughToursFlag, { FLYTHROUGH_TOURS_FLAG } from '../flags/flythrough-tours.ts';
import { attachFlythroughTours, shouldIgnoreFlythroughHotkey } from './boot.ts';
import {
  CURATED_TOUR_ROUTES,
  createTourState,
  evaluateTourLegPose,
  formatTourDistanceM,
  jumpTourToStop,
  recommendTourIdForSpec,
  resolveTourRoute,
  routePointPolar,
  signedAngleDiffRad,
  stepTourState,
} from './model.ts';
import { createFlythroughToursUi, FLYTHROUGH_TOURS_CSS } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeSpec(kind: 'great' | 'small' | 'orbital' | 'cylinder' = 'great'): RingSpec {
  if (kind === 'cylinder') {
    const base = ringSpecFromName('amber-hollow', { ringClass: 'small', light: 'orbital' }).spec;
    return {
      ...base,
      ends: 'caps',
      bands: 6,
    };
  }
  return ringSpecFromName('amber-hollow', { ringClass: kind }).spec;
}

interface MockNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  children: MockNode[];
  parentElement: MockNode | null;
  attrs: Record<string, string>;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  classList: {
    contains: (token: string) => boolean;
    add: (token: string) => void;
    remove: (token: string) => void;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  appendChild: (child: MockNode) => MockNode;
  append: (...items: MockNode[]) => void;
  remove: () => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  dispatchEvent: (ev: { type: string }) => void;
  contains: (target: unknown) => boolean;
}

function makeMockNode(tagName: string): MockNode {
  const classes = new Set<string>();
  const node: MockNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    children: [],
    parentElement: null,
    attrs: Object.create(null) as Record<string, string>,
    listeners: new Map(),
    classList: {
      contains: (t) => classes.has(t) || node.className.split(/\s+/).includes(t),
      add: (t) => {
        classes.add(t);
      },
      remove: (t) => {
        classes.delete(t);
      },
    },
    setAttribute(k, v) {
      node.attrs[k] = String(v);
      if (k === 'id') node.id = String(v);
      if (k === 'class') node.className = String(v);
    },
    getAttribute(k) {
      return Object.hasOwn(node.attrs, k) ? (node.attrs[k] ?? null) : null;
    },
    appendChild(child) {
      child.parentElement = node;
      node.children.push(child);
      return child;
    },
    append(...items) {
      for (const item of items) node.appendChild(item);
    },
    remove() {
      if (!node.parentElement) return;
      const idx = node.parentElement.children.indexOf(node);
      if (idx >= 0) node.parentElement.children.splice(idx, 1);
      node.parentElement = null;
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
      const set = node.listeners.get(ev.type);
      if (!set) return;
      for (const fn of set) fn(ev);
    },
    contains(target) {
      if (target === node) return true;
      return node.children.some((c) => c.contains(target));
    },
  };
  return node;
}

function findByClass(root: MockNode, cls: string): MockNode[] {
  const out: MockNode[] = [];
  const walk = (n: MockNode): void => {
    if (n.className.split(/\s+/).includes(cls)) out.push(n);
    for (const c of n.children) walk(c);
  };
  walk(root);
  return out;
}

function findById(root: MockNode, id: string): MockNode | null {
  if (root.id === id) return root;
  for (const c of root.children) {
    const hit = findById(c, id);
    if (hit) return hit;
  }
  return null;
}

function makeMockEnv(pathname = '/r/amber-hollow') {
  const html = makeMockNode('html');
  const head = makeMockNode('head');
  const body = makeMockNode('body');
  html.append(head, body);

  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  let visibilityState: 'visible' | 'hidden' = 'visible';
  let activeElement: unknown = body;
  let rafSeq = 0;
  const pendingRafs = new Map<number, () => void>();
  let openSelectorMatch: Record<string, unknown> = {};

  const doc = {
    documentElement: html,
    head,
    body,
    get visibilityState() {
      return visibilityState;
    },
    set visibilityState(next: 'visible' | 'hidden') {
      visibilityState = next;
    },
    get activeElement() {
      return activeElement;
    },
    createElement: (tag: string) => makeMockNode(tag),
    createElementNS: (_ns: string, tag: string) => makeMockNode(tag),
    getElementById: (id: string) => findById(html, id),
    querySelector: (sel: string) => openSelectorMatch[sel] ?? null,
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = docListeners.get(type);
      if (!set) {
        set = new Set();
        docListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      docListeners.get(type)?.delete(fn);
    },
    dispatch: (type: string, ev: unknown = { type }) => {
      for (const fn of docListeners.get(type) ?? []) fn(ev);
    },
  };

  const win = {
    location: { pathname },
    addEventListener: (type: string, fn: (ev: unknown) => void) => {
      let set = winListeners.get(type);
      if (!set) {
        set = new Set();
        winListeners.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener: (type: string, fn: (ev: unknown) => void) => {
      winListeners.get(type)?.delete(fn);
    },
    dispatchKey: (ev: Partial<KeyboardEvent>) => {
      let prevented = false;
      const full = {
        code: 'KeyZ',
        altKey: false,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 90,
        defaultPrevented: false,
        target: body,
        composedPath: () => [body],
        preventDefault: () => {
          prevented = true;
        },
        ...ev,
      } as unknown as KeyboardEvent;
      for (const fn of winListeners.get('keydown') ?? []) fn(full);
      return prevented;
    },
    dispatchPointerDown: (target: unknown = body) => {
      const ev = { target } as unknown as PointerEvent;
      for (const fn of winListeners.get('pointerdown') ?? []) fn(ev);
    },
    requestAnimationFrame: (cb: () => void) => {
      const id = ++rafSeq;
      pendingRafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame: (id: number) => {
      pendingRafs.delete(id);
    },
  };

  return {
    html,
    head,
    body,
    doc: doc as unknown as Document & {
      visibilityState: 'visible' | 'hidden';
      dispatch: (type: string, ev?: unknown) => void;
    },
    win: win as unknown as Window & {
      dispatchKey: (ev: Partial<KeyboardEvent>) => boolean;
      dispatchPointerDown: (target?: unknown) => void;
    },
    pendingRafs,
    docListeners,
    winListeners,
    setActiveElement(next: unknown) {
      activeElement = next;
    },
    setSelectorMatch(sel: string, val: unknown) {
      openSelectorMatch[sel] = val;
    },
    clearSelectors() {
      openSelectorMatch = {};
    },
  };
}

describe('flythrough-tours curated routes, seam math & Rule-9 budget (#2330)', () => {
  it('resolves all 4 curated world loops cleanly and steps continuously across the loop wrap', async () => {
    expect(CURATED_TOUR_ROUTES).toHaveLength(4);
    expect(recommendTourIdForSpec(makeSpec('great'))).toBe('great-arch-dawn');
    expect(recommendTourIdForSpec(makeSpec('small'))).toBe('small-canyon-sweep');
    expect(recommendTourIdForSpec(makeSpec('orbital'))).toBe('bishop-orbital-horizon');
    expect(recommendTourIdForSpec(makeSpec('cylinder'))).toBe('oneill-banded-glide');

    const smallSpec = makeSpec('small');
    const route = resolveTourRoute(smallSpec, 'small-canyon-sweep');
    expect(route.stops).toHaveLength(4);
    expect(route.totalDistanceM).toBeGreaterThan(0);

    let state = createTourState(route, { playing: true, speed: 2 });
    const startStop = state.activeStop.id;
    // Step through an entire loop cycle cleanly.
    const totalCycleS = route.legDurationsS.reduce((a, b) => a + b, 0);
    const steps = Math.ceil(totalCycleS / 0.4) + 2;
    for (let i = 0; i < steps; i++) {
      state = stepTourState(state, 0.25);
    }
    expect(state.legIndex).toBeGreaterThanOrEqual(0);
    expect(state.legIndex).toBeLessThan(4);
    expect(Number.isFinite(state.pos.s)).toBe(true);
    expect(Number.isFinite(state.look[0])).toBe(true);
    expect(jumpTourToStop(state, 0).activeStop.id).toBe(startStop);

    // Rule-9 budget check: real stepTourState budget <= 0.1 ms/call (10x CI limit < 1.0 ms).
    const m = await measureBudget(() => {
      for (let i = 0; i < 200; i++) {
        state = stepTourState(state, 1 / 60);
      }
    });
    const perCallNormMs = m.normalisedMs / 200;
    console.info(
      `[flythrough-tours] stepTourState=${perCallNormMs.toFixed(5)} ms/call (budget 0.100 ms, 10x limit 1.000 ms, factor=${m.runnerFactor.toFixed(2)}x)`,
    );
    expect(perCallNormMs).toBeLessThan(1.0);
  });

  it('handles s = 0 seam wrap, Float64 ts0 = 1e308, -0 normalization, and degenerate RingSpec safely', () => {
    const spec = makeSpec('small');
    const circ = spec.circumferenceM;
    const seamRoute = {
      ...resolveTourRoute(spec, 'small-canyon-sweep'),
      stops: [
        {
          id: 'before-seam',
          name: 'Before Seam',
          caption: '',
          pos: { ts0: 1e308, s: circ - 50, u: -0, h: 200 },
          look: [6.2, -0] as const,
          dwellS: 4,
        },
        {
          id: 'after-seam',
          name: 'After Seam',
          caption: '',
          pos: { ts0: 0, s: 50, u: 0, h: 220 },
          look: [0.1, 0.1] as const,
          dwellS: 4,
        },
      ],
      legDistancesM: [102],
      legDurationsS: [4],
      totalDistanceM: 102,
    };

    const mid = evaluateTourLegPose(seamRoute, 0, 0.5);
    expect(Number.isFinite(mid.pos.ts0)).toBe(true);
    expect(Number.isFinite(mid.pos.s)).toBe(true);
    expect(Object.is(mid.pos.u, -0)).toBe(false);
    expect(Object.is(mid.look[1], -0)).toBe(false);
    // Shortest arc across 6.2 -> 0.1 crosses 0 rad instead of spinning backward 6.1 rad.
    expect(Math.abs(signedAngleDiffRad(6.2, 0.1))).toBeLessThan(0.3);

    // Degenerate RingSpec falls back to finite defaults cleanly.
    const badSpec = {
      ...spec,
      radiusM: -1,
      circumferenceM: Number.NaN,
      widthM: 0,
    } as RingSpec;
    const badRoute = resolveTourRoute(badSpec);
    expect(Number.isFinite(badRoute.circumferenceM)).toBe(true);
    expect(badRoute.circumferenceM).toBeGreaterThan(0);
    expect(formatTourDistanceM(-0)).toBe('0 m');
    const polar = routePointPolar(38, 38, 26, 0);
    expect(polar.x).toBeCloseTo(38, 6);
    expect(polar.y).toBeCloseTo(12, 6);
  });
});

describe('flythrough-tours #5106 UI, manual yield, /w/ guard, Shift+Z & lifecycle (#2330)', () => {
  it('enforces #5106 CSS, SVG progress dots & refcounted <style> cleanup', () => {
    expect(FLYTHROUGH_TOURS_CSS).not.toContain('!important');
    expect(FLYTHROUGH_TOURS_CSS).not.toContain('.aw-ui[hidden]');
    expect(FLYTHROUGH_TOURS_CSS).toContain('html.aw-clean .aw-flythrough-tours');
    expect(FLYTHROUGH_TOURS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-flythrough-tours');
    expect(FLYTHROUGH_TOURS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(FLYTHROUGH_TOURS_CSS).toContain('@media (forced-colors: active)');

    const env = makeMockEnv();
    const uiA = createFlythroughToursUi({ doc: env.doc });
    const uiB = createFlythroughToursUi({ doc: env.doc });
    expect(env.head.children.filter((c) => c.id === 'aw-flythrough-tours-style')).toHaveLength(1);

    const route = resolveTourRoute(makeSpec('small'));
    uiA.update(createTourState(route, { playing: false }));
    const rootNode = uiA.root as unknown as MockNode;
    const statusNodes = findByClass(rootNode, 'aw-ft-status');
    expect(statusNodes).toHaveLength(1);
    expect(statusNodes[0]?.getAttribute('role')).toBe('status');
    expect(statusNodes[0]?.getAttribute('aria-live')).toBe('polite');

    uiA.destroy();
    expect(env.head.children.filter((c) => c.id === 'aw-flythrough-tours-style')).toHaveLength(1);
    uiB.destroy();
    expect(env.head.children.filter((c) => c.id === 'aw-flythrough-tours-style')).toHaveLength(0);
    expect(env.body.children).toHaveLength(0);
  });

  it('guards Shift+Z, yields playback on manual WASD/pointerdown, honors reducedMotion & /w/ lock, and cleans up on stop()', () => {
    const env = makeMockEnv('/r/amber-hollow');
    const sends: unknown[] = [];
    const app = {
      spec: makeSpec('great'),
      sim: {
        send: vi.fn((msg: unknown) => {
          sends.push(msg);
        }),
      },
      onRingChange: vi.fn(() => () => {}),
    } as unknown as App;

    const controller = attachFlythroughTours(app, { doc: env.doc, win: env.win });
    expect(controller.open).toBe(true);
    expect(controller.playing).toBe(false);
    expect(controller.isSharedWorld).toBe(false);

    // Plain KeyZ (transit), Alt+Shift+Z (ring-atlas), Ctrl+Shift+Z, repeat, IME 229, editable target, Clean View, modal rejected.
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: false, altKey: false })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: true, altKey: true })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: true, ctrlKey: true })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: true, repeat: true })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: true, isComposing: true })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyZ', shiftKey: true, keyCode: 229 })).toBe(false);
    const input = makeMockNode('input');
    expect(env.win.dispatchKey({ target: input as unknown as EventTarget })).toBe(false);
    expect(env.win.dispatchKey({ composedPath: () => [input as unknown as EventTarget] })).toBe(
      false,
    );
    env.html.classList.add('aw-clean');
    expect(env.win.dispatchKey({})).toBe(false);
    env.html.classList.remove('aw-clean');
    env.setSelectorMatch('dialog[open]', makeMockNode('dialog'));
    expect(env.win.dispatchKey({})).toBe(false);
    env.clearSelectors();

    // Throwing querySelector stays guarded.
    const brokenDoc = {
      querySelector: () => {
        throw new Error('stub failure');
      },
    } as unknown as Document;
    expect(
      shouldIgnoreFlythroughHotkey(
        {
          code: 'KeyZ',
          shiftKey: true,
          altKey: false,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 90,
          target: env.body,
        } as unknown as KeyboardEvent,
        brokenDoc,
      ),
    ).toBe(false);

    // Valid Shift+Z toggles closed & open, and stays synced two-way with header button clicks.
    expect(env.win.dispatchKey({})).toBe(true);
    expect(controller.open).toBe(false);
    expect(env.win.dispatchKey({})).toBe(true);
    expect(controller.open).toBe(true);
    const toggleBtn = findByClass(env.body, 'aw-ft-toggle')[0];
    toggleBtn?.dispatchEvent({ type: 'click' });
    expect(controller.open).toBe(false);
    expect(env.win.dispatchKey({})).toBe(true);
    expect(controller.open).toBe(true);

    // Play emits setMode('fly') + teleport; Space on own button doesn't yield; KeyW yields cleanly.
    expect(controller.play()).toBe(true);
    expect(controller.playing).toBe(true);
    expect(sends.length).toBeGreaterThanOrEqual(2);
    const skipBtn = findByClass(env.body, 'aw-ft-skip')[0];
    env.win.dispatchKey({
      code: 'Space',
      shiftKey: false,
      altKey: false,
      target: skipBtn as unknown as EventTarget,
    });
    expect(controller.playing).toBe(true);
    env.win.dispatchKey({ code: 'KeyW', shiftKey: false, altKey: false });
    expect(controller.playing).toBe(false);
    expect(controller.snapshot()?.pauseReason).toBe('manual-input');

    // Pointer down outside UI also yields playback cleanly; clicking UI inside does not.
    expect(controller.play()).toBe(true);
    env.win.dispatchPointerDown(toggleBtn);
    expect(controller.playing).toBe(true);
    env.win.dispatchPointerDown(env.body);
    expect(controller.playing).toBe(false);

    // Scoped Escape collapses after header-button expand too.
    toggleBtn?.dispatchEvent({ type: 'click' });
    expect(controller.open).toBe(false);
    toggleBtn?.dispatchEvent({ type: 'click' });
    expect(controller.open).toBe(true);
    env.setActiveElement(env.body);
    expect(env.win.dispatchKey({ code: 'Escape', shiftKey: false })).toBe(false);
    expect(controller.open).toBe(true);
    env.setActiveElement(toggleBtn);
    expect(env.win.dispatchKey({ code: 'Escape', shiftKey: false })).toBe(true);
    expect(controller.open).toBe(false);

    // Shared world (/w/) blocks play & sim sends cleanly.
    const sharedEnv = makeMockEnv('/w/shared-ring');
    const sharedSends: unknown[] = [];
    const sharedCtrl = attachFlythroughTours(
      {
        spec: makeSpec('small'),
        sim: { send: (m: unknown) => sharedSends.push(m) },
      } as unknown as App,
      { doc: sharedEnv.doc, win: sharedEnv.win },
    );
    expect(sharedCtrl.isSharedWorld).toBe(true);
    expect(sharedCtrl.play()).toBe(false);
    expect(sharedSends).toHaveLength(0);
    sharedCtrl.stop();

    // Reduced-motion mode teleports only when crossing a stop boundary.
    const rmEnv = makeMockEnv('/r/amber-hollow');
    const rmSends: unknown[] = [];
    const rmCtrl = attachFlythroughTours(
      {
        spec: makeSpec('small'),
        sim: { send: (m: unknown) => rmSends.push(m) },
      } as unknown as App,
      { doc: rmEnv.doc, win: rmEnv.win, reducedMotion: true },
    );
    rmCtrl.play();
    const afterStart = rmSends.length;
    rmCtrl.step(0.05);
    expect(rmSends.length).toBe(afterStart);
    rmCtrl.stop();

    controller.stop();
    controller.stop();
    expect(env.pendingRafs.size).toBe(0);
    expect(env.body.children).toHaveLength(0);
    expect(env.head.children).toHaveLength(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(env.winListeners.get('pointerdown')?.size ?? 0).toBe(0);
    expect(env.docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
  });

  it('registers lazy FeatureFlag cleanly and tears down when stopped immediately', async () => {
    expect(FLYTHROUGH_TOURS_FLAG).toBe('flythrough-tours');
    expect(flythroughToursFlag.name).toBe('flythrough-tours');
    const stop = flythroughToursFlag.apply?.({
      spec: makeSpec('small'),
    } as unknown as App);
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
  });
});
