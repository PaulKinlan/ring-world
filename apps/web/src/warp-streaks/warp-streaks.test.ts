import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import type { UiCraftState } from '@arcward/ui';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { publishCraftTelemetry } from '../craft/bridge.ts';
import { attachWarpStreaks, safeWarpStreaksDeltaS, wrapWarpStreaksAbsS } from './boot.ts';
import {
  attachWarpStreaksRenderBridge,
  createWarpStreaksSender,
  isWarpStreaksPortMessage,
  MAX_WARP_STREAKS_RING_KEY_CHARS,
  sanitizeWarpStreaksMotion,
  type WarpStreaksMotionInput,
} from './render-bridge.ts';

describe('warp-streaks boot & render-bridge hardening', () => {
  it('wraps extreme ts0 without overflow and enforces own-prop + ringKey cap in render-bridge', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const C = spec.circumferenceM;

    const extreme = { ts0: 1e305, s: 1e308, u: 0, h: 40 };
    const wrapped = wrapWarpStreaksAbsS(extreme, C);
    expect(Number.isFinite(wrapped)).toBe(true);
    expect(wrapped).toBeGreaterThanOrEqual(0);
    expect(wrapped).toBeLessThan(C);
    expect(safeWarpStreaksDeltaS(extreme, extreme, C)).toBe(0);
    expect(safeWarpStreaksDeltaS([] as never, extreme, C)).toBe(0);

    const protoMotion = Object.create({
      speedMps: 400,
      boost: 1,
      underground: true,
      mode: 'ship',
      focusOffsetX: 0.1,
    });
    expect(sanitizeWarpStreaksMotion(protoMotion)).toEqual({
      speedMps: 0,
      boost: 0,
      underground: false,
    });
    expect(sanitizeWarpStreaksMotion([])).toEqual({
      speedMps: 0,
      boost: 0,
      underground: false,
    });

    const protoPortMsg = Object.create({
      __arcwardWarpStreaksPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isWarpStreaksPortMessage(protoPortMsg)).toBe(false);
    expect(isWarpStreaksPortMessage([])).toBe(false);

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
      const setMotionState = vi.fn();
      const setEnabled = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec: otherSpec } = ringSpecFromName('lapis-reef', {});
      const keyA = ringKey(spec);

      const hooks = attachWarpStreaksRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        [] as never,
      );
      hooks.onPasses?.([null as never], spec);
      hooks.onPasses?.(
        [
          {
            name: 'warp-streaks',
            order: 355,
            init: async () => {},
            setRing: () => {},
            encode: () => {},
            destroy: () => {},
            setMotionState,
            setEnabled,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: protoPortMsg } as MessageEvent);
        fn({ data: { __arcwardWarpStreaksPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createWarpStreaksSender(ch.port1);
      setMotionState.mockClear();
      sender.send('k'.repeat(MAX_WARP_STREAKS_RING_KEY_CHARS + 1), {
        speedMps: 300,
        boost: 1,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(setMotionState).not.toHaveBeenCalled();

      sender.send(
        keyA,
        { speedMps: 450, boost: 1.0, mode: 'ship', focusOffsetX: 0.08 },
        { enabled: true, reducedMotion: true },
      );
      await vi.waitFor(
        () => {
          expect(setEnabled).toHaveBeenLastCalledWith(true);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
          expect(setMotionState).toHaveBeenLastCalledWith(
            expect.objectContaining({ speedMps: 450, boost: 1.0, mode: 'ship' }),
          );
        },
        { interval: 5 },
      );

      hooks.onRing?.(otherSpec);
      expect(setEnabled).toHaveBeenLastCalledWith(false);
      hooks.onRing?.(spec);
      expect(setEnabled).toHaveBeenLastCalledWith(true);

      sender.clear(keyA);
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

  it('catches rejected app.started, guards NaN craft rollRad, pauses rAF on visibilitychange, and isolates teardown', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});

    const rejectedApp = {
      spec: undefined,
      started: Promise.reject(new Error('boot failed')),
      onRingChange: () => () => {
        throw new Error('unsub boom');
      },
    } as unknown as App;
    const ctrlReject = attachWarpStreaks(rejectedApp, [] as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(() => ctrlReject.stop()).not.toThrow();

    let hidden = false;
    const visListeners = new Set<() => void>();
    const fakeDoc = {
      addEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.add(fn);
      },
      removeEventListener: (type: string, fn: () => void) => {
        if (type === 'visibilitychange') visListeners.delete(fn);
      },
    };
    Object.defineProperty(fakeDoc, 'hidden', { get: () => hidden, configurable: true });

    let rafCount = 0;
    let cancelCount = 0;
    const fakeWin = {
      matchMedia: () => {
        throw new Error('matchMedia broken');
      },
      requestAnimationFrame: () => {
        rafCount += 1;
        return rafCount;
      },
      cancelAnimationFrame: () => {
        cancelCount += 1;
      },
    } as unknown as Pick<Window, 'matchMedia' | 'requestAnimationFrame' | 'cancelAnimationFrame'>;

    const sent: WarpStreaksMotionInput[] = [];
    let cleared = 0;
    let closed = 0;
    const fakeApp = {
      spec,
      readCurrentView: () => {
        throw new Error('view unavailable');
      },
      onRingChange: () => () => {
        throw new Error('ring unsub boom');
      },
    } as unknown as App;

    const ctrl = attachWarpStreaks(fakeApp, {
      doc: fakeDoc as unknown as Pick<
        Document,
        'hidden' | 'addEventListener' | 'removeEventListener'
      >,
      win: fakeWin,
      renderSender: {
        send: (_k, m) => sent.push(m),
        setReducedMotion: () => {},
        clear: () => {
          cleared += 1;
          throw new Error('clear boom');
        },
        close: () => {
          closed += 1;
        },
      },
    });
    expect(rafCount).toBe(1);

    // Non-finite rollRad/altAglM must produce finite focusOffsetX (never NaN!).
    const nanCraft: UiCraftState = {
      tier: 'ship',
      mounted: true,
      speedMps: 380,
      velS: 380,
      velU: 0,
      velH: 0,
      altAglM: Number.NaN,
      energy: 1,
      boostActive: true,
      overWater: false,
      grounded: false,
      airDensity: 1,
      effectiveG: 1,
      rollRad: Number.NaN,
      reducedMotion: false,
    };
    publishCraftTelemetry(fakeApp, nanCraft);
    expect(sent.at(-1)?.focusOffsetX).toBe(0);
    expect(Number.isFinite(sent.at(-1)?.focusOffsetX)).toBe(true);
    expect(sent.at(-1)?.mode).toBe('ship');

    // visibilitychange pauses rAF when hidden and resumes when shown.
    hidden = true;
    for (const fn of visListeners) fn();
    expect(cancelCount).toBe(1);

    hidden = false;
    for (const fn of visListeners) fn();
    expect(rafCount).toBe(2);

    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBe(1);
    expect(closed).toBe(1);
    expect(visListeners.size).toBe(0);
  });
});
