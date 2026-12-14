import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { type GenJob, type GenResult, PROTOCOL_VERSION, type WorkerScope } from '@arcward/core';
import { cylinderPresets, presets, ringSpecFromName } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateTile } from '../terrain/tile.ts';
import { startWorldgenWorker } from '../worker.ts';
import {
  resolveGeneratorIdForSpec,
  resolveNonDefaultGenerator,
  worldGeneratorStore,
} from './dispatch.ts';
import {
  ensureGeneratorForSpec,
  ensureWorldGenerator,
  isBuiltinWorldGeneratorId,
  listWorldGeneratorMeta,
  loadAllWorldGenerators,
  needsWorldGeneratorLoad,
} from './lazy.ts';
import { listWorldGenerators, registerAllWorldGenerators } from './registry.ts';
import { ringV1Generator } from './ring-v1.ts';
import {
  generatorForSpec,
  getWorldGenerator,
  hasWorldGenerator,
  listRegisteredWorldGenerators,
  registerWorldGenerator,
  unregisterWorldGenerator,
} from './store.ts';

function clearNonDefaultGenerators(): void {
  for (const key of [...worldGeneratorStore.keys()]) {
    if (key !== 'ring-v1') worldGeneratorStore.delete(key);
  }
}

describe('lazy non-default world generators & pure catalog metadata (#4765)', () => {
  beforeEach(() => {
    clearNonDefaultGenerators();
  });

  afterEach(() => {
    clearNonDefaultGenerators();
  });

  it('starts cold with zero non-default generators loaded and keeps bare / ring-v1 100% synchronous', () => {
    const openSpec = ringSpecFromName('amber-hollow', presets.small).spec;
    const islandSpec = ringSpecFromName('island-cold', cylinderPresets.islandThree).spec;
    const bandedSpec = ringSpecFromName('banded-cold', cylinderPresets.islandThreeBanded).spec;
    const topoSpec = ringSpecFromName('topo-cold', cylinderPresets.heavensRiver).spec;
    const archSpec = ringSpecFromName('arch-cold', {
      ...presets.small,
      generator: 'archipelago-v1',
    }).spec;

    expect(listRegisteredWorldGenerators().map((g) => g.id)).toEqual(['ring-v1']);
    expect(hasWorldGenerator('ring-v1')).toBe(true);
    expect(hasWorldGenerator('topopolis-v1')).toBe(false);
    expect(resolveGeneratorIdForSpec(openSpec)).toBeNull();
    expect(resolveGeneratorIdForSpec(islandSpec)).toBe('oneill-habitat-v1');
    expect(resolveGeneratorIdForSpec(bandedSpec)).toBe('oneill-banded-v1');
    expect(resolveGeneratorIdForSpec({ ...islandSpec, generator: undefined, bands: 6 })).toBe(
      'oneill-banded-v1',
    );
    expect(resolveGeneratorIdForSpec({ ...islandSpec, generator: undefined, bands: 1 })).toBe(
      'oneill-habitat-v1',
    );
    expect(resolveGeneratorIdForSpec(topoSpec)).toBe('topopolis-v1');
    expect(resolveGeneratorIdForSpec(archSpec)).toBe('archipelago-v1');

    expect(needsWorldGeneratorLoad(openSpec)).toBe(false);
    expect(needsWorldGeneratorLoad(islandSpec)).toBe(true);
    expect(needsWorldGeneratorLoad(bandedSpec)).toBe(true);
    expect(needsWorldGeneratorLoad(topoSpec)).toBe(true);
    expect(needsWorldGeneratorLoad(archSpec)).toBe(true);
    expect(needsWorldGeneratorLoad({ ...openSpec, generator: 'unknown-profile' })).toBe(false);
    expect(isBuiltinWorldGeneratorId('ring-v1')).toBe(true);
    expect(isBuiltinWorldGeneratorId('topopolis-v1')).toBe(true);
    expect(isBuiltinWorldGeneratorId('not-a-generator')).toBe(false);
  });

  it('loads only the requested single generator on demand and deduplicates concurrent loads', async () => {
    const topoSpec = ringSpecFromName('topo-single', cylinderPresets.heavensRiver).spec;
    expect(resolveNonDefaultGenerator(topoSpec)).toBeNull();

    const [g1, g2] = await Promise.all([
      ensureGeneratorForSpec(topoSpec),
      ensureWorldGenerator('TOPOPOLIS-V1'),
    ]);
    expect(g1).toBe(g2);
    expect(g1.id).toBe('topopolis-v1');
    expect(needsWorldGeneratorLoad(topoSpec)).toBe(false);
    expect(hasWorldGenerator('topopolis-v1')).toBe(true);
    expect(getWorldGenerator('topopolis-v1')).toBe(g1);
    expect(generatorForSpec(topoSpec)).toBe(g1);
    // Only the 1 requested non-default generator is registered (the other 25 stay unloaded!).
    expect(listRegisteredWorldGenerators().map((g) => g.id)).toEqual(['ring-v1', 'topopolis-v1']);
    expect(hasWorldGenerator('archipelago-v1')).toBe(false);

    // Unknown and default ids fall back cleanly without loading any chunks.
    expect(await ensureWorldGenerator('ring-v1')).toBe(ringV1Generator);
    expect(await ensureWorldGenerator('does-not-exist')).toBe(ringV1Generator);
    expect(listRegisteredWorldGenerators().map((g) => g.id)).toEqual(['ring-v1', 'topopolis-v1']);
  });

  it('exposes complete sorted catalog metadata via listWorldGeneratorMeta without loading any non-default generator', async () => {
    const coldMeta = listWorldGeneratorMeta();
    expect(coldMeta.length).toBeGreaterThanOrEqual(27);
    // Still cold — zero non-default generators were instantiated.
    expect(listRegisteredWorldGenerators().map((g) => g.id)).toEqual(['ring-v1']);

    // Custom runtime-registered generator appears in metadata immediately and cleans up cleanly.
    const custom = { ...ringV1Generator, id: 'custom-meta-test', label: 'Custom Test Lab' };
    registerWorldGenerator(custom);
    try {
      const withCustom = listWorldGeneratorMeta();
      expect(withCustom.find((m) => m.id === 'custom-meta-test')?.label).toBe('Custom Test Lab');
    } finally {
      expect(unregisterWorldGenerator('custom-meta-test')).toBe(true);
    }

    // Verify 1:1 id and supportsEnds parity with every live built-in generator.
    const allLive = await loadAllWorldGenerators();
    expect(coldMeta.map((m) => m.id)).toEqual(allLive.map((g) => g.id));
    for (const live of allLive) {
      const meta = coldMeta.find((m) => m.id === live.id);
      expect(meta, `missing cold meta for ${live.id}`).toBeDefined();
      expect(meta?.supportsEnds).toEqual(live.supportsEnds);
      expect(meta?.label.trim().length).toBeGreaterThan(0);
      expect(meta?.summary.trim().length).toBeGreaterThan(0);
    }

    // Synchronous listWorldGenerators / registerAllWorldGenerators match loadAllWorldGenerators 1:1.
    clearNonDefaultGenerators();
    registerAllWorldGenerators();
    expect(listWorldGenerators().map((g) => g.id)).toEqual(allLive.map((g) => g.id));
  });

  it('worldgen worker lazily loads non-default generators on setRing before executing genTile jobs', async () => {
    const scopeListeners = new Set<(ev: MessageEvent) => void>();
    const fakeScope = {
      addEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') scopeListeners.add(fn);
      },
      removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
        if (type === 'message') scopeListeners.delete(fn);
      },
      postMessage() {},
    } as unknown as WorkerScope;

    const handle = startWorldgenWorker(fakeScope);
    const ch = new MessageChannel();
    const pool = new JobPool<GenJob, GenResult>([ch.port1], { maxInFlightPerWorker: 2 });
    try {
      for (const fn of scopeListeners) {
        fn({
          data: { v: PROTOCOL_VERSION, type: 'init', index: 0, jobs: ch.port2 },
        } as MessageEvent);
      }

      const topoSpec = ringSpecFromName('worker-lazy-topo', cylinderPresets.heavensRiver).spec;
      expect(hasWorldGenerator('topopolis-v1')).toBe(false);
      pool.broadcast({
        v: PROTOCOL_VERSION,
        type: 'setRing',
        spec: topoSpec,
      } as unknown as { v: 1; type: string });

      const ctx = ringContext(topoSpec);
      const res = await pool.submit(
        { kind: 'genTile', ringKey: ctx.ringKey, key: { level: 0, ts: 2, tu: 0 } },
        0,
      ).result;
      expect(res.kind).toBe('tile');
      expect(hasWorldGenerator('topopolis-v1')).toBe(true);
      // Tile output matches direct topopolis-v1 generation bit-for-bit!
      const ref = generateTile(ctx, { level: 0, ts: 2, tu: 0 });
      if (res.kind === 'tile') {
        expect(res.data.heights).toEqual(ref.heights);
        expect(res.data.material).toEqual(ref.material);
      }
      // Sibling non-default generators stayed unloaded.
      expect(hasWorldGenerator('archipelago-v1')).toBe(false);
    } finally {
      pool.close();
      handle.stop();
      ch.port1.close();
      ch.port2.close();
    }
  });

  it('registers every *-v1.ts generator file on disk without relying on typeof import.meta.glob (#6122)', async () => {
    const genDir = resolve(import.meta.dirname);
    const diskIds = readdirSync(genDir)
      .filter((f) => /^[a-z0-9-]+-v\d+\.ts$/i.test(f) && f !== 'ring-v1.ts')
      .map((f) => f.replace(/\.ts$/i, '').toLowerCase())
      .sort();
    expect(diskIds.length).toBeGreaterThanOrEqual(26);
    for (const id of diskIds) {
      expect(isBuiltinWorldGeneratorId(id), `missing lazy loader for ${id}`).toBe(true);
    }

    const lazySrc = readFileSync(resolve(genDir, 'lazy.ts'), 'utf8');
    expect(lazySrc).not.toMatch(/typeof\s+import\.meta\.glob/);

    const loaded = await loadAllWorldGenerators();
    for (const id of diskIds) {
      expect(
        loaded.some((g) => g.id === id),
        `loadAllWorldGenerators missing ${id}`,
      ).toBe(true);
    }
  });
});
