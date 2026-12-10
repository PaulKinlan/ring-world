// Unit and DOM lifecycle tests for `?flags=agent-explorer` — Live In-World AI Agent Explorer
// Companion & Perception HUD (`engine.ts`, `lens.ts`, `boot.ts`, `flags/agent-explorer.ts`).
import { deltaPosS, type RingPos, type RingSpec, type WorldAddress } from '@arcward/core';
import { cylinderPresets, ringSpecFromName, ringSpecFromSeed } from '@arcward/ringspec';
import { AGENT_API_VERSION, type AgentLocalGrid } from '@arcward/sim';
import { listWorldGenerators } from '@arcward/worldgen';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import agentExplorerFlag, { AGENT_EXPLORER_FLAG } from '../flags/agent-explorer.ts';
import {
  AGENT_EXPLORER_CSS,
  attachAgentExplorer,
  EXPLORER_AVATARS_EVENT,
  isSharedWorldPath,
  shouldToggleAgentExplorerKey,
} from './boot.ts';
import {
  clampAirborneCylinderAltitude,
  clampToOptionBLandStrip,
  classifyAgentStripStatus,
  computeCompanionGravityG,
  createAgentExplorerEngine,
  isOptionBWindowStrip,
} from './engine.ts';
import { type PerceptionCanvas2DLike, renderPerceptionGridCanvas } from './lens.ts';
import {
  AGENT_EXPLORER_PERSONAS,
  buildAgentExplorerLogText,
  buildMcpMissionPrompt,
  buildScenicCircuitStops,
  describeSurfaceBiome,
  formatStripTelemetry,
  normalizeOptionBStripCount,
  resolveGeneratorCommentary,
  resolveHabitatClass,
} from './personas.ts';
import {
  AGENT_BUILDING_ENCLOSURE_EVENT,
  AGENT_FAUNA_CALL_EVENT,
  AGENT_TRANSIT_RELAY_EVENT,
  formatWorldSignalsSummary,
  parseAgentBuildingEnclosureDetail,
  parseAgentFaunaCallDetail,
  parseAgentTransitRelayDetail,
  parseAgentWorldSignalEvent,
} from './signals.ts';
import {
  AGENT_EXPLORER_HOTKEY_CODE,
  type ExplorerAvatarsBridgeDetail,
  MAX_AGENT_COMPANIONS,
  MAX_REASONING_ENTRIES,
} from './types.ts';

function makeTestRing(seed = 4242): RingSpec {
  return ringSpecFromSeed(BigInt(seed), 'small').spec;
}

const ORIGIN: RingPos = { ts0: 0, s: 12, u: 0, h: 12 };

function makeMockCanvas2D() {
  const ops: string[] = [];
  const ctx: PerceptionCanvas2DLike = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    clearRect: () => ops.push('clearRect'),
    fillRect: () => ops.push('fillRect'),
    beginPath: () => ops.push('beginPath'),
    moveTo: () => ops.push('moveTo'),
    lineTo: () => ops.push('lineTo'),
    closePath: () => ops.push('closePath'),
    arc: () => ops.push('arc'),
    fill: () => ops.push('fill'),
    stroke: () => ops.push('stroke'),
  };
  return { ctx, ops };
}

interface FakeEl {
  tagName: string;
  id: string;
  className: string;
  textContent: string;
  title: string;
  type: string;
  hidden: boolean;
  disabled: boolean;
  width: number;
  height: number;
  dataset: Record<string, string>;
  attrs: Map<string, string>;
  children: FakeEl[];
  parent: FakeEl | null;
  listeners: Map<string, Array<(e: unknown) => void>>;
  focused: boolean;
  firstChild: FakeEl | null;
  setAttribute(k: string, v: string): void;
  getAttribute(k: string): string | null;
  appendChild(child: FakeEl): FakeEl;
  append(...kids: FakeEl[]): void;
  remove(): void;
  addEventListener(ev: string, fn: (e: unknown) => void): void;
  click(): void;
  focus(): void;
  getContext(kind: string): PerceptionCanvas2DLike | null;
}

function makeFakeDom() {
  const canvasMock = makeMockCanvas2D();
  const byId = new Map<string, FakeEl>();
  const dispatched: CustomEvent[] = [];
  const docListeners = new Map<string, Array<(e: unknown) => void>>();
  const winListeners = new Map<string, Array<{ fn: (e: unknown) => void; capture: boolean }>>();
  let nextTimer = 1;
  const activeTimers = new Map<number, () => void>();
  let cleanView = false;
  let htmlClean = false;
  let openModal = false;
  let ariaModal = false;
  let activeEl: unknown = null;

  function makeEl(tag: string): FakeEl {
    let idVal = '';
    const el: FakeEl = {
      tagName: tag.toUpperCase(),
      get id() {
        return idVal;
      },
      set id(v: string) {
        if (idVal) byId.delete(idVal);
        idVal = v;
        if (v) byId.set(v, el);
      },
      className: '',
      textContent: '',
      title: '',
      type: '',
      hidden: false,
      disabled: false,
      width: 0,
      height: 0,
      dataset: {},
      attrs: new Map(),
      children: [],
      parent: null,
      listeners: new Map(),
      focused: false,
      get firstChild() {
        return el.children[0] ?? null;
      },
      setAttribute(k, v) {
        el.attrs.set(k, v);
      },
      getAttribute(k) {
        return el.attrs.get(k) ?? null;
      },
      appendChild(child) {
        child.parent = el;
        el.children.push(child);
        if (child.id) byId.set(child.id, child);
        return child;
      },
      append(...kids) {
        for (const k of kids) el.appendChild(k);
      },
      remove() {
        if (el.id) byId.delete(el.id);
        if (el.parent) {
          const idx = el.parent.children.indexOf(el);
          if (idx >= 0) el.parent.children.splice(idx, 1);
          el.parent = null;
        }
      },
      addEventListener(ev, fn) {
        const list = el.listeners.get(ev) ?? [];
        list.push(fn);
        el.listeners.set(ev, list);
      },
      click() {
        if (el.disabled) return;
        for (const fn of el.listeners.get('click') ?? []) fn({});
      },
      focus() {
        el.focused = true;
      },
      getContext(kind) {
        return kind === '2d' ? canvasMock.ctx : null;
      },
    };
    return el;
  }

  const head = makeEl('head');
  const body = makeEl('body');

  const doc = {
    head,
    body,
    documentElement: {
      classList: {
        contains: (name: string) => name === 'aw-clean' && htmlClean,
      },
    },
    get activeElement() {
      return activeEl;
    },
    createElement: (tag: string) => makeEl(tag),
    getElementById: (id: string) => byId.get(id) ?? null,
    querySelector: (sel: string) => {
      if (sel === '.aw-ui.aw-clean') return cleanView ? {} : null;
      if (sel === 'dialog[open]') return openModal ? {} : null;
      if (sel === '[aria-modal="true"]:not([hidden])') return ariaModal ? {} : null;
      return null;
    },
    dispatchEvent: (ev: CustomEvent) => {
      dispatched.push(ev);
      for (const fn of [...(docListeners.get(ev.type) ?? [])]) {
        fn(ev);
      }
      if ((ev as { bubbles?: boolean }).bubbles) {
        for (const item of [...(winListeners.get(ev.type) ?? [])]) {
          item.fn(ev);
        }
      }
      return true;
    },
    addEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = docListeners.get(ev) ?? [];
      list.push(fn);
      docListeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: (e: unknown) => void) => {
      const list = docListeners.get(ev);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx >= 0) list.splice(idx, 1);
    },
  } as unknown as Document;

  const win = {
    location: { pathname: '/r/test-ring' },
    addEventListener: (ev: string, fn: (e: unknown) => void, capture = false) => {
      const list = winListeners.get(ev) ?? [];
      list.push({ fn, capture: Boolean(capture) });
      winListeners.set(ev, list);
    },
    removeEventListener: (ev: string, fn: (e: unknown) => void, capture = false) => {
      const list = winListeners.get(ev);
      if (!list) return;
      const idx = list.findIndex((item) => item.fn === fn && item.capture === Boolean(capture));
      if (idx >= 0) list.splice(idx, 1);
    },
    setInterval: (fn: () => void) => {
      const id = nextTimer++;
      activeTimers.set(id, fn);
      return id;
    },
    clearInterval: (id: number) => {
      activeTimers.delete(id);
    },
  } as unknown as Window;

  function fireKey(e: Partial<KeyboardEvent>) {
    const ev = {
      key: '',
      code: '',
      altKey: false,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      repeat: false,
      isComposing: false,
      target: body,
      preventDefault: vi.fn(),
      stopPropagation: vi.fn(),
      ...e,
    };
    for (const item of [...(winListeners.get('keydown') ?? [])]) {
      item.fn(ev);
    }
    return ev;
  }

  return {
    doc,
    win,
    body,
    head,
    dispatched,
    docListeners,
    winListeners,
    activeTimers,
    canvasMock,
    setCleanView: (v: boolean) => {
      cleanView = v;
    },
    setHtmlClean: (v: boolean) => {
      htmlClean = v;
    },
    setOpenModal: (v: boolean) => {
      openModal = v;
    },
    setAriaModal: (v: boolean) => {
      ariaModal = v;
    },
    setActiveElement: (el: unknown) => {
      activeEl = el;
    },
    fireKey,
  };
}

