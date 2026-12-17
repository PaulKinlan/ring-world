import { PROTOCOL_VERSION } from '@arcward/core';
import type { UiCraftState } from '@arcward/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  clearCraftTelemetry,
  craftUiApi,
  publishCraftTelemetry,
  readLatestCraftTelemetry,
  registerCraftBridge,
  resetCraftRenderState,
  subscribeCraftTelemetry,
} from './bridge.ts';
import { createCraftController } from './controller.ts';

afterEach(() => {
  vi.unstubAllGlobals();
});

function makeTelemetry(overrides: Partial<UiCraftState> = {}): UiCraftState {
  return {
    tier: 'flycycle',
    mounted: true,
    speedMps: 42,
    velS: 42,
    velU: 0,
    velH: 0,
    altAglM: 12,
    energy: 0.9,
    boostActive: false,
    overWater: false,
    grounded: false,
    airDensity: 1,
    effectiveG: 1,
    rollRad: 0,
    reducedMotion: false,
    ...overrides,
  };
}

describe('craft bridge and controller (#1054)', () => {
  it('isolates throwing and self-unsubscribing listeners in publishCraftTelemetry and subscribeCraftTelemetry', () => {
    const renderSend = vi.fn();
    const app = { render: { send: renderSend } } as unknown as App;
    const unregister = registerCraftBridge(app, {
      setCraftTier: vi.fn(),
      setCraftReducedMotion: vi.fn(),
    });

    const seenB: UiCraftState[] = [];
    const seenC: UiCraftState[] = [];
    const offA = subscribeCraftTelemetry(app, () => {
      throw new Error('listener A crashed');
    });
    let offB: (() => void) | undefined;
    offB = subscribeCraftTelemetry(app, (t) => {
      seenB.push(t);
      offB?.();
    });
    const offC = subscribeCraftTelemetry(app, (t) => {
      seenC.push(t);
    });

    const snap = makeTelemetry({ speedMps: 55 });
    expect(() => publishCraftTelemetry(app, snap)).not.toThrow();
    expect(seenB).toEqual([snap]);
    expect(seenC).toEqual([snap]);

    // Late subscriber that throws during replay must not break subscription or throw out.
    let offD: (() => void) | undefined;
    expect(() => {
      offD = subscribeCraftTelemetry(app, () => {
        throw new Error('replay boom');
      });
    }).not.toThrow();

    offA();
    offC();
    offD?.();
    unregister();
  });

  it('syncs lastSimMode on onRingChange and resets render craft state on stop() when mounted', () => {
    const simSent: unknown[] = [];
    const renderSent: unknown[] = [];
    const simListeners = new Map<string, Set<(m: never) => void>>();
    const ringListeners = new Set<(next: AppRingUpdate) => void>();

    const app = {
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: (type: string, cb: (m: never) => void) => {
          let set = simListeners.get(type);
          if (!set) {
            set = new Set();
            simListeners.set(type, set);
          }
          set.add(cb);
          return () => set.delete(cb);
        },
      },
      render: {
        send: (msg: unknown) => renderSent.push(msg),
      },
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const unregister = registerCraftBridge(app, {
      setCraftTier: vi.fn(),
      setCraftReducedMotion: vi.fn(),
    });
    const ctrl = createCraftController(app);

    // Hot-swap into a ring starting in fly mode without a preceding sim 'view' frame.
    for (const cb of ringListeners) {
      cb({ mode: 'fly' } as unknown as AppRingUpdate);
    }

    // Equipping a craft must send setMode:'walk' before setCraftTier.
    ctrl.setCraftTier('flycycle');
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'flycycle' });

    // Receive mounted craft telemetry from sim, then stop controller -> render worker gets reset.
    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({ tier: 'flycycle', mounted: true }),
      } as never);
    }
    expect(readLatestCraftTelemetry(app)?.tier).toBe('flycycle');

    const picker = vi.fn();
    const unsubscribe = subscribeCraftTelemetry(app, picker);
    // Hot-swapping rings clears cached craft telemetry immediately so audio/UI never read stale craft state.
    for (const cb of ringListeners) {
      cb({ mode: 'walk' } as unknown as AppRingUpdate);
    }
    expect(readLatestCraftTelemetry(app)).toBeUndefined();

    expect(picker).toHaveBeenLastCalledWith(
      expect.objectContaining({ tier: 'none', mounted: false }),
    );
    unsubscribe();
    for (const cb of simListeners.get('view') ?? []) cb({ mode: 'fly' } as never);
    ctrl.setCraftTier('none');
    expect(simSent.slice(-2)).toEqual([
      { v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' },
      { v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'none' },
    ]);

    // Re-publish mounted telemetry, then stop controller -> render worker gets reset & cache clears.
    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({ tier: 'flycycle', mounted: true }),
      } as never);
    }
    renderSent.length = 0;
    ctrl.stop();
    expect(readLatestCraftTelemetry(app)).toBeUndefined();
    expect(renderSent).toContainEqual(
      expect.objectContaining({ type: 'setCraftState', tier: 'none', mounted: false }),
    );

    clearCraftTelemetry(app);
    unregister();
  });

  it('resets render craft state on stop() when unmounted suit tier was active (#331)', () => {
    const renderSent: unknown[] = [];
    const simListeners = new Map<string, Set<(m: never) => void>>();
    const app = {
      sim: {
        send: vi.fn(),
        on: (type: string, cb: (m: never) => void) => {
          let set = simListeners.get(type);
          if (!set) {
            set = new Set();
            simListeners.set(type, set);
          }
          set.add(cb);
          return () => set.delete(cb);
        },
      },
      render: {
        send: (msg: unknown) => renderSent.push(msg),
      },
    } as unknown as App;

    const unregister = registerCraftBridge(app, {
      setCraftTier: vi.fn(),
      setCraftReducedMotion: vi.fn(),
    });
    const ctrl = createCraftController(app);

    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({ tier: 'suit', mounted: false, boostActive: true }),
      } as never);
    }
    renderSent.length = 0;
    ctrl.stop();
    expect(renderSent).toContainEqual(
      expect.objectContaining({ type: 'setCraftState', tier: 'none', mounted: false }),
    );
    unregister();
  });

  it('resets render state on mid-flight ring switch, rejects invalid tier, isolates throwing render/disposers, and sanitizes NaN telemetry (#1911)', () => {
    const simListeners = new Map<string, Set<(m: never) => void>>();
    const ringListeners = new Set<(next: { mode?: 'walk' | 'fly' }) => void>();
    const simSent: unknown[] = [];
    const renderSent: unknown[] = [];
    let throwRender = false;
    const app = {
      sim: {
        send: (msg: unknown) => simSent.push(msg),
        on: (type: string, cb: (m: never) => void) => {
          let set = simListeners.get(type);
          if (!set) {
            set = new Set();
            simListeners.set(type, set);
          }
          set.add(cb);
          return () => {
            set.delete(cb);
            if (type === 'view') throw new Error('disposer failed');
          };
        },
      },
      render: {
        send: (msg: unknown) => {
          if (throwRender) throw new Error('render port detached');
          renderSent.push(msg);
        },
      },
      onRingChange: (cb: (next: { mode?: 'walk' | 'fly' }) => void) => {
        ringListeners.add(cb);
        return () => ringListeners.delete(cb);
      },
    } as unknown as App;

    const unregister = registerCraftBridge(app, {
      setCraftTier: vi.fn(),
      setCraftReducedMotion: vi.fn(),
    });
    const ctrl = createCraftController(app);
    const seenSub: UiCraftState[] = [];
    const unsub = subscribeCraftTelemetry(app, (t) => seenSub.push(t));

    // 1. Invalid runtime tier must not exit fly mode or send setCraftTier.
    for (const cb of simListeners.get('view') ?? []) cb({ mode: 'fly' } as never);
    ctrl.setCraftTier('invalid-tier' as unknown as 'ship');
    expect(simSent).toEqual([]);

    // 2. Non-finite telemetry fields are sanitized when forwarding to render worker.
    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({
          tier: 'ship',
          mounted: true,
          speedMps: Number.NaN,
          airDensity: Number.NaN,
          effectiveG: Number.POSITIVE_INFINITY,
          rollRad: Number.NaN,
        }),
      } as never);
    }
    expect(renderSent[renderSent.length - 1]).toEqual(
      expect.objectContaining({
        type: 'setCraftState',
        tier: 'ship',
        speedMps: 0,
        airDensity: 1,
        effectiveG: 1,
        rollRad: 0,
      }),
    );

    // 3. Throwing render.send() must not block sibling telemetry subscribers.
    throwRender = true;
    const prevCount = seenSub.length;
    publishCraftTelemetry(app, makeTelemetry({ tier: 'flycycle', mounted: true }));
    expect(seenSub.length).toBe(prevCount + 1);
    throwRender = false;

    // 4. Mid-flight onRingChange resets CraftPass render state immediately.
    renderSent.length = 0;
    for (const cb of ringListeners) cb({ mode: undefined });
    expect(renderSent).toContainEqual(
      expect.objectContaining({ type: 'setCraftState', tier: 'none', mounted: false }),
    );
    expect(readLatestCraftTelemetry(app)).toBeUndefined();

    // 5. Throwing disposer during stop() still completes resetCraftRenderState cleanly.
    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({ tier: 'flycycle', mounted: true }),
      } as never);
    }
    renderSent.length = 0;
    expect(() => ctrl.stop()).not.toThrow();
    expect(renderSent).toContainEqual(
      expect.objectContaining({ type: 'setCraftState', tier: 'none', mounted: false }),
    );

    unsub();
    unregister();
  });

  it('guards nullish/invalid app, telemetry, handlers, -0 normalization, and throwing teardown ports', () => {
    // 1. Nullish/primitive app & invalid callbacks never throw across bridge helpers.
    expect(() =>
      registerCraftBridge(null as unknown as App, {
        setCraftTier: vi.fn(),
        setCraftReducedMotion: vi.fn(),
      }),
    ).not.toThrow();
    const validApp = { render: { send: vi.fn() } } as unknown as App;
    expect(() =>
      registerCraftBridge(validApp, {} as unknown as Parameters<typeof registerCraftBridge>[1]),
    ).not.toThrow();
    expect(() => publishCraftTelemetry(null as unknown as App, makeTelemetry())).not.toThrow();
    expect(() => publishCraftTelemetry(validApp, null as unknown as UiCraftState)).not.toThrow();
    expect(readLatestCraftTelemetry(null as unknown as App)).toBeUndefined();
    expect(() => clearCraftTelemetry(null as unknown as App)).not.toThrow();
    expect(() => resetCraftRenderState(null as unknown as App)).not.toThrow();
    expect(subscribeCraftTelemetry(validApp, 'bad' as unknown as () => void)).toBeTypeOf(
      'function',
    );
    expect(craftUiApi(null as unknown as App)).toEqual({});

    // 2. resetCraftRenderState isolates throwing render.send() and still clears cached telemetry.
    const renderMsgs: unknown[] = [];
    let throwReset = false;
    const setTier = vi.fn();
    const setRM = vi.fn();
    const app = {
      render: {
        send: (msg: unknown) => {
          if (throwReset) throw new Error('render closed');
          renderMsgs.push(msg);
        },
      },
    } as unknown as App;
    const unregister = registerCraftBridge(app, {
      setCraftTier: setTier,
      setCraftReducedMotion: setRM,
    });
    publishCraftTelemetry(
      app,
      makeTelemetry({
        tier: 'unknown' as unknown as UiCraftState['tier'],
        speedMps: -0,
        velS: -0,
        rollRad: -0,
      }),
    );
    const forwarded = renderMsgs[renderMsgs.length - 1] as Record<string, unknown>;
    expect(forwarded.tier).toBe('none');
    expect(Object.is(forwarded.speedMps, 0)).toBe(true);
    expect(Object.is(forwarded.velS, 0)).toBe(true);
    expect(Object.is(forwarded.rollRad, 0)).toBe(true);

    // craftUiApi validates tiers and coerces reducedMotion cleanly.
    const ui = craftUiApi(app);
    ui.setCraftTier?.('bogus' as unknown as 'ship');
    expect(setTier).not.toHaveBeenCalled();
    ui.setCraftTier?.('ship');
    expect(setTier).toHaveBeenCalledWith('ship');
    ui.setCraftReducedMotion?.(1 as unknown as boolean);
    expect(setRM).toHaveBeenCalledWith(true);

    // Throwing render.send during resetCraftRenderState does not leak or keep stale cache.
    throwReset = true;
    expect(() => resetCraftRenderState(app)).not.toThrow();
    expect(readLatestCraftTelemetry(app)).toBeUndefined();

    // Double unsubscribe in subscribeCraftTelemetry stays safe even after re-subscribing.
    const seen: UiCraftState[] = [];
    const off1 = subscribeCraftTelemetry(app, (t) => seen.push(t));
    off1();
    off1();
    const off2 = subscribeCraftTelemetry(app, (t) => seen.push(t));
    publishCraftTelemetry(app, makeTelemetry({ tier: 'suit', mounted: false }));
    expect(seen).toHaveLength(1);
    off2();
    unregister();
  });

  it('guards nullish/partial app, malformed sim messages, throwing sim.send, and matchMedia lifecycle in createCraftController', () => {
    // 1. Nullish app returns inert controller.
    const inert = createCraftController(null as unknown as App);
    expect(() => {
      inert.setCraftTier('ship');
      inert.setCraftReducedMotion(true);
      inert.stop();
    }).not.toThrow();

    // 2. Stub window.matchMedia without removeEventListener + throwing sim.send + malformed events.
    let mqlListener: ((e: MediaQueryListEvent) => void) | undefined;
    vi.stubGlobal('window', {
      matchMedia: () => ({
        matches: true,
        addEventListener: (_t: string, cb: (e: MediaQueryListEvent) => void) => {
          mqlListener = cb;
        },
      }),
    });

    const simListeners = new Map<string, Set<(m: never) => void>>();
    const renderSent: unknown[] = [];
    const simSent: unknown[] = [];
    let throwSimSend = true;
    const partialApp = {
      sim: {
        send: (msg: unknown) => {
          if (throwSimSend) throw new Error('sim port closed');
          simSent.push(msg);
        },
        on: (type: string, cb: (m: never) => void) => {
          let set = simListeners.get(type);
          if (!set) {
            set = new Set();
            simListeners.set(type, set);
          }
          set.add(cb);
          // Return non-function for 'craft' to verify controller skips invalid disposers cleanly.
          if (type === 'craft') return undefined as unknown as () => void;
          return () => set.delete(cb);
        },
      },
      render: {
        send: () => {
          throw new Error('render port closed');
        },
      },
      readCurrentView: () => ({ mode: 'fly' }),
    } as unknown as App;

    const ctrl = createCraftController(partialApp);
    // Throwing boot sim.send does not crash creation; enable sim.send for action checks.
    throwSimSend = false;

    // Malformed sim payloads are safely ignored without updating telemetry cache.
    for (const cb of simListeners.get('view') ?? []) cb(null as never);
    for (const cb of simListeners.get('craft') ?? []) {
      cb(null as never);
      cb({ v: PROTOCOL_VERSION, type: 'craft', tier: 'invalid-tier', mounted: true } as never);
    }
    expect(readLatestCraftTelemetry(partialApp)).toBeUndefined();

    // matchMedia 'change' forwards even with nullish event -> boolean false, and stops after stop().
    mqlListener?.(null as unknown as MediaQueryListEvent);
    expect(simSent).toContainEqual({
      v: PROTOCOL_VERSION,
      type: 'setCraftOptions',
      reducedMotion: false,
    });

    // readCurrentView mode === 'fly' triggers walk transition before setCraftTier.
    ctrl.setCraftTier('flycycle');
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setMode', mode: 'walk' });
    expect(simSent).toContainEqual({ v: PROTOCOL_VERSION, type: 'setCraftTier', tier: 'flycycle' });

    // Even when render.send throws during stop() cleanup after valid craft telemetry, stop() never throws.
    for (const cb of simListeners.get('craft') ?? []) {
      cb({
        v: PROTOCOL_VERSION,
        type: 'craft',
        ...makeTelemetry({ tier: 'flycycle', mounted: true }),
      } as never);
    }
    expect(() => ctrl.stop()).not.toThrow();
    expect(renderSent).toHaveLength(0);

    // Post-stop actions and events are complete no-ops.
    simSent.length = 0;
    ctrl.setCraftTier('ship');
    ctrl.setCraftReducedMotion(true);
    mqlListener?.({ matches: true } as MediaQueryListEvent);
    expect(simSent).toEqual([]);
  });

  it('exposes craftUiApi and queues pre-registration calls when craft is active on app.flags', () => {
    const staggeredApp = { flags: ['ui-onboarding-and-privacy', 'craft'] } as unknown as App;
    const uiApi = craftUiApi(staggeredApp);
    expect(typeof uiApi.setCraftTier).toBe('function');
    expect(typeof uiApi.setCraftReducedMotion).toBe('function');

    uiApi.setCraftReducedMotion?.(true);
    uiApi.setCraftTier?.('flycycle');

    const tiers: string[] = [];
    const reduced: boolean[] = [];
    const dispose = registerCraftBridge(staggeredApp, {
      setCraftTier: (tier) => tiers.push(tier),
      setCraftReducedMotion: (rm) => reduced.push(rm),
    });
    expect(reduced).toEqual([true]);
    expect(tiers).toEqual(['flycycle']);

    uiApi.setCraftTier?.('ship');
    expect(tiers).toEqual(['flycycle', 'ship']);

    dispose();
    expect(craftUiApi(staggeredApp)).toEqual({});
    uiApi.setCraftTier?.('suit');
    expect(tiers).toEqual(['flycycle', 'ship']);
  });
});
