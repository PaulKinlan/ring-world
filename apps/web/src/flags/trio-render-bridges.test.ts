import type { RenderPass, RingSpec, WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { PHYSICAL_ARTIFACTS_EVENT, type PhysicalArtifactsPanelDetail } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import {
  attachPhysicalArtifactsRenderBridge,
  type BridgedArtifactRenderItem,
  createPhysicalArtifactsSender,
  PHYSICAL_ARTIFACTS_PORT_KEY,
  sanitizeArtifactRenderItems,
} from '../artifacts/render-bridge.ts';
import {
  attachPhysicalArtifactsRenderSync,
  mapUiArtifactsToRenderItems,
  PHYSICAL_ARTIFACTS_RENDER_EVENT,
} from '../artifacts/render-sync.ts';
import {
  attachShelterHearth,
  buildHearthFromEnclosureDetail,
  buildHearthFromGearBeaconDetail,
  SHELTER_HEARTH_BEACON_EVENT,
  SHELTER_HEARTH_ENCLOSURE_EVENT,
  SHELTER_HEARTH_STATE_EVENT,
} from '../shelter-hearth/boot.ts';
import {
  attachShelterHearthRenderBridge,
  type BridgedShelterHearthSource,
  createShelterHearthSender,
  SHELTER_HEARTH_PORT_KEY,
  sanitizeShelterHearthConfig,
  sanitizeShelterHearthSources,
} from '../shelter-hearth/render-bridge.ts';
import { allFlags } from '../skeleton/flags.ts';
import { attachSubsunGlitter, SUBSUN_GLITTER_STATE_EVENT } from '../subsun-glitter/boot.ts';
import {
  attachSubsunGlitterRenderBridge,
  createSubsunGlitterSender,
  SUBSUN_GLITTER_PORT_KEY,
  sanitizeSubsunGlitterConfig,
} from '../subsun-glitter/render-bridge.ts';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import physicalArtifactsFlag, { PHYSICAL_ARTIFACTS_FLAG } from './physical-artifacts.ts';
import physicalArtifactsFlagSrc from './physical-artifacts.ts?raw';
import shelterHearthFlag, { SHELTER_HEARTH_FLAG } from './shelter-hearth.ts';
import shelterHearthFlagSrc from './shelter-hearth.ts?raw';
import subsunGlitterFlag, { SUBSUN_GLITTER_FLAG } from './subsun-glitter.ts';
import subsunGlitterFlagSrc from './subsun-glitter.ts?raw';

const RING_A: RingSpec = ringSpecFromName('ring-a').spec;
const RING_B: RingSpec = ringSpecFromName('ring-b').spec;
const KEY_A = ringKey(RING_A);
const KEY_B = ringKey(RING_B);

class FakePort {
  peer: FakePort | null = null;
  readonly listeners = new Set<(ev: MessageEvent) => void>();
  closed = false;
  started = false;

  addEventListener(type: string, fn: (ev: MessageEvent) => void): void {
    if (type === 'message') this.listeners.add(fn);
  }

  removeEventListener(type: string, fn: (ev: MessageEvent) => void): void {
    if (type === 'message') this.listeners.delete(fn);
  }

  start(): void {
    this.started = true;
  }

  close(): void {
    this.closed = true;
  }

  postMessage(data: unknown): void {
    if (this.closed || !this.peer || this.peer.closed) return;
    const ev = { data } as MessageEvent;
    for (const fn of this.peer.listeners) fn(ev);
  }
}

function makePortPair(): { readonly port1: FakePort; readonly port2: FakePort } {
  const port1 = new FakePort();
  const port2 = new FakePort();
  port1.peer = port2;
  port2.peer = port1;
  return { port1, port2 };
}

function makeFakeScope(): Pick<WorkerScope, 'addEventListener'> & {
  dispatch(data: unknown): void;
} {
  const listeners = new Set<(ev: MessageEvent) => void>();
  return {
    addEventListener(type: string, fn: (ev: never) => void) {
      if (type === 'message') listeners.add(fn as (ev: MessageEvent) => void);
    },
    dispatch(data: unknown) {
      const ev = { data } as MessageEvent;
      for (const fn of listeners) fn(ev);
    },
  };
}

function makeFakeTarget() {
  const map = new Map<string, Set<(ev: Event) => void>>();
  return {
    addEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn !== 'function') return;
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: EventListenerOrEventListenerObject) {
      if (typeof fn !== 'function') return;
      map.get(type)?.delete(fn);
    },
    dispatch(type: string, detail: unknown) {
      const ev = { type, detail } as unknown as Event;
      for (const fn of map.get(type) ?? []) fn(ev);
      return ev;
    },
    dispatchExisting(type: string, ev: Event) {
      for (const fn of map.get(type) ?? []) fn(ev);
    },
    listenerCount(type: string): number {
      return map.get(type)?.size ?? 0;
    },
  };
}

