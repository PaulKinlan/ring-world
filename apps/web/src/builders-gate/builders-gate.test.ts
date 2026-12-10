import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachBuildersGate, BUILDERS_GATE_STATE_EVENT } from './boot.ts';
import {
  attachBuildersGateRenderBridge,
  BUILDERS_GATE_PORT_KEY,
  createBuildersGateSender,
  isBuildersGatePortMessage,
  MAX_BUILDERS_GATE_RING_KEY_CHARS,
  sanitizeBuildersGateConfig,
} from './render-bridge.ts';

describe('builders-gate boot and render-bridge hardening', () => {
  it('sanitizes payloads, blocks prototype pollution, normalizes -0, and caps ringKey', () => {
    expect(sanitizeBuildersGateConfig(null)).toEqual({ enabled: true, reducedMotion: false });
    expect(sanitizeBuildersGateConfig([{ enabled: false }])).toEqual({
      enabled: true,
      reducedMotion: false,
    });
    const inherited = Object.create({
      enabled: false,
      charge: 0.9,
      jumpProgress: 0.5,
      targetStarRgb: [1, 0.5, 0.2],
      angularRadiusRad: 0.2,
      reducedMotion: true,
    }) as Record<string, unknown>;
    expect(sanitizeBuildersGateConfig(inherited)).toEqual({ enabled: true });

    const clean = sanitizeBuildersGateConfig({
      enabled: true,
      charge: -0,
      jumpProgress: -0,
      targetStarRgb: [-0, 0.5, 2],
      angularRadiusRad: 0.1,
    });
    expect(Object.is(clean.charge, 0)).toBe(true);
    expect(Object.is(clean.jumpProgress, 0)).toBe(true);
    expect(Object.is(clean.targetStarRgb?.[0], 0)).toBe(true);
    expect(clean.targetStarRgb).toEqual([0, 0.5, 1]);

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [BUILDERS_GATE_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isBuildersGatePortMessage(inheritedMsg)).toBe(false);
    expect(isBuildersGatePortMessage({ [BUILDERS_GATE_PORT_KEY]: true, port: fakePort })).toBe(
      true,
    );

    const posted: unknown[] = [];
    const sender = createBuildersGateSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('b'.repeat(MAX_BUILDERS_GATE_RING_KEY_CHARS + 1), { enabled: true });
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
      const setGateState = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});

      const hooks = attachBuildersGateRenderBridge(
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
              name: 'builders-gate',
              order: 356,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setGateState,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [BUILDERS_GATE_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createBuildersGateSender(ch.port1);
      sender.send(ringKey(spec), {
        enabled: true,
        charge: 0.75,
        jumpProgress: 0.4,
        targetStarRgb: [0.9, 0.8, 0.6],
        angularRadiusRad: 0.12,
        reducedMotion: true,
      });
      await vi.waitFor(
        () => {
          expect(setGateState).toHaveBeenLastCalledWith(
            expect.objectContaining({
              enabled: true,
              charge: 0.75,
              jumpProgress: 0.4,
              targetStarRgb: [0.9, 0.8, 0.6],
              angularRadiusRad: 0.12,
              reducedMotion: true,
            }),
          );
        },
        { interval: 5 },
      );

      sender.send(ringKey(otherSpec), { enabled: false, charge: 0.1 });
      sender.clear('other-ring');
      await new Promise((r) => setTimeout(r, 20));
      expect(setGateState).toHaveBeenLastCalledWith(
        expect.objectContaining({ enabled: true, charge: 0.75 }),
      );

      sender.clear(ringKey(spec));
      await vi.waitFor(
        () => {
          expect(setGateState).toHaveBeenLastCalledWith(
            expect.objectContaining({ enabled: false }),
          );
        },
        { interval: 5 },
      );
      sender.close();
    } finally {
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('guards nullish opts, state event reducedMotion sync, rejected app.started, and throwing teardown', async () => {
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
    const ctrl = attachBuildersGate(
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

    const inherited = Object.create({ enabled: false, charge: 0.2 }) as Record<string, unknown>;
    inherited.reducedMotion = true;
    for (const fn of docListeners.get(BUILDERS_GATE_STATE_EVENT) ?? []) {
      fn({ detail: inherited } as CustomEvent);
    }
    expect(sent.at(-1)?.cfg).toEqual(
      expect.objectContaining({ enabled: true, reducedMotion: true }),
    );

    ctrl.setGateState([{ enabled: false }] as never);
    expect(sent.at(-1)?.cfg).toEqual(expect.objectContaining({ enabled: true }));

    expect(() => ctrl.stop()).not.toThrow();
    expect(docListeners.get(BUILDERS_GATE_STATE_EVENT)?.size).toBe(0);

    const ctrl2 = attachBuildersGate(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
