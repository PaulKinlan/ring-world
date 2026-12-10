import { parseFlags } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App } from '../app.ts';
import skyPatrolFlag, { SKY_PATROL_FLAG } from '../flags/sky-patrol.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { resolveSkeletonDefaultFlags, SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { attachSkyPatrol, shouldIgnoreSkyPatrolHotkey } from './boot.ts';
import { SKY_PATROL_EVENT, SKY_PATROL_TOGGLE_KEY } from './types.ts';

interface StubNode {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  hidden: boolean;
  type?: string;
  dataset: Record<string, string>;
  attrs: Record<string, string>;
  style: Record<string, string>;
  children: StubNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  setAttribute(name: string, value: string): void;
  getAttribute(name: string): string | null;
  append(...nodes: StubNode[]): void;
  remove(): void;
  addEventListener(type: string, fn: (ev: unknown) => void): void;
  removeEventListener(type: string, fn: (ev: unknown) => void): void;
  dispatchEvent(ev: unknown): boolean;
}

function makeStubNode(tagName: string): StubNode {
  const node: StubNode = {
    tagName: tagName.toUpperCase(),
    id: '',
    className: '',
    textContent: '',
    hidden: false,
    dataset: {},
    attrs: {},
    style: {},
    children: [],
    listeners: new Map(),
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
  };
  return node;
}

function makeStubDom(search = '?flags=sky-patrol') {
  const head = makeStubNode('head');
  const body = makeStubNode('body');
  const docListeners = new Map<string, Set<(ev: unknown) => void>>();
  const winListeners = new Map<string, Set<(ev: unknown) => void>>();
  const dispatchedEvents: Array<{ type: string; detail: unknown }> = [];
  const selectors = new Set<string>();
  const rootClasses = new Set<string>();
  let activeElement: unknown = null;

  const findById = (node: StubNode, id: string): StubNode | null => {
    if (node.id === id) return node;
    for (const child of node.children) {
      const match = findById(child, id);
      if (match) return match;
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
      classList: {
        contains: (name: string) => rootClasses.has(name),
      },
    },
    get activeElement() {
      return activeElement;
    },
    set activeElement(v: unknown) {
      activeElement = v;
    },
    getElementById(id: string) {
      return findById(head, id) ?? findById(body, id);
    },
    querySelector(sel: string) {
      return selectors.has(sel) ? ({} as Element) : null;
    },
    createElement(tag: string) {
      return makeStubNode(tag);
    },
    createElementNS(_ns: string, tag: string) {
      return makeStubNode(tag);
    },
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
    dispatchEvent(ev: unknown) {
      const type = (ev as { type?: string })?.type ?? '';
      const set = docListeners.get(type);
      if (set) {
        for (const fn of set) fn(ev);
      }
      return true;
    },
  };

  const win = {
    innerWidth: 1280,
    innerHeight: 720,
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
        dispatchedEvents.push({ type: ev.type, detail: ev.detail });
        const set = winListeners.get(ev.type);
        if (set) {
          for (const fn of set) fn(ev);
        }
      }
      return true;
    },
  };

  return { doc, win, head, body, selectors, rootClasses, dispatchedEvents, winListeners };
}

