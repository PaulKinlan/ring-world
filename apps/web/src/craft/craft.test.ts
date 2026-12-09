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
});
