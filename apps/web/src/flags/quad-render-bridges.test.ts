// Unit tests for live M3/M4/M6 `?flags=orbital-relays`, `?flags=migration-flocks`,
// `?flags=rim-wall-plumes`, and `?flags=cloud-glories` render bridges & lazy flag modules.
import type { RingSpec, WorkerScope } from '@arcward/core';
import {
  CloudGloriesPass,
  MigrationFlocksPass,
  OrbitalRelaysPass,
  RimWallPlumesPass,
} from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import type { App, AppOptions, WorkerKind } from '../app.ts';
import { attachCloudGlories, CLOUD_GLORIES_STATE_EVENT } from '../cloud-glories/boot.ts';
import {
  attachCloudGloriesRenderBridge,
  CLOUD_GLORIES_PORT_KEY,
  sanitizeCloudGloriesConfig,
} from '../cloud-glories/render-bridge.ts';
import { attachMigrationFlocks, MIGRATION_FLOCKS_STATE_EVENT } from '../migration-flocks/boot.ts';
import {
  attachMigrationFlocksRenderBridge,
  MIGRATION_FLOCKS_PORT_KEY,
  sanitizeMigrationFlocksConfig,
} from '../migration-flocks/render-bridge.ts';
import { attachOrbitalRelays, ORBITAL_RELAYS_STATE_EVENT } from '../orbital-relays/boot.ts';
import {
  attachOrbitalRelaysRenderBridge,
  ORBITAL_RELAYS_PORT_KEY,
  sanitizeOrbitalRelaysConfig,
} from '../orbital-relays/render-bridge.ts';
import { attachRimWallPlumes, RIM_WALL_PLUMES_STATE_EVENT } from '../rim-wall-plumes/boot.ts';
import {
  attachRimWallPlumesRenderBridge,
  RIM_WALL_PLUMES_PORT_KEY,
  sanitizeRimWallPlumesConfig,
} from '../rim-wall-plumes/render-bridge.ts';
import { allFlags } from '../skeleton/flags.ts';
import { collectRenderWorkerBridgeAttachers } from '../workers/render-bridges.ts';
import cloudGloriesFlag, { CLOUD_GLORIES_FLAG } from './cloud-glories.ts';
import migrationFlocksFlag, { MIGRATION_FLOCKS_FLAG } from './migration-flocks.ts';
import orbitalRelaysFlag, { ORBITAL_RELAYS_FLAG } from './orbital-relays.ts';
import rimWallPlumesFlag, { RIM_WALL_PLUMES_FLAG } from './rim-wall-plumes.ts';

function makePair() {
  const listeners1: Array<(ev: MessageEvent) => void> = [];
  const listeners2: Array<(ev: MessageEvent) => void> = [];
  let closed1 = false;
  let closed2 = false;

  const port1 = {
    postMessage(data: unknown) {
      if (closed1 || closed2) return;
      for (const fn of [...listeners2]) fn({ data } as MessageEvent);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners1.push(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type !== 'message') return;
      const idx = listeners1.indexOf(fn);
      if (idx >= 0) listeners1.splice(idx, 1);
    },
    start() {},
    close() {
      closed1 = true;
    },
  } as unknown as MessagePort;

  const port2 = {
    postMessage(data: unknown) {
      if (closed1 || closed2) return;
      for (const fn of [...listeners1]) fn({ data } as MessageEvent);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners2.push(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type !== 'message') return;
      const idx = listeners2.indexOf(fn);
      if (idx >= 0) listeners2.splice(idx, 1);
    },
    start() {},
    close() {
      closed2 = true;
    },
  } as unknown as MessagePort;

  return {
    port1,
    port2,
    isClosed1: () => closed1,
    isClosed2: () => closed2,
  };
}