function makeFakeApp() {
  const { spec } = ringSpecFromName('amber-reach');
  let ringCb: ((update: unknown) => void) | undefined;
  const app = {
    spec,
    address: { ring: 'amber-reach', overrides: {}, flags: [SKY_PATROL_FLAG], look: [0, 12] },
    flags: [SKY_PATROL_FLAG],
    readLiveView: () => ({
      tick: 1,
      pos: { ts0: 25, s: 12, u: 0, h: 45 },
      look: [0.1, 0.2] as const,
    }),
    readCurrentView: () => ({
      pos: { ts0: 25, s: 12, u: 0, h: 45 },
      look: [0.1, 0.2] as const,
      timeS: 42_000,
      mode: 'walk' as const,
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

describe('sky-patrol flag registration, HUD lifecycle, and #5106 keyboard guards', () => {
  it('registers ?flags=sky-patrol uniquely and stays off bare `/` defaults', () => {
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(SKY_PATROL_FLAG);
    const bare = resolveSkeletonDefaultFlags(parseFlags(''));
    expect(bare).not.toContain(SKY_PATROL_FLAG);

    const registered = allFlags();
    const matches = registered.filter((f) => f.name === SKY_PATROL_FLAG);
    expect(matches).toHaveLength(1);
    expect(flagsOn(bare, registered).some((f) => f.name === SKY_PATROL_FLAG)).toBe(false);
    expect(skyPatrolFlag.configure).toBeUndefined();
  });

  it('mounts accessible SVG + HUD, updates telemetry, handles Shift+Y & Next, and cleans up on stop()', () => {
    const { doc, win, head, body, selectors, dispatchedEvents } = makeStubDom();
    let clockMs = 1_000;
    const { app, emitRingChange } = makeFakeApp();
    const ctrl = attachSkyPatrol(app, {
      doc: doc as unknown as Document,
      win: win as unknown as Window,
      nowMs: () => clockMs,
      featuresOverride: [],
      groundElevationM: 40,
    });

    expect(ctrl.visible).toBe(true);
    const styleEl = head.children.find((n) => n.id === 'aw-sky-patrol-css');
    expect(styleEl).toBeDefined();
    expect(styleEl?.textContent).toContain(':focus-visible');
    expect(styleEl?.textContent).toContain('@media (prefers-reduced-motion: reduce)');
    expect(styleEl?.textContent).toContain('@media (forced-colors: active)');
    expect(styleEl?.textContent).toContain('body:has(.aw-ui.aw-clean)');
    expect(styleEl?.textContent).not.toContain('.aw-ui[hidden]');
    expect(styleEl?.textContent).not.toContain('!important');

    const hud = body.children.find((n) => n.dataset.skyPatrol === 'hud');
    const svg = body.children.find((n) => n.getAttribute('data-sky-patrol') === 'overlay');
    expect(hud?.getAttribute('role')).toBe('region');
    expect(svg?.getAttribute('aria-hidden')).toBe('true');

    const skyEvents = dispatchedEvents.filter((e) => e.type === SKY_PATROL_EVENT);
    expect(skyEvents.length).toBeGreaterThanOrEqual(1);

    const initialLead = ctrl.getSnapshot()?.telemetry.leadSighting?.id;
    const cycled = ctrl.cycleSighting();
    expect(cycled).not.toBeNull();
    expect(cycled?.id).not.toBe(initialLead);

    // Direct Next button click also advances sighting cleanly.
    const findButtons = (n: StubNode): StubNode[] => [
      ...(n.tagName === 'BUTTON' ? [n] : []),
      ...n.children.flatMap(findButtons),
    ];
    const buttons = hud ? findButtons(hud) : [];
    const nextBtn = buttons.find((b) => b.dataset.action === 'cycle-sky-patrol');
    expect(nextBtn?.type).toBe('button');
    nextBtn?.dispatchEvent({ type: 'click' });
    expect(ctrl.getSnapshot()?.telemetry.leadSighting?.id).not.toBe(cycled?.id);

    // Ring hot-swap updates ringKey cleanly.
    const { spec: otherSpec } = ringSpecFromName('cinder-band');
    emitRingChange({
      spec: otherSpec,
      spawn: { ts0: 2, s: 10, u: 0, h: 30 },
      timeS: 42_100,
    });
    expect(ctrl.getSnapshot()?.ringKey).not.toBe(
      skyEvents[0]?.detail && (skyEvents[0].detail as { ringKey: string }).ringKey,
    );

    // HUD keydown boundary stops Space from bubbling to game jump while passing Escape & Shift+Y.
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
      code: SKY_PATROL_TOGGLE_KEY,
      shiftKey: true,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      stopPropagation: () => {
        toggleStopped = true;
      },
    } as unknown as KeyboardEvent);
    expect(toggleStopped).toBe(false);

    // Shift+Y toggles HUD visibility cleanly.
    let prevented = false;
    win.dispatchEvent({
      type: 'keydown',
      code: SKY_PATROL_TOGGLE_KEY,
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

    // .aw-ui.aw-clean hides HUD during clean view.
    selectors.add('.aw-ui.aw-clean');
    clockMs += 100;
    ctrl.stepNow();
    expect(hud?.hidden).toBe(true);

    ctrl.stop();
    ctrl.stop();
    expect(ctrl.stepNow()).toBeNull();
    expect(hud?.attrs['data-removed']).toBe('1');
    expect(svg?.attrs['data-removed']).toBe('1');
    expect(styleEl?.attrs['data-removed']).toBe('1');
  });

  it('skips cleanly on ?benchShot=1 and enforces #5106 hotkey guards', () => {
    const benchDom = makeStubDom('?flags=sky-patrol&benchShot=1');
    const benchCtrl = attachSkyPatrol(makeFakeApp().app, {
      doc: benchDom.doc as unknown as Document,
      win: benchDom.win as unknown as Window,
    });
    expect(benchCtrl.visible).toBe(false);
    expect(benchDom.body.children).toHaveLength(0);

    const { doc, selectors, rootClasses } = makeStubDom();
    const validEvent = {
      code: SKY_PATROL_TOGGLE_KEY,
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

    expect(shouldIgnoreSkyPatrolHotkey(validEvent, doc as unknown as Document)).toBe(false);
    expect(
      shouldIgnoreSkyPatrolHotkey({ ...validEvent, shiftKey: false }, doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreSkyPatrolHotkey({ ...validEvent, isComposing: true }, doc as unknown as Document),
    ).toBe(true);
    expect(
      shouldIgnoreSkyPatrolHotkey(
        {
          ...validEvent,
          composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);

    selectors.add('[aria-modal="true"]:not([hidden])');
    expect(shouldIgnoreSkyPatrolHotkey(validEvent, doc as unknown as Document)).toBe(true);
    selectors.clear();

    rootClasses.add('aw-clean');
    expect(shouldIgnoreSkyPatrolHotkey(validEvent, doc as unknown as Document)).toBe(true);
    rootClasses.delete('aw-clean');

    // IME keyCode 229, deep composedPath, throwing composedPath, body.aw-clean & paused rAF on hidden/toggle
    expect(
      shouldIgnoreSkyPatrolHotkey(
        { ...validEvent, keyCode: 229 } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSkyPatrolHotkey(
        {
          ...validEvent,
          composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'INPUT', type: 'text' }],
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(true);
    expect(
      shouldIgnoreSkyPatrolHotkey(
        {
          ...validEvent,
          composedPath: () => {
            throw new Error('synthetic');
          },
        } as unknown as KeyboardEvent,
        doc as unknown as Document,
      ),
    ).toBe(false);

    const visDom = makeStubDom();
    let hidden = false;
    let cancelled = 0;
    const activeRafs = new Set<number>();
    let rafSeq = 1;
    Object.defineProperty(visDom.doc, 'hidden', { get: () => hidden });
    const origWin = visDom.win as unknown as {
      requestAnimationFrame: (cb: () => void) => number;
      cancelAnimationFrame: (id: number) => void;
    };
    origWin.requestAnimationFrame = () => {
      const id = rafSeq++;
      activeRafs.add(id);
      return id;
    };
    origWin.cancelAnimationFrame = (id: number) => {
      cancelled += 1;
      activeRafs.delete(id);
    };
    const visCtrl = attachSkyPatrol(makeFakeApp().app, {
      doc: visDom.doc as unknown as Document,
      win: visDom.win as unknown as Window,
      featuresOverride: [],
      groundElevationM: 40,
    });
    expect(activeRafs.size).toBe(1);
    const styleNode = visDom.head.children.find((n) => n.id === 'aw-sky-patrol-css');
    expect(styleNode?.textContent).toContain('body.aw-clean .aw-sky-patrol-hud');
    expect(styleNode?.textContent).toContain('.aw-clean .aw-sky-patrol-hud');
    expect(styleNode?.textContent).toContain('min-height: 36px;');
    expect(styleNode?.textContent).toContain('forced-color-adjust: auto;');

    // Tab hidden pauses rAF; visible resumes it.
    hidden = true;
    visDom.doc.dispatchEvent({ type: 'visibilitychange' });
    expect(activeRafs.size).toBe(0);
    expect(cancelled).toBeGreaterThanOrEqual(1);
    hidden = false;
    visDom.doc.dispatchEvent({ type: 'visibilitychange' });
    expect(activeRafs.size).toBe(1);

    // Toggling off pauses rAF; toggling on resumes it.
    visCtrl.setVisible(false);
    expect(activeRafs.size).toBe(0);
    visCtrl.setVisible(true);
    expect(activeRafs.size).toBe(1);
    visCtrl.stop();
    expect(activeRafs.size).toBe(0);
  });
});
