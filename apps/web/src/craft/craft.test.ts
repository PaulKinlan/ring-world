import { PROTOCOL_VERSION } from '@arcward/core';
import type { UiCraftState } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import {
  clearCraftTelemetry,
  publishCraftTelemetry,
  readLatestCraftTelemetry,
  registerCraftBridge,
  subscribeCraftTelemetry,
} from './bridge.ts';
import { createCraftController } from './controller.ts';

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

    // Hot-swapping rings clears cached craft telemetry immediately so audio/UI never read stale craft state.
    for (const cb of ringListeners) {
      cb({ mode: 'walk' } as unknown as AppRingUpdate);
    }
    expect(readLatestCraftTelemetry(app)).toBeUndefined();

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
});
