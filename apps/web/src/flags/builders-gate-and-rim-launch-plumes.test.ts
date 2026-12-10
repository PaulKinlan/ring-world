import type { RenderPass, WorkerScope } from '@arcward/core';
import {
  BUILDERS_GATE_PASS_ORDER,
  BuildersGatePass,
  createBuildersGatePass,
  createRimLaunchPlumesPass,
  BUILDERS_GATE_FLAG as RENDER_BUILDERS_GATE_FLAG,
  RIM_LAUNCH_PLUMES_FLAG as RENDER_RIM_LAUNCH_PLUMES_FLAG,
  RIM_LAUNCH_PLUMES_PASS_ORDER,
  RimLaunchPlumesPass,
} from '@arcward/render';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppOptions, AppRingUpdate } from '../app.ts';
import { attachBuildersGate, BUILDERS_GATE_STATE_EVENT } from '../builders-gate/boot.ts';
import {
  attachRenderBridge as attachBuildersGateRenderBridge,
  BUILDERS_GATE_PORT_KEY,
  type BuildersGatePassTaker,
  type BuildersGateSender,
  createBuildersGateSender,
  sanitizeBuildersGateConfig,
} from '../builders-gate/render-bridge.ts';
import { attachRimLaunchPlumes, RIM_LAUNCH_PLUMES_STATE_EVENT } from '../rim-launch-plumes/boot.ts';
import {
  attachRenderBridge as attachRimLaunchPlumesRenderBridge,
  createRimLaunchPlumesSender,
  RIM_LAUNCH_PLUMES_PORT_KEY,
  type RimLaunchPlumesPassTaker,
  type RimLaunchPlumesSender,
  sanitizeRimLaunchPlumesConfig,
} from '../rim-launch-plumes/render-bridge.ts';
import { allFlags, flagsOn } from '../skeleton/flags.ts';
import { SKELETON_DEFAULT_FLAGS } from '../skeleton/wire.ts';
import {
  collectRenderWorkerBridgeAttachers,
  composeRenderWorkerBridges,
} from '../workers/render-bridges.ts';
import buildersGateFlag, { BUILDERS_GATE_FLAG } from './builders-gate.ts';
import rimLaunchPlumesFlag, { RIM_LAUNCH_PLUMES_FLAG } from './rim-launch-plumes.ts';

// Flush lazy flag import() calls before Vitest tears down this worker (#4662, #4723).
afterEach(async () => {
  await vi.dynamicImportSettled();
});

function makeWorkerScopePair(): {
  scope: Pick<WorkerScope, 'addEventListener'>;
  emitWorkerMsg: (data: unknown) => void;
} {
  const listeners: ((ev: MessageEvent) => void)[] = [];
  return {
    scope: {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message' && typeof fn === 'function') {
          listeners.push(fn);
        }
      },
    } as unknown as Pick<WorkerScope, 'addEventListener'>,
    emitWorkerMsg(data: unknown) {
      for (const fn of listeners) fn({ data } as MessageEvent);
    },
  };
}

function makeFakeMql(initialMatches = false) {
  const listeners = new Set<(ev: MediaQueryListEvent) => void>();
  return {
    mql: {
      matches: initialMatches,
      media: '(prefers-reduced-motion: reduce)',
      addEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.add(fn);
      },
      removeEventListener(_type: string, fn: (ev: MediaQueryListEvent) => void) {
        listeners.delete(fn);
      },
    } as unknown as MediaQueryList,
    fire(matches: boolean) {
      for (const fn of listeners) fn({ matches } as MediaQueryListEvent);
    },
    listenerCount: () => listeners.size,
  };
}

function makeFakeDoc() {
  const listeners = new Map<string, Set<(ev: Event) => void>>();
  return {
    doc: {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let set = listeners.get(type);
        if (!set) {
          set = new Set();
          listeners.set(type, set);
        }
        set.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        listeners.get(type)?.delete(fn);
      },
    } as unknown as Pick<Document, 'addEventListener' | 'removeEventListener'>,
    dispatch(type: string, detail: unknown) {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of set) fn({ detail } as unknown as Event);
    },
    listenerCount(type: string) {
      return listeners.get(type)?.size ?? 0;
    },
  };
}

