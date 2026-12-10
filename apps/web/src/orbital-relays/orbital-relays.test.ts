import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App, AppRingUpdate } from '../app.ts';
import { attachOrbitalRelays, ORBITAL_RELAYS_STATE_EVENT } from './boot.ts';
import {
  attachOrbitalRelaysRenderBridge,
  createOrbitalRelaysSender,
  isOrbitalRelaysPortMessage,
  MAX_ORBITAL_RELAYS_RING_KEY_CHARS,
  sanitizeOrbitalRelaysConfig,
} from './render-bridge.ts';

describe('orbital-relays boot & render-bridge hardening', () => {
  it('enforces Object.hasOwn, -0 normalization, ringKey length cap, and async MessagePort delivery', async () => {
    const protoCfg = Object.create({
      enabled: false,
      intensity: 0.9,
      laneAzimuthRad: 1.2,
      timeS: 50,
      reducedMotion: true,
    });
    expect(sanitizeOrbitalRelaysConfig(protoCfg)).toEqual({ enabled: true });
    expect(sanitizeOrbitalRelaysConfig([])).toEqual({ enabled: true, reducedMotion: false });

    const clean = sanitizeOrbitalRelaysConfig({
      enabled: true,
      intensity: -0,
      laneAzimuthRad: -0,
      timeS: -0,
      reducedMotion: true,
    });
    expect(Object.is(clean.intensity, -0)).toBe(false);
    expect(Object.is(clean.laneAzimuthRad, -0)).toBe(false);
    expect(Object.is(clean.timeS, -0)).toBe(false);

    const protoPortMsg = Object.create({
      __arcwardOrbitalRelaysPort: true,
      port: { addEventListener: () => {} },
    });
    expect(isOrbitalRelaysPortMessage(protoPortMsg)).toBe(false);
    expect(isOrbitalRelaysPortMessage([])).toBe(false);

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
      const setOverride = vi.fn();
      const setReducedMotion = vi.fn();
      const setRing = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('lapis-reef', {});
      const keyA = ringKey(spec);

      const hooks = attachOrbitalRelaysRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        [] as never,
      );
      hooks.onPasses?.([null as never], spec);
      hooks.onPasses?.(
        [
          {
            name: 'orbital-relays',
            order: 285,
            init: async () => {},
            setRing,
            encode: () => {},
            destroy: () => {},
            setOverride,
            setReducedMotion,
          } as never,
        ],
        spec,
      );

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: protoPortMsg } as MessageEvent);
        fn({ data: { __arcwardOrbitalRelaysPort: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createOrbitalRelaysSender(ch.port1);
      // Oversized ringKey (> MAX_ORBITAL_RELAYS_RING_KEY_CHARS) must be ignored.
      setOverride.mockClear();
      sender.send('r'.repeat(MAX_ORBITAL_RELAYS_RING_KEY_CHARS + 1), {
        enabled: true,
        intensity: 0.8,
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(setOverride).not.toHaveBeenCalled();

      sender.send(keyA, { enabled: true, intensity: 0.75, reducedMotion: true });
      await vi.waitFor(
        () => {
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
          expect(setOverride).toHaveBeenLastCalledWith(
            expect.objectContaining({ enabled: true, intensity: 0.75, reducedMotion: true }),
          );
        },
        { interval: 5 },
      );

      // Ring swap disables mismatched keyA state; switching back restores it; clear disables it.
      hooks.onRing?.(otherSpec);
      expect(setOverride).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
      hooks.onRing?.(spec);
      expect(setOverride).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: true }));

      sender.clear(keyA);
      await vi.waitFor(
        () => {
          expect(setOverride).toHaveBeenLastCalledWith(expect.objectContaining({ enabled: false }));
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('catches rejected app.started, guards nullish/array opts & patches, and isolates teardown in attachOrbitalRelays', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const fakeDoc = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = docListeners.get(type);
        if (!s) {
          s = new Set();
          docListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        docListeners.get(type)?.delete(fn);
      },
    } as unknown as Pick<Document, 'addEventListener' | 'removeEventListener'>;

    // Rejected app.started must NOT trigger an unhandled rejection!
    const rejectedApp = {
      spec: undefined,
      started: Promise.reject(new Error('startup failed')),
      onRingChange: () => () => {
        throw new Error('unsub failed');
      },
    } as unknown as App;
    const ctrlReject = attachOrbitalRelays(rejectedApp, [] as never);
    await Promise.resolve();
    await Promise.resolve();
    expect(() => ctrlReject.stop()).not.toThrow();

    const sends: Array<{ key: string; enabled: boolean; intensity?: number }> = [];
    let cleared = 0;
    let closed = 0;
    let ringCb: ((next: AppRingUpdate) => void) | null = null;
    const fakeApp = {
      spec,
      onRingChange: (cb: (next: AppRingUpdate) => void) => {
        ringCb = cb;
        return () => {
          throw new Error('ring unsub failed');
        };
      },
    } as unknown as App;

    const ctrl = attachOrbitalRelays(fakeApp, {
      doc: fakeDoc,
      win: {
        matchMedia: () => {
          throw new Error('matchMedia broken');
        },
      } as unknown as Pick<Window, 'matchMedia'>,
      renderSender: {
        send: (key, cfg) => {
          sends.push({ key, enabled: cfg.enabled, intensity: cfg.intensity });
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

    // Array patches and prototype-only patches must not override config.
    const countBefore = sends.length;
    ctrl.setRelaysState([] as never);
    expect(sends.length).toBe(countBefore);

    ctrl.setRelaysState({ intensity: 0.5 });
    expect(sends.at(-1)?.intensity).toBe(0.5);
    expect(sends.at(-1)?.enabled).toBe(true);

    // State event updates enabled cleanly without clobbering existing fields.
    for (const fn of docListeners.get(ORBITAL_RELAYS_STATE_EVENT) ?? []) {
      fn({ detail: { enabled: false } } as unknown as Event);
    }
    expect(sends.at(-1)?.enabled).toBe(false);
    expect(sends.at(-1)?.intensity).toBe(0.5);

    const invokeRing = ringCb as ((next: AppRingUpdate) => void) | null;
    invokeRing?.({ spec } as unknown as AppRingUpdate);

    expect(() => ctrl.stop()).not.toThrow();
    expect(cleared).toBe(1);
    expect(closed).toBe(1);
    expect(docListeners.get(ORBITAL_RELAYS_STATE_EVENT)?.size ?? 0).toBe(0);
  });
});
