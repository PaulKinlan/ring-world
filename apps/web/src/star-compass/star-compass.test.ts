// Node unit tests for `?flags=star-compass` (#2330, #5106): coordinate frame, Float64 ts0=1e308
// & s=0 seam wrap, -0/NaN guards, SVG rose DOM, refcounted <style>, Alt+Shift+C guards, lazy flag.
import { type RingSpec, TILE_BASE_M } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import starCompassFlag, { STAR_COMPASS_FLAG } from '../flags/star-compass.ts';
import { attachStarCompass, shouldIgnoreStarCompassHotkey } from './boot.ts';
import {
  compassPolarPoint,
  evaluateStarCompass,
  formatCompassBearing,
  formatCompassDistanceM,
  formatCompassSignedDeg,
  safeModCircumferenceM,
} from './model.ts';
import { createStarCompassUi, STAR_COMPASS_CSS } from './ui.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeSpec(kind: RingSpec['light']['kind'] = 'squares'): RingSpec {
  return ringSpecFromName('amber-hollow', { ringClass: 'small', light: kind }).spec;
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

function makeMockEnv() {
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
    set activeElement(next: unknown) {
      activeElement = next;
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
        code: 'KeyC',
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        isComposing: false,
        keyCode: 67,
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

describe('star-compass model & heading rose (#2330)', () => {
  it('maps +s Spinward, +u Starboard Rim, -s Anti-Spinward, -u Port Rim, and Arch alignment accurately', () => {
    const spec = makeSpec('squares');
    const pos = { ts0: 0, s: spec.circumferenceM * 0.25, u: spec.widthM * 0.1, h: 120 };

    const spn = evaluateStarCompass(spec, pos, [0, 0.05], 400);
    expect(spn.headingDeg).toBeCloseTo(0, 5);
    expect(spn.cardinal).toBe('SPN');
    expect(spn.spinRelDeg).toBe(0);
    expect(spn.starboardRelDeg).toBeCloseTo(90, 5);
    expect(spn.antiRelDeg).toBeCloseTo(180, 5);
    expect(spn.portRelDeg).toBeCloseTo(-90, 5);
    expect(spn.archAlignment).toBe('Spinward Arch');
    expect(spn.rimClearanceM).toBeCloseTo(spec.widthM * 0.4, 3);
    expect(spn.spinSpeedKms).toBeGreaterThan(0);

    const stbd = evaluateStarCompass(spec, pos, [Math.PI * 0.5, 0], 400);
    expect(stbd.headingDeg).toBeCloseTo(90, 5);
    expect(stbd.cardinal).toBe('STBD');
    expect(stbd.spinRelDeg).toBeCloseTo(-90, 5);
    expect(stbd.archAlignment).toBe('Rim Horizon');

    const anti = evaluateStarCompass(spec, pos, [Math.PI, 0], 400);
    expect(anti.headingDeg).toBeCloseTo(180, 5);
    expect(anti.cardinal).toBe('ANTI');
    expect(anti.archAlignment).toBe('Anti-Spinward Arch');

    const overhead = evaluateStarCompass(spec, pos, [Math.PI * 1.5, 1.15], 400);
    expect(overhead.headingDeg).toBeCloseTo(270, 5);
    expect(overhead.cardinal).toBe('PORT');
    expect(overhead.archAlignment).toBe('Overhead Arch');
  });

  it('handles Float64 ts0 = 1e308, s = 0 seam wrap, -0 normalization, and NaN/non-positive specs cleanly', () => {
    const spec = makeSpec('orbital');

    // Seam continuity at s = 0 vs s = circumferenceM.
    const atZero = safeModCircumferenceM({ ts0: 0, s: 0, u: 0, h: 0 }, spec.circumferenceM);
    const atCirc = safeModCircumferenceM(
      { ts0: 0, s: spec.circumferenceM, u: 0, h: 0 },
      spec.circumferenceM,
    );
    expect(atZero).toBe(0);
    expect(atCirc).toBeCloseTo(0, 6);

    // Extreme Float64 tile index ts0 = 1e308 never overflows to Infinity or NaN.
    const modHuge = safeModCircumferenceM({ ts0: 1e308, s: 512, u: 0, h: 0 }, spec.circumferenceM);
    expect(Number.isFinite(modHuge)).toBe(true);
    expect(modHuge).toBeGreaterThanOrEqual(0);
    expect(modHuge).toBeLessThan(spec.circumferenceM);

    const hugeSnap = evaluateStarCompass(
      spec,
      { ts0: 1e308, s: 512, u: -0, h: -0 },
      [-0, -0],
      1e308,
    );
    expect(Number.isFinite(hugeSnap.headingDeg)).toBe(true);
    expect(Number.isFinite(hugeSnap.solarBearingDeg)).toBe(true);
    expect(Number.isFinite(hugeSnap.sFraction)).toBe(true);
    expect(Object.is(hugeSnap.headingDeg, -0)).toBe(false);
    expect(Object.is(hugeSnap.uM, -0)).toBe(false);
    expect(Object.is(hugeSnap.hM, -0)).toBe(false);
    expect(Object.is(hugeSnap.pitchDeg, -0)).toBe(false);

    // Degenerate non-positive/NaN spec + NaN look/pos stay finite.
    const badSpec = {
      ...spec,
      radiusM: 0,
      circumferenceM: Number.NaN,
      widthM: -10,
      gravityG: Number.NaN,
    } as RingSpec;
    const safeBad = evaluateStarCompass(
      badSpec,
      { ts0: Number.NaN, s: Number.NaN, u: Number.POSITIVE_INFINITY, h: Number.NaN },
      [Number.NaN, Number.POSITIVE_INFINITY],
      Number.NaN,
    );
    expect(Number.isFinite(safeBad.headingDeg)).toBe(true);
    expect(Number.isFinite(safeBad.rimClearanceM)).toBe(true);
    expect(Number.isFinite(safeBad.spinSpeedKms)).toBe(true);
    expect(formatCompassBearing(-0)).toBe('000°');
    expect(formatCompassSignedDeg(-0)).toBe('0°');
    expect(formatCompassDistanceM(-0)).toBe('0 m');

    const topPt = compassPolarPoint(56, 56, 40, 0);
    expect(topPt.x).toBeCloseTo(56, 6);
    expect(topPt.y).toBeCloseTo(16, 6);
    expect(TILE_BASE_M).toBeGreaterThan(0);
  });
});

describe('star-compass #5106 UI, hotkey guards, lifecycle & lazy flag (#2330)', () => {
  it('enforces #5106 CSS, SVG rose DOM safety, and refcounted <style> cleanup', () => {
    expect(STAR_COMPASS_CSS).not.toContain('!important');
    expect(STAR_COMPASS_CSS).not.toContain('.aw-ui[hidden]');
    expect(STAR_COMPASS_CSS).toContain('html.aw-clean .aw-star-compass');
    expect(STAR_COMPASS_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-star-compass');
    expect(STAR_COMPASS_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(STAR_COMPASS_CSS).toContain('@media (forced-colors: active)');

    const env = makeMockEnv();
    const uiA = createStarCompassUi({ doc: env.doc });
    const uiB = createStarCompassUi({ doc: env.doc });
    expect(env.head.children.filter((c) => c.id === 'aw-star-compass-style')).toHaveLength(1);

    const spec = makeSpec('artificial');
    const snap = evaluateStarCompass(
      spec,
      { ts0: 0, s: 100, u: 0, h: 10 },
      [Math.PI * 0.5, 0],
      100,
    );
    uiA.update(snap);
    const rootNode = uiA.root as unknown as MockNode;
    const statusNodes = findByClass(rootNode, 'aw-sc-status');
    expect(statusNodes).toHaveLength(1);
    expect(statusNodes[0]?.getAttribute('role')).toBe('status');
    expect(statusNodes[0]?.getAttribute('aria-live')).toBe('polite');
    expect(statusNodes[0]?.textContent).toContain('Starboard Rim (+u)');

    // First destroy keeps shared style for second instance.
    uiA.destroy();
    expect(env.head.children.filter((c) => c.id === 'aw-star-compass-style')).toHaveLength(1);
    uiB.destroy();
    expect(env.head.children.filter((c) => c.id === 'aw-star-compass-style')).toHaveLength(0);
    expect(env.body.children).toHaveLength(0);
  });

  it('guards Alt+Shift+C against plain KeyC, Shift+C, IME 229, modals, editable controls, Clean View & cleans up on stop()', () => {
    const env = makeMockEnv();
    const spec = makeSpec('squares');
    const app = {
      spec,
      readCurrentView: () => ({
        pos: { ts0: 0, s: 500, u: 0, h: 5 },
        look: [0, 0] as const,
        timeS: 200,
        mode: 'walk' as const,
      }),
      readLiveView: () => null,
      onRingChange: vi.fn(() => () => {}),
    } as unknown as App;

    const controller = attachStarCompass(app, { doc: env.doc, win: env.win });
    expect(controller.open).toBe(true);
    expect(env.pendingRafs.size).toBe(1);

    // Plain KeyC, Shift+C, Ctrl+Alt+Shift+C, repeat, defaultPrevented, IME 229 must be ignored.
    expect(env.win.dispatchKey({ code: 'KeyC', altKey: false, shiftKey: false })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyC', altKey: false, shiftKey: true })).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyC', altKey: true, shiftKey: true, ctrlKey: true })).toBe(
      false,
    );
    expect(env.win.dispatchKey({ code: 'KeyC', altKey: true, shiftKey: true, repeat: true })).toBe(
      false,
    );
    expect(
      env.win.dispatchKey({ code: 'KeyC', altKey: true, shiftKey: true, defaultPrevented: true }),
    ).toBe(false);
    expect(
      env.win.dispatchKey({ code: 'KeyC', altKey: true, shiftKey: true, isComposing: true }),
    ).toBe(false);
    expect(env.win.dispatchKey({ code: 'KeyC', altKey: true, shiftKey: true, keyCode: 229 })).toBe(
      false,
    );

    // Editable target & composedPath editable element block toggle.
    const input = makeMockNode('input');
    expect(env.win.dispatchKey({ target: input as unknown as EventTarget })).toBe(false);
    expect(env.win.dispatchKey({ composedPath: () => [input as unknown as EventTarget] })).toBe(
      false,
    );

    // Clean View and open modal block toggle.
    env.html.classList.add('aw-clean');
    expect(env.win.dispatchKey({})).toBe(false);
    env.html.classList.remove('aw-clean');

    env.setSelectorMatch('dialog[open]', makeMockNode('dialog'));
    expect(env.win.dispatchKey({})).toBe(false);
    env.clearSelectors();

    // Throwing querySelector is guarded gracefully.
    const brokenDoc = {
      querySelector: () => {
        throw new Error('stub failure');
      },
    } as unknown as Document;
    expect(
      shouldIgnoreStarCompassHotkey(
        {
          code: 'KeyC',
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          defaultPrevented: false,
          isComposing: false,
          keyCode: 67,
          target: env.body,
        } as unknown as KeyboardEvent,
        brokenDoc,
      ),
    ).toBe(false);

    // Valid Alt+Shift+C toggles closed and open cleanly.
    expect(env.win.dispatchKey({})).toBe(true);
    expect(controller.open).toBe(false);
    expect(env.win.dispatchKey({})).toBe(true);
    expect(controller.open).toBe(true);

    // Escape closes ONLY when focus is inside the star-compass widget.
    env.setActiveElement(env.body);
    expect(env.win.dispatchKey({ code: 'Escape', altKey: false, shiftKey: false })).toBe(false);
    expect(controller.open).toBe(true);
    const toggleBtn = findByClass(env.body, 'aw-sc-toggle')[0];
    expect(toggleBtn).toBeDefined();
    env.setActiveElement(toggleBtn);
    expect(env.win.dispatchKey({ code: 'Escape', altKey: false, shiftKey: false })).toBe(true);
    expect(controller.open).toBe(false);

    // visibilityState hidden cancels rAF, visible reschedules.
    env.doc.visibilityState = 'hidden';
    env.doc.dispatch('visibilitychange');
    expect(env.pendingRafs.size).toBe(0);
    env.doc.visibilityState = 'visible';
    env.doc.dispatch('visibilitychange');
    expect(env.pendingRafs.size).toBe(1);

    // stop() removes DOM, <style>, listeners, and ignores future calls.
    controller.stop();
    controller.stop();
    expect(env.pendingRafs.size).toBe(0);
    expect(env.body.children).toHaveLength(0);
    expect(env.head.children).toHaveLength(0);
    expect(env.winListeners.get('keydown')?.size ?? 0).toBe(0);
    expect(env.docListeners.get('visibilitychange')?.size ?? 0).toBe(0);
    controller.setOpen(true);
    expect(controller.open).toBe(false);
  });

  it('registers lazy FeatureFlag cleanly and tears down when stopped immediately', async () => {
    expect(STAR_COMPASS_FLAG).toBe('star-compass');
    expect(starCompassFlag.name).toBe('star-compass');
    const stop = starCompassFlag.apply?.({
      spec: makeSpec(),
      readCurrentView: () => null,
      readLiveView: () => null,
    } as unknown as App);
    stop?.();
    await Promise.resolve();
    await Promise.resolve();
  });
});
