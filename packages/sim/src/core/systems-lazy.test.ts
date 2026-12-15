import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  emptyInputState,
  INPUT_SNAPSHOT_BYTES,
  VIEW_SNAPSHOT_BYTES,
  type WorkerScope,
} from '@arcward/core';
import { flushAll, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CRASH_REPLAY_FLAG } from '../replay/types.ts';
import { type SimWorkerHandle, startSimWorker } from '../worker.ts';
import { stepWorld } from './sim.ts';
import { discoverSystems } from './systems.ts';
import {
  CORE_SYSTEM_IDS,
  DEFAULT_BOOT_LAZY_SYSTEM_IDS,
  discoverCoreSystems,
  discoverLazySystems,
  enabledLazySystems,
  LAZY_SYSTEM_METADATA,
  type LazySystemEntry,
  loadEnabledSystems,
  sortSystems,
} from './systems-lazy.ts';
import type { System } from './types.ts';
import { createWorld } from './world.ts';

function fakeScope() {
  const listeners = new Set<(ev: MessageEvent) => void>();
  const posted: unknown[] = [];
  const scope = {
    crossOriginIsolated: true,
    postMessage(data: unknown) {
      posted.push(data);
    },
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.add(fn);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      if (type === 'message') listeners.delete(fn);
    },
  } as unknown as WorkerScope;
  return {
    scope,
    posted,
    deliver(data: unknown) {
      for (const fn of [...listeners]) fn({ data } as MessageEvent);
    },
  };
}

