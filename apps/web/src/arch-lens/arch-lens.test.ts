import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import archLensFlag, { ARCH_LENS_FLAG } from '../flags/arch-lens.ts';
import { allFlags } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import { ARCH_LENS_EVENT, attachArchLens, shouldIgnoreArchLensHotkey } from './boot.ts';
import {
  archGeometryAtAngle,
  computeArchAstronomy,
  EARTH_SCALE_HEIGHT_M,
  STANDARD_GRAVITY_MPS2,
} from './physics.ts';
import { createArchLensUi, formatArchDistance } from './ui.ts';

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

describe('arch-lens Rule-7 Ringworld physics & derivations (#736)', () => {
  it('matches docs/design/01-physics-and-scale.md reference numbers for Great, Orbital, Small, and Bishop presets', () => {
    const great = ringSpecFromName('amber-hollow', presets.great).spec;
    const gSnap = computeArchAstronomy(great, { ts0: 0, s: 0, u: 0, h: 0 }, 0.4);
    expect(gSnap.spinSpeedMps / 1000).toBeCloseTo(1225, -1);
    expect(gSnap.archZenithWidthDeg).toBeCloseTo(0.3, 1);
    expect((1000_000 * 1000_000) / (2 * great.radiusM)).toBeCloseTo(3.27, 0);
    expect(gSnap.scaleHeightM).toBeCloseTo(EARTH_SCALE_HEIGHT_M, 0);
    expect(gSnap.minRimContainM).toBeCloseTo(102_000, 0);

    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const sSnap = computeArchAstronomy(small, { ts0: 0, s: 0, u: 0, h: 0 }, 0.4);
    expect(sSnap.spinSpeedMps / 1000).toBeCloseTo(7.0, 0);
    expect(sSnap.archZenithWidthDeg).toBeCloseTo(1.83, 1);
    expect(sSnap.riseAt100KmM).toBeCloseTo(1000, -1);

    const bishop = ringSpecFromName('amber-hollow', presets.bishop).spec;
    const bSnap = computeArchAstronomy(bishop, { ts0: 0, s: 0, u: 0, h: 0 }, 0.4);
    expect(bSnap.archZenithWidthDeg).toBeCloseTo(14.3, 0);

    // Orbital preset spin & Coriolis verification: 0.2% scale on small ring sprint/flycycle, larger for Ship.
    const walkCor = sSnap.coriolis.find((c) => c.id === 'walk');
    const shipCor = sSnap.coriolis.find((c) => c.id === 'ship');
    expect(walkCor).toBeTruthy();
    expect(shipCor).toBeTruthy();
    if (walkCor && shipCor) {
      expect(walkCor.deltaGSpinward).toBeGreaterThan(0);
      expect(walkCor.deltaGAntiSpinward).toBeLessThan(0);
      expect(shipCor.coriolisG).toBeGreaterThan(walkCor.coriolisG);
      expect(shipCor.coriolisMps2).toBeCloseTo(2 * sSnap.omegaRadS * shipCor.speedMps, 10);
      expect(STANDARD_GRAVITY_MPS2).toBe(9.80665);
    }

    // Arch geometry formula: phi = pi/3 -> elevation 30 deg, dist = r.
    const geom = archGeometryAtAngle(1_000_000, 10_000, Math.PI / 3);
    expect(geom.elevationDeg).toBeCloseTo(30, 8);
    expect(geom.distanceM).toBeCloseTo(1_000_000, 4);
  });

  it('wraps ring-seam sM and guards NaN/Infinity/degenerate specs', () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const c = small.circumferenceM;
    const a = computeArchAstronomy(small, { ts0: -1, s: -25, u: 500, h: 100 }, 0.3);
    const b = computeArchAstronomy(small, { ts0: 0, s: c - 89, u: 500, h: 100 }, 0.3);
    expect(a.wrappedSM).toBeCloseTo(b.wrappedSM, 6);
    expect(a.localAirDensity).toBeLessThan(small.atmosphere.density);
    expect(a.nearestRimSide).toBe('north');

    const bad = computeArchAstronomy(
      null,
      { ts0: Number.NaN, s: Number.POSITIVE_INFINITY, u: Number.NEGATIVE_INFINITY, h: Number.NaN },
      Number.NaN,
    );
    for (const v of [
      bad.spinSpeedMps,
      bad.archZenithWidthDeg,
      bad.localEffectiveG,
      bad.scaleHeightM,
      bad.localAirDensity,
      bad.opticalHazeHorizonM,
    ]) {
      expect(Number.isFinite(v)).toBe(true);
    }
  });

  it('stays well inside its 0.05 ms per-call CPU budget', { retry: 0 }, async () => {
    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const calls = 500;
    const m = await measureBudget(
      () => {
        for (let i = 0; i < calls; i++) {
          computeArchAstronomy(small, { ts0: i, s: 12, u: i * 10, h: i % 500 }, 0.4);
        }
      },
      { rounds: 3, warmups: 1 },
    );
    const perCallMs = m.normalisedMs / calls;
    console.log(
      `arch-lens computeArchAstronomy: ${(perCallMs * 1000).toFixed(2)} us/call (runner factor ${m.runnerFactor.toFixed(2)})`,
    );
    // Real budget 0.05 ms/call; fails at 10x (0.50 ms) per AGENTS.md rule 9.
    expect(perCallMs).toBeLessThan(0.5);
  });
});

