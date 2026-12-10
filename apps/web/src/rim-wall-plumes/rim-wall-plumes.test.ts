import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachRimWallPlumes, RIM_WALL_PLUMES_STATE_EVENT } from './boot.ts';
import {
  attachRimWallPlumesRenderBridge,
  createRimWallPlumesSender,
  isRimWallPlumesPortMessage,
  MAX_RIM_WALL_PLUMES_RING_KEY_CHARS,
  RIM_WALL_PLUMES_PORT_KEY,
  sanitizeRimWallPlumesConfig,
} from './render-bridge.ts';

describe('rim-wall-plumes boot and render-bridge hardening', () => {
  it('sanitizes payloads, ignores prototype-inherited fields, and enforces ringKey length caps', () => {
    expect(sanitizeRimWallPlumesConfig(null)).toEqual({ active: true, reducedMotion: false });
    expect(sanitizeRimWallPlumesConfig([{ active: false }])).toEqual({
      active: true,
      reducedMotion: false,
    });
    const inherited = Object.create({ active: false, reducedMotion: true }) as Record<
      string,
      unknown
    >;
    expect(sanitizeRimWallPlumesConfig(inherited)).toEqual({ active: true });

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [RIM_WALL_PLUMES_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isRimWallPlumesPortMessage(inheritedMsg)).toBe(false);
    expect(isRimWallPlumesPortMessage({ [RIM_WALL_PLUMES_PORT_KEY]: true, port: fakePort })).toBe(
      true,
    );

    const posted: unknown[] = [];
    const sender = createRimWallPlumesSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('k'.repeat(MAX_RIM_WALL_PLUMES_RING_KEY_CHARS + 1), { active: true });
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
      const setActive = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});

      const hooks = attachRimWallPlumesRenderBridge(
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
              name: 'rim-wall-plumes',
              order: 351,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setActive,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [RIM_WALL_PLUMES_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createRimWallPlumesSender(ch.port1);
      sender.send(ringKey(spec), { active: true, reducedMotion: true });
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(true);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
        },
        { interval: 5 },
      );

      sender.send(ringKey(otherSpec), { active: false });
      sender.clear('other-ring');
      await new Promise((r) => setTimeout(r, 20));
      expect(setActive).toHaveBeenLastCalledWith(true);

      sender.clear(ringKey(spec));
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(false);
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('guards nullish opts, rejected app.started, state events, and throwing teardown', async () => {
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

    const sent: Array<{ key: string; cfg: unknown }> = [];
    const ctrl = attachRimWallPlumes(
      {
        spec,
        onRingChange: () => () => {
          throw new Error('unsub boom');
        },
      } as unknown as App,
      {
        doc: fakeDoc,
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

    const inherited = Object.create({ active: false }) as Record<string, unknown>;
    inherited.reducedMotion = true;
    for (const fn of docListeners.get(RIM_WALL_PLUMES_STATE_EVENT) ?? []) {
      fn({ detail: inherited } as CustomEvent);
    }
    expect(sent.at(-1)?.cfg).toEqual({ active: true, reducedMotion: true });

    ctrl.setPlumesState({ active: false });
    expect(sent.at(-1)?.cfg).toEqual({ active: false, reducedMotion: true });
    ctrl.setPlumesState([{ active: true }] as never);
    expect(sent.at(-1)?.cfg).toEqual({ active: false, reducedMotion: true });

    expect(() => ctrl.stop()).not.toThrow();
    expect(docListeners.get(RIM_WALL_PLUMES_STATE_EVENT)?.size).toBe(0);

    const ctrl2 = attachRimWallPlumes(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
