import type { RingSpec } from '@arcward/core';
import { createLightSample, dayLengthS, timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import eclipseWatchFlag, { ECLIPSE_WATCH_FLAG } from '../flags/eclipse-watch.ts';
import { attachEclipseWatch, ECLIPSE_WATCH_EVENT, shouldIgnoreEclipseHotkey } from './boot.ts';
import { predictEclipse, predictEclipseAtPos, type SolarPhaseId } from './predictor.ts';
import { createEclipseWatchUi, formatCountdownS } from './ui.ts';

interface FakeNode {
  tagName: string;
  namespaceURI: string | null;
  id: string;
  className: string;
  hidden: boolean;
  type?: string;
  children: FakeNode[];
  attrs: Record<string, string>;
  listeners: Map<string, Set<(ev: unknown) => void>>;
  parent: FakeNode | null;
  classList: {
    add: (...cls: string[]) => void;
    contains: (cls: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  append: (...nodes: FakeNode[]) => void;
  insertBefore: (node: FakeNode, ref: FakeNode | null) => void;
  removeChild: (node: FakeNode) => void;
  remove: () => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  click: () => void;
  querySelector: (sel: string) => FakeNode | null;
  get firstChild(): FakeNode | null;
  textContent: string;
}

function createFakeDocument(opts: { clean?: boolean; withBottomRight?: boolean } = {}) {
  const byId = new Map<string, FakeNode>();
  let innerHtmlAssignments = 0;

  const makeNode = (tagName: string, namespaceURI: string | null): FakeNode => {
    let text = '';
    const classes = new Set<string>();
    const node: FakeNode = {
      tagName: tagName.toLowerCase(),
      namespaceURI,
      id: '',
      get className() {
        return [...classes].join(' ');
      },
      set className(v: string) {
        classes.clear();
        for (const token of v.split(/\s+/)) {
          if (token) classes.add(token);
        }
      },
      hidden: false,
      children: [],
      attrs: {},
      listeners: new Map(),
      parent: null,
      classList: {
        add: (...cls: string[]) => {
          for (const c of cls) classes.add(c);
        },
        contains: (c: string) => classes.has(c),
      },
      setAttribute(k: string, v: string) {
        node.attrs[k] = String(v);
        if (k === 'id') {
          node.id = String(v);
          byId.set(node.id, node);
        }
      },
      getAttribute(k: string) {
        return Object.hasOwn(node.attrs, k) ? (node.attrs[k] ?? null) : null;
      },
      append(...items: FakeNode[]) {
        for (const item of items) {
          item.remove();
          item.parent = node;
          node.children.push(item);
          if (item.id) byId.set(item.id, item);
        }
      },
      insertBefore(item: FakeNode, ref: FakeNode | null) {
        item.remove();
        item.parent = node;
        if (!ref) {
          node.children.push(item);
          return;
        }
        const idx = node.children.indexOf(ref);
        if (idx === -1) node.children.push(item);
        else node.children.splice(idx, 0, item);
      },
      removeChild(item: FakeNode) {
        const idx = node.children.indexOf(item);
        if (idx !== -1) {
          node.children.splice(idx, 1);
          item.parent = null;
        }
      },
      remove() {
        if (node.parent) node.parent.removeChild(node);
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let set = node.listeners.get(type);
        if (!set) {
          set = new Set();
          node.listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        node.listeners.get(type)?.delete(fn);
      },
      click() {
        for (const fn of [...(node.listeners.get('click') ?? [])]) {
          fn({ type: 'click', target: node });
        }
      },
      querySelector(sel: string) {
        return findMatching(node, sel);
      },
      get firstChild() {
        return node.children[0] ?? null;
      },
      get textContent() {
        return text;
      },
      set textContent(v: string) {
        text = String(v);
      },
    };

    Object.defineProperty(node, 'id', {
      get() {
        return node.attrs.id ?? '';
      },
      set(v: string) {
        node.attrs.id = String(v);
        byId.set(node.attrs.id, node);
      },
    });
    Object.defineProperty(node, 'innerHTML', {
      get() {
        return '';
      },
      set() {
        innerHtmlAssignments++;
      },
    });
    return node;
  };

  const matchesSimple = (node: FakeNode, sel: string): boolean => {
    if (sel === '.aw-area.aw-bottom-right') {
      return node.classList.contains('aw-area') && node.classList.contains('aw-bottom-right');
    }
    if (sel === '[data-panel="telemetry-notice"]') {
      return node.attrs['data-panel'] === 'telemetry-notice';
    }
    if (sel === '.aw-ui.aw-clean') {
      return node.classList.contains('aw-ui') && node.classList.contains('aw-clean');
    }
    return false;
  };

  const findMatching = (root: FakeNode, sel: string): FakeNode | null => {
    for (const child of root.children) {
      if (matchesSimple(child, sel)) return child;
      const nested = findMatching(child, sel);
      if (nested) return nested;
    }
    return null;
  };

  const documentElement = makeNode('html', null);
  if (opts.clean) documentElement.classList.add('aw-clean');
  const head = makeNode('head', null);
  const body = makeNode('body', null);
  documentElement.append(head, body);

  if (opts.withBottomRight) {
    const uiRoot = makeNode('div', null);
    uiRoot.className = opts.clean ? 'aw-ui aw-clean' : 'aw-ui';
    const area = makeNode('div', null);
    area.className = 'aw-area aw-bottom-right';
    const notice = makeNode('div', null);
    notice.setAttribute('data-panel', 'telemetry-notice');
    area.append(notice);
    uiRoot.append(area);
    body.append(uiRoot);
  }

  const doc = {
    documentElement,
    head,
    body,
    activeElement: null as FakeNode | null,
    createElement(tag: string) {
      return makeNode(tag, null);
    },
    createElementNS(ns: string, tag: string) {
      return makeNode(tag, ns);
    },
    getElementById(id: string) {
      return byId.get(id) ?? null;
    },
    querySelector(sel: string) {
      return findMatching(documentElement, sel);
    },
  };

  return {
    doc: doc as unknown as Document,
    head,
    body,
    get innerHtmlAssignments() {
      return innerHtmlAssignments;
    },
  };
}

function makeFakeApp(specOverride?: RingSpec) {
  let spec =
    specOverride ?? ringSpecFromName('amber-arc', { ringClass: 'great', light: 'squares' }).spec;
  let timeS = 0;
  let pos = { ts0: 0, s: 12, u: 0, h: 10 };
  let ringListener: ((next: AppRingUpdate) => void) | null = null;

  const app = {
    get spec() {
      return spec;
    },
    address: { ring: 'amber-arc', overrides: {}, flags: ['eclipse-watch'] },
    flags: ['eclipse-watch'],
    readLiveView: () => ({ tick: 1, pos, look: [0, 0] as const }),
    readCurrentView: () => ({ pos, look: [0, 0] as const, timeS, mode: 'walk' as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListener = fn;
      return () => {
        if (ringListener === fn) ringListener = null;
      };
    },
  } as unknown as App;

  return {
    app,
    setTimeS(next: number) {
      timeS = next;
    },
    setPos(next: typeof pos) {
      pos = next;
    },
    swapSpec(nextSpec: RingSpec, ring = 'orbital-ring') {
      spec = nextSpec;
      ringListener?.({
        spec,
        address: { ring, overrides: {}, flags: ['eclipse-watch'] } as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS,
        mode: 'walk',
        fromClass: 'great',
        toClass: 'great',
        keepView: false,
      });
    },
  };
}

describe('eclipse-watch predictor (#736)', () => {
  it('classifies all Shadow-Square solar phases cleanly across one cycle with exact countdowns & geometry', () => {
    const { spec } = ringSpecFromName('amber-arc', { ringClass: 'great', light: 'squares' });
    const dayS = dayLengthS(spec);
    expect(dayS).toBeGreaterThan(0);

    const seen = new Set<SolarPhaseId>();
    const samples = 480;
    for (let i = 0; i < samples; i++) {
      const frac = i / samples;
      const tS = timeForDayFraction(spec, 0, frac);
      const pred = predictEclipse(spec, 0, 0, tS, { warningLeadS: 20 });
      seen.add(pred.phase);
      expect(pred.scheme).toBe('squares');
      expect(pred.dayFraction).toBeGreaterThanOrEqual(0);
      expect(pred.dayFraction).toBeLessThan(1);
      expect(pred.sunVisible).toBeGreaterThanOrEqual(0);
      expect(pred.sunVisible).toBeLessThanOrEqual(1);
      expect(pred.archBrightness).toBeGreaterThanOrEqual(0);
      expect(pred.archBrightness).toBeLessThanOrEqual(1);
      expect(pred.nextIngressS).toBeGreaterThan(0);
      expect(pred.nextEgressS).toBeGreaterThan(0);
      expect(pred.nextNoonS).toBeGreaterThanOrEqual(0);
      expect(pred.shadowSquareSpanDeg).toBeGreaterThan(0);
      expect(pred.shadowSquareCount).toBeGreaterThan(0);
      expect(pred.plateRadiusRatio).toBeGreaterThan(0);
    }

    expect(seen.has('noon')).toBe(true);
    expect(seen.has('sunlit')).toBe(true);
    expect(seen.has('penumbra-ingress')).toBe(true);
    expect(seen.has('eclipse')).toBe(true);
    expect(seen.has('penumbra-egress')).toBe(true);

    // Check warning fires shortly before ingress and clears well before ingress.
    const noonPred = predictEclipse(spec, 0, 0, timeForDayFraction(spec, 0, 0.5), {
      warningLeadS: 20,
    });
    expect(noonPred.phase).toBe('noon');
    expect(noonPred.nextNoonS).toBe(0);
    expect(noonPred.penumbraWarning).toBe(false);

    const ingressTime = timeForDayFraction(spec, 0, 0.5) + noonPred.nextIngressS;
    const preAlert = predictEclipse(spec, 0, 0, ingressTime - 10, { warningLeadS: 20 });
    expect(preAlert.penumbraWarning).toBe(true);
    expect(preAlert.nextIngressS).toBeCloseTo(10, 4);
  });

  it('supports orbital and artificial schemes with Terminator phase', () => {
    const orbital = ringSpecFromName('amber-arc', { light: 'orbital' }).spec;
    const artificial = ringSpecFromName('amber-arc', { light: 'artificial' }).spec;

    for (const [scheme, spec] of [
      ['orbital', orbital],
      ['artificial', artificial],
    ] as const) {
      const midnightPred = predictEclipse(spec, 0, 0, timeForDayFraction(spec, 0, 0));
      expect(midnightPred.scheme).toBe(scheme);
      expect(midnightPred.phase).toBe('terminator');
      expect(midnightPred.phaseLabel).toBe('Terminator');
      expect(midnightPred.shadowSquareSpanDeg).toBe(0);

      const noonPred = predictEclipse(spec, 0, 0, timeForDayFraction(spec, 0, 0.5));
      expect(noonPred.phase).toBe('noon');
      expect(noonPred.sunVisible).toBeCloseTo(1, 5);
    }
  });

  it('wraps cleanly across the ring seam and guards non-finite inputs', () => {
    const { spec } = ringSpecFromName('amber-arc', { ringClass: 'great', light: 'squares' });
    const c = spec.circumferenceM;
    const a = predictEclipse(spec, -125.5, 42, 310);
    const b = predictEclipse(spec, c - 125.5, 42, 310);
    const d = predictEclipse(spec, 2 * c - 125.5, 42, 310);

    expect(a.dayFraction).toBeCloseTo(b.dayFraction, 10);
    expect(a.sunVisible).toBeCloseTo(b.sunVisible, 10);
    expect(a.nextIngressS).toBeCloseTo(b.nextIngressS, 8);
    expect(a.nextEgressS).toBeCloseTo(d.nextEgressS, 8);

    const posPred = predictEclipseAtPos(spec, { ts0: -2, s: 2.5, u: 42, h: 0 }, 310);
    expect(posPred.wrappedSM).toBeCloseTo(b.wrappedSM, 8);

    const bad = predictEclipse(
      spec,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
    );
    for (const value of [
      bad.dayFraction,
      bad.sunVisible,
      bad.skyLight,
      bad.archBrightness,
      bad.nextIngressS,
      bad.nextEgressS,
      bad.nextNoonS,
      bad.shadowSquareSpanDeg,
    ]) {
      expect(Number.isFinite(value)).toBe(true);
    }

    const empty = predictEclipse(null, 0, 0, 0);
    expect(empty.phase).toBe('sunlit');
    expect(empty.sunVisible).toBe(1);
  });

  it('stays well inside its 0.05 ms per-prediction CPU budget', { retry: 0 }, async () => {
    const { spec } = ringSpecFromName('amber-arc', { ringClass: 'great', light: 'squares' });
    const scratch = createLightSample();
    const calls = 500;
    let t = 0;

    const m = await measureBudget(
      () => {
        for (let i = 0; i < calls; i++) {
          t += 3.5;
          predictEclipse(spec, i * 1000, 0, t, { scratch });
        }
      },
      { rounds: 3, warmups: 1 },
    );

    const perCallMs = m.normalisedMs / calls;
    console.log(
      `eclipse-watch predictEclipse: ${(perCallMs * 1000).toFixed(2)} us/call (runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget 0.05 ms/call; fails at 10x (0.50 ms) per AGENTS.md rule 9.
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('eclipse-watch #5106 UI, hotkeys, and lazy flag', () => {
  it('mounts safely with SVG createElementNS, zero innerHTML, zero !important, and full a11y CSS', () => {
    const fake = createFakeDocument({ withBottomRight: true });
    let toggles = 0;
    const ui = createEclipseWatchUi({
      doc: fake.doc,
      initialVisible: true,
      onToggle: () => {
        toggles++;
      },
    });

    expect(fake.innerHtmlAssignments).toBe(0);
    const styleEl = fake.head.children.find((c) => c.id === 'aw-eclipse-watch-style');
    expect(styleEl).toBeTruthy();
    const css = styleEl?.textContent ?? '';
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('forced-colors');
    expect(css).toContain('.aw-clean');
    expect(css).not.toContain('!important');

    // Hosted before telemetry-notice inside .aw-area.aw-bottom-right.
    const bottomRight = fake.doc.querySelector('.aw-area.aw-bottom-right') as unknown as FakeNode;
    expect(bottomRight.children[0]).toBe(ui.root as unknown as FakeNode);
    expect(bottomRight.children[1]?.attrs['data-panel']).toBe('telemetry-notice');

    // Inspect SVG element namespace and aria-live slot.
    const findByTag = (root: FakeNode, tag: string): FakeNode | null => {
      for (const child of root.children) {
        if (child.tagName === tag) return child;
        const sub = findByTag(child, tag);
        if (sub) return sub;
      }
      return null;
    };
    const svgNode = findByTag(ui.root as unknown as FakeNode, 'svg');
    expect(svgNode?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    const { spec } = ringSpecFromName('amber-arc', { ringClass: 'great', light: 'squares' });
    const ingressTime =
      timeForDayFraction(spec, 0, 0.5) +
      predictEclipse(spec, 0, 0, timeForDayFraction(spec, 0, 0.5)).nextIngressS;
    const warningPred = predictEclipse(spec, 0, 0, ingressTime - 8, { warningLeadS: 20 });
    ui.update(warningPred, true);

    const alertNode = (ui.root as unknown as FakeNode).children.find(
      (c) => c.attrs['data-role'] === 'penumbra-alert',
    );
    expect(alertNode?.attrs['aria-live']).toBe('polite');
    expect(alertNode?.textContent).toContain('Penumbra approaching');

    // Button click calls toggle callback, and Space inside root stops propagation while Escape/Shift+I bubble.
    const rootNode = ui.root as unknown as FakeNode;
    const keyHandlers = [...(rootNode.listeners.get('keydown') ?? [])];
    expect(keyHandlers.length).toBe(1);
    let stoppedCount = 0;
    for (const fn of keyHandlers) {
      fn({
        code: 'Space',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
      fn({
        code: 'KeyI',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stoppedCount++;
        },
      });
    }
    expect(stoppedCount).toBe(1);

    const head = rootNode.children[0];
    const btn = head?.children[1];
    expect(btn).toBeTruthy();
    btn?.click();
    expect(toggles).toBe(1);

    ui.destroy();
    expect(rootNode.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(bottomRight.children.includes(rootNode)).toBe(false);
    expect(fake.innerHtmlAssignments).toBe(0);
    expect(formatCountdownS(75)).toBe('T-01:15');
    expect(formatCountdownS(3665)).toBe('T-1:01:05');
  });

  it('guards Shift+I against Shadow DOM editable targets, aria-modal dialogs, IME composition, and Clean View', () => {
    const mkDoc = (opts: { clean?: boolean; ariaModal?: boolean; dialog?: boolean } = {}) =>
      ({
        activeElement: null,
        documentElement: {
          classList: { contains: (c: string) => Boolean(opts.clean) && c === 'aw-clean' },
        },
        querySelector: (sel: string) => {
          if (opts.dialog && sel.includes('dialog')) return {};
          if (opts.ariaModal && sel.includes('aria-modal')) return {};
          if (opts.clean && sel.includes('aw-clean')) return {};
          return null;
        },
      }) as unknown as Document;

    const mkEvent = (overrides: Partial<KeyboardEvent> & { composedEl?: EventTarget } = {}) => {
      const { composedEl, ...rest } = overrides;
      return {
        code: 'KeyI',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 73,
        target: {},
        composedPath: () => (composedEl ? [composedEl] : []),
        ...rest,
      } as unknown as KeyboardEvent;
    };

    expect(shouldIgnoreEclipseHotkey(mkEvent(), mkDoc())).toBe(false);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ shiftKey: false }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ ctrlKey: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ code: 'KeyE' }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ code: 'KeyW' }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ repeat: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent({ isComposing: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent(), mkDoc({ clean: true }))).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent(), mkDoc({ dialog: true }))).toBe(true);
    expect(shouldIgnoreEclipseHotkey(mkEvent(), mkDoc({ ariaModal: true }))).toBe(true);

    // Shadow DOM editable composedPath()[0] stops hotkey even if outer e.target is host div.
    const shadowInput = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    expect(shouldIgnoreEclipseHotkey(mkEvent({ composedEl: shadowInput }), mkDoc())).toBe(true);
  });

  it('attaches controller, dispatches events, swaps rings, and handles lazy flag teardown', async () => {
    const fakeDoc = createFakeDocument({ withBottomRight: true });
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const dispatched: CustomEvent[] = [];
    const fakeWin = {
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
      dispatchEvent(ev: CustomEvent) {
        dispatched.push(ev);
        return true;
      },
    } as unknown as Window;

    const { app, swapSpec } = makeFakeApp();
    const ctrl = attachEclipseWatch(app, {
      doc: fakeDoc.doc,
      win: fakeWin,
      intervalMs: 0,
    });

    expect(ctrl.visible).toBe(true);
    expect(dispatched.length).toBeGreaterThanOrEqual(1);
    expect(dispatched[0]?.type).toBe(ECLIPSE_WATCH_EVENT);

    // Hotkey toggles visibility cleanly.
    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn({
        code: 'KeyI',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 73,
        target: null,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    // Hot-swapping ring updates prediction scheme cleanly.
    const orbitalSpec = ringSpecFromName('amber-arc', { light: 'orbital' }).spec;
    swapSpec(orbitalSpec, 'orbital-test');
    const afterSwap = ctrl.sampleNow();
    expect(afterSwap?.scheme).toBe('orbital');
    expect(afterSwap?.ringKey).toBe('orbital-test');

    ctrl.stop();
    ctrl.stop();
    expect(ctrl.sampleNow()).toBeNull();

    // Flag metadata & immediate teardown before async import resolves.
    expect(ECLIPSE_WATCH_FLAG).toBe('eclipse-watch');
    expect(eclipseWatchFlag.name).toBe('eclipse-watch');
    const stopImmediate = eclipseWatchFlag.apply?.(app);
    expect(typeof stopImmediate).toBe('function');
    stopImmediate?.();
    await new Promise((r) => setTimeout(r, 25));
  });
});
