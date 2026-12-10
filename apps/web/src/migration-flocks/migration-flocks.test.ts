import type { WorkerScope } from '@arcward/core';
import { ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import type { App } from '../app.ts';
import { attachMigrationFlocks, MIGRATION_FLOCKS_STATE_EVENT } from './boot.ts';
import {
  attachMigrationFlocksRenderBridge,
  createMigrationFlocksSender,
  isMigrationFlocksPortMessage,
  MAX_MIGRATION_FLOCKS_RING_KEY_CHARS,
  MIGRATION_FLOCKS_PORT_KEY,
  sanitizeMigrationFlocksConfig,
} from './render-bridge.ts';

describe('migration-flocks boot and render-bridge hardening', () => {
  it('sanitizes payloads, rejects prototype pollution, normalizes -0, and caps ringKey', () => {
    expect(sanitizeMigrationFlocksConfig(null)).toEqual({ active: true, reducedMotion: false });
    expect(sanitizeMigrationFlocksConfig([{ active: false }])).toEqual({
      active: true,
      reducedMotion: false,
    });
    const inherited = Object.create({
      active: false,
      headingRad: 1.2,
      intensity: 0.4,
      seasonQuarter: 2,
      reducedMotion: true,
    }) as Record<string, unknown>;
    expect(sanitizeMigrationFlocksConfig(inherited)).toEqual({ active: true });

    const clean = sanitizeMigrationFlocksConfig({
      active: true,
      headingRad: -0,
      intensity: -0,
      seasonQuarter: -0,
    });
    expect(Object.is(clean.headingRad, 0)).toBe(true);
    expect(Object.is(clean.intensity, 0)).toBe(true);
    expect(Object.is(clean.seasonQuarter, 0)).toBe(true);

    const fakePort = { addEventListener: () => {} };
    const inheritedMsg = Object.create({
      [MIGRATION_FLOCKS_PORT_KEY]: true,
      port: fakePort,
    }) as Record<string, unknown>;
    expect(isMigrationFlocksPortMessage(inheritedMsg)).toBe(false);
    expect(
      isMigrationFlocksPortMessage({ [MIGRATION_FLOCKS_PORT_KEY]: true, port: fakePort }),
    ).toBe(true);

    const posted: unknown[] = [];
    const sender = createMigrationFlocksSender({
      postMessage: (m: unknown) => posted.push(m),
      close: () => {},
    } as unknown as MessagePort);
    sender.send('f'.repeat(MAX_MIGRATION_FLOCKS_RING_KEY_CHARS + 1), { active: true });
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
      const setMigrationState = vi.fn();
      const setReducedMotion = vi.fn();
      const { spec } = ringSpecFromName('amber-hollow', {});
      const { spec: otherSpec } = ringSpecFromName('cobalt-basin', {});

      const hooks = attachMigrationFlocksRenderBridge(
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
              name: 'migration-flocks',
              order: 354,
              init: async () => {},
              setRing: () => {},
              encode: () => {},
              destroy: () => {},
              setActive,
              setMigrationState,
              setReducedMotion,
            } as never,
          ],
          spec,
        ),
      ).not.toThrow();

      for (const fn of listeners.get('message') ?? []) {
        fn({ data: { [MIGRATION_FLOCKS_PORT_KEY]: true, port: ch.port2 } } as MessageEvent);
      }

      const sender = createMigrationFlocksSender(ch.port1);
      sender.send(ringKey(spec), {
        active: true,
        headingRad: 0.75,
        intensity: 0.9,
        seasonQuarter: 2,
        reducedMotion: true,
      });
      await vi.waitFor(
        () => {
          expect(setActive).toHaveBeenLastCalledWith(true);
          expect(setReducedMotion).toHaveBeenLastCalledWith(true);
          expect(setMigrationState).toHaveBeenLastCalledWith({
            headingRad: 0.75,
            intensity: 0.9,
            seasonQuarter: 2,
          });
        },
        { interval: 5 },
      );

      sender.send(ringKey(otherSpec), { active: false, seasonQuarter: 0 });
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

  it('guards ecology snapshot prototypes, nullish opts, rejected app.started, and throwing teardown', async () => {
    const { spec } = ringSpecFromName('amber-hollow', {});
    const winListeners = new Map<string, Set<(ev: Event) => void>>();
    const docListeners = new Map<string, Set<(ev: Event) => void>>();
    const fakeWin = {
      addEventListener(type: string, fn: (ev: Event) => void) {
        let s = winListeners.get(type);
        if (!s) {
          s = new Set();
          winListeners.set(type, s);
        }
        s.add(fn);
      },
      removeEventListener(type: string, fn: (ev: Event) => void) {
        winListeners.get(type)?.delete(fn);
      },
    };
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
    const ctrl = attachMigrationFlocks(
      {
        spec,
        onRingChange: () => () => {
          throw new Error('unsub boom');
        },
      } as unknown as App,
      {
        win: fakeWin,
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

    // Prototype-inherited ecology fields must be ignored.
    const inheritedEco = Object.create({
      seasonQuarter: 3,
      migrationHeadingRad: 2.0,
      migrationIntensity: 0.8,
    });
    const beforeCount = sent.length;
    for (const fn of winListeners.get('arcward:ecology') ?? []) {
      fn({ detail: inheritedEco } as CustomEvent);
    }
    expect(sent.length).toBe(beforeCount);

    // Own ecology event applies cleanly and deduplicates across window + document.
    const ecoEv = {
      detail: { season: 'autumn', migrationHeadingRad: -0, migrationIntensity: 0.6 },
    } as CustomEvent;
    for (const fn of winListeners.get('arcward:ecology') ?? []) fn(ecoEv);
    for (const fn of docListeners.get('arcward:ecology') ?? []) fn(ecoEv);
    expect(sent.length).toBe(beforeCount + 1);
    expect(sent.at(-1)?.cfg).toEqual(expect.objectContaining({ seasonQuarter: 2, intensity: 0.6 }));
    expect(
      Object.is((sent.at(-1)?.cfg as { headingRad?: number } | undefined)?.headingRad, 0),
    ).toBe(true);

    // State event ignores inherited fields and applies own reducedMotion.
    const inheritedState = Object.create({ active: false }) as Record<string, unknown>;
    inheritedState.reducedMotion = true;
    for (const fn of docListeners.get(MIGRATION_FLOCKS_STATE_EVENT) ?? []) {
      fn({ detail: inheritedState } as CustomEvent);
    }
    expect(sent.at(-1)?.cfg).toEqual(
      expect.objectContaining({ active: true, reducedMotion: true }),
    );

    ctrl.setFlocksState([{ active: false }] as never);
    expect(sent.at(-1)?.cfg).toEqual(expect.objectContaining({ active: true }));

    expect(() => ctrl.stop()).not.toThrow();
    expect(winListeners.get('arcward:ecology')?.size).toBe(0);
    expect(docListeners.get(MIGRATION_FLOCKS_STATE_EVENT)?.size).toBe(0);

    const ctrl2 = attachMigrationFlocks(
      { started: Promise.reject(new Error('boot failed')) } as unknown as App,
      null,
    );
    await new Promise((r) => setTimeout(r, 15));
    expect(() => ctrl2.stop()).not.toThrow();
  });
});
