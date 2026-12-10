import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachSpaceTethers } from './boot.ts';
import {
  attachSpaceTethersRenderBridge,
  createSpaceTethersSender,
  isSpaceTethersPortMessage,
  MAX_SPACE_TETHERS_RING_KEY_CHARS,
  SPACE_TETHER_DEFAULT_DRAW_DIST_M,
  SPACE_TETHERS_PORT_KEY,
  sanitizeSpaceTethersConfig,
} from './render-bridge.ts';

describe('space-tethers boot and render-bridge hardening', () => {
  it('sanitizes payloads, blocks prototype pollution, normalizes -0, and caps ringKey', () => {
    expect(sanitizeSpaceTethersConfig(null)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistM: SPACE_TETHER_DEFAULT_DRAW_DIST_M,
      intensity: 1,
      underground: false,
      surfaceHeightM: null,
      enclosure: 0,
    });
    expect(sanitizeSpaceTethersConfig([{ enabled: false }]).enabled).toBe(true);

    const inherited = Object.create({
      enabled: false,
      reducedMotion: true,
      drawDistM: 1000,
      intensity: 0.2,
      underground: true,
      surfaceHeightM: 50,
      enclosure: 0.9,
    }) as Record<string, unknown>;
    expect(sanitizeSpaceTethersConfig(inherited)).toEqual({
      enabled: true,
      reducedMotion: false,
      drawDistM: SPACE_TETHER_DEFAULT_DRAW_DIST_M,
      intensity: 1,
      underground: false,
      surfaceHeightM: null,
      enclosure: 0,
    });

    const clean = sanitizeSpaceTethersConfig({
      surfaceHeightM: -0,
      enclosure: -0,
      intensity: -0,
    });
    expect(Object.is(clean.surfaceHeightM, 0)).toBe(true);
    expect(Object.is(clean.enclosure, 0)).toBe(true);
    expect(Object.is(clean.intensity, 0)).toBe(true);

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [SPACE_TETHERS_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isSpaceTethersPortMessage(inheritedMsg)).toBe(false);
    expect(isSpaceTethersPortMessage({ [SPACE_TETHERS_PORT_KEY]: true, port: fakePort })).toBe(
      true,
    );

    const posted: unknown[] = [];
    const sender = createSpaceTethersSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('t'.repeat(MAX_SPACE_TETHERS_RING_KEY_CHARS + 1), { enabled: true });
    expect(posted.length).toBe(0);
    sender.close();
  });

  it('delivers MessagePort updates, isolates throwing hooks, and drops mismatched ringKey', async () => {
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
      const setDrawDistance = vi.fn();
      const setIntensity = vi.fn();
      const setUnderground = vi.fn();
      const setCaveContext = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});

      const hooks = attachSpaceTethersRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        {
          onInit: () => {
            throw new Error('init boom');
          },
          onRing: () => {
            throw new Error('ring boom');
          },
          onPasses: () => {
            throw new Error('passes boom');
          },
        },
      );
      expect(() => hooks.onInit?.({} as never)).not.toThrow();
      expect(() =>
        hooks.onPasses?.(
          [
            {
              name: 'space-tethers',
              order: 355,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setEnabled,
              setDrawDistance,
              setIntensity,
              setUnderground,
              setCaveContext,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [SPACE_TETHERS_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createSpaceTethersSender(ch.port1);
      sender.send(ringKey(spec), {
        enabled: true,
        drawDistM: 12_000,
        intensity: 1.4,
        underground: true,
        surfaceHeightM: 24,
        enclosure: 0.7,
        reducedMotion: true,
      });
      await vi.waitFor(
        () => {
          expect(setEnabled).toHaveBeenLastCalledWith(true);
          expect(setDrawDistance).toHaveBeenLastCalledWith(12_000);
          expect(setIntensity).toHaveBeenLastCalledWith(1.4);
          expect(setUnderground).toHaveBeenLastCalledWith(true);
          expect(setCaveContext).toHaveBeenLastCalledWith(24, 0.7);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
        },
        { interval: 5 },
      );

      sender.send(ringKey(otherSpec), { enabled: false, drawDistM: 2_000 });
      sender.clear('other-ring');
      await new Promise((r) => setTimeout(r, 20));
      expect(setEnabled).toHaveBeenLastCalledWith(true);
      expect(setDrawDistance).toHaveBeenLastCalledWith(12_000);

      sender.clear(ringKey(spec));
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

  it('guards nullish opts, quality changes, rejected app.started, and throwing teardown', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const sent: Array<{ key: string; cfg: unknown }> = [];
    const qualityListeners = new Set<(info: { quality: 'low' | 'medium' | 'high' }) => void>();
    const ctrl = attachSpaceTethers(
      {
        spec,
        quality: 'high',
        onQualityChange: (fn: (info: { quality: 'low' | 'medium' | 'high' }) => void) => {
          qualityListeners.add(fn);
          return () => {
            qualityListeners.delete(fn);
            throw new Error('quality unsub boom');
          };
        },
        onRingChange: () => () => {
          throw new Error('ring unsub boom');
        },
      } as unknown as App,
      {
        renderSender: {
          send: (key, cfg) => sent.push({ key, cfg }),
          setReducedMotion: () => {},
          clear: () => {
            throw new Error('clear boom');
          },
          close: () => {
            throw new Error('close boom');
          },
        },
      },
    );

    expect(sent.at(-1)?.cfg).toEqual(
      expect.objectContaining({ drawDistM: SPACE_TETHER_DEFAULT_DRAW_DIST_M }),
    );
    for (const fn of qualityListeners) fn({ quality: 'low' });
    expect(sent.at(-1)?.cfg).toEqual(expect.objectContaining({ drawDistM: 12_000 }));

    expect(() => ctrl.stop()).not.toThrow();

    const ctrl2 = attachSpaceTethers(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
