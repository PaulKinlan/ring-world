import { PROTOCOL_VERSION } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachCraftBoostGates } from '../craft-boost-gates/boot.ts';
import type { CraftBoostGatesSender } from '../craft-boost-gates/render-bridge.ts';
import { attachCraftSlipstream } from '../craft-slipstream/boot.ts';
import type { CraftSlipstreamSender } from '../craft-slipstream/render-bridge.ts';
import craftBoostGatesFlag from '../flags/craft-boost-gates.ts';
import craftSlipstreamFlag from '../flags/craft-slipstream.ts';
import flightDeckFlag from '../flags/flight-deck.ts';
import { attachFlightDeck } from '../flight-deck/boot.ts';
import { clearCraftTelemetry, craftUiApi, registerCraftBridge } from './bridge.ts';
import {
  CRAFT_COMPANIONS_STORAGE_KEY,
  CRAFT_COMPANIONS_TOGGLE_EVENT,
  CRAFT_TOGGLE_EVENT,
  createCraftCompanionSuite,
  standbyFlagUntilCraftOrFlight,
} from './companion-suite.ts';
import { createCraftController } from './controller.ts';

interface FakeNode {
  tagName: string;
  id: string;
  className: string;
  type: string;
  textContent: string;
  hidden: boolean;
  dataset: Record<string, string>;
  style: Record<string, string>;
  attrs: Record<string, string>;
  children: FakeNode[];
  listeners: Map<string, Set<(ev?: unknown) => void>>;
  classList: {
    add: (...c: string[]) => void;
    remove: (...c: string[]) => void;
    contains: (c: string) => boolean;
  };
  contains: (node: unknown) => boolean;
  setAttribute: (k: string, v: string) => void;
  getAttribute: (k: string) => string | null;
  appendChild: (node: FakeNode) => FakeNode;
  append: (...nodes: FakeNode[]) => void;
  removeChild: (node: FakeNode) => void;
  remove: () => void;
  addEventListener: (t: string, fn: (ev?: unknown) => void) => void;
  removeEventListener: (t: string, fn: (ev?: unknown) => void) => void;
  click: () => void;
}

