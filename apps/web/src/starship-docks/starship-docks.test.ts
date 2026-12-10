import type { WorkerScope } from '@arcward/core';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachStarshipDocks, isSuitableForStarshipDocks } from './boot.ts';
import {
  attachStarshipDocksRenderBridge,
  createStarshipDocksSender,
  isStarshipDocksPortMessage,
  STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
  STARSHIP_DOCKS_MAX_DRAW_DIST_M,
  STARSHIP_DOCKS_MIN_DRAW_DIST_M,
  sanitizeStarshipDocksConfig,
} from './render-bridge.ts';

describe('starship-docks boot & render-bridge hardening', () => {
  it('normalizes trimmed mixed-case wrecked rings and rejects array/invalid specs in isSuitableForStarshipDocks', () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    expect(isSuitableForStarshipDocks(spec)).toBe(true);
    expect(isSuitableForStarshipDocks(null)).toBe(false);
    expect(isSuitableForStarshipDocks([] as never)).toBe(false);
    expect(isSuitableForStarshipDocks({ ...spec, circumferenceM: 0 })).toBe(false);
    expect(isSuitableForStarshipDocks({ ...spec, condition: 'wrecked' })).toBe(false);
    expect(
      isSuitableForStarshipDocks({ ...spec, condition: '  WRECKED ' as unknown as 'wrecked' }),
    ).toBe(false);
  });

  it('enforces Object.hasOwn, array/nullish guards, and async MessagePort delivery in render-bridge', async () => {
    const protoConfig = Object.create({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: 4200,
    });
    expect(sanitizeStarshipDocksConfig(protoConfig)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
    });
    expect(sanitizeStarshipDocksConfig([], [] as never)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistanceM: STARSHIP_DOCKS_DEFAULT_DRAW_DIST_M,
    });
    expect(
      sanitizeStarshipDocksConfig({
        enabled: false,
        reducedMotion: true,
        drawDistanceM: 999_999,
      }),
    ).toEqual({
      enabled: false,
      reducedMotion: true,
      drawDistanceM: STARSHIP_DOCKS_MAX_DRAW_DIST_M,
    });
    expect(sanitizeStarshipDocksConfig({ drawDistanceM: 1 }).drawDistanceM).toBe(
      STARSHIP_DOCKS_MIN_DRAW_DIST_M,
    );

    const protoPortMsg = Object.create({
      __arcwardStarshipDocksPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isStarshipDocksPortMessage(protoPortMsg)).toBe(false);
    expect(isStarshipDocksPortMessage([])).toBe(false);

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

      // Guard array/nullish baseHooks and null pass entries cleanly.
      const hooks = attachStarshipDocksRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        [] as never,
      );
      hooks.onPasses?.([null as never], spec);
      hooks.onPasses?.(
        [
          {
            name: 'starship-docks',
            order: 290,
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
        fn({ data: { __arcwardStarshipDocksPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createStarshipDocksSender(ch.port1);
      // Nullish/array setConfig must be ignored cleanly.
      sender.setConfig(null as never);
      sender.setConfig([] as never);

      sender.setConfig({ enabled: true, reducedMotion: true, drawDistanceM: 3800 });
      await vi.waitFor(
        () => {
          expect(setDrawDistanceM).toHaveBeenLastCalledWith(3800);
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

  it('guards nullish/array opts and isolates throwing callbacks/teardown in attachStarshipDocks', () => {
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

    // Array/nullish opts must not throw.
    const arrCtrl = attachStarshipDocks(fakeApp, [] as never);
    expect(() => arrCtrl.stop()).not.toThrow();

    const configs: Array<{ enabled?: boolean; reducedMotion?: boolean; drawDistanceM?: number }> =
      [];
    let cleared = 0;
    let closed = 0;
    const ctrl = attachStarshipDocks(fakeApp, {
      win: {
        matchMedia: () => {
          throw new Error('matchMedia broken');
        },
      } as unknown as Window,
      renderSender: {
        setConfig: (c) => {
          configs.push(c);
        },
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
    expect(ctrl.drawDistanceM).toBe(STARSHIP_DOCKS_MAX_DRAW_DIST_M);
    ctrl.setDrawDistanceM(Number.NaN);
    expect(ctrl.drawDistanceM).toBe(STARSHIP_DOCKS_MAX_DRAW_DIST_M);
    ctrl.setEnabled(false);
    expect(ctrl.enabled).toBe(false);
    ctrl.setReducedMotion(true);
    expect(ctrl.reducedMotion).toBe(true);

    const invokeRing = ringCb as ((next: AppRingUpdate) => void) | null;
    invokeRing?.({ spec } as unknown as AppRingUpdate);

    // stop() isolates throwing unsubRing/clear and still calls close().
    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBe(1);
    expect(closed).toBe(1);

    const lenAfterStop = configs.length;
    ctrl.setEnabled(true);
    ctrl.setDrawDistanceM(1000);
    ctrl.stop();
    expect(configs.length).toBe(lenAfterStop);
  });
});