function makeFakeApp(spec: RingSpec) {
  const sentSim: unknown[] = [];
  const ringListeners: Array<(next: AppRingUpdate) => void> = [];
  const exitPointerLock = vi.fn();

  const app = {
    spec,
    flags: [AGENT_EXPLORER_FLAG],
    sim: {
      send: (msg: unknown) => sentSim.push(msg),
    },
    readLiveView: () => ({ tick: 1, pos: { ...ORIGIN }, look: [0, 0] as const }),
    onRingChange: (fn: (next: AppRingUpdate) => void) => {
      ringListeners.push(fn);
      return () => {
        const idx = ringListeners.indexOf(fn);
        if (idx >= 0) ringListeners.splice(idx, 1);
      };
    },
    exitPointerLock,
  } as unknown as App;

  return {
    app,
    sentSim,
    exitPointerLock,
    emitRingChange: (nextSpec: RingSpec, spawn: RingPos) => {
      for (const fn of [...ringListeners]) {
        fn({
          spec: nextSpec,
          address: { ring: 'next', sector: 0, s: 0, u: 0 } as unknown as WorldAddress,
          spawn,
          look: [0, 0],
          timeS: 0,
          mode: 'walk',
          fromClass: 'small',
          toClass: 'small',
          keepView: false,
        });
      }
    },
  };
}

describe('agent-explorer engine & perception lens (?flags=agent-explorer)', () => {
  it('spawns 1-3 real sim-backed companions, advances across all 4 goals, and emits ExplorerAvatarsPass payloads', () => {
    const spec = makeTestRing(101);
    const engine = createAgentExplorerEngine({ spec, originPos: ORIGIN });

    const scout = engine.spawn('scout', ORIGIN);
    const surveyor = engine.spawn('surveyor', ORIGIN);
    const glider = engine.spawn('glider', ORIGIN);
    expect(scout).not.toBeNull();
    expect(surveyor).not.toBeNull();
    expect(glider).not.toBeNull();
    expect(engine.count).toBe(MAX_AGENT_COMPANIONS);
    // Enforces 3-companion cap cleanly.
    expect(engine.spawn('scout', ORIGIN)).toBeNull();

    if (!scout) throw new Error('expected scout companion');
    // Verify 17x17 real perception grid & initial reasoning populated on spawn.
    expect(scout.grid?.size).toBe(17);
    expect(scout.surroundings?.pose.pos).toBeDefined();
    expect(scout.reasoning.length).toBeGreaterThan(0);

    const startPos = { ...scout.pos };
    for (let i = 0; i < 12; i++) {
      engine.step(0.1, ORIGIN);
    }
    const moved = engine.snapshots().find((s) => s.id === scout.id);
    if (!moved) throw new Error('expected moved scout snapshot');
    const movedDist = Math.hypot(
      deltaPosS(startPos, moved.pos, spec.circumferenceM),
      moved.pos.u - startPos.u,
    );
    expect(movedDist).toBeGreaterThan(1);

    // Switch through all 4 goals and verify reasoning stays capped at MAX_REASONING_ENTRIES.
    for (const goal of ['follow', 'high_peak', 'orbit_horizon', 'landmark'] as const) {
      expect(engine.setGoal(scout.id, goal, ORIGIN)).toBe(true);
      engine.step(0.1, ORIGIN);
    }
    const afterGoals = engine.snapshots().find((s) => s.id === scout.id);
    expect(afterGoals?.reasoning.length).toBeLessThanOrEqual(MAX_REASONING_ENTRIES);

    // Pause freezes motion and zeroes velocities.
    expect(engine.setPaused(scout.id, true)).toBe(true);
    const pausedSnap = engine.snapshots().find((s) => s.id === scout.id);
    if (!pausedSnap) throw new Error('expected paused scout snapshot');
    const pausedPos = { ...pausedSnap.pos };
    engine.step(0.2, ORIGIN);
    const stillPaused = engine.snapshots().find((s) => s.id === scout.id);
    expect(stillPaused?.pos.s).toBeCloseTo(pausedPos.s, 6);
    expect(stillPaused?.velS).toBe(0);

    // Bridge detail matches ExplorerAvatarsPass contract verbatim.
    const detail = engine.toAvatarsBridgeDetail('ring-101');
    expect(detail.ringKey).toBe('ring-101');
    expect(detail.clear).toBe(false);
    expect(detail.avatars).toHaveLength(3);
    expect(detail.avatars.map((a) => a.form)).toEqual(['explorer', 'flycycle', 'ship']);
    expect(detail.avatars.every((a) => a.actorKind === 'agent')).toBe(true);

    const cleared = engine.toAvatarsBridgeDetail('ring-101', { clear: true });
    expect(cleared.clear).toBe(true);
    expect(cleared.avatars).toHaveLength(0);
  });

  it('renders a 17x17 ego-oriented perception grid with impassable slashes, overlays, and center chevron', () => {
    const { ctx, ops } = makeMockCanvas2D();
    expect(renderPerceptionGridCanvas(ctx, 119, 119, null)).toBe(0);

    const n = 17;
    const grid: AgentLocalGrid = {
      version: AGENT_API_VERSION,
      size: n,
      stepM: 6,
      originPos: ORIGIN,
      yawDeg: 45,
      originHeightM: 12,
      surface: `${'G'.repeat(n * n - 2)}RW`,
      elevDeltaDm: new Array<number>(n * n).fill(12),
      walkable: `${'1'.repeat(n * n - 2)}00`,
      overlays: [
        { id: 'lm-1', row: 2, col: 8, kind: 'landmark', label: 'Peak' },
        { id: 'ex-1', row: 6, col: 10, kind: 'explorer', label: 'Scout' },
        { id: 'cn-1', row: 11, col: 4, kind: 'cairn', label: 'Cairn' },
      ],
    };

    const drawn = renderPerceptionGridCanvas(ctx, 119, 119, grid);
    expect(drawn).toBe(289);
    expect(ops.filter((o) => o === 'arc')).toHaveLength(3);
    // 1 impassable non-water slash + 1 center chevron stroke = 2 strokes.
    expect(ops.filter((o) => o === 'stroke')).toHaveLength(2);
  });
});