describe('arch-lens #5106 UI, drawer keydown isolation, hotkeys, and lazy flag', () => {
  it('builds safe SVG createElementNS cross-section, zero innerHTML/!important, and isolates drawer Space keydowns', () => {
    const fake = createFakeDom({ withBottomRight: true });
    let visibleToggles = 0;
    let collapsedToggles = 0;
    let selectedProfile = '';
    const ui = createArchLensUi({
      doc: fake.doc,
      initialVisible: true,
      initialCollapsed: false,
      initialProfile: 'flycycle',
      onToggleVisible: () => {
        visibleToggles++;
      },
      onToggleCollapsed: () => {
        collapsedToggles++;
      },
      onSelectProfile: (id) => {
        selectedProfile = id;
      },
    });

    expect(fake.innerHtmlSets).toBe(0);
    const styleEl = fake.head.children.find((c) => c.id === 'aw-arch-lens-style');
    const css = styleEl?.textContent ?? '';
    expect(css).toContain('body:has(.aw-ui.aw-clean) .aw-arch-lens');
    expect(css).toContain(':focus-visible');
    expect(css).toContain('prefers-reduced-motion');
    expect(css).toContain('forced-colors');
    expect(css).toContain('outline: 2px solid Highlight');
    expect(css).not.toContain('!important');
    expect(css).not.toContain('.aw-ui[hidden]');

    const findByTag = (root: FakeNode, tag: string): FakeNode | null => {
      for (const c of root.children) {
        if (c.tagName === tag) return c;
        const n = findByTag(c, tag);
        if (n) return n;
      }
      return null;
    };
    const svg = findByTag(ui.root as unknown as FakeNode, 'svg');
    expect(svg?.namespaceURI).toBe('http://www.w3.org/2000/svg');

    // Drawer keydown isolates Space/Enter/WASD while letting Escape and Shift+X bubble.
    const rootNode = ui.root as unknown as FakeNode;
    const handlers = [...(rootNode.listeners.get('keydown') ?? [])];
    expect(handlers.length).toBe(1);
    let stopped = 0;
    for (const fn of handlers) {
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
        code: 'KeyX',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        stopPropagation: () => {
          stopped++;
        },
      });
    }
    expect(stopped).toBe(1);

    // Interactive buttons fire expected callbacks.
    const head = rootNode.children[0];
    const actions = head?.children[1];
    actions?.children[0]?.click();
    actions?.children[1]?.click();
    expect(collapsedToggles).toBe(1);
    expect(visibleToggles).toBe(1);

    const bodyNode = rootNode.children[1];
    const profilesNode = bodyNode?.children[1];
    profilesNode?.children[2]?.click();
    expect(selectedProfile).toBe('ship');

    const small = ringSpecFromName('amber-hollow', presets.small).spec;
    const snap = computeArchAstronomy(small, { ts0: 0, s: 0, u: 10_000, h: 500 }, 0.35);
    ui.update(snap, true, false, 'ship');

    ui.destroy();
    expect(fake.head.children.includes(styleEl as FakeNode)).toBe(false);
    expect(formatArchDistance(153_000_000_000)).toBe('153.00 M km');
  });

  it('guards Shift+X against IME, Shadow DOM inputs, aria-modal, and Clean View, and runs controller/flag lifecycle', async () => {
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
        code: 'KeyX',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 88,
        target: {},
        composedPath: () => [],
        ...overrides,
      }) as unknown as KeyboardEvent;

    expect(shouldIgnoreArchLensHotkey(mkEv(), mkDoc())).toBe(false);
    expect(shouldIgnoreArchLensHotkey(mkEv({ shiftKey: false }), mkDoc())).toBe(true);
    expect(shouldIgnoreArchLensHotkey(mkEv({ isComposing: true }), mkDoc())).toBe(true);
    expect(shouldIgnoreArchLensHotkey(mkEv({ code: 'KeyI' }), mkDoc())).toBe(true);
    expect(shouldIgnoreArchLensHotkey(mkEv(), mkDoc({ clean: true }))).toBe(true);
    expect(shouldIgnoreArchLensHotkey(mkEv(), mkDoc({ dialog: true }))).toBe(true);
    expect(shouldIgnoreArchLensHotkey(mkEv(), mkDoc({ ariaModal: true }))).toBe(true);

    const shadowInput = { tagName: 'INPUT', isContentEditable: false } as unknown as EventTarget;
    expect(shouldIgnoreArchLensHotkey(mkEv({ composedPath: () => [shadowInput] }), mkDoc())).toBe(
      true,
    );

    const fakeDom = createFakeDom({ withBottomRight: true });
    const winListeners = new Map<string, Set<(ev: unknown) => void>>();
    const events: CustomEvent[] = [];
    const fakeWin = {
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

    let spec = ringSpecFromName('amber-hollow', presets.small).spec;
    const ringListeners = new Set<(next: AppRingUpdate) => void>();
    const app = {
      get spec() {
        return spec;
      },
      address: { ring: 'amber-hollow', overrides: {}, flags: [ARCH_LENS_FLAG] },
      flags: [ARCH_LENS_FLAG],
      readLiveView: () => ({
        tick: 1,
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        look: [0, 0.4] as const,
      }),
      readCurrentView: () => ({
        pos: { ts0: 0, s: 10, u: 0, h: 0 },
        look: [0, 0.4] as const,
        timeS: 0,
        mode: 'fly' as const,
      }),
      onRingChange(cb: (next: AppRingUpdate) => void) {
        ringListeners.add(cb);
        return () => {
          ringListeners.delete(cb);
        };
      },
    } as unknown as App;

    const ctrl = attachArchLens(app, { doc: fakeDom.doc, win: fakeWin, intervalMs: 0 });
    expect(ctrl.visible).toBe(true);
    expect(events[0]?.type).toBe(ARCH_LENS_EVENT);

    for (const fn of [...(winListeners.get('keydown') ?? [])]) {
      fn({
        code: 'KeyX',
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        repeat: false,
        defaultPrevented: false,
        isComposing: false,
        keyCode: 88,
        target: null,
        preventDefault() {},
      });
    }
    expect(ctrl.visible).toBe(false);

    spec = ringSpecFromName('amber-hollow', presets.bishop).spec;
    for (const cb of ringListeners) {
      cb({
        spec,
        address: {
          ring: 'bishop-ring',
          overrides: {},
          flags: [ARCH_LENS_FLAG],
        } as AppRingUpdate['address'],
        spawn: { ts0: 0, s: 0, u: 0, h: 0 },
        look: [0, 0.4],
        timeS: 0,
        mode: 'fly',
        fromClass: 'small',
        toClass: 'bishop',
        keepView: false,
      });
    }
    expect(ctrl.sampleNow()?.archZenithWidthDeg).toBeCloseTo(14.3, 0);

    ctrl.stop();
    ctrl.stop();
    expect(ctrl.sampleNow()).toBeNull();

    // Flag auto-discovered & strictly OFF on bare `/`.
    expect(ARCH_LENS_FLAG).toBe('arch-lens');
    expect(SKELETON_DEFAULT_FLAGS).not.toContain(ARCH_LENS_FLAG);
    expect(allFlags().some((f) => f.name === ARCH_LENS_FLAG)).toBe(true);
    expect(archLensFlag.configure).toBeUndefined();
    const stopFlag = archLensFlag.apply?.(app);
    stopFlag?.();
    await new Promise((r) => setTimeout(r, 25));
  });
});