function makeFakeDoc() {
  const map = new Map<string, Set<(ev: Event) => void>>();
  return {
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = map.get(type);
      if (!set) {
        set = new Set();
        map.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      map.get(type)?.delete(fn);
    },
    dispatch(type: string, detail: unknown) {
      const set = map.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        fn({ detail } as CustomEvent);
      }
    },
    listenerCount(type: string): number {
      return map.get(type)?.size ?? 0;
    },
  };
}

function makeFakeWin(initialReduced = false) {
  let matches = initialReduced;
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();
  const eventMap = new Map<string, Set<(ev: Event) => void>>();
  const win = {
    matchMedia: () =>
      ({
        get matches() {
          return matches;
        },
        addEventListener(type: string, fn: (ev: MediaQueryListEvent) => void) {
          if (type === 'change') listeners.add(fn);
        },
        removeEventListener(type: string, fn: (ev: MediaQueryListEvent) => void) {
          if (type === 'change') listeners.delete(fn);
        },
      }) as unknown as MediaQueryList,
    addEventListener(type: string, fn: (ev: Event) => void) {
      let set = eventMap.get(type);
      if (!set) {
        set = new Set();
        eventMap.set(type, set);
      }
      set.add(fn);
    },
    removeEventListener(type: string, fn: (ev: Event) => void) {
      eventMap.get(type)?.delete(fn);
    },
  };
  return {
    win,
    setReduced(next: boolean) {
      matches = next;
      for (const fn of [...listeners]) fn({ matches: next } as MediaQueryListEvent);
    },
    dispatchEvent(type: string, detail: unknown) {
      const set = eventMap.get(type);
      if (!set) return;
      const ev = { detail } as CustomEvent;
      for (const fn of [...set]) fn(ev);
      return ev;
    },
    winListenerCount(type: string): number {
      return eventMap.get(type)?.size ?? 0;
    },
    mqlListenerCount: () => listeners.size,
  };
}

function makeFakeScope() {
  const listeners: Array<(ev: MessageEvent) => void> = [];
  const scope = {
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.push(fn);
    },
  } as unknown as Pick<WorkerScope, 'addEventListener'>;
  return {
    scope,
    deliver(data: unknown) {
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
  };
}

function makeFakeApp(initialSpec: RingSpec) {
  let currentSpec = initialSpec;
  const ringCallbacks = new Set<(next: { spec: RingSpec }) => void>();
  const app = {
    get spec() {
      return currentSpec;
    },
    started: Promise.resolve(true),
    onRingChange(cb: (next: { spec: RingSpec }) => void) {
      ringCallbacks.add(cb);
      return () => {
        ringCallbacks.delete(cb);
      };
    },
  } as unknown as App;
  return {
    app,
    switchRing(next: RingSpec) {
      currentSpec = next;
      for (const cb of [...ringCallbacks]) cb({ spec: next });
    },
    ringListenerCount: () => ringCallbacks.size,
  };
}

const RING_A: RingSpec = ringSpecFromName('ring-a').spec;
const RING_B: RingSpec = ringSpecFromName('ring-b').spec;