function createMockDomEnv(search = '') {
  const byId = new Map<string, FakeNode>();
  const classesByNode = new WeakMap<FakeNode, Set<string>>();

  const makeNode = (tagName: string): FakeNode => {
    const classes = new Set<string>();
    const listeners = new Map<string, Set<(ev?: unknown) => void>>();
    const node: FakeNode = {
      tagName: tagName.toLowerCase(),
      id: '',
      type: '',
      textContent: '',
      hidden: false,
      dataset: {},
      style: {},
      attrs: {},
      children: [],
      listeners,
      get className() {
        return [...classes].join(' ');
      },
      set className(v: string) {
        classes.clear();
        for (const t of v.split(/\s+/)) if (t) classes.add(t);
      },
      classList: {
        add: (...c) => {
          for (const item of c) classes.add(item);
        },
        remove: (...c) => {
          for (const item of c) classes.delete(item);
        },
        contains: (c) => classes.has(c),
      },
      contains(target: unknown): boolean {
        if (target === node) return true;
        return node.children.some((c) => c.contains(target));
      },
      setAttribute(k, v) {
        node.attrs[k] = v;
        if (k === 'id') {
          node.id = v;
          byId.set(v, node);
        }
      },
      getAttribute: (k) => node.attrs[k] ?? null,
      appendChild(child) {
        node.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      append(...nodes) {
        for (const n of nodes) node.appendChild(n);
      },
      removeChild(child) {
        const idx = node.children.indexOf(child);
        if (idx >= 0) node.children.splice(idx, 1);
      },
      remove() {
        if (node.id && byId.get(node.id) === node) byId.delete(node.id);
        for (const container of [head, body]) {
          const idx = container.children.indexOf(node);
          if (idx >= 0) container.children.splice(idx, 1);
        }
      },
      addEventListener(t, fn) {
        let s = listeners.get(t);
        if (!s) {
          s = new Set();
          listeners.set(t, s);
        }
        s.add(fn);
      },
      removeEventListener(t, fn) {
        listeners.get(t)?.delete(fn);
      },
      click() {
        for (const fn of [...(listeners.get('click') ?? [])]) fn({});
      },
    };
    classesByNode.set(node, classes);
    return node;
  };

  const head = makeNode('head');
  const body = makeNode('body');
  const docEl = makeNode('html');
  const docListeners = new Map<string, Set<(ev: Event) => void>>();
  const doc = {
    head,
    body,
    documentElement: docEl,
    activeElement: null,
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: () => null,
    createElement: (tag: string) => makeNode(tag),
    createElementNS: (_ns: string, tag: string) => makeNode(tag),
    addEventListener(t: string, fn: (ev: Event) => void) {
      let s = docListeners.get(t);
      if (!s) {
        s = new Set();
        docListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener(t: string, fn: (ev: Event) => void) {
      docListeners.get(t)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  } as unknown as Document;

  const winListeners = new Map<string, Set<(ev: Event) => void>>();
  let nextRaf = 1;
  const rafs = new Map<number, FrameRequestCallback>();
  const win = {
    location: { search },
    matchMedia: () => ({
      matches: false,
      addEventListener: () => {},
      removeEventListener: () => {},
    }),
    requestAnimationFrame(cb: FrameRequestCallback) {
      const id = nextRaf++;
      rafs.set(id, cb);
      return id;
    },
    cancelAnimationFrame(id: number) {
      rafs.delete(id);
    },
    addEventListener(t: string, fn: (ev: Event) => void) {
      let s = winListeners.get(t);
      if (!s) {
        s = new Set();
        winListeners.set(t, s);
      }
      s.add(fn);
    },
    removeEventListener(t: string, fn: (ev: Event) => void) {
      winListeners.get(t)?.delete(fn);
    },
    dispatchEvent(ev: Event) {
      for (const fn of [...(winListeners.get(ev.type) ?? [])]) fn(ev);
      return true;
    },
  } as unknown as Window;

  const mem = new Map<string, string>();
  const storage = {
    getItem: (k: string) => mem.get(k) ?? null,
    setItem: (k: string, v: string) => {
      mem.set(k, v);
    },
  };

  const findByAction = (root: FakeNode, action: string): FakeNode | null => {
    if (root.getAttribute('data-action') === action) return root;
    for (const c of root.children) {
      const hit = findByAction(c, action);
      if (hit) return hit;
    }
    return null;
  };

  return {
    doc,
    win,
    body,
    storage,
    mem,
    activeRafCount: () => rafs.size,
    findByAction: (action: string) => findByAction(body, action),
  };
}

function makeSimApp(initialMode: 'walk' | 'fly' = 'walk', flags: readonly string[] = ['craft']) {
  const { spec } = ringSpecFromName('amber-hollow', {});
  const viewListeners = new Set<(m: unknown) => void>();
  const craftListeners = new Set<(m: unknown) => void>();
  const sentSim: unknown[] = [];
  let mode: 'walk' | 'fly' = initialMode;

  const app = {
    spec,
    flags: [...flags],
    address: { ring: 'amber-hollow', overrides: {}, flags: [...flags] },
    readLiveView: () => null,
    readCurrentView: () => ({
      pos: { ts0: 0, s: 25, u: 0, h: mode === 'fly' ? 60 : 2 },
      look: [0, 0] as const,
      timeS: 10,
      mode,
    }),
    onRingChange: () => () => {},
    render: { send: vi.fn() },
    sim: {
      send: (msg: unknown) => sentSim.push(msg),
      on(type: string, fn: (m: unknown) => void) {
        const set = type === 'view' ? viewListeners : craftListeners;
        set.add(fn);
        return () => set.delete(fn);
      },
    },
  } as unknown as App;

  return {
    app,
    sentSim,
    emitViewMode(nextMode: 'walk' | 'fly') {
      mode = nextMode;
      for (const fn of [...viewListeners]) {
        fn({
          v: PROTOCOL_VERSION,
          type: 'view',
          mode: nextMode,
          pos: { ts0: 0, s: 30, u: 0, h: nextMode === 'fly' ? 60 : 2 },
          look: [0, 0],
          timeS: 12,
        });
      }
    },
    emitCraft(tier: 'none' | 'suit' | 'flycycle' | 'ship', mounted: boolean) {
      for (const fn of [...craftListeners]) {
        fn({
          v: PROTOCOL_VERSION,
          type: 'craft',
          tier,
          mounted,
          speedMps: mounted ? 80 : 0,
          velS: mounted ? 80 : 0,
          velU: 0,
          velH: 0,
          altAglM: mounted ? 40 : 0,
          energy: 1,
          boostActive: false,
          overWater: false,
          grounded: !mounted,
          airDensity: 1,
          effectiveG: 1,
          rollRad: 0,
          reducedMotion: false,
        });
      }
    },
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('craft companion suite integration (#331, #2277, #2329)', () => {
  it('incurs zero eager loads/DOM/rAF on foot, activates Flight Deck + Slipstream + Boost Gates on craft/fly, and pauses cleanly on foot', async () => {
    const env = createMockDomEnv();
    const { app } = makeSimApp('walk');
    const fdLoad = vi.fn(async () => ({ attachFlightDeck }));
    const csLoad = vi.fn(async () => ({ attachCraftSlipstream }));
    const bgLoad = vi.fn(async () => ({ attachCraftBoostGates }));

    const suite = createCraftCompanionSuite(app, {
      doc: env.doc,
      win: env.win,
      storage: env.storage,
      loadFlightDeck: fdLoad,
      loadSlipstream: csLoad,
      loadBoostGates: bgLoad,
    });

    expect(suite.isActive()).toBe(false);
    expect(fdLoad).not.toHaveBeenCalled();
    expect(csLoad).not.toHaveBeenCalled();
    expect(bgLoad).not.toHaveBeenCalled();
    expect(env.body.children.length).toBe(0);
    expect(env.activeRafCount()).toBe(0);

    // Entering craft/flight activates all three companions seamlessly together.
    suite.onCraft({ tier: 'flycycle', mounted: true });
    expect(suite.isActive()).toBe(true);
    await suite.waitForPending();

    expect(fdLoad).toHaveBeenCalledTimes(1);
    expect(csLoad).toHaveBeenCalledTimes(1);
    expect(bgLoad).toHaveBeenCalledTimes(1);
    expect(env.body.children.length).toBe(3);
    expect(env.activeRafCount()).toBe(3);

    // Returning on foot hides all companion HUDs and pauses every background rAF loop.
    suite.onCraft({ tier: 'none', mounted: false });
    suite.onViewMode('walk');
    expect(suite.isActive()).toBe(false);
    expect(env.activeRafCount()).toBe(0);
    for (const node of env.body.children) {
      expect(node.hidden).toBe(true);
    }

    // Re-entering flight mode wakes the existing mounts without duplicating DOM.
    suite.onViewMode('fly');
    await suite.waitForPending();
    expect(fdLoad).toHaveBeenCalledTimes(1);
    expect(env.body.children.length).toBe(3);
    expect(env.activeRafCount()).toBe(3);

    // One-click Flight Deck toggle disables companions & persists preference cleanly.
    const toggleBtn = env.findByAction('toggle-companions');
    expect(toggleBtn?.textContent).toBe('Trials & Wake: ON');
    toggleBtn?.click();
    expect(suite.isEnabled()).toBe(false);
    expect(env.mem.get(CRAFT_COMPANIONS_STORAGE_KEY)).toBe('0');
    expect(env.activeRafCount()).toBe(0);

    // Re-enabling via toggle wakes companions immediately while in flight.
    toggleBtn?.click();
    expect(suite.isEnabled()).toBe(true);
    expect(env.mem.get(CRAFT_COMPANIONS_STORAGE_KEY)).toBe('1');
    expect(env.activeRafCount()).toBe(3);

    suite.stop();
    expect(env.body.children.length).toBe(0);
    expect(env.activeRafCount()).toBe(0);
  });

  it('respects individual ?flags=no-... opt-outs and suppresses duplicate mounts across standalone flags', async () => {
    const env = createMockDomEnv('?flags=craft,no-craft-slipstream,-craft-boost-gates');
    const { app } = makeSimApp('fly', ['craft', 'no-craft-slipstream', '-craft-boost-gates']);
    const fdLoad = vi.fn(async () => ({ attachFlightDeck }));
    const csLoad = vi.fn(async () => ({ attachCraftSlipstream }));
    const bgLoad = vi.fn(async () => ({ attachCraftBoostGates }));

    const suite = createCraftCompanionSuite(app, {
      doc: env.doc,
      win: env.win,
      storage: env.storage,
      search: env.win.location.search,
      loadFlightDeck: fdLoad,
      loadSlipstream: csLoad,
      loadBoostGates: bgLoad,
    });
    await suite.waitForPending();

    expect(fdLoad).toHaveBeenCalledTimes(1);
    expect(csLoad).not.toHaveBeenCalled();
    expect(bgLoad).not.toHaveBeenCalled();
    suite.stop();

    // Standby flag loader must skip loading while on foot, load once on fly, and prevent duplicate mounts.
    const env2 = createMockDomEnv();
    const simApp = makeSimApp('walk', ['craft', 'flight-deck']);
    const standaloneLoad = vi.fn(async () => ({
      setVisible: vi.fn(),
      stop: vi.fn(),
    }));
    const stopFlag = standbyFlagUntilCraftOrFlight(simApp.app, 'flight-deck', {
      doc: env2.doc,
      win: env2.win,
      storage: env2.storage,
      loadAndAttach: standaloneLoad,
    });

    expect(standaloneLoad).not.toHaveBeenCalled();
    simApp.emitViewMode('fly');
    await Promise.resolve();
    await Promise.resolve();
    expect(standaloneLoad).toHaveBeenCalledTimes(1);

    // Companion suite on the same app sees 'flight-deck' is already mounted and skips duplicate load.
    const dupFdLoad = vi.fn(async () => ({ attachFlightDeck }));
    const suite2 = createCraftCompanionSuite(simApp.app, {
      doc: env2.doc,
      win: env2.win,
      storage: env2.storage,
      loadFlightDeck: dupFdLoad,
      loadSlipstream: vi.fn(async () => ({ attachCraftSlipstream })),
      loadBoostGates: vi.fn(async () => ({ attachCraftBoostGates })),
    });
    await suite2.waitForPending();
    expect(dupFdLoad).not.toHaveBeenCalled();

    suite2.stop();
    stopFlag();
  });

  it('wires registerCraftBridge + craftUiApi + arcward:craft-toggle + standby initialActive/initialVisible controls cleanly', () => {
    const env = createMockDomEnv();
    const { app, sentSim } = makeSimApp('walk');
    vi.stubGlobal('window', env.win);
    vi.stubGlobal('document', env.doc);

    const ctrl = createCraftController(app);
    const unregister = registerCraftBridge(app, ctrl);

    expect(craftUiApi(app).isCompanionsEnabled?.()).toBe(true);
    craftUiApi(app).setCompanionsEnabled?.(false);
    expect(craftUiApi(app).isCompanionsEnabled?.()).toBe(false);

    env.win.dispatchEvent(
      new CustomEvent(CRAFT_COMPANIONS_TOGGLE_EVENT, { detail: { enabled: true } }),
    );
    expect(craftUiApi(app).isCompanionsEnabled?.()).toBe(true);

    env.win.dispatchEvent(
      new CustomEvent(CRAFT_TOGGLE_EVENT, { detail: { enabled: true, tier: 'ship' } }),
    );
    expect(sentSim).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'ship' });

    env.win.dispatchEvent(new CustomEvent(CRAFT_TOGGLE_EVENT, { detail: { enabled: false } }));
    expect(sentSim).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'none' });

    unregister();
    ctrl.stop();
    clearCraftTelemetry(app);

    // Direct boot standby flags keep rAF=0 until activated.
    const gatesClear = vi.fn();
    const gatesSender: CraftBoostGatesSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: gatesClear,
      close: vi.fn(),
    };
    const gates = attachCraftBoostGates(app, {
      doc: env.doc,
      win: env.win,
      renderSender: gatesSender,
      initialActive: false,
    });
    expect(gates.active).toBe(false);
    expect(gates.session).toBeNull();
    expect(env.activeRafCount()).toBe(0);
    gates.setActive(true);
    expect(gates.active).toBe(true);
    expect(gates.session).not.toBeNull();
    expect(env.activeRafCount()).toBe(1);
    gates.setActive(false);
    expect(gatesClear).toHaveBeenCalledTimes(1);
    expect(env.activeRafCount()).toBe(0);
    gates.stop();

    const slipSender: CraftSlipstreamSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(),
      close: vi.fn(),
    };
    const slip = attachCraftSlipstream(app, {
      doc: env.doc,
      win: env.win,
      renderSender: slipSender,
      initialVisible: false,
    });
    expect(slip.visible).toBe(false);
    expect(env.activeRafCount()).toBe(0);
    slip.setVisible(true);
    expect(slip.visible).toBe(true);
    expect(env.activeRafCount()).toBe(1);
    slip.stop();

    // Flag contracts stay valid.
    expect(flightDeckFlag.name).toBe('flight-deck');
    expect(flightDeckFlag.configure).toBeUndefined();
    expect(craftSlipstreamFlag.name).toBe('craft-slipstream');
    expect(craftBoostGatesFlag.name).toBe('craft-boost-gates');
  });
});