function makeFakeApp(spec: RingSpec = RING_A) {
  let current = spec;
  let livePos = { ts0: 2, s: 120, u: -40, h: 42 };
  const ringListeners = new Set<(next: { readonly spec: RingSpec }) => void>();
  const app = {
    get spec() {
      return current;
    },
    started: Promise.resolve(true),
    readLiveView: () => ({ pos: livePos }),
    onRingChange(fn: (next: { readonly spec: RingSpec }) => void) {
      ringListeners.add(fn);
      return () => {
        ringListeners.delete(fn);
      };
    },
    emitRingChange(nextSpec: RingSpec) {
      current = nextSpec;
      for (const fn of ringListeners) fn({ spec: nextSpec });
    },
    setLivePos(pos: { ts0: number; s: number; u: number; h: number }) {
      livePos = pos;
    },
    ringListenerCount: () => ringListeners.size,
  };
  return app;
}

describe('M3/M4/M5 trio live render flags & MessagePort bridges', () => {
  it('registers all 3 flags cleanly in allFlags() with zero static @arcward/render imports', () => {
    const names = new Set(allFlags().map((f) => f.name));
    expect(names.has(PHYSICAL_ARTIFACTS_FLAG)).toBe(true);
    expect(names.has(SHELTER_HEARTH_FLAG)).toBe(true);
    expect(names.has(SUBSUN_GLITTER_FLAG)).toBe(true);

    expect(physicalArtifactsFlag.name).toBe('physical-artifacts');
    expect(shelterHearthFlag.name).toBe('shelter-hearth');
    expect(subsunGlitterFlag.name).toBe('subsun-glitter');

    for (const src of [physicalArtifactsFlagSrc, shelterHearthFlagSrc, subsunGlitterFlagSrc]) {
      expect(src).not.toMatch(/from\s+['"]@arcward\/render['"]/);
      expect(src).toMatch(/import\(/);
    }
  });

  it('auto-discovers all 3 render-bridge modules via render-bridges.ts', () => {
    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachPhysicalArtifactsRenderBridge);
    expect(attachers).toContain(attachShelterHearthRenderBridge);
    expect(attachers).toContain(attachSubsunGlitterRenderBridge);

    const scope = makeFakeScope();
    const hooks = composeRenderWorkerBridges(scope);
    expect(typeof hooks.onPasses).toBe('function');
    expect(typeof hooks.onRing).toBe('function');
  });

  it('bridges live physical-artifacts events (bottle + chime label parsing, overrides, ringKey & reducedMotion) to ArtifactsPass', () => {
    expect(
      sanitizeArtifactRenderItems([
        { kind: 'bottle', pos: { ts0: 0, s: 10, u: 5, h: 2 }, patina: 9, scale: 99 },
        { kind: 'invalid' as 'bottle', pos: { ts0: 0, s: 1, u: 1, h: 1 } },
        { kind: 'chime', pos: { ts0: Number.NaN, s: 0, u: 0, h: 0 } },
      ]),
    ).toEqual([
      {
        kind: 'bottle',
        pos: { ts0: 0, s: 10, u: 5, h: 2 },
        patina: 1,
        scale: 2.5,
      },
    ]);

    const mapped = mapUiArtifactsToRenderItems({
      active: true,
      artifacts: [
        {
          id: 'b-1',
          kind: 'bottle',
          pos: { ts0: 1, s: 40, u: -12, h: 3 },
          label: 'North · River',
          bottleState: 'beached',
          traveledM: 420,
          originLabel: 'A-1',
          distanceM: 18,
          patina: 0.4,
          author: 'local',
        },
        {
          id: 'c-1',
          kind: 'chime',
          pos: { ts0: 1, s: 45, u: -10, h: 5 },
          label: 'Lydian · Glass',
          distanceM: 12,
          patina: 0.2,
          author: 'local',
          audible: true,
        },
      ],
    } as PhysicalArtifactsPanelDetail);
    expect(mapped).toHaveLength(2);
    expect(mapped[0]).toMatchObject({ kind: 'bottle', material: 'glass', state: 'beached' });
    expect(mapped[1]).toMatchObject({
      kind: 'chime',
      material: 'glass',
      scaleMode: 'lydian',
      resonance: 0.92,
    });

    const scope = makeFakeScope();
    const hooks = attachPhysicalArtifactsRenderBridge(scope);
    const { port1, port2 } = makePortPair();
    scope.dispatch({ [PHYSICAL_ARTIFACTS_PORT_KEY]: true, port: port2 });

    const state: {
      lastItems: readonly BridgedArtifactRenderItem[] | null;
      lastReduced: boolean;
      mqlChange: ((ev: MediaQueryListEvent) => void) | null;
    } = { lastItems: null, lastReduced: false, mqlChange: null };
    const setRing = vi.fn();
    const pass = {
      name: 'artifacts',
      order: 252,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setRing,
      setArtifacts: vi.fn((items: readonly BridgedArtifactRenderItem[] | null) => {
        state.lastItems = items;
      }),
      setReducedMotion: vi.fn((r: boolean) => {
        state.lastReduced = r;
      }),
    } as unknown as RenderPass;

    hooks.onPasses?.([pass], RING_A);
    expect(setRing).toHaveBeenCalledWith(RING_A);

    const doc = makeFakeTarget();
    const win = makeFakeTarget();
    const app = makeFakeApp(RING_A);
    const ctrl = attachPhysicalArtifactsRenderSync(app as unknown as App, {
      renderSender: createPhysicalArtifactsSender(port1 as unknown as MessagePort),
      doc,
      win: {
        ...win,
        matchMedia: () =>
          ({
            matches: false,
            addEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => {
              state.mqlChange = fn;
            },
            removeEventListener: () => {
              state.mqlChange = null;
            },
          }) as unknown as MediaQueryList,
      },
    });

    const ev = doc.dispatch(PHYSICAL_ARTIFACTS_EVENT, {
      active: true,
      artifacts: [
        {
          id: 'chime-dorian',
          kind: 'chime',
          pos: { ts0: 2, s: 124, u: -38, h: 43 },
          label: 'Dorian · Stone',
          distanceM: 5,
          patina: 0.15,
          author: 'local',
          audible: false,
        },
      ],
    });
    // Re-dispatching the exact same Event on win is deduplicated cleanly.
    win.dispatchExisting(PHYSICAL_ARTIFACTS_EVENT, ev);
    expect(state.lastItems).toHaveLength(1);
    expect(state.lastItems?.[0]).toMatchObject({
      id: 'chime-dorian',
      kind: 'chime',
      material: 'stone',
      scaleMode: 'dorian',
      resonance: 0.28,
    });

    // Explicit render override syncs reducedMotion + relic items cleanly.
    doc.dispatch(PHYSICAL_ARTIFACTS_RENDER_EVENT, {
      reducedMotion: true,
      items: [
        {
          id: 'relic-1',
          kind: 'relic',
          pos: { ts0: 2, s: 130, u: -35, h: 44 },
          material: 'brass',
          resonance: 0.8,
        },
      ],
    });
    expect(state.lastReduced).toBe(true);
    expect(state.lastItems?.[0]?.kind).toBe('relic');

    // Ring switch clears stale artifacts and rejects mismatched ringKey updates.
    app.emitRingChange(RING_B);
    hooks.onRing?.(RING_B);
    expect(state.lastItems).toEqual([]);
    const sender = createPhysicalArtifactsSender(port1 as unknown as MessagePort);
    sender.send(KEY_A, [{ kind: 'bottle', pos: { ts0: 0, s: 1, u: 1, h: 1 } }]);
    expect(state.lastItems).toEqual([]);

    // Reduced-motion media query propagates.
    state.mqlChange?.({ matches: false } as MediaQueryListEvent);
    expect(state.lastReduced).toBe(false);

    ctrl.stop();
    expect(doc.listenerCount(PHYSICAL_ARTIFACTS_EVENT)).toBe(0);
    expect(win.listenerCount(PHYSICAL_ARTIFACTS_EVENT)).toBe(0);
    expect(doc.listenerCount(PHYSICAL_ARTIFACTS_RENDER_EVENT)).toBe(0);
    expect(win.listenerCount(PHYSICAL_ARTIFACTS_RENDER_EVENT)).toBe(0);
    expect(app.ringListenerCount()).toBe(0);
    expect(port1.closed).toBe(true);
  });

  it('bridges live shelter-hearth (building-enclosure + gear-beacon-deployed + Option B rejection + teardown) to ShelterHearthPass', () => {
    expect(
      sanitizeShelterHearthSources([
        { s: 100, u: -20, h: 12, warmth: 5, radiusM: 100, plumeHeightM: 200 },
        { s: Number.NaN, u: 0, h: 0 },
      ]),
    ).toEqual([{ s: 100, u: -20, h: 12, warmth: 1, radiusM: 24, plumeHeightM: 80 }]);
    expect(sanitizeShelterHearthConfig({ active: false, airDensityOverride: -2 })).toEqual({
      active: false,
      airDensityOverride: 0,
    });

    // Option B glass-bay enclosure is rejected cleanly.
    expect(
      buildHearthFromEnclosureDetail(
        { active: true, sheltered: true, hearthWarmth: 0.9, onOptionBWindow: true },
        { ts0: 0, s: 10, u: 0, h: 5 },
      ),
    ).toBeNull();
    expect(
      buildHearthFromGearBeaconDetail({
        active: true,
        pos: { ts0: 1, s: 50, u: 12, h: 8 },
      }),
    ).toMatchObject({ u: 12, h: 8, beaconLit: true, beaconIntensity: 1 });

    const scope = makeFakeScope();
    const hooks = attachShelterHearthRenderBridge(scope);
    const { port1, port2 } = makePortPair();
    scope.dispatch({ [SHELTER_HEARTH_PORT_KEY]: true, port: port2 });

    const state: {
      lastActive: boolean;
      lastReduced: boolean;
      lastHearths: readonly BridgedShelterHearthSource[] | null;
      lastAir: number | null;
    } = { lastActive: false, lastReduced: false, lastHearths: null, lastAir: null };
    const pass = {
      name: 'shelter-hearth',
      order: 311,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setRing: vi.fn(),
      setActive: vi.fn((a: boolean) => {
        state.lastActive = a;
      }),
      setReducedMotion: vi.fn((r: boolean) => {
        state.lastReduced = r;
      }),
      setHearths: vi.fn((h: readonly BridgedShelterHearthSource[] | null) => {
        state.lastHearths = h;
      }),
      setAirDensityOverride: vi.fn((d: number | null) => {
        state.lastAir = d;
      }),
    } as unknown as RenderPass;

    hooks.onPasses?.([pass], RING_A);

    const doc = makeFakeTarget();
    const win = makeFakeTarget();
    const app = makeFakeApp(RING_A);
    const ctrl = attachShelterHearth(app as unknown as App, {
      renderSender: createShelterHearthSender(port1 as unknown as MessagePort),
      doc,
      win: { ...win, matchMedia: () => ({ matches: false }) as unknown as MediaQueryList },
    });

    // Standalone start keeps hearths === null (deterministic ring-seeded fallback).
    expect(state.lastActive).toBe(true);
    expect(state.lastHearths).toBeNull();

    // Live building-enclosure event spawns a hearth at player's shelter location.
    doc.dispatch(SHELTER_HEARTH_ENCLOSURE_EVENT, {
      active: true,
      ringKey: KEY_A,
      sheltered: true,
      enclosure: 0.8,
      hearthWarmth: 0.9,
      hasBeacon: true,
      onOptionBWindow: false,
    });
    expect(state.lastHearths).toHaveLength(1);
    expect(state.lastHearths?.[0]?.beaconLit).toBe(true);

    // Live gear-beacon-deployed appends a second beacon hearth!
    doc.dispatch(SHELTER_HEARTH_BEACON_EVENT, {
      ringKey: KEY_A,
      pos: { ts0: 2, s: 250, u: -15, h: 38 },
      label: 'Ridge Camp',
    });
    expect(state.lastHearths).toHaveLength(2);

    // State event syncs airDensityOverride + reducedMotion.
    doc.dispatch(SHELTER_HEARTH_STATE_EVENT, {
      airDensityOverride: 0.0,
      reducedMotion: true,
    });
    expect(state.lastAir).toBe(0);
    expect(state.lastReduced).toBe(true);

    // Ring switch resets enclosure & beacon hearths cleanly.
    app.emitRingChange(RING_B);
    hooks.onRing?.(RING_B);
    expect(state.lastHearths).toBeNull();

    ctrl.stop();
    expect(state.lastActive).toBe(false);
    expect(doc.listenerCount(SHELTER_HEARTH_ENCLOSURE_EVENT)).toBe(0);
    expect(win.listenerCount(SHELTER_HEARTH_ENCLOSURE_EVENT)).toBe(0);
    expect(doc.listenerCount(SHELTER_HEARTH_BEACON_EVENT)).toBe(0);
    expect(win.listenerCount(SHELTER_HEARTH_BEACON_EVENT)).toBe(0);
    expect(doc.listenerCount(SHELTER_HEARTH_STATE_EVENT)).toBe(0);
    expect(win.listenerCount(SHELTER_HEARTH_STATE_EVENT)).toBe(0);
    expect(app.ringListenerCount()).toBe(0);
    expect(port1.closed).toBe(true);
  });

  it('bridges subsun-glitter (active, reducedMotion, ringKey mismatch & teardown) to SubsunGlitterPass', () => {
    expect(sanitizeSubsunGlitterConfig(null)).toEqual({ active: true, reducedMotion: false });
    expect(sanitizeSubsunGlitterConfig({ active: false, reducedMotion: true })).toEqual({
      active: false,
      reducedMotion: true,
    });

    const scope = makeFakeScope();
    const hooks = attachSubsunGlitterRenderBridge(scope);
    const { port1, port2 } = makePortPair();
    scope.dispatch({ [SUBSUN_GLITTER_PORT_KEY]: true, port: port2 });

    let lastActive = false;
    let lastReduced = false;
    const pass = {
      name: 'subsun-glitter',
      order: 315,
      init: vi.fn(),
      encode: vi.fn(),
      destroy: vi.fn(),
      setRing: vi.fn(),
      setActive: vi.fn((a: boolean) => {
        lastActive = a;
      }),
      setReducedMotion: vi.fn((r: boolean) => {
        lastReduced = r;
      }),
    } as unknown as RenderPass;

    hooks.onPasses?.([pass], RING_A);

    const doc = makeFakeTarget();
    const win = makeFakeTarget();
    const app = makeFakeApp(RING_A);
    const ctrl = attachSubsunGlitter(app as unknown as App, {
      renderSender: createSubsunGlitterSender(port1 as unknown as MessagePort),
      doc,
      win: { ...win, matchMedia: () => ({ matches: false }) as unknown as MediaQueryList },
    });

    expect(lastActive).toBe(true);
    expect(lastReduced).toBe(false);

    doc.dispatch(SUBSUN_GLITTER_STATE_EVENT, { active: true, reducedMotion: true });
    expect(lastReduced).toBe(true);

    // Mismatched ringKey is ignored cleanly.
    const sender = createSubsunGlitterSender(port1 as unknown as MessagePort);
    sender.send(KEY_B, { active: false });
    expect(lastActive).toBe(true);

    ctrl.stop();
    expect(lastActive).toBe(false);
    expect(doc.listenerCount(SUBSUN_GLITTER_STATE_EVENT)).toBe(0);
    expect(win.listenerCount(SUBSUN_GLITTER_STATE_EVENT)).toBe(0);
    expect(app.ringListenerCount()).toBe(0);
    expect(port1.closed).toBe(true);
  });
});