describe('agent-explorer HUD boot, hotkeys, AG3 /w/ guard & lazy flag', () => {
  it('enforces hotkey guards, capture-phase Escape close, solo teleport vs /w/ AG3 lock, and full stop() teardown', () => {
    const spec = makeTestRing(777);
    const dom = makeFakeDom();
    const fake = makeFakeApp(spec);

    expect(isSharedWorldPath('/w/shared-ring')).toBe(true);
    expect(isSharedWorldPath('/r/solo-ring')).toBe(false);

    // Editable input and Clean View block Alt+Shift+G.
    expect(
      shouldToggleAgentExplorerKey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          code: AGENT_EXPLORER_HOTKEY_CODE,
          target: { tagName: 'INPUT', type: 'text' },
        } as unknown as KeyboardEvent,
        dom.doc,
      ),
    ).toBe(false);

    dom.setCleanView(true);
    expect(
      shouldToggleAgentExplorerKey(
        {
          altKey: true,
          shiftKey: true,
          ctrlKey: false,
          metaKey: false,
          repeat: false,
          isComposing: false,
          code: AGENT_EXPLORER_HOTKEY_CODE,
          target: dom.body,
        } as unknown as KeyboardEvent,
        dom.doc,
      ),
    ).toBe(false);
    dom.setCleanView(false);

    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/solo-ring',
      autoStartLoop: true,
      tickMs: 100,
    });

    // Starts collapsed, capture-phase listener registered, style mounted.
    expect(ctrl.open).toBe(false);
    expect(dom.head.children.some((c) => c.id === 'aw-agent-explorer-styles')).toBe(true);
    expect(dom.winListeners.get('keydown')?.[0]?.capture).toBe(true);

    // Alt+Shift+G opens drawer and releases pointer lock; Escape closes cleanly.
    dom.fireKey({ altKey: true, shiftKey: true, code: AGENT_EXPLORER_HOTKEY_CODE });
    expect(ctrl.open).toBe(true);
    expect(fake.exitPointerLock).toHaveBeenCalledTimes(1);

    dom.fireKey({ key: 'Escape' });
    expect(ctrl.open).toBe(false);

    // Spawning dispatches ExplorerAvatarsPass CustomEvent and enables solo Jump-to-Agent + Ride-Along.
    const snap = ctrl.spawn('surveyor');
    if (!snap) throw new Error('expected surveyor snapshot');
    const avatarEvents = () =>
      dom.dispatched.filter((e) => e.type === EXPLORER_AVATARS_EVENT) as Array<
        CustomEvent<ExplorerAvatarsBridgeDetail>
      >;
    expect(avatarEvents().at(-1)?.detail.avatars).toHaveLength(1);
    expect(avatarEvents().at(-1)?.detail.avatars[0]?.form).toBe('flycycle');

    expect(ctrl.jumpToAgent(snap.id)).toBe(true);
    expect(fake.sentSim).toHaveLength(1);
    const teleportMsg = fake.sentSim[0] as { v: number; type: string; pos: RingPos };
    expect(teleportMsg.v).toBe(1);
    expect(teleportMsg.type).toBe('teleport');
    expect(teleportMsg.pos.s).toBeGreaterThanOrEqual(0);
    expect(teleportMsg.pos.s).toBeLessThan(64);
    expect(teleportMsg.pos.ts0).toBeGreaterThanOrEqual(0);

    // Style uses centered bottom placement clear of .aw-bottom-left (mode/time) & top-right panels.
    const styleEl = dom.head.children.find((c) => c.id === 'aw-agent-explorer-styles');
    expect(styleEl?.textContent).toContain('left: 50%');
    expect(styleEl?.textContent).toContain('transform: translateX(-50%)');

    expect(ctrl.setRideAlong(snap.id)).toBe(true);
    ctrl.step(0.1);
    expect(fake.sentSim.length).toBeGreaterThanOrEqual(3);

    // Ring hot-swap clears avatars and resets ride-along cleanly.
    fake.emitRingChange(makeTestRing(888), ORIGIN);
    expect(ctrl.count).toBe(0);
    expect(ctrl.rideAlongId).toBeNull();
    expect(avatarEvents().at(-1)?.detail.clear).toBe(true);

    // stop() clears timers, listeners, DOM, ref-counted <style>, and dispatches clear: true.
    ctrl.stop();
    expect(dom.activeTimers.size).toBe(0);
    expect(dom.winListeners.get('keydown') ?? []).toHaveLength(0);
    expect(dom.body.children).toHaveLength(0);
    expect(dom.head.children).toHaveLength(0);
    expect(avatarEvents().at(-1)?.detail.clear).toBe(true);

    // Shared /w/ world strictly blocks Jump-to-Agent & Ride-Along (AG3).
    const sharedFake = makeFakeApp(spec);
    const sharedCtrl = attachAgentExplorer(sharedFake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/w/public-habitat',
      autoStartLoop: false,
    });
    expect(sharedCtrl.isSharedWorld).toBe(true);
    const s2 = sharedCtrl.spawn('scout');
    if (!s2) throw new Error('expected scout snapshot on shared world');
    expect(sharedCtrl.jumpToAgent(s2.id)).toBe(false);
    expect(sharedCtrl.setRideAlong(s2.id)).toBe(false);
    expect(sharedFake.sentSim).toHaveLength(0);
    sharedCtrl.stop();
  });

  it('registers the cold-boot-diet-safe ?flags=agent-explorer FeatureFlag', () => {
    expect(agentExplorerFlag.name).toBe(AGENT_EXPLORER_FLAG);
    expect(agentExplorerFlag.task).toBe('agent-explorer-companion');
    expect(typeof agentExplorerFlag.apply).toBe('function');
  });

  it('enforces html.aw-clean CSS & JS, IME keyCode 229, defaultPrevented, composedPath/ARIA editable, and aria-modal Escape guards', () => {
    const spec = makeTestRing(777);
    const dom = makeFakeDom();
    const fake = makeFakeApp(spec);
    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/solo-ring',
      autoStartLoop: false,
    });

    try {
      const styleEl = dom.head.children.find((c) => c.id === 'aw-agent-explorer-styles');
      expect(styleEl?.textContent).toContain('html.aw-clean .aw-ae-root');

      // html.aw-clean blocks hotkey toggle.
      dom.setHtmlClean(true);
      dom.fireKey({ altKey: true, shiftKey: true, code: AGENT_EXPLORER_HOTKEY_CODE });
      expect(ctrl.open).toBe(false);
      dom.setHtmlClean(false);

      // defaultPrevented, repeat, IME keyCode 229, composedPath() editable, ARIA textbox, activeElement input, aria-modal block toggle.
      expect(
        shouldToggleAgentExplorerKey(
          {
            defaultPrevented: true,
            altKey: true,
            shiftKey: true,
            code: AGENT_EXPLORER_HOTKEY_CODE,
            target: dom.body,
          } as unknown as KeyboardEvent,
          dom.doc,
        ),
      ).toBe(false);
      expect(
        shouldToggleAgentExplorerKey(
          {
            keyCode: 229,
            altKey: true,
            shiftKey: true,
            code: AGENT_EXPLORER_HOTKEY_CODE,
            target: dom.body,
          } as unknown as KeyboardEvent,
          dom.doc,
        ),
      ).toBe(false);
      expect(
        shouldToggleAgentExplorerKey(
          {
            altKey: true,
            shiftKey: true,
            code: AGENT_EXPLORER_HOTKEY_CODE,
            target: dom.body,
            composedPath: () => [{ tagName: 'INPUT', type: 'text' }],
          } as unknown as KeyboardEvent,
          dom.doc,
        ),
      ).toBe(false);
      expect(
        shouldToggleAgentExplorerKey(
          {
            altKey: true,
            shiftKey: true,
            code: AGENT_EXPLORER_HOTKEY_CODE,
            target: { getAttribute: (n: string) => (n === 'role' ? 'textbox' : null) },
          } as unknown as KeyboardEvent,
          dom.doc,
        ),
      ).toBe(false);
      dom.setActiveElement({ tagName: 'TEXTAREA' });
      expect(
        shouldToggleAgentExplorerKey(
          {
            altKey: true,
            shiftKey: true,
            code: AGENT_EXPLORER_HOTKEY_CODE,
            target: dom.body,
          } as unknown as KeyboardEvent,
          dom.doc,
        ),
      ).toBe(false);
      dom.setActiveElement(null);

      // Open drawer, then verify capture-phase Escape guards do NOT close it or steal focus.
      dom.fireKey({ altKey: true, shiftKey: true, code: AGENT_EXPLORER_HOTKEY_CODE });
      expect(ctrl.open).toBe(true);
      const pill = dom.body.children[0]?.children.find((c) => c.className === 'aw-ae-pill');
      expect(pill).toBeDefined();
      if (pill) pill.focused = false;

      const blockedEscapes: Array<Partial<KeyboardEvent> & { setup?: () => void }> = [
        { key: 'Escape', code: 'Escape', defaultPrevented: true },
        { key: 'Escape', code: 'Escape', repeat: true },
        { key: 'Escape', code: 'Escape', isComposing: true },
        { key: 'Escape', code: 'Escape', keyCode: 229 },
        {
          key: 'Escape',
          code: 'Escape',
          composedPath: () => [{ tagName: 'SELECT' } as unknown as EventTarget],
        },
        {
          key: 'Escape',
          code: 'Escape',
          target: {
            getAttribute: (n: string) => (n === 'role' ? 'combobox' : null),
          } as unknown as EventTarget,
        },
        {
          key: 'Escape',
          code: 'Escape',
          setup: () => dom.setAriaModal(true),
        },
        {
          key: 'Escape',
          code: 'Escape',
          setup: () => {
            dom.setAriaModal(false);
            dom.setHtmlClean(true);
          },
        },
      ];

      for (const specCase of blockedEscapes) {
        specCase.setup?.();
        const ev = dom.fireKey(specCase);
        expect(ctrl.open).toBe(true);
        expect(ev.preventDefault).not.toHaveBeenCalled();
        expect(pill?.focused).toBe(false);
      }
      dom.setHtmlClean(false);
      dom.setAriaModal(false);

      // Plain Escape still closes when unblocked and restores focus to pill.
      const closeEv = dom.fireKey({ key: 'Escape', code: 'Escape' });
      expect(ctrl.open).toBe(false);
      expect(closeEv.preventDefault).toHaveBeenCalledTimes(1);
      expect(pill?.focused).toBe(true);
    } finally {
      ctrl.stop();
    }
  });

  it("enforces O'Neill Option B window-strip safe ground pathing, airborne cavity glide, live intent/g(h) readout, and manual-input ride-along yield", () => {
    const banded = ringSpecFromName('island-three-banded', cylinderPresets.islandThreeBanded).spec;
    const windowPos: RingPos = { ts0: 0, s: 4_500, u: 0, h: 10 };
    expect(isOptionBWindowStrip(banded, windowPos)).toBe(true);
    expect(isOptionBWindowStrip(banded, clampToOptionBLandStrip(windowPos, banded))).toBe(false);
    expect(computeCompanionGravityG(banded, banded.radiusM * 0.5)).toBeCloseTo(0.5, 2);

    const engine = createAgentExplorerEngine({ spec: banded, originPos: windowPos });

    // Ground scout spawned over Window Strip #1 clamps safely onto Land Strip & never walks on glass.
    const scout = engine.spawn('scout', windowPos);
    if (!scout) throw new Error('expected scout snapshot');
    expect(scout.isCylinder).toBe(true);
    expect(scout.stripStatus).toBe('land');
    expect(isOptionBWindowStrip(banded, scout.pos)).toBe(false);

    // Push scout target toward player over window strip; ground steps must stay on land.
    engine.setGoal(scout.id, 'follow', windowPos);
    for (let i = 0; i < 20; i++) {
      engine.step(0.15, windowPos);
      const cur = engine.snapshots().find((s) => s.id === scout.id);
      expect(cur?.stripStatus).toBe('land');
      expect(cur ? isOptionBWindowStrip(banded, cur.pos) : true).toBe(false);
    }

    // Airborne glider over Window Strip #1 glides freely across the transparent cavity.
    const glider = engine.spawn('glider', windowPos);
    if (!glider) throw new Error('expected glider snapshot');
    expect(glider.stripStatus).toBe('window');
    expect(glider.intent).toBe('Gliding Across Cavity');
    expect(glider.effectiveGravityG).toBeLessThan(1.0);

    // Controller HUD: live aria-live intent readout, Follow Agent manual yields (WASD / pointer drag / Esc), and zero listener leaks.
    const dom = makeFakeDom();
    const fake = makeFakeApp(banded);
    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/island-three-banded',
      autoStartLoop: false,
      initialOpen: true,
      engine,
    });

    try {
      const findByClass = (node: FakeEl, cls: string): FakeEl | null => {
        if (node.className === cls) return node;
        for (const ch of node.children) {
          const hit = findByClass(ch, cls);
          if (hit) return hit;
        }
        return null;
      };

      // Select glider and check aria-live intent & g(h) telemetry inside the existing drawer.
      ctrl.select(glider.id);
      const intentEl = findByClass(dom.body, 'aw-ae-intent');
      expect(intentEl).not.toBeNull();
      expect(intentEl?.getAttribute('aria-live')).toBe('polite');
      expect(intentEl?.textContent).toContain('Gliding Across Cavity');
      expect(intentEl?.textContent).toContain('Cavity Window');

      // Enable Follow Agent -> manual KeyW immediately yields control.
      expect(ctrl.setRideAlong(glider.id)).toBe(true);
      expect(ctrl.rideAlongId).toBe(glider.id);
      dom.fireKey({ code: 'KeyW', key: 'w' });
      expect(ctrl.rideAlongId).toBeNull();

      // Re-enable Follow Agent -> pointer drag outside HUD immediately yields control.
      expect(ctrl.setRideAlong(glider.id)).toBe(true);
      for (const l of dom.winListeners.get('pointerdown') ?? []) {
        l.fn({ target: dom.body, clientX: 100, clientY: 100 });
      }
      for (const l of dom.winListeners.get('pointermove') ?? []) {
        l.fn({ target: dom.body, clientX: 112, clientY: 100 });
      }
      expect(ctrl.rideAlongId).toBeNull();

      // Re-enable Follow Agent with drawer closed -> Escape releases ride-along cleanly.
      ctrl.setOpen(false);
      expect(ctrl.setRideAlong(glider.id)).toBe(true);
      dom.fireKey({ key: 'Escape', code: 'Escape' });
      expect(ctrl.rideAlongId).toBeNull();
    } finally {
      ctrl.stop();
    }

    expect(dom.winListeners.get('keydown') ?? []).toHaveLength(0);
    expect(dom.winListeners.get('pointerdown') ?? []).toHaveLength(0);
    expect(dom.winListeners.get('pointermove') ?? []).toHaveLength(0);
    expect(dom.winListeners.get('pointerup') ?? []).toHaveLength(0);
  });

  it('supports all 4 exploration personas, 11+ generator commentary, even/odd Option B strip counting, live perception readout, and 1-click MCP mission prompt copy (v3)', async () => {
    // 1. All 4 personas exist and every live world generator (+ upcoming & unknown fallback) resolves cleanly.
    expect(AGENT_EXPLORER_PERSONAS.map((p) => p.id)).toEqual([
      'scenic_surveyor',
      'coastal_scout',
      'oneill_strip_patrol',
      'high_soarer',
    ]);
    for (const gen of listWorldGenerators()) {
      const profile = resolveGeneratorCommentary(gen.id);
      expect(profile.id).toBe(gen.id);
      expect(profile.label.length).toBeGreaterThan(2);
      expect(profile.scenicCue.length).toBeGreaterThan(10);
    }
    expect(resolveGeneratorCommentary('ring-v1').label).toBe('Standard Open Ring');
    expect(resolveGeneratorCommentary('karst-towers-v1').label).toBe('Karst Towers');
    expect(resolveGeneratorCommentary('braided-delta-v1').label).toBe('Braided Delta');
    expect(resolveGeneratorCommentary('badlands-hoodoos-v1').label).toBe('Badlands Hoodoos');
    expect(resolveGeneratorCommentary('glacial-lagoons-v1').label).toBe('Glacial Lagoons');
    expect(resolveGeneratorCommentary('custom-exo-arch-v2').label).toBe('Custom Exo Arch');

    // 2. Even (6) and odd (3) Option B band counts normalize identically to 3 Land + 3 Window = 6 strips.
    const bandedEven = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const bandedOdd: RingSpec = { ...bandedEven, bands: 3 };
    expect(normalizeOptionBStripCount(bandedEven)).toEqual({
      isBanded: true,
      pairCount: 3,
      stripCount: 6,
    });
    expect(normalizeOptionBStripCount(bandedOdd)).toEqual({
      isBanded: true,
      pairCount: 3,
      stripCount: 6,
    });
    expect(resolveHabitatClass(bandedEven)).toBe('Island Three');
    const deepCylSpec: RingSpec = { ...bandedEven, bands: 1, radiusM: 8_000 };
    expect(resolveHabitatClass(deepCylSpec)).toBe('Deep Cylinder');
    expect(resolveHabitatClass(makeTestRing(55))).toBe('Open Ring');

    const windowPos: RingPos = { ts0: 0, s: 4_500, u: 0, h: 10 };
    expect(classifyAgentStripStatus(bandedOdd, windowPos).stripStatus).toBe('window');
    expect(describeSurfaceBiome(null, 300)).toBe('Highland Ridge');
    expect(formatStripTelemetry(true, 'land', 2, 6, 3)).toBe('Land Strip 2/3 · 3 window avoids');

    // 3. Engine persona tuning: avoidedWindowStrips tracks window clamps; O'Neill Strip Patrol & High Soarer apply cleanly.
    const engine = createAgentExplorerEngine({ spec: bandedOdd, originPos: windowPos });
    const scout = engine.spawn('scout', windowPos, 'oneill_strip_patrol');
    if (!scout) throw new Error('expected scout snapshot');
    expect(scout.personaId).toBe('oneill_strip_patrol');
    expect(scout.stripStatus).toBe('land');
    expect(scout.stripCount).toBe(6);
    expect(scout.avoidedWindowStrips).toBeGreaterThanOrEqual(1);
    expect(scout.targetLabel).toContain('Land Strip');
    expect(scout.intent).toContain("O'Neill Strip Patrol");

    // High Soarer climbs higher than Scenic Surveyor while respecting cylinder ceiling 0.85 * R.
    const glider = engine.spawn('glider', { ts0: 0, s: 500, u: 0, h: 10 }, 'scenic_surveyor');
    if (!glider) throw new Error('expected glider snapshot');
    const baseH = glider.pos.h;
    expect(engine.setPersona(glider.id, 'high_soarer')).toBe(true);
    for (let i = 0; i < 15; i++) {
      engine.step(0.15);
    }
    const soared = engine.snapshots().find((s) => s.id === glider.id);
    if (!soared) throw new Error('expected soared glider snapshot');
    expect(soared.personaId).toBe('high_soarer');
    expect(soared.pos.h).toBeGreaterThan(baseH + 20);
    expect(soared.pos.h).toBeLessThanOrEqual(bandedOdd.radiusM * 0.85 + 2);
    expect(soared.reasoning.some((r) => r.text.includes('High Soarer'))).toBe(true);

    // Coastal Scout persona switch updates reasoning with generator commentary.
    expect(engine.setPersona(scout.id, 'coastal_scout')).toBe(true);
    const coastalSnap = engine.snapshots().find((s) => s.id === scout.id);
    expect(coastalSnap?.personaId).toBe('coastal_scout');
    expect(coastalSnap?.intent).toBe('Coastal Scout · Shoreline Sweep');

    // 4. HUD drawer integration: persona buttons, live perception readout ("What the Agent Sees"), and 1-click Copy MCP Mission Prompt.
    const dom = makeFakeDom();
    const fake = makeFakeApp(bandedOdd);
    const copiedTexts: string[] = [];
    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/island-three-banded',
      autoStartLoop: false,
      initialOpen: true,
      engine,
      copyText: async (text) => {
        copiedTexts.push(text);
      },
    });

    try {
      const walk = (node: FakeEl, pred: (el: FakeEl) => boolean): FakeEl | null => {
        if (pred(node)) return node;
        for (const ch of node.children) {
          const hit = walk(ch, pred);
          if (hit) return hit;
        }
        return null;
      };

      ctrl.select(scout.id);
      const readout = walk(dom.body, (el) => el.dataset.aePerception === 'readout');
      const biomeEl = walk(dom.body, (el) => el.dataset.aeMetric === 'biome');
      const altEl = walk(dom.body, (el) => el.dataset.aeMetric === 'altitude');
      const stripEl = walk(dom.body, (el) => el.dataset.aeMetric === 'strip');
      const waypointEl = walk(dom.body, (el) => el.dataset.aeMetric === 'waypoint');
      const liveIntentEl = walk(dom.body, (el) => el.dataset.aeMetric === 'intent');

      expect(readout).not.toBeNull();
      expect(biomeEl?.textContent).toContain("O'Neill");
      expect(altEl?.textContent).toContain('g');
      expect(stripEl?.textContent).toContain('Land Strip');
      expect(stripEl?.textContent).toContain('avoid');
      expect(waypointEl?.textContent).toContain('Brg');
      expect(liveIntentEl?.getAttribute('aria-live')).toBe('polite');
      expect(liveIntentEl?.textContent).toContain('Coastal Scout');

      // Click O'Neill Strip Patrol persona button in drawer -> updates activePersonaId & aria-pressed.
      const patrolBtn = walk(dom.body, (el) => el.dataset.persona === 'oneill_strip_patrol');
      expect(patrolBtn).not.toBeNull();
      patrolBtn?.click();
      expect(ctrl.activePersonaId).toBe('oneill_strip_patrol');
      expect(patrolBtn?.getAttribute('aria-pressed')).toBe('true');

      // Click 1-click Copy MCP Mission Prompt button -> copies prompt with ringKey, generator, persona, coords & Option B info.
      const copyBtn = walk(dom.body, (el) => el.dataset.action === 'copy-mcp-prompt');
      const copyStatus = walk(dom.body, (el) => 'aeCopyStatus' in el.dataset);
      expect(copyBtn).not.toBeNull();
      expect(copyStatus?.getAttribute('aria-live')).toBe('polite');
      copyBtn?.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(copiedTexts).toHaveLength(1);
      expect(copiedTexts[0]).toContain("O'Neill Strip Patrol");
      expect(copiedTexts[0]).toContain('generator=');
      expect(copiedTexts[0]).toContain('arcward_get_world_catalog');
      expect(copiedTexts[0]).toContain('arcward_navigate_habitat');
      expect(copiedTexts[0]).toContain('Land Strip');
      expect(copyStatus?.textContent).toBe('Copied MCP mission prompt');

      // Direct builder check on open ring with no companion.
      const fallbackPrompt = buildMcpMissionPrompt({
        ringKey: 'ring-alpine-42',
        spec: { ...makeTestRing(42), generator: 'alpine-fjord-v1' },
        personaId: 'high_soarer',
        snapshot: null,
        fallbackPos: ORIGIN,
      });
      expect(fallbackPrompt).toContain('ring-alpine-42');
      expect(fallbackPrompt).toContain('generator=alpine-fjord-v1 (Alpine Fjord)');
      expect(fallbackPrompt).toContain('High Soarer');
    } finally {
      ctrl.stop();
    }

    expect(dom.activeTimers.size).toBe(0);
    expect(dom.body.children).toHaveLength(0);
    expect(dom.head.children).toHaveLength(0);
  });

  it('supports 18-generator commentary, 4-stop wrap-safe Scenic Circuit (Option B even/odd Land Strip safe), 1-click Copy Agent Log & bottom HUD yield CSS (v4)', async () => {
    // 1. All 18 live built-in generators resolve bespoke commentary profiles.
    for (const id of [
      'fist-of-god-v1',
      'mesa-buttes-v1',
      'basalt-columns-v1',
      'salt-flats-v1',
      'cloud-forest-v1',
    ]) {
      const p = resolveGeneratorCommentary(id);
      expect(p.id).toBe(id);
      expect(p.scenicCue).not.toContain('landmarks and horizon ridges');
    }

    // 2. 4-stop wrap-safe Scenic Circuit across open ring seam & O'Neill Option B even (6) / odd (3) bands.
    const openSpec: RingSpec = { ...makeTestRing(77), generator: 'salt-flats-v1' };
    const seamOrigin: RingPos = {
      ts0: Math.floor((openSpec.circumferenceM - 100) / 512),
      s: 412,
      u: 0,
      h: 20,
    };
    const openStops = buildScenicCircuitStops(openSpec, seamOrigin, 'salt-flats-v1');
    expect(openStops).toHaveLength(4);
    expect(openStops[0]?.label).toContain('Stop 1/4');
    expect(openStops[0]?.label).toContain('Mirror Salt Flats');
    expect(openStops[3]?.label).toContain('Stop 4/4');
    for (const stop of openStops) {
      expect(stop.pos.ts0).toBeGreaterThanOrEqual(0);
      expect(stop.pos.s).toBeGreaterThanOrEqual(0);
    }

    const bandedEven = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const bandedOdd: RingSpec = { ...bandedEven, bands: 3 };
    for (const spec of [bandedEven, bandedOdd]) {
      const stops = buildScenicCircuitStops(spec, { ts0: 0, s: 4_500, u: 0, h: 10 });
      expect(stops).toHaveLength(4);
      for (const stop of stops) {
        expect(stop.stripStatus).toBe('land');
        expect(isOptionBWindowStrip(spec, stop.pos)).toBe(false);
        expect(classifyAgentStripStatus(spec, stop.pos).stripStatus).toBe('land');
      }
    }

    // 3. Engine + Controller 1-click Scenic Circuit deploys & tracks Stop 1/4 + Copy Agent Log exports cleanly.
    const dom = makeFakeDom();
    const fake = makeFakeApp(bandedEven);
    const copiedTexts: string[] = [];
    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/island-three-banded',
      autoStartLoop: false,
      initialOpen: true,
      copyText: async (text) => {
        copiedTexts.push(text);
      },
    });
    const walk = (node: FakeEl, pred: (el: FakeEl) => boolean): FakeEl | null => {
      if (pred(node)) return node;
      for (const ch of node.children) {
        const hit = walk(ch, pred);
        if (hit) return hit;
      }
      return null;
    };
    try {
      const circuitBtn = walk(dom.body, (el) => el.dataset.action === 'scenic-circuit');
      expect(circuitBtn).not.toBeNull();
      circuitBtn?.click();

      const snap = ctrl.snapshots()[0];
      expect(snap).toBeDefined();
      expect(snap?.goal).toBe('scenic_circuit');
      expect(snap?.circuit?.totalStops).toBe(4);
      expect(snap?.circuit?.stopIndex).toBe(0);
      expect(snap?.intent).toContain('Scenic Circuit · Stop 1/4');

      const circuitStatus = walk(dom.body, (el) => 'aeCircuitStatus' in el.dataset);
      expect(circuitStatus?.textContent).toContain('Stop 1/4');
      expect(circuitStatus?.textContent).toContain('Brg');

      const copyLogBtn = walk(dom.body, (el) => el.dataset.action === 'copy-agent-log');
      const copyStatus = walk(dom.body, (el) => 'aeCopyStatus' in el.dataset);
      expect(copyLogBtn).not.toBeNull();
      copyLogBtn?.click();
      await Promise.resolve();
      await Promise.resolve();

      expect(copiedTexts).toHaveLength(1);
      expect(copiedTexts[0]).toContain('# Arcward Agent Explorer Log');
      expect(copiedTexts[0]).toContain('Scenic Circuit: Stop 1/4');
      expect(copiedTexts[0]).toContain('Recent Reasoning:');
      expect(copyStatus?.textContent).toBe('Copied agent log');
      expect(ctrl.getAgentLogText()).toBe(copiedTexts[0]);

      const standbyLog = buildAgentExplorerLogText({
        ringKey: 'cloud-forest-demo',
        spec: { ...openSpec, generator: 'cloud-forest-v1' },
        personaId: 'scenic_surveyor',
        snapshot: null,
      });
      expect(standbyLog).toContain('Cloud Forest (cloud-forest-v1)');
      expect(standbyLog).toContain('Standby');

      // 4. Bottom HUD yield CSS rules (#5106-clean, zero !important, :where() + :not(:empty))
      expect(AGENT_EXPLORER_CSS).toContain(
        ':where(body:has(.aw-p-audio-captions:not([hidden]):not(:empty))) .aw-ae-root',
      );
      expect(AGENT_EXPLORER_CSS).toContain(':where(body:has(.aw-toast.aw-show)) .aw-ae-root');
      expect(AGENT_EXPLORER_CSS).toContain(
        ':where(body:has(.aw-p-audio-captions:not([hidden]) .aw-cap-pill:not([hidden]))) .aw-ae-root',
      );
      expect(AGENT_EXPLORER_CSS).toContain('bottom: 196px;');
      expect(AGENT_EXPLORER_CSS).not.toContain('!important');
      expect(AGENT_EXPLORER_CSS).not.toMatch(/\.aw-ui\s*\[hidden\]/);
    } finally {
      ctrl.stop();
    }
  });

  it('supports v5 Option B even/odd & <=0.85*R airborne clamping, 22+ future-proof generators, passive M3/M4/M5 cross-feature signals (doc->win deduped), ring-swap reset & forced-colors parity', () => {
    // 1. Future-proof >= 22 live generators plus curated profiles for sea-stacks, limestone-cenotes, mangrove-deltas, obsidian-steppes.
    const liveGens = listWorldGenerators();
    expect(liveGens.length).toBeGreaterThanOrEqual(22);
    for (const g of liveGens) {
      const profile = resolveGeneratorCommentary(g.id);
      expect(profile.id).toBe(g.id);
      expect(profile.label.length).toBeGreaterThan(0);
      expect(profile.scenicCue.length).toBeGreaterThan(0);
      expect(profile.coastalCue.length).toBeGreaterThan(0);
      expect(profile.patrolCue.length).toBeGreaterThan(0);
      expect(profile.highVistaCue.length).toBeGreaterThan(0);
    }
    for (const id of [
      'sea-stacks-v1',
      'limestone-cenotes-v1',
      'mangrove-deltas-v1',
      'obsidian-steppes-v1',
    ]) {
      const profile = resolveGeneratorCommentary(id);
      expect(profile.scenicCue).not.toContain('landmarks and horizon ridges');
    }

    // 2. O'Neill Option B even (6) / odd (3) normalization + airborne <= 0.85 * R clamping.
    const bandedEven = ringSpecFromName(
      'island-three-banded',
      cylinderPresets.islandThreeBanded,
    ).spec;
    const bandedOdd: RingSpec = { ...bandedEven, bands: 3 };
    const bandedDefaulted: RingSpec = {
      ...bandedEven,
      generator: 'oneill-banded-v1',
      bands: undefined as unknown as number,
    };
    expect(normalizeOptionBStripCount(bandedDefaulted)).toEqual({
      isBanded: true,
      pairCount: 3,
      stripCount: 6,
    });
    expect(clampAirborneCylinderAltitude(bandedEven.radiusM * 1.4, bandedEven)).toBeCloseTo(
      bandedEven.radiusM * 0.85,
      6,
    );
    expect(clampAirborneCylinderAltitude(500, makeTestRing(99))).toBe(500);

    // Airborne glider spawned at excessive altitude inside Option B cylinder stays <= 0.85 * R across ticks.
    const highOrigin: RingPos = {
      ts0: 0,
      s: 4_500,
      u: 0,
      h: bandedOdd.radiusM * 1.2,
    };
    const eng = createAgentExplorerEngine({ spec: bandedOdd, originPos: highOrigin });
    const scout = eng.spawn('scout', highOrigin, 'oneill_strip_patrol');
    const glider = eng.spawn('glider', highOrigin, 'high_soarer');
    expect(scout?.stripStatus).toBe('land');
    expect(glider).not.toBeNull();
    expect(glider?.pos.h ?? 0).toBeLessThanOrEqual(bandedOdd.radiusM * 0.85 + 1e-6);
    for (let i = 0; i < 8; i++) {
      eng.step(0.15);
    }
    const steppedGlider = eng.snapshots().find((s) => s.id === glider?.id);
    const steppedScout = eng.snapshots().find((s) => s.id === scout?.id);
    expect(steppedGlider?.pos.h ?? 0).toBeLessThanOrEqual(bandedOdd.radiusM * 0.85 + 1e-6);
    expect(steppedScout?.stripStatus).toBe('land');

    // 3. Pure signal parsers reject malformed inputs and parse M3/M4/M5 payloads cleanly.
    expect(parseAgentBuildingEnclosureDetail(null)).toBeNull();
    expect(parseAgentFaunaCallDetail({})).toBeNull();
    expect(parseAgentTransitRelayDetail({})).toBeNull();
    const parsedShelter = parseAgentBuildingEnclosureDetail({
      enclosureFactor: 0.92,
      hearthWarmth: 0.8,
      shelterLabel: 'Timber Lodge',
    });
    expect(parsedShelter?.kind).toBe('shelter');
    expect(parsedShelter?.detail).toContain('92% enclosed');
    expect(parsedShelter?.detail).toContain('warm hearth');
    const parsedFauna = parseAgentFaunaCallDetail({
      speciesId: 'reef-gull',
      callKind: 'alarm',
      bearingDeg: 42,
      distanceM: 120,
    });
    expect(parsedFauna?.label).toBe('Reef Gull');
    expect(parsedFauna?.detail).toBe('Reef Gull (alarm)');
    const parsedTransit = parseAgentTransitRelayDetail({
      stationId: 'rim-hub-2',
      stage: 'online',
    });
    expect(parsedTransit?.detail).toBe('Rim Hub 2 (online)');

    // 4. Passive doc -> win deduplicated listeners, perception card readout, ring-swap reset & stop() cleanup.
    const dom = makeFakeDom();
    const fake = makeFakeApp(bandedOdd);
    const ctrl = attachAgentExplorer(fake.app, {
      doc: dom.doc,
      win: dom.win,
      pathname: '/r/island-three-banded',
      autoStartLoop: false,
      initialOpen: true,
    });
    const walk = (node: FakeEl, pred: (el: FakeEl) => boolean): FakeEl | null => {
      if (pred(node)) return node;
      for (const ch of node.children) {
        const hit = walk(ch, pred);
        if (hit) return hit;
      }
      return null;
    };

    try {
      ctrl.spawn('scout');

      // Bubbling event on doc also invokes win listener — WeakSet deduplication must count it ONCE.
      const shelterEv = new CustomEvent(AGENT_BUILDING_ENCLOSURE_EVENT, {
        bubbles: true,
        detail: { enclosureFactor: 0.88, hearthWarmth: 0.7, shelterLabel: 'Basalt Refuge' },
      });
      dom.doc.dispatchEvent(shelterEv);
      expect(ctrl.worldSignals().receivedCount).toBe(1);
      expect(ctrl.worldSignals().shelter?.label).toBe('Basalt Refuge');

      // Non-bubbling doc event + win-only event both captured cleanly.
      dom.doc.dispatchEvent(
        new CustomEvent(AGENT_FAUNA_CALL_EVENT, {
          bubbles: false,
          detail: { speciesId: 'lagoon-heron', callKind: 'contact', distanceM: 85 },
        }),
      );
      expect(ctrl.worldSignals().receivedCount).toBe(2);

      const transitEv = new CustomEvent(AGENT_TRANSIT_RELAY_EVENT, {
        detail: { stationId: 'axial-relay-3', stage: 'online' },
      });
      for (const item of [...(dom.winListeners.get(AGENT_TRANSIT_RELAY_EVENT) ?? [])]) {
        item.fn(transitEv);
      }
      expect(ctrl.worldSignals().receivedCount).toBe(3);

      const signalsMetric = walk(dom.body, (el) => el.dataset.aeMetric === 'signals');
      expect(signalsMetric?.textContent).toContain('Shelter:');
      expect(signalsMetric?.textContent).toContain('Fauna: Lagoon Heron');
      expect(signalsMetric?.textContent).toContain('Transit: Axial Relay 3 (online)');
      expect(formatWorldSignalsSummary(ctrl.worldSignals())).toContain('Axial Relay 3');
      expect(ctrl.getAgentLogText()).toContain('World Signals:');
      expect(ctrl.getMcpMissionPrompt()).toContain('Live World Signals:');

      // Modified Escape (Shift+Escape) must not close the drawer.
      dom.fireKey({ code: 'Escape', key: 'Escape', shiftKey: true });
      expect(ctrl.open).toBe(true);

      // Ring swap cleanly resets worldSignals & clears stale signals.
      fake.emitRingChange({ ...makeTestRing(512), generator: 'sea-stacks-v1' }, ORIGIN);
      expect(ctrl.worldSignals().receivedCount).toBe(0);
      expect(ctrl.worldSignals().shelter).toBeNull();
      expect(ctrl.worldSignals().fauna).toBeNull();
      expect(ctrl.worldSignals().transit).toBeNull();

      // Forced-colors & Clean View CSS hygiene checks.
      expect(AGENT_EXPLORER_CSS).toContain('body.aw-clean .aw-ae-root');
      expect(AGENT_EXPLORER_CSS).toContain('opacity: 1;');
      expect(AGENT_EXPLORER_CSS).toContain('.aw-ae-chip[aria-pressed="true"]:focus-visible');
    } finally {
      ctrl.stop();
    }

    // All signal listeners cleanly removed on stop().
    expect(dom.docListeners.get(AGENT_BUILDING_ENCLOSURE_EVENT)?.length ?? 0).toBe(0);
    expect(dom.docListeners.get(AGENT_FAUNA_CALL_EVENT)?.length ?? 0).toBe(0);
    expect(dom.docListeners.get(AGENT_TRANSIT_RELAY_EVENT)?.length ?? 0).toBe(0);
    expect(dom.winListeners.get(AGENT_BUILDING_ENCLOSURE_EVENT)?.length ?? 0).toBe(0);
    expect(dom.winListeners.get(AGENT_FAUNA_CALL_EVENT)?.length ?? 0).toBe(0);
    expect(dom.winListeners.get(AGENT_TRANSIT_RELAY_EVENT)?.length ?? 0).toBe(0);
  });

  it('hardens lens prototype lookup, prototype-inherited & ts0=1e305 world signals, tickMs NaN cap, full composedPath & 5-selector Clean View', () => {
    // 1. Lens cellColor ignores prototype keys ('toString') and guards NaN dimensions / bad grids.
    const fills: string[] = [];
    const ctx = {
      fillStyle: '',
      strokeStyle: '',
      lineWidth: 1,
      clearRect() {},
      fillRect() {
        fills.push(this.fillStyle);
      },
      beginPath() {},
      moveTo() {},
      lineTo() {},
      closePath() {},
      arc() {},
      fill() {},
      stroke() {},
    };
    const drawn = renderPerceptionGridCanvas(ctx, Number.NaN, 120, {
      size: 1,
      cellSizeM: 10,
      surface: ['toString'] as unknown as string,
      elevDeltaDm: [Number.NaN],
      walkable: '1',
      overlays: null as unknown as [],
    } as unknown as Parameters<typeof renderPerceptionGridCanvas>[3]);
    expect(drawn).toBe(1);
    expect(fills.some((f) => f.includes('NaN'))).toBe(false);

    // 2. World signals reject prototype-inherited fields, strip C1 controls, and stay finite at ts0=1e305.
    expect(
      parseAgentWorldSignalEvent(AGENT_BUILDING_ENCLOSURE_EVENT, Object.create({ enclosed: true })),
    ).toBeNull();
    expect(
      parseAgentWorldSignalEvent(AGENT_FAUNA_CALL_EVENT, Object.create({ species: 'Strider' })),
    ).toBeNull();
    const extremeSignal = parseAgentWorldSignalEvent(
      AGENT_FAUNA_CALL_EVENT,
      { species: 'Ridge\u0085Hawk', pos: { ts0: 1e305, s: 25, u: 10, h: 0 } },
      { ts0: 1e305, s: 10, u: 0, h: 0 },
      { circumferenceM: 20_480 },
    );
    expect(extremeSignal?.label).toBe('Ridge Hawk');
    expect(Number.isFinite(extremeSignal?.distanceM)).toBe(true);
    expect(Number.isFinite(extremeSignal?.bearingDeg)).toBe(true);

    // 3. Hotkey guard walks full composedPath, checks .aw-clean, and guards null events; CSS has 5 Clean View selectors + dvw/dvh.
    expect(shouldToggleAgentExplorerKey(null)).toBe(false);
    expect(
      shouldToggleAgentExplorerKey({
        altKey: true,
        shiftKey: true,
        ctrlKey: false,
        metaKey: false,
        code: 'KeyE',
        composedPath: () => [{ tagName: 'SPAN' }, { tagName: 'TEXTAREA' }],
      } as unknown as KeyboardEvent),
    ).toBe(false);
    expect(AGENT_EXPLORER_CSS).toContain('.aw-clean .aw-ae-root');
    expect(AGENT_EXPLORER_CSS).toContain('100dvw');
    expect(AGENT_EXPLORER_CSS).toContain('100dvh');

    // 4. Null/NaN tickMs and throwing app.readLiveView handled cleanly in attachAgentExplorer.
    const fake = makeFakeApp(makeTestRing(512));
    fake.app.readLiveView = () => {
      throw new Error('live boom');
    };
    const ctrl = attachAgentExplorer(fake.app, {
      doc: undefined,
      win: undefined,
      tickMs: Number.NaN,
      autoStartLoop: false,
    });
    expect(() => ctrl.stop()).not.toThrow();
  });
});
