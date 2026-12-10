import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachRimLaunchPlumes, RIM_LAUNCH_PLUMES_STATE_EVENT } from './boot.ts';
import {
  attachRimLaunchPlumesRenderBridge,
  createRimLaunchPlumesSender,
  isRimLaunchPlumesPortMessage,
  MAX_RIM_LAUNCH_PLUMES_RING_KEY_CHARS,
  RIM_LAUNCH_PLUMES_PORT_KEY,
  sanitizeRimLaunchPlumesConfig,
} from './render-bridge.ts';

describe('rim-launch-plumes boot and render-bridge hardening', () => {
  it('sanitizes config payloads, rejects prototype pollution, normalizes -0, and caps ringKey', () => {
    expect(sanitizeRimLaunchPlumesConfig(null)).toEqual({ enabled: true, reducedMotion: false });
    expect(sanitizeRimLaunchPlumesConfig([{ enabled: false }])).toEqual({
      enabled: true,
      reducedMotion: false,
    });
    const proto = {
      enabled: false,
      intensity: 0.25,
      corridorAzimuthRad: 1.5,
      reducedMotion: true,
    };
    const inherited = Object.create(proto) as Record<string, unknown>;
    expect(sanitizeRimLaunchPlumesConfig(inherited)).toEqual({ enabled: true });

    const clean = sanitizeRimLaunchPlumesConfig({
      enabled: true,
      intensity: -0,
      corridorAzimuthRad: -0,
      reducedMotion: true,
    });
    expect(Object.is(clean.intensity, 0)).toBe(true);
    expect(Object.is(clean.corridorAzimuthRad, 0)).toBe(true);
    expect(clean.reducedMotion).toBe(true);

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [RIM_LAUNCH_PLUMES_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isRimLaunchPlumesPortMessage(inheritedMsg)).toBe(false);
    expect(
      isRimLaunchPlumesPortMessage({ [RIM_LAUNCH_PLUMES_PORT_KEY]: true, port: fakePort }),
    ).toBe(true);

    const posted: unknown[] = [];
    const sender = createRimLaunchPlumesSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('x'.repeat(MAX_RIM_LAUNCH_PLUMES_RING_KEY_CHARS + 1), { enabled: true });
    expect(posted.length).toBe(0);
    sender.close();
  });

  it('delivers MessagePort updates, isolates throwing hooks/passes, and rejects mismatched ringKey', async () => {
    const ch = new MessageChannel();
    try {
      const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
      const scope = {
        addEventListener(type: string, fn: (ev: MessageEvent) => void) {
          let set = listeners.get(type);
          if (!set) {
            set = new Set();
            listeners.set(type, set);
          }
          set.add(fn);
        },
      };
      const setOverride = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});
      const hooks = attachRimLaunchPlumesRenderBridge(
        scope as unknown as Pick<WorkerScope, 'addEventListener'>,
        {
          onInit: () => {
            throw new Error('base onInit boom');
          },
          onRing: () => {
            throw new Error('base onRing boom');
          },
          onPasses: () => {
            throw new Error('base onPasses boom');
          },
        },
      );
      expect(() => hooks.onInit?.({} as never)).not.toThrow();
      expect(() =>
        hooks.onPasses?.(
          [
            {
              name: 'rim-launch-plumes',
              order: 350,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setOverride,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [RIM_LAUNCH_PLUMES_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createRimLaunchPlumesSender(ch.port1);
      sender.send(ringKey(spec), {
        enabled: true,
        intensity: 0.8,
        corridorAzimuthRad: 0.5,
        reducedMotion: true,
      });
      await vi.waitFor(
        () => {
          expect(setOverride).toHaveBeenLastCalledWith(
            expect.objectContaining({
              enabled: true,
              intensity: 0.8,
              corridorAzimuthRad: 0.5,
              reducedMotion: true,
            }),
          );
        },
        { interval: 5 },
      );

      // Mismatched departing ringKey must not overwrite active ring state.
      sender.send(ringKey(otherSpec), { enabled: false, intensity: 0.1 });
      sender.clear('wrong-ring');
      await new Promise((r) => setTimeout(r, 20));
      expect(setOverride).toHaveBeenLastCalledWith(
        expect.objectContaining({ enabled: true, intensity: 0.8 }),
      );

      sender.clear(ringKey(spec));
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

  it('guards nullish opts, rejected app.started, state events (incl. reducedMotion), and throwing teardown', async () => {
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
    const ctrl = attachRimLaunchPlumes(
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

    // State event must sync reducedMotion and ignore prototype-inherited keys.
    const inheritedDetail = Object.create({ enabled: false, intensity: 0.1 }) as Record<
      string,
      unknown
    >;
    inheritedDetail.reducedMotion = true;
    for (const fn of docListeners.get(RIM_LAUNCH_PLUMES_STATE_EVENT) ?? []) {
      fn({ detail: inheritedDetail } as CustomEvent);
    }
    expect(sent.at(-1)?.cfg).toEqual(
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );

    // Array patches are ignored safely.
    ctrl.setOverride([{ enabled: false }] as never);
    expect(sent.at(-1)?.cfg).toEqual(expect.objectContaining({ enabled: true }));

    expect(() => ctrl.stop()).not.toThrow();
    expect(docListeners.get(RIM_LAUNCH_PLUMES_STATE_EVENT)?.size).toBe(0);

    // Nullish opts and rejected app.started never produce unhandled rejections.
    const ctrl2 = attachRimLaunchPlumes(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