function makeFakePortPair() {
  const listenersA = new Set<(ev: MessageEvent) => void>();
  const listenersB = new Set<(ev: MessageEvent) => void>();
  let closedA = false;
  let closedB = false;

  const portA = {
    postMessage(data: unknown) {
      if (closedA || closedB) return;
      for (const fn of listenersB) fn({ data } as MessageEvent);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listenersA.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listenersA.delete(fn);
    },
    start() {},
    close() {
      closedA = true;
    },
  } as unknown as MessagePort;

  const portB = {
    postMessage(data: unknown) {
      if (closedA || closedB) return;
      for (const fn of listenersA) fn({ data } as MessageEvent);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listenersB.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listenersB.delete(fn);
    },
    start() {},
    close() {
      closedB = true;
    },
  } as unknown as MessagePort;

  return { portA, portB, isClosedA: () => closedA, isClosedB: () => closedB };
}

describe('flags builders-gate and rim-launch-plumes registration & bare `/` dormancy', () => {
  it('registers uniquely in allFlags(), keeps bare `/` defaults dormant, matches @arcward/render exports, and exposes auto-discovered bridge attachers', () => {
    expect(BUILDERS_GATE_FLAG).toBe(RENDER_BUILDERS_GATE_FLAG);
    expect(RIM_LAUNCH_PLUMES_FLAG).toBe(RENDER_RIM_LAUNCH_PLUMES_FLAG);
    expect(BUILDERS_GATE_PASS_ORDER).toBe(337);
    expect(RIM_LAUNCH_PLUMES_PASS_ORDER).toBe(339);
    expect(createBuildersGatePass()).toBeInstanceOf(BuildersGatePass);
    expect(createRimLaunchPlumesPass()).toBeInstanceOf(RimLaunchPlumesPass);

    const flags = allFlags();
    for (const [name, flagObj] of [
      [BUILDERS_GATE_FLAG, buildersGateFlag],
      [RIM_LAUNCH_PLUMES_FLAG, rimLaunchPlumesFlag],
    ] as const) {
      const matches = flags.filter((f) => f.name === name);
      expect(matches).toHaveLength(1);
      expect(matches[0]).toBe(flagObj);
      expect(flagObj.task).toMatch(/^[a-z0-9-]+$/);
      expect(flagObj.turnsOn.length).toBeGreaterThan(10);
      expect(SKELETON_DEFAULT_FLAGS).not.toContain(name);
    }

    const enabledOnBareRoot = flagsOn(SKELETON_DEFAULT_FLAGS, flags).map((f) => f.name);
    expect(enabledOnBareRoot).not.toContain(BUILDERS_GATE_FLAG);
    expect(enabledOnBareRoot).not.toContain(RIM_LAUNCH_PLUMES_FLAG);

    const attachers = collectRenderWorkerBridgeAttachers();
    expect(attachers).toContain(attachBuildersGateRenderBridge);
    expect(attachers).toContain(attachRimLaunchPlumesRenderBridge);
  });

  it('transfers MessageChannel ports strictly to the render worker in configure() and cleans up on apply()/stop()', async () => {
    for (const [flagObj, portKey] of [
      [buildersGateFlag, BUILDERS_GATE_PORT_KEY],
      [rimLaunchPlumesFlag, RIM_LAUNCH_PLUMES_PORT_KEY],
    ] as const) {
      const posted: unknown[] = [];
      const opts: Partial<AppOptions> = {
        workers: () =>
          ({
            postMessage(msg: unknown) {
              posted.push(msg);
            },
          }) as unknown as Worker,
      };
      const cleanConfig = flagObj.configure?.(opts as AppOptions);
      expect(typeof cleanConfig).toBe('function');

      // Non-render workers must not receive the render-bridge MessagePort.
      opts.workers?.('sim', 0);
      expect(posted).toHaveLength(0);

      // Render worker receives exactly one port transfer.
      const renderWorker = opts.workers?.('render', 0);
      expect(renderWorker).toBeDefined();
      expect(posted).toHaveLength(1);
      expect((posted[0] as Record<string, unknown>)[portKey]).toBe(true);

      // Subsequent render worker creation does not double-transfer the closed port.
      opts.workers?.('render', 1);
      expect(posted).toHaveLength(1);

      const { spec } = ringSpecFromName(`flag-port-${flagObj.name}`, { ringClass: 'small' });
      const cleanApply = flagObj.apply?.({
        spec,
        started: Promise.resolve(true),
        onRingChange: () => () => {},
      } as unknown as App);
      expect(typeof cleanApply).toBe('function');

      // Allow dynamic import to settle then tear down cleanly.
      await import('../builders-gate/boot.ts');
      await import('../rim-launch-plumes/boot.ts');
      for (let i = 0; i < 6; i++) await Promise.resolve();
      cleanApply?.();
      cleanConfig?.();
    }
  });

  it('handles stop() called before dynamic boot import resolves without throwing', async () => {
    for (const flagObj of [buildersGateFlag, rimLaunchPlumesFlag]) {
      const { spec } = ringSpecFromName(`early-stop-${flagObj.name}`, { ringClass: 'small' });
      const cleanApply = flagObj.apply?.({
        spec,
        started: Promise.resolve(true),
        onRingChange: () => () => {},
      } as unknown as App);
      cleanApply?.();
      await import('../builders-gate/boot.ts');
      await import('../rim-launch-plumes/boot.ts');
      for (let i = 0; i < 6; i++) await Promise.resolve();
    }
  });
});

