import { createLightSample, timeForDayFraction } from '@arcward/light';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import starCompassFlag, { STAR_COMPASS_FLAG } from '../flags/star-compass.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { computeStarCompass, ringCardinalForBearing } from './astrolabe.ts';
import { attachStarCompass, STAR_COMPASS_EVENT, shouldIgnoreStarCompassHotkey } from './boot.ts';
import { createStarCompassUi } from './ui.ts';

interface FakeNode {
  tagName: string;
  namespaceURI: string | null;
  id: string;
  className: string;
  hidden: boolean;
  type?: string;
  textContent: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Map<string, Set<(ev: unknown) => void>>;
  parent: FakeNode | null;
  classList: {
    add: (...c: string[]) => void;
    contains: (c: string) => boolean;
  };
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  append: (...items: FakeNode[]) => void;
  insertBefore: (item: FakeNode, ref: FakeNode | null) => void;
  removeChild: (item: FakeNode) => void;
  remove: () => void;
  addEventListener: (type: string, fn: (ev: unknown) => void) => void;
  removeEventListener: (type: string, fn: (ev: unknown) => void) => void;
  click: () => void;
  querySelector: (sel: string) => FakeNode | null;
}

function createFakeDom(opts: { clean?: boolean; withBottomRight?: boolean } = {}) {
  const byId = new Map<string, FakeNode>();
  let innerHtmlSets = 0;

  const makeNode = (tagName: string, namespaceURI: string | null): FakeNode => {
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
        for (const t of v.split(/\s+/)) if (t) classes.add(t);
      },
      hidden: false,
      textContent: '',
      attrs: {},
      children: [],
      listeners: new Map(),
      parent: null,
      classList: {
        add: (...c: string[]) => {
          for (const cls of c) classes.add(cls);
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
        const i = node.children.indexOf(ref);
        if (i === -1) node.children.push(item);
        else node.children.splice(i, 0, item);
      },
      removeChild(item: FakeNode) {
        const i = node.children.indexOf(item);
        if (i >= 0) {
          node.children.splice(i, 1);
          item.parent = null;
        }
      },
      remove() {
        node.parent?.removeChild(node);
      },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = node.listeners.get(type);
        if (!s) {
          s = new Set();
          node.listeners.set(type, s);
        }
        s.add(fn);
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
        return find(node, sel);
      },
    };
    Object.defineProperty(node, 'id', {
      get: () => node.attrs.id ?? '',
      set: (v: string) => {
        node.attrs.id = String(v);
        byId.set(node.attrs.id, node);
      },
    });
    Object.defineProperty(node, 'innerHTML', {
      get: () => '',
      set: () => {
        innerHtmlSets++;
      },
    });
    return node;
  };

  const matches = (node: FakeNode, sel: string): boolean => {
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

  const find = (root: FakeNode, sel: string): FakeNode | null => {
    for (const c of root.children) {
      if (matches(c, sel)) return c;
      const nested = find(c, sel);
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
    createElement: (tag: string) => makeNode(tag, null),
    createElementNS: (ns: string, tag: string) => makeNode(tag, ns),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => find(documentElement, sel),
  } as unknown as Document;

  return {
    doc,
    head,
    body,
    get innerHtmlSets() {
      return innerHtmlSets;
    },
  };
}

describe('star-compass astrolabe math (#736)', () => {
  it('computes star altitude/azimuth, shadow-square phase dial, cardinals, and safe fallback Ring-Address fixes', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const noonT = timeForDayFraction(great, 0, 0.5);
    const noon = computeStarCompass(great, { ts0: 0, s: 0, u: 0, h: 10 }, [0, 0], noonT, {
      origin: '',
    });

    expect(noon.scheme).toBe('squares');
    expect(noon.dayFraction).toBeCloseTo(0.5, 4);
    expect(noon.phaseDialDeg).toBeCloseTo(180, 1);
    expect(noon.shadowSquareSpanDeg).toBeGreaterThan(0);
    expect(noon.starAltitudeDeg).toBeGreaterThan(60);
    expect(noon.cardinalLabel).toBe('Spinward (+S)');
    expect(noon.fix.shareUrl).toContain('https://arcward.app/r/');
    expect(noon.fix.summaryLine).toContain('★ Alt');

    // Ring cardinal quadrants & opaque 'null' origin fallback.
    expect(ringCardinalForBearing(90)).toBe('Spinward (+S)');
    expect(ringCardinalForBearing(0)).toBe('North Rim (+U)');
    expect(ringCardinalForBearing(270)).toBe('Anti-Spin (-S)');
    expect(ringCardinalForBearing(180)).toBe('South Rim (-U)');

    const orbital = ringSpecFromName('amber-hollow', presets.orbital).spec;
    const orbDawn = computeStarCompass(
      orbital,
      { ts0: -1, s: -25, u: 0, h: 0 },
      [Math.PI, 0],
      timeForDayFraction(orbital, 0, 0.25),
      { origin: 'null' },
    );
    expect(orbDawn.scheme).toBe('orbital');
    expect(orbDawn.shadowSquareSpanDeg).toBe(0);
    expect(orbDawn.cardinalLabel).toBe('Anti-Spin (-S)');
    expect(orbDawn.fix.shareUrl).toContain('https://arcward.app/r/');
  });

  it('wraps ring-seam sM, guards NaN/nullish inputs, and meets 0.05 ms CPU budget', async () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const c = great.circumferenceM;
    const a = computeStarCompass(great, { ts0: -1, s: -20, u: 0, h: 0 }, [0, 0], 100);
    const b = computeStarCompass(great, { ts0: 0, s: c - 84, u: 0, h: 0 }, [0, 0], 100);
    expect(a.wrappedSM).toBeCloseTo(b.wrappedSM, 6);
    expect(a.phaseDialDeg).toBeCloseTo(b.phaseDialDeg, 8);

    const bad = computeStarCompass(
      null,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NEGATIVE_INFINITY, h: Number.NaN },
      [Number.NaN, Number.POSITIVE_INFINITY],
      Number.NaN,
    );
    for (const v of [
      bad.starAltitudeDeg,
      bad.starBearingDeg,
      bad.phaseDialDeg,
      bad.lookBearingDeg,
      bad.spinwardDeltaDeg,
      bad.nextSpectacleWaitS,
    ]) {
      expect(Number.isFinite(v)).toBe(true);
    }

    const scratch = createLightSample();
    const calls = 500;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < calls; i++) {
          computeStarCompass(great, { ts0: i, s: 12, u: 0, h: 10 }, [0.1, 0.2], i * 5, { scratch });
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perCallMs = m.normalisedMs / calls;
    console.log(
      `star-compass computeStarCompass: ${(perCallMs * 1000).toFixed(2)} us/call (runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget 0.05 ms/call; fails at 10x (0.50 ms) per AGENTS.md rule 9.
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('star-compass #5106 UI, Alt+Shift+C guards, keydown isolation & lazy flag', () => {
  it('mounts safe SVG dial, discrete role="status", Space stopPropagation(), CSS Clean View & <style> cleanup', () => {
    const fake = createFakeDom({ withBottomRight: true });
    let toggles = 0;
    let copies = 0;
    const ui = createStarCompassUi({
      doc: fake.doc,
      initialVisible: true,
      onToggle: () => {
        toggles++;
      },
      onCopyFix: () => {
        copies++;
      },
    });

    expect(fake.innerHtmlSets).toBe(0);
    const styleEl = fake.head.children.find((c) => c.id === 'aw-star-compass-style');
    const css = styleEl?.textContent ?? '';
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-star-compass');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('forced-colors');
    expect(css).toContain('outline: 2px solid Highlight');
    expect(css).not.toContain('!important');
    expect(css).not.toContain('.aw-ui[hidden]');

    const rootNode = ui.root as unknown as FakeNode;
    const headNode = rootNode.children[0];
    const statusNode = rootNode.children[2];
    expect(statusNode?.attrs.role).toBe('status');
    expect(statusNode?.attrs['aria-live']).toBe('polite');
    expect(rootNode.attrs['aria-live']).toBeUndefined();

    // SVG namespace check.
    const bodyNode = rootNode.children[1];
    expect(bodyNode?.children[0]?.tagName).toBe('svg');
    expect(bodyNode?.children[0]?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Space inside root stops propagation, while Escape & Alt+Shift+C bubble cleanly.
    let stopped = 0;
    for (const fn of rootNode.listeners.get('keydown') ?? []) {
      fn({
        code: 'Space',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
      fn({
        code: 'Escape',
        shiftKey: false,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
      fn({
        code: 'KeyC',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
    }
    expect(stopped).toBe(1);

    // Interactive Copy Fix & Hide buttons work.
    headNode?.children[1]?.children[0]?.click();
    headNode?.children[1]?.children[1]?.click();
    expect(copies).toBe(1);
    expect(toggles).toBe(1);

    ui.destroy();
    expect(rootNode.listeners.get('keydown')?.size ?? 0).toBe(0);
    expect(fake.head.children.includes(styleEl as FakeNode)).toBe(false);
  });

  it('guards Alt+Shift+C (#5106), copies fix over clipboard seam, guards post-stop calls, and registers lazy flag', async () => {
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

    const mkEv = (overrides: Record<string, unknown> = {}) =>
      ({
        code: 'KeyC',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 67,
        target: {},
        composedPath: () => [],
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreStarCompassHotkey(mkEv(), mkDoc())).toBe(false);
    expect(shouldIgnoreStarCompassHotkey(mkEv({ altKey: false }), mkDoc())).toBe(true); // Shift+C belongs to caves-lighting
    expect(shouldIgnoreStarCompassHotkey(mkEv({ shiftKey: false }), mkDoc())).toBe(true);
    expect(shouldIgnoreStarCompassHotkey(mkEv({ isComposing: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreStarCompassHotkey(mkEv({ code: 'KeyR' }), mkDoc())).toBe(true);
    expect(shouldIgnoreStarCompassHotkey(mkEv(), mkDoc({ clean: true }))).toBe(true);
    expect(shouldIgnoreStarCompassHotkey(mkEv(), mkDoc({ dialog: true }))).toBe(true);
    expect(shouldIgnoreStarCompassHotkey(mkEv(), mkDoc({ ariaModal: true }))).toBe(true);

    const shadowInput = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    expect(
      shouldIgnoreStarCompassHotkey(mkEv({ composedPath: () => [shadowInput] }), mkDoc()),
    ).toBe(true);

    const fakeDom = createFakeDom({ withBottomRight: true });
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const events: CustomEvent[] = [];
    const fakeWin = {
      location: { origin: '' },
      addEventListener(type: string, fn: (ev: unknown) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: unknown) => void) {
        winListeners.get(type)?.delete(fn);
      },
      dispatchEvent(ev: CustomEvent) {
        events.push(ev);
        return true;
      },
    } as unknown as Window;

    let spec = ringSpecFromName('amber-hollow', presets.great).spec;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      get spec() {
        return spec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [STAR_COMPASS_FLAG] },
      flags: [STAR_COMPASS_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        look: [0, 0] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        look: [0, 0] as const,
        timeS: 100,
        mode: 'fly' as const,
      }),
      onRingChange(cb: (next: AppRingUpdate) => void) {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    } as unknown as App;

    const copyText = vi.fn(async () => {});
    const ctrl = attachStarCompass(app, {
      doc: fakeDom.doc,
      win: fakeWin,
      intervalMs: 0,
      copyText,
    });
    expect(ctrl.visible).toBe(true);
    expect(events[0]?.type).toBe(STAR_COMPASS_EVENT);

    expect(await ctrl.copyFix()).toBe(true);
    expect(copyText).toHaveBeenCalledTimes(1);

    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn({
        code: 'KeyC',
        shiftKey: true,
        altKey: true,
        ctrlKey: false,
        metaKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 67,
        target: null,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    spec = ringSpecFromName('amber-hollow', presets.orbital).spec;
    for (const cb of ringListeners) {
      cb({
        spec,
        address: {
          ring: 'orbital-test',
          overrides: {},
          flags: [STAR_COMPASS_FLAG],
        } as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0],
        timeS: 100,
        mode: 'fly',
        fromClass: 'great',
        toClass: 'orbital',
        keepView: false,
      });
    }
    expect(ctrl.sampleNow()?.scheme).toBe('orbital');

    ctrl.stop();
    ctrl.stop();
    ctrl.setVisible(true);
    expect(ctrl.visible).toBe(false);
    expect(await ctrl.copyFix()).toBe(false);
    expect(ctrl.sampleNow()).toBeNull();

    // Flag metadata & lazy registration.
    expect(STAR_COMPASS_FLAG).toBe('star-compass');
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(STAR_COMPASS_FLAG);
    expect(allFlags().some((f) => f.name === STAR_COMPASS_FLAG)).toBe(true);
    expect(starCompassFlag.configure).toBeUndefined();
    const stopFlag = starCompassFlag.apply?.(app);
    stopFlag?.();
    await new Promise((r) => setTimeout(r, 25));
  });
});
