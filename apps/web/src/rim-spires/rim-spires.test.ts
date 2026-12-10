import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachRimSpires } from './boot.ts';
import {
  attachRimSpiresRenderBridge,
  createRimSpiresSender,
  isRimSpiresPortMessage,
  MAX_RIM_SPIRES_RING_KEY_CHARS,
  RIM_SPIRES_PORT_KEY,
  sanitizeRimSpiresConfig,
} from './render-bridge.ts';

describe('rim-spires boot and render-bridge hardening', () => {
  it('sanitizes payloads, blocks prototype pollution, and enforces ringKey length caps', () => {
    expect(sanitizeRimSpiresConfig(null)).toEqual({ enabled: true, reducedMotion: false });
    expect(sanitizeRimSpiresConfig([{ enabled: false }])).toEqual({
      enabled: true,
      reducedMotion: false,
    });
    const inherited = Object.create({ enabled: false, reducedMotion: true }) as Record<
      string,
      unknown
    >;
    expect(sanitizeRimSpiresConfig(inherited)).toEqual({ enabled: true });

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [RIM_SPIRES_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isRimSpiresPortMessage(inheritedMsg)).toBe(false);
    expect(isRimSpiresPortMessage({ [RIM_SPIRES_PORT_KEY]: true, port: fakePort })).toBe(true);

    const posted: unknown[] = [];
    const sender = createRimSpiresSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('r'.repeat(MAX_RIM_SPIRES_RING_KEY_CHARS + 1), { enabled: true });
    expect(posted.length).toBe(0);
    sender.close();
  });

  it('delivers MessagePort updates, isolates throwing hooks, and rejects mismatched ringKey', async () => {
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
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});

      const hooks = attachRimSpiresRenderBridge(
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
              name: 'rim-spires',
              order: 352,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setEnabled,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [RIM_SPIRES_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createRimSpiresSender(ch.port1);
      sender.send(ringKey(spec), { enabled: true, reducedMotion: true });
      await vi.waitFor(
        () => {
          expect(setEnabled).toHaveBeenLastCalledWith(true);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
        },
        { interval: 5 },
      );

      sender.send(ringKey(otherSpec), { enabled: false });
      sender.clear('other-ring');
      await new Promise((r) => setTimeout(r, 20));
      expect(setEnabled).toHaveBeenLastCalledWith(true);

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

  it('guards nullish opts, rejected app.started, reduced-motion changes, and throwing teardown', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const sent: Array<{ key: string; cfg: unknown }> = [];
    const rmCalls: boolean[] = [];
    const mqlListeners = new Set<(ev: MediaQueryListEvent) => void>();
    const fakeWin = {
      matchMedia: () =>
        ({
          matches: false,
          addEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => {
            mqlListeners.add(fn);
          },
          removeEventListener: (_t: string, fn: (ev: MediaQueryListEvent) => void) => {
            mqlListeners.delete(fn);
          },
        }) as unknown as MediaQueryList,
    };

    const ctrl = attachRimSpires(
      {
        spec,
        onRingChange: () => () => {
          throw new Error('unsub boom');
        },
      } as unknown as App,
      {
        win: fakeWin,
        renderSender: {
          send: (key, cfg) => sent.push({ key, cfg }),
          setReducedMotion: (rm) => rmCalls.push(rm),
          clear: () => {
            throw new Error('clear boom');
          },
          close: () => {
            throw new Error('close boom');
          },
        },
      },
    );

    expect(sent.length).toBe(1);
    expect(sent[0]?.cfg).toEqual({ enabled: true, reducedMotion: false });
    for (const fn of mqlListeners) {
      fn({ matches: true } as MediaQueryListEvent);
    }
    expect(rmCalls).toEqual([true]);

    expect(() => ctrl.stop()).not.toThrow();
    expect(mqlListeners.size).toBe(0);

    const ctrl2 = attachRimSpires(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