describe('builders-gate boot controller & render-worker MessagePort bridge', () => {
  it('sanitizes config values cleanly and rejects malformed payloads', () => {
    expect(sanitizeBuildersGateConfig(null)).toEqual({ enabled: true, reducedMotion: false });
    expect(
      sanitizeBuildersGateConfig({
        enabled: true,
        charge: 1.9,
        jumpProgress: -0.4,
        targetStarRgb: [1.5, 0.5, -0.2],
        angularRadiusRad: 0.9,
        reducedMotion: true,
      }),
    ).toEqual({
      enabled: true,
      charge: 1,
      jumpProgress: 0,
      targetStarRgb: [1, 0.5, 0],
      angularRadiusRad: 0.35,
      reducedMotion: true,
    });
    expect(
      sanitizeBuildersGateConfig({
        enabled: false,
        charge: Number.NaN,
        angularRadiusRad: 0.001,
      }),
    ).toEqual({
      enabled: false,
      angularRadiusRad: 0.02,
    });
  });

  it('syncs ring, reducedMotion, system-space charge boost, custom state events, and stop() clear end-to-end', () => {
    const { spec: ringA } = ringSpecFromName('builders-gate-alpha', { ringClass: 'small' });
    const { spec: ringB } = ringSpecFromName('builders-gate-beta', { ringClass: 'medium' });
    const { scope, emitWorkerMsg } = makeWorkerScopePair();
    const { portA, portB, isClosedA } = makeFakePortPair();
    const fakeMql = makeFakeMql(false);
    const fakeDoc = makeFakeDoc();

    const setGateState = vi.fn();
    const setReducedMotion = vi.fn();
    const setRing = vi.fn();
    const fakePass: BuildersGatePassTaker = {
      name: 'builders-gate',
      order: BUILDERS_GATE_PASS_ORDER,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setGateState,
      setReducedMotion,
      setRing,
    };

    const baseOnPasses = vi.fn();
    const hooks = composeRenderWorkerBridges(scope, { onPasses: baseOnPasses });
    emitWorkerMsg({ [BUILDERS_GATE_PORT_KEY]: true, port: portB });
    hooks.onPasses?.([fakePass as RenderPass], ringA);
    expect(baseOnPasses).toHaveBeenCalledTimes(1);
    expect(setRing).toHaveBeenCalledWith(ringA);

    const ringListener: { cb: ((u: AppRingUpdate) => void) | null } = { cb: null };
    const ctrl = attachBuildersGate(
      {
        spec: ringA,
        started: Promise.resolve(true),
        onRingChange: (cb: (u: AppRingUpdate) => void) => {
          ringListener.cb = cb;
          return () => {
            ringListener.cb = null;
          };
        },
      } as unknown as App,
      {
        renderPort: portA,
        win: { matchMedia: () => fakeMql.mql },
        doc: fakeDoc.doc,
      },
    );

    expect(setGateState).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, reducedMotion: false }),
    );

    // Live system-space transition boosts gate containment charge.
    fakeDoc.dispatch('arcward:system-space-render', { active: true, blendAlpha: 1.0 });
    expect(setGateState).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, charge: expect.closeTo(0.9, 5) }),
    );

    // Custom state event updates jumpProgress & targetStarRgb cleanly.
    fakeDoc.dispatch(BUILDERS_GATE_STATE_EVENT, {
      charge: 0.75,
      jumpProgress: 0.4,
      targetStarRgb: [0.4, 0.7, 1.0],
    });
    expect(setGateState).toHaveBeenLastCalledWith(
      expect.objectContaining({
        enabled: true,
        charge: 0.75,
        jumpProgress: 0.4,
        targetStarRgb: [0.4, 0.7, 1.0],
      }),
    );

    // Live reducedMotion toggle propagates to pass.
    fakeMql.fire(true);
    expect(setReducedMotion).toHaveBeenLastCalledWith(true);

    // Ring swap propagates new ring and disables stale key until new ring update arrives.
    hooks.onRing?.(ringB);
    expect(setRing).toHaveBeenLastCalledWith(ringB);
    expect(setGateState).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    ringListener.cb?.({ spec: ringB } as AppRingUpdate);
    expect(setGateState).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );

    // Rejects stale messages targeting previous ringKey.
    const sender = createBuildersGateSender(portA);
    const prevCalls = setGateState.mock.calls.length;
    sender.send(ringKey(ringA), { enabled: true, charge: 0.12 });
    expect(setGateState.mock.calls.length).toBe(prevCalls);

    // Stop disables pass, unsubscribes listeners, and closes port.
    ctrl.stop();
    expect(setGateState).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    expect(fakeMql.listenerCount()).toBe(0);
    expect(fakeDoc.listenerCount('arcward:system-space-render')).toBe(0);
    expect(fakeDoc.listenerCount(BUILDERS_GATE_STATE_EVENT)).toBe(0);
    expect(isClosedA()).toBe(true);
  });

  it('supports direct sender injection and explicit setGateState updates', () => {
    const { spec } = ringSpecFromName('builders-gate-direct', { ringClass: 'small' });
    const sender: BuildersGateSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(),
      close: vi.fn(),
    };
    const ctrl = attachBuildersGate(
      {
        spec,
        started: Promise.resolve(true),
        onRingChange: () => () => {},
      } as unknown as App,
      { renderSender: sender, win: { matchMedia: () => makeFakeMql(true).mql } },
    );

    expect(sender.send).toHaveBeenCalledWith(
      ringKey(spec),
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );
    ctrl.setGateState({ charge: 0.95, jumpProgress: 0.5 });
    expect(sender.send).toHaveBeenLastCalledWith(
      ringKey(spec),
      expect.objectContaining({ enabled: true, charge: 0.95, jumpProgress: 0.5 }),
    );
    ctrl.stop();
    expect(sender.clear).toHaveBeenCalledWith(ringKey(spec));
    expect(sender.close).toHaveBeenCalledTimes(1);
  });
});

