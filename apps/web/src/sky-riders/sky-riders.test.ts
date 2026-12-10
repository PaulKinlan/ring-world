import type { WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachSkyRiders, isHabitableForSkyRiders } from './boot.ts';
import {
  attachSkyRidersRenderBridge,
  createSkyRidersSender,
  isSkyRidersPortMessage,
  SKY_RIDERS_DEFAULT_DRAW_DIST_M,
  SKY_RIDERS_MAX_DRAW_DIST_M,
  SKY_RIDERS_MIN_DRAW_DIST_M,
  sanitizeSkyRidersConfig,
} from './render-bridge.ts';

describe('sky-riders boot & render-bridge hardening', () => {
  it('normalizes trimmed mixed-case wrecked rings and rejects airless/array specs in isHabitableForSkyRiders', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    expect(isHabitableForSkyRiders(spec)).toBe(true);
    expect(isHabitableForSkyRiders(null)).toBe(false);
    expect(isHabitableForSkyRiders([] as never)).toBe(false);
    expect(isHabitableForSkyRiders({ ...spec, circumferenceM: 0 })).toBe(false);
    expect(
      isHabitableForSkyRiders({ ...spec, atmosphere: { ...spec.atmosphere, density: 0.01 } }),
    ).toBe(false);
    expect(
      isHabitableForSkyRiders({ ...spec, condition: '  WrEcKeD ' as unknown as 'wrecked' }),
    ).toBe(false);
  });

  it('enforces Object.hasOwn, array/nullish guards, and async MessagePort delivery in render-bridge', async () => {
    const protoConfig = Object.create({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: 3200,
    });
    expect(sanitizeSkyRidersConfig(protoConfig)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
    });
    expect(sanitizeSkyRidersConfig([], [] as never)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: SKY_RIDERS_DEFAULT_DRAW_DIST_M,
    });
    expect(sanitizeSkyRidersConfig({ drawDistanceM: 999_999 }).drawDistanceM).toBe(
      SKY_RIDERS_MAX_DRAW_DIST_M,
    );
    expect(sanitizeSkyRidersConfig({ drawDistanceM: 1 }).drawDistanceM).toBe(
      SKY_RIDERS_MIN_DRAW_DIST_M,
    );

    const protoPortMsg = Object.create({
      __arcwardSkyRidersPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isSkyRidersPortMessage(protoPortMsg)).toBe(false);
    expect(isSkyRidersPortMessage([])).toBe(false);

    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let s = listeners.get(type);
          if (!s) {
            s = new Set();
            listeners.set(type, s);
          }
          s.add(fn);
        },
      };
      const setEnabled = vi.fn();
      const setReducedMotion = vi.fn();
      const setDrawDistanceM = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});

      const hooks = attachSkyRidersRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        [] as never,
      );
      hooks.onPasses?.([null as never], spec);
      hooks.onPasses?.(
        [
          {
            name: 'sky-riders',
            order: 334,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setEnabled,
            setReducedMotion,
            setDrawDistanceM,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: protoPortMsg } as MessageEvent);
        fn({ data: { __arcwardSkyRidersPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createSkyRidersSender(ch.port1);
      sender.setConfig(null as never);
      sender.setConfig([] as never);

      sender.setConfig({ enabled: true, reducedMotion: true, drawDistanceM: 3100 });
      await vi.waitFor(
        () => {
          expect(setDrawDistanceM).toHaveBeenLastCalledWith(3100);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
          expect(setEnabled).toHaveBeenLastCalledWith(true);
        },
        { interval: 5 },
      );

      sender.clear();
      await vi.waitFor(
        () => {
          expect(setEnabled).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('guards nullish/array opts and isolates throwing callbacks/teardown in attachSkyRiders', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    let ringCb: ((next: AppRingUpdate) => void) | null = null;
    const fakeApp = {
      spec,
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringCb = cb;
        return () => {
          throw new Error('unsub failed');
        };
      },
    } as unknown as App;

    const arrCtrl = attachSkyRiders(fakeApp, [] as never);
    expect(() => arrCtrl.stop()).not.toThrow();

    let cleared = 0;
    let closed = 0;
    const ctrl = attachSkyRiders(fakeApp, {
      win: {
        matchMedia: () => {
          throw new Error('matchMedia broken');
        },
      } as unknown as Window,
      renderSender: {
        setConfig: () => {},
        setReducedMotion: () => {},
        clear: () => {
          cleared += 1;
          throw new Error('clear failed');
        },
        close: () => {
          closed += 1;
        },
      },
    });

    ctrl.setDrawDistanceM(10_000);
    expect(ctrl.drawDistanceM).toBe(SKY_RIDERS_MAX_DRAW_DIST_M);
    ctrl.setEnabled(false);
    expect(ctrl.enabled).toBe(false);
    ctrl.setReducedMotion(true);
    expect(ctrl.reducedMotion).toBe(true);

    const invokeRing = ringCb as ((next: AppRingUpdate) => void) | null;
    invokeRing?.({ spec } as unknown as AppRingUpdate);

    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBe(1);
    expect(closed).toBe(1);
  });
});