describe('lazy sim system discovery & partition parity (#4765)', () => {
  it('partitions every on-disk src/*/system.ts cleanly into disjoint CORE_SYSTEM_IDS and LAZY_SYSTEM_METADATA', async () => {
    const srcRoot = dirname(dirname(fileURLToPath(import.meta.url)));
    const diskIds = readdirSync(srcRoot, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(srcRoot, d.name, 'system.ts')))
      .map((d) => d.name)
      .sort();

    const coreSet = new Set(CORE_SYSTEM_IDS);
    const lazyEntries = discoverLazySystems();
    const lazyIds = lazyEntries.map((e) => e.id).sort();
    const metaIds = Object.keys(LAZY_SYSTEM_METADATA).sort();

    expect(lazyIds).toEqual(metaIds);
    for (const id of CORE_SYSTEM_IDS) {
      expect(metaIds).not.toContain(id);
    }
    expect([...coreSet, ...metaIds].sort()).toEqual(diskIds);

    // Loading all lazy systems alongside core produces the exact same sorted order as discoverSystems().
    const allFlags = new Set(Object.values(LAZY_SYSTEM_METADATA).map((m) => m.flag));
    const combined = await loadEnabledSystems(allFlags, lazyEntries, discoverCoreSystems());
    const eager = discoverSystems();
    expect(combined.map((s) => ({ name: s.name, order: s.order }))).toEqual(
      eager.map((s) => ({ name: s.name, order: s.order })),
    );
  });

  it('keeps all 15 lazy systems strictly dormant (no outbox messages, no throws) when their flags are off', async () => {
    const lazyEntries = discoverLazySystems();
    const allFlags = new Set(Object.values(LAZY_SYSTEM_METADATA).map((m) => m.flag));
    const loadedLazy = (
      await Promise.all(lazyEntries.map(async (e) => ({ id: e.id, mod: await e.load() })))
    ).map((x) => x.mod.system as System);

    expect(loadedLazy).toHaveLength(Object.keys(LAZY_SYSTEM_METADATA).length);
    const w = createWorld([]);
    const input = emptyInputState();
    const consumed = { x: 0, y: 0 };
    stepWorld(w, sortSystems(loadedLazy), input, consumed);
    expect(w.outbox).toEqual([]);
    expect(allFlags.size).toBeGreaterThanOrEqual(12);
  });

  it('selects only enabled lazy systems on bare / and supports unlisted fallback probing', async () => {
    const lazyEntries = discoverLazySystems();
    const bareFlags = new Set(['craft', 'digging', 'world-markings', 'building']);
    const bareSelected = enabledLazySystems(lazyEntries, bareFlags).map((e) => e.id);
    expect(bareSelected).toEqual(['building', 'markings']);
    expect(lazyEntries.length - bareSelected.length).toBeGreaterThanOrEqual(13);

    // Default-on lazy systems bundle excludes core systems and opt-in systems (#5607).
    const defaultSet = new Set(DEFAULT_BOOT_LAZY_SYSTEM_IDS);
    expect(defaultSet.size).toBe(DEFAULT_BOOT_LAZY_SYSTEM_IDS.length);
    for (const id of DEFAULT_BOOT_LAZY_SYSTEM_IDS) {
      expect(Object.hasOwn(LAZY_SYSTEM_METADATA, id), `default lazy system "${id}"`).toBe(true);
      expect(CORE_SYSTEM_IDS).not.toContain(id);
    }
    for (const optIn of [
      'artifacts',
      'atlas',
      'cairns',
      'sidekick',
      'survival',
      'survival-death',
      'transit',
      'thermals',
    ]) {
      expect(defaultSet.has(optIn), `${optIn} must stay outside default lazy systems bundle`).toBe(
        false,
      );
    }

    expect(enabledLazySystems(lazyEntries, new Set())).toEqual([]);

    // Spy entries verify dormant loaders are never called and unlisted fallback entries are loaded.
    const counts = new Map<string, number>();
    const makeSpy = (id: string, order: number, flag?: string): LazySystemEntry => ({
      id,
      ...(flag !== undefined ? { meta: { flag } } : {}),
      load: async () => {
        counts.set(id, (counts.get(id) ?? 0) + 1);
        return { system: { name: id, order, tick() {} } };
      },
    });
    const spies: LazySystemEntry[] = [
      makeSpy('opt-on', 250, 'opt-on'),
      makeSpy('opt-off', 260, 'opt-off'),
      makeSpy('unlisted', 270),
    ];
    const merged = await loadEnabledSystems(new Set(['opt-on']), spies, []);
    expect(merged.map((s) => s.name)).toEqual(['opt-on', 'unlisted']);
    expect(counts.get('opt-on')).toBe(1);
    expect(counts.get('unlisted')).toBe(1);
    expect(counts.has('opt-off')).toBe(false);
  });

  it('keeps packages/sim/src/worker.ts free of eager discoverSystems(), replay/index.ts, and sidekick static imports', () => {
    const coreDir = dirname(fileURLToPath(import.meta.url));
    const workerSrc = readFileSync(join(dirname(coreDir), 'worker.ts'), 'utf8');
    expect(workerSrc).not.toMatch(/from\s+['"]\.\/core\/systems\.ts['"]/);
    expect(workerSrc).not.toMatch(/from\s+['"]\.\/replay\/index\.ts['"]/);
    expect(workerSrc).not.toMatch(/from\s+['"]\.\/sidekick(?:|-refs)\//);
    expect(workerSrc).not.toMatch(/from\s+['"]\.\/survival(?:|-camps|-death|-ladder)\//);

    // Verify worker.ts static local TS import closure pulls zero dormant thermals or
    // weather-terminator modules via craft or upcoming (#6309).
    const simSrcRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
    const seen = new Set<string>();
    const queue = [join(simSrcRoot, 'worker.ts')];
    while (queue.length > 0) {
      const file = queue.shift();
      if (!file || seen.has(file) || !existsSync(file)) continue;
      seen.add(file);
      const src = readFileSync(file, 'utf8');
      for (const m of src.matchAll(/(?:from|import)\s+['"](\.[^'"]+\.ts)['"]/g)) {
        const dep = m[1];
        if (dep) queue.push(join(dirname(file), dep));
      }
    }
    const rels = [...seen].map((p) => p.slice(simSrcRoot.length + 1).replace(/\\/g, '/'));
    expect(rels.filter((r) => r.startsWith('thermals/'))).toEqual([]);
    expect(rels.filter((r) => r.startsWith('weather-terminator/'))).toEqual([]);
  });
});

describe('startSimWorker lazy system & replay lifecycle (#4765)', () => {
  let handle: SimWorkerHandle | null = null;
  let ports: MessagePort[] = [];

  afterEach(() => {
    handle?.stop();
    handle = null;
    stopObs();
    for (const p of ports) p.close();
    ports = [];
  });

  it('starts synchronously when no lazy systems or crash-replay are requested', () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const dormantLoad = vi.fn(async () => ({
      system: { name: 'dormant', order: 250, tick() {} },
    }));
    handle = startSimWorker(scope, {
      lazySystems: [{ id: 'dormant', meta: { flag: 'dormant' }, load: dormantLoad }],
    });
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    expect(handle.world).not.toBeNull();
    expect(posted).toContainEqual({ v: 1, type: 'ready' });
    expect(dormantLoad).not.toHaveBeenCalled();
  });

  it('lazily loads enabled optional systems, isolates failing loaders, and ticks loaded systems', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    obsCh.port1.onmessage = (ev: MessageEvent<{ type?: string; records?: typeof records }>) => {
      if (ev.data?.type === 'obs' && Array.isArray(ev.data.records)) {
        records.push(...ev.data.records);
      }
    };
    obsCh.port1.start();

    let ticks = 0;
    const dormantLoad = vi.fn(async () => ({
      system: { name: 'dormant', order: 260, tick() {} },
    }));
    handle = startSimWorker(scope, {
      lazySystems: [
        {
          id: 'custom-opt',
          meta: { flag: 'custom-opt' },
          load: async () => ({
            system: {
              name: 'custom-opt',
              order: 250,
              tick() {
                ticks++;
              },
            },
          }),
        },
        {
          id: 'broken-opt',
          meta: { flag: 'custom-opt' },
          load: async () => {
            throw new Error('chunk 404');
          },
        },
        { id: 'dormant', meta: { flag: 'dormant' }, load: dormantLoad },
      ],
    });
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly', 'custom-opt'],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    // World is created synchronously even while lazy system chunks load.
    expect(handle.world).not.toBeNull();
    await vi.waitFor(
      () => {
        expect(posted).toContainEqual({ v: 1, type: 'ready' });
        expect(ticks).toBeGreaterThan(0);
      },
      { timeout: 2_000, interval: 5 },
    );
    expect(dormantLoad).not.toHaveBeenCalled();

    await vi.waitFor(
      () => {
        flushAll();
        expect(records.some((r) => r.k === 'error' && r.d?.kind === 'sim.system.load')).toBe(true);
        const readyEvt = records.find((r) => r.k === 'event' && r.n === 'sim.ready');
        expect(readyEvt?.d?.systems).toContain('custom-opt');
      },
      { timeout: 2_000, interval: 5 },
    );
  });

  it('aborts cleanly if stop() is called while lazy systems or crash-replay are still loading', async () => {
    const { scope, posted, deliver } = fakeScope();
    const obsCh = new MessageChannel();
    const snapCh = new MessageChannel();
    ports.push(obsCh.port1, obsCh.port2, snapCh.port1, snapCh.port2);

    let release!: () => void;
    const gate = new Promise<void>((res) => {
      release = res;
    });
    let tickCalls = 0;

    handle = startSimWorker(scope, {
      lazySystems: [
        {
          id: 'slow-opt',
          meta: { flag: 'slow-opt' },
          load: async () => {
            await gate;
            return {
              system: {
                name: 'slow-opt',
                order: 250,
                tick() {
                  tickCalls++;
                },
              },
            };
          },
        },
      ],
    });
    deliver({
      v: 1,
      type: 'init',
      flags: ['fly', 'slow-opt', CRASH_REPLAY_FLAG],
      snapshots: {
        input: new SharedArrayBuffer(INPUT_SNAPSHOT_BYTES),
        view: new SharedArrayBuffer(VIEW_SNAPSHOT_BYTES),
      },
      snapshotPort: snapCh.port2,
      obs: obsCh.port2,
    });

    handle.stop();
    release();
    for (let i = 0; i < 10; i++) await Promise.resolve();
    expect(posted).not.toContainEqual({ v: 1, type: 'ready' });
    expect(tickCalls).toBe(0);
  });
});