describe('rim-launch-plumes boot controller & render-worker MessagePort bridge', () => {
  it('sanitizes config values cleanly and rejects malformed payloads', () => {
    expect(sanitizeRimLaunchPlumesConfig(null)).toEqual({ enabled: true, reducedMotion: false });
    expect(
      sanitizeRimLaunchPlumesConfig({
        enabled: true,
        intensity: 2.5,
        corridorAzimuthRad: 1.25,
        reducedMotion: true,
      }),
    ).toEqual({
      enabled: true,
      intensity: 1,
      corridorAzimuthRad: 1.25,
      reducedMotion: true,
    });
    expect(
      sanitizeRimLaunchPlumesConfig({
        enabled: false,
        intensity: -0.5,
        corridorAzimuthRad: Number.POSITIVE_INFINITY,
      }),
    ).toEqual({
      enabled: false,
      intensity: 0,
    });
  });

  it('syncs ring, reducedMotion, launchArcProgress boost, custom state events, and stop() clear end-to-end', () => {
    const { spec: ringA } = ringSpecFromName('rim-plumes-alpha', { ringClass: 'small' });
    const { spec: ringB } = ringSpecFromName('rim-plumes-beta', { ringClass: 'medium' });
    const { scope, emitWorkerMsg } = makeWorkerScopePair();
    const { portA, portB, isClosedA } = makeFakePortPair();
    const fakeMql = makeFakeMql(false);
    const fakeDoc = makeFakeDoc();

    const setOverride = vi.fn();
    const setReducedMotion = vi.fn();
    const setRing = vi.fn();
    const fakePass: RimLaunchPlumesPassTaker = {
      name: 'rim-launch-plumes',
      order: RIM_LAUNCH_PLUMES_PASS_ORDER,
      init: async () => {},
      encode: () => {},
      destroy: () => {},
      setOverride,
      setReducedMotion,
      setRing,
    };

    const hooks = composeRenderWorkerBridges(scope, {});
    emitWorkerMsg({ [RIM_LAUNCH_PLUMES_PORT_KEY]: true, port: portB });
    hooks.onPasses?.([fakePass as RenderPass], ringA);
    expect(setRing).toHaveBeenCalledWith(ringA);

    const ringListener: { cb: ((u: AppRingUpdate) => void) | null } = { cb: null };
    const ctrl = attachRimLaunchPlumes(
      {
        spec: ringA,
        started: Promise.resolve(true),
        onRingChange: (cb: (u: AppRingUpdate) => void) => {
          ringListener.cb = cb;
          return () => {
            ringListener.cb = null;
          };
        },
      } as unknown as App,
      {
        renderPort: portA,
        win: { matchMedia: () => fakeMql.mql },
        doc: fakeDoc.doc,
      },
    );

    expect(setOverride).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, reducedMotion: false }),
    );

    // Live rim-port launch arc boosts plume intensity cleanly.
    fakeDoc.dispatch('arcward:system-space-render', { active: true, launchArcProgress: 1.0 });
    expect(setOverride).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, intensity: expect.closeTo(1.0, 5) }),
    );

    // Custom state event updates intensity & azimuth cleanly.
    fakeDoc.dispatch(RIM_LAUNCH_PLUMES_STATE_EVENT, {
      intensity: 0.8,
      corridorAzimuthRad: 0.75,
    });
    expect(setOverride).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, intensity: 0.8, corridorAzimuthRad: 0.75 }),
    );

    // Live reducedMotion toggle propagates to pass.
    fakeMql.fire(true);
    expect(setReducedMotion).toHaveBeenLastCalledWith(true);

    // Ring swap propagates new ring and disables stale key until new ring update arrives.
    hooks.onRing?.(ringB);
    expect(setRing).toHaveBeenLastCalledWith(ringB);
    expect(setOverride).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    ringListener.cb?.({ spec: ringB } as AppRingUpdate);
    expect(setOverride).toHaveBeenLastCalledWith(
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );

    // Rejects stale messages targeting previous ringKey.
    const sender = createRimLaunchPlumesSender(portA);
    const prevCalls = setOverride.mock.calls.length;
    sender.send(ringKey(ringA), { enabled: true, intensity: 0.25 });
    expect(setOverride.mock.calls.length).toBe(prevCalls);

    // Stop disables pass, unsubscribes listeners, and closes port.
    ctrl.stop();
    expect(setOverride).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
    expect(fakeMql.listenerCount()).toBe(0);
    expect(fakeDoc.listenerCount('arcward:system-space-render')).toBe(0);
    expect(fakeDoc.listenerCount(RIM_LAUNCH_PLUMES_STATE_EVENT)).toBe(0);
    expect(isClosedA()).toBe(true);
  });

  it('supports direct sender injection and explicit setOverride updates', () => {
    const { spec } = ringSpecFromName('rim-plumes-direct', { ringClass: 'small' });
    const sender: RimLaunchPlumesSender = {
      send: vi.fn(),
      setReducedMotion: vi.fn(),
      clear: vi.fn(),
      close: vi.fn(),
    };
    const ctrl = attachRimLaunchPlumes(
      {
        spec,
        started: Promise.resolve(true),
        onRingChange: () => () => {},
      } as unknown as App,
      { renderSender: sender, win: { matchMedia: () => makeFakeMql(true).mql } },
    );

    expect(sender.send).toHaveBeenCalledWith(
      ringKey(spec),
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );
    ctrl.setOverride({ intensity: 0.9, corridorAzimuthRad: 1.5 });
    expect(sender.send).toHaveBeenLastCalledWith(
      ringKey(spec),
      expect.objectContaining({ enabled: true, intensity: 0.9, corridorAzimuthRad: 1.5 }),
    );
    ctrl.stop();
    expect(sender.clear).toHaveBeenCalledWith(ringKey(spec));
    expect(sender.close).toHaveBeenCalledTimes(1);
  });
});