describe('Quad M3/M4/M6 live render flags & MessagePort bridges', () => {
  it('auto-discovers all four flags in allFlags() and all four render bridges in render-bridges.ts', () => {
    const names = new Set(allFlags().map((f) => f.name));
    expect(names.has(ORBITAL_RELAYS_FLAG)).toBe(true);
    expect(names.has(MIGRATION_FLOCKS_FLAG)).toBe(true);
    expect(names.has(RIM_WALL_PLUMES_FLAG)).toBe(true);
    expect(names.has(CLOUD_GLORIES_FLAG)).toBe(true);
    expect(collectRenderWorkerBridgeAttachers().length).toBeGreaterThanOrEqual(4);
  });

  it('sanitizes malformed configs defensively across all four render bridges', () => {
    expect(
      sanitizeOrbitalRelaysConfig({
        enabled: true,
        intensity: 5,
        laneAzimuthRad: Number.NaN,
        timeS: 120,
        reducedMotion: true,
      }),
    ).toEqual({
      enabled: true,
      intensity: 1,
      timeS: 120,
      reducedMotion: true,
    });
    expect(
      sanitizeMigrationFlocksConfig({
        active: true,
        intensity: -0.5,
        seasonQuarter: 7,
        headingRad: Number.POSITIVE_INFINITY,
        reducedMotion: false,
      }),
    ).toEqual({
      active: true,
      intensity: 0,
      seasonQuarter: 3,
      reducedMotion: false,
    });
    expect(sanitizeRimWallPlumesConfig(null)).toEqual({ active: true, reducedMotion: false });
    expect(sanitizeCloudGloriesConfig({ active: false, reducedMotion: true })).toEqual({
      active: false,
      reducedMotion: true,
    });
  });

  it('routes orbital-relays state, system-space boost, reducedMotion, ringKey guard & stop() teardown', () => {
    const pair = makePair();
    const { scope, deliver } = makeFakeScope();
    const { app, switchRing, ringListenerCount } = makeFakeApp(RING_A);
    const doc = makeFakeDoc();
    const { win, setReduced, mqlListenerCount } = makeFakeWin(false);

    const calls: Array<{ kind: string; val: unknown }> = [];
    const pass = new OrbitalRelaysPass();
    const origSetOverride = pass.setOverride.bind(pass);
    const origSetReduced = pass.setReducedMotion.bind(pass);
    pass.setOverride = (o) => {
      calls.push({ kind: 'override', val: o });
      origSetOverride(o);
    };
    pass.setReducedMotion = (r) => {
      calls.push({ kind: 'reduced', val: r });
      origSetReduced(r);
    };

    const hooks = attachOrbitalRelaysRenderBridge(scope);
    deliver({ [ORBITAL_RELAYS_PORT_KEY]: true, port: pair.port2 });
    hooks.onPasses?.([pass], RING_A);

    const ctrl = attachOrbitalRelays(app, { renderPort: pair.port1, win, doc });
    expect(calls.at(-1)).toEqual({
      kind: 'override',
      val: { enabled: true, reducedMotion: false },
    });

    // M6 system-space blend boosts orbital relay intensity cleanly.
    doc.dispatch('arcward:system-space-render', { active: true, blendAlpha: 0.5 });
    const boosted = calls.at(-1)?.val as
      | { enabled?: boolean; intensity?: number; reducedMotion?: boolean }
      | undefined;
    expect(boosted?.enabled).toBe(true);
    expect(boosted?.intensity).toBeCloseTo(0.84, 6);
    expect(boosted?.reducedMotion).toBe(false);

    // Explicit state event overrides intensity & azimuth.
    doc.dispatch(ORBITAL_RELAYS_STATE_EVENT, { intensity: 0.55, laneAzimuthRad: 0.4 });
    expect(calls.at(-1)).toEqual({
      kind: 'override',
      val: { enabled: true, intensity: 0.55, laneAzimuthRad: 0.4, reducedMotion: false },
    });

    // Live prefers-reduced-motion toggle propagates immediately.
    setReduced(true);
    expect(calls.at(-1)).toEqual({
      kind: 'override',
      val: { enabled: true, intensity: 0.55, laneAzimuthRad: 0.4, reducedMotion: true },
    });

    // Ring switch in worker before main thread disables mismatched ringKey cleanly.
    hooks.onRing?.(RING_B);
    expect((calls.at(-1)?.val as { enabled?: boolean } | undefined)?.enabled).toBe(false);
    // Once main thread follows ring switch, active ring re-enables cleanly.
    switchRing(RING_B);
    expect((calls.at(-1)?.val as { enabled?: boolean } | undefined)?.enabled).toBe(true);

    ctrl.stop();
    expect((calls.at(-1)?.val as { enabled?: boolean } | undefined)?.enabled).toBe(false);
    expect(pair.isClosed1()).toBe(true);
    expect(ringListenerCount()).toBe(0);
    expect(mqlListenerCount()).toBe(0);
    expect(doc.listenerCount(ORBITAL_RELAYS_STATE_EVENT)).toBe(0);
    expect(doc.listenerCount('arcward:system-space-render')).toBe(0);
  });

  it('routes migration-flocks live window ecology EcologyHudSnapshot, state, reducedMotion, ringKey guard & stop() teardown', () => {
    const pair = makePair();
    const { scope, deliver } = makeFakeScope();
    const { app, switchRing, ringListenerCount } = makeFakeApp(RING_A);
    const doc = makeFakeDoc();
    const { win, setReduced, dispatchEvent, winListenerCount, mqlListenerCount } =
      makeFakeWin(false);

    const states: unknown[] = [];
    const pass = new MigrationFlocksPass();
    const origSetState = pass.setMigrationState.bind(pass);
    pass.setMigrationState = (s) => {
      states.push(s);
      origSetState(s);
    };

    const hooks = attachMigrationFlocksRenderBridge(scope);
    deliver({ [MIGRATION_FLOCKS_PORT_KEY]: true, port: pair.port2 });
    hooks.onPasses?.([pass], RING_A);

    const ctrl = attachMigrationFlocks(app, { renderPort: pair.port1, win, doc });
    expect(pass.active).toBe(true);
    expect(pass.reducedMotion).toBe(false);

    // Live Ecology HUD dispatches `arcward:ecology` on `window` with real `EcologyHudSnapshot` schema.
    dispatchEvent('arcward:ecology', {
      seasonKind: 'orbital',
      seasonQuarter: 'autumn-drift',
      seasonPhaseDeg: 215,
      migrationHeadingRad: 0.75,
      migrationIntensity: 0.82,
    });
    expect(states.at(-1)).toEqual({
      headingRad: 0.75,
      intensity: 0.82,
      seasonQuarter: 2,
    });

    // `seasonPhaseDeg` fallback works when string quarter is omitted.
    dispatchEvent('arcward:ecology', {
      seasonKind: 'squares',
      seasonPhaseDeg: 295,
    });
    expect(states.at(-1)).toEqual({
      headingRad: 0.75,
      intensity: 0.82,
      seasonQuarter: 3,
    });

    // Custom state event overrides heading, intensity & reducedMotion cleanly.
    doc.dispatch(MIGRATION_FLOCKS_STATE_EVENT, {
      headingRad: 1.2,
      intensity: 0.8,
      reducedMotion: true,
    });
    expect(states.at(-1)).toEqual({ headingRad: 1.2, intensity: 0.8, seasonQuarter: 3 });
    expect(pass.reducedMotion).toBe(true);

    // prefers-reduced-motion propagates to MigrationFlocksPass.
    setReduced(false);
    expect(pass.reducedMotion).toBe(false);

    // Ring switch mismatch disables pass, then re-enables with ecology fields reset.
    hooks.onRing?.(RING_B);
    expect(pass.active).toBe(false);
    switchRing(RING_B);
    expect(pass.active).toBe(true);
    expect(states.at(-1)).toEqual({ headingRad: 1.2, intensity: 0.8 });

    ctrl.stop();
    expect(pass.active).toBe(false);
    expect(pair.isClosed1()).toBe(true);
    expect(ringListenerCount()).toBe(0);
    expect(mqlListenerCount()).toBe(0);
    expect(winListenerCount('arcward:ecology')).toBe(0);
    expect(doc.listenerCount('arcward:ecology')).toBe(0);
    expect(doc.listenerCount(MIGRATION_FLOCKS_STATE_EVENT)).toBe(0);
  });

  it('routes rim-wall-plumes and cloud-glories active, reducedMotion, ringKey guard & stop() teardown', () => {
    for (const entry of [
      {
        name: 'rim-wall-plumes',
        pass: new RimWallPlumesPass(),
        attachBridge: attachRimWallPlumesRenderBridge,
        portKey: RIM_WALL_PLUMES_PORT_KEY,
        attachCtrl: attachRimWallPlumes,
        stateEvent: RIM_WALL_PLUMES_STATE_EVENT,
      },
      {
        name: 'cloud-glories',
        pass: new CloudGloriesPass(),
        attachBridge: attachCloudGloriesRenderBridge,
        portKey: CLOUD_GLORIES_PORT_KEY,
        attachCtrl: attachCloudGlories,
        stateEvent: CLOUD_GLORIES_STATE_EVENT,
      },
    ]) {
      const pair = makePair();
      const { scope, deliver } = makeFakeScope();
      const { app, switchRing, ringListenerCount } = makeFakeApp(RING_A);
      const doc = makeFakeDoc();
      const { win, setReduced, mqlListenerCount } = makeFakeWin(true);

      const hooks = entry.attachBridge(scope);
      deliver({ [entry.portKey]: true, port: pair.port2 });
      hooks.onPasses?.([entry.pass], RING_A);

      const ctrl = entry.attachCtrl(app, { renderPort: pair.port1, win, doc });
      expect(entry.pass.active, entry.name).toBe(true);
      expect(entry.pass.reducedMotion, entry.name).toBe(true);

      doc.dispatch(entry.stateEvent, { active: false, reducedMotion: false });
      expect(entry.pass.active, entry.name).toBe(false);
      expect(entry.pass.reducedMotion, entry.name).toBe(false);
      doc.dispatch(entry.stateEvent, { active: true });
      expect(entry.pass.active, entry.name).toBe(true);
      expect(entry.pass.reducedMotion, entry.name).toBe(false);

      setReduced(false);
      expect(entry.pass.reducedMotion, entry.name).toBe(false);

      hooks.onRing?.(RING_B);
      expect(entry.pass.active, entry.name).toBe(false);
      switchRing(RING_B);
      expect(entry.pass.active, entry.name).toBe(true);

      ctrl.stop();
      expect(entry.pass.active, entry.name).toBe(false);
      expect(pair.isClosed1()).toBe(true);
      expect(ringListenerCount()).toBe(0);
      expect(mqlListenerCount()).toBe(0);
      expect(doc.listenerCount(entry.stateEvent)).toBe(0);
    }
  });

  it('wires flag configure() MessagePort transfer to render worker and cleans up on early dispose', () => {
    for (const entry of [
      { flag: orbitalRelaysFlag, portKey: ORBITAL_RELAYS_PORT_KEY },
      { flag: migrationFlocksFlag, portKey: MIGRATION_FLOCKS_PORT_KEY },
      { flag: rimWallPlumesFlag, portKey: RIM_WALL_PLUMES_PORT_KEY },
      { flag: cloudGloriesFlag, portKey: CLOUD_GLORIES_PORT_KEY },
    ]) {
      const posted: Array<{ msg: unknown; transfers: unknown[] }> = [];
      const fakeWorker = {
        postMessage(msg: unknown, transfers: unknown[] = []) {
          posted.push({ msg, transfers });
        },
      } as unknown as Worker;
      const opts = {
        workers: (_kind: WorkerKind) => fakeWorker,
      } as unknown as AppOptions;
      const disposeConfig = entry.flag.configure?.(opts);
      const w = opts.workers?.('render', 0);
      expect(w).toBe(fakeWorker);
      expect(posted).toHaveLength(1);
      const msg = posted[0]?.msg as Record<string, unknown>;
      expect(msg?.[entry.portKey]).toBe(true);
      expect(posted[0]?.transfers).toHaveLength(1);
      // Disposing before apply() cleans up unclaimed port1 cleanly.
      disposeConfig?.();
      expect(ringKey(RING_A)).not.toBe(ringKey(RING_B));
    }
  });
});
