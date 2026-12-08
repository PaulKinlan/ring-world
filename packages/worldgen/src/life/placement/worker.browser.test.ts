import {
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type MainToGen,
  PROTOCOL_VERSION,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { discoverJobHandlers } from '../../worker.ts';
import { PLANT_TILE_LEVEL, type PlantJob, type PlantJobResult } from './contract.ts';
import { placePlants } from './place.ts';

const workers: Worker[] = [];
const pools: JobPool<GenJob, GenResult>[] = [];

afterEach(() => {
  for (const p of pools.splice(0)) p.close();
  for (const w of workers.splice(0)) w.terminate();
});

function spawnPool(workerCount: number): JobPool<GenJob, GenResult> {
  const ports: MessagePort[] = [];
  for (let i = 0; i < workerCount; i++) {
    const w = new Worker(new URL('../../terrain/test-worldgen.worker.ts', import.meta.url), {
      type: 'module',
    });
    workers.push(w);
    const jobsCh = new MessageChannel();
    const obsCh = new MessageChannel();
    obsCh.port1.start();
    const initMsg: MainToGen = {
      v: PROTOCOL_VERSION,
      type: 'init',
      index: i,
      flags: [],
      jobs: jobsCh.port2,
      obs: obsCh.port2,
    };
    w.postMessage(initMsg, [jobsCh.port2, obsCh.port2]);
    ports.push(jobsCh.port1);
  }
  const pool = new JobPool<GenJob, GenResult>(ports, { maxInFlightPerWorker: 2 });
  pools.push(pool);
  return pool;
}

describe('worldgen plant worker (Chromium)', () => {
  it('auto-discovers and serves bit-exact genPlants (and genTreeMesh if registered)', async () => {
    const handlers = discoverJobHandlers();
    expect(handlers.has('genPlants')).toBe(true);

    const pool = spawnPool(2);
    const { spec } = ringSpecFromName('worker-plants', presets.tuned);
    const ctx = ringContext(spec);
    const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(broadcast);

    const keys = [
      { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
      { level: PLANT_TILE_LEVEL, ts: 7, tu: -1 },
      { level: PLANT_TILE_LEVEL, ts: 14, tu: 1 },
    ];

    const results = await Promise.all(
      keys.map((key, idx) => {
        const job: PlantJob = { kind: 'genPlants', ringKey: ctx.ringKey, key };
        return pool.submit(job as unknown as GenJob, idx).result;
      }),
    );

    for (let i = 0; i < keys.length; i++) {
      const res = results[i] as unknown as PlantJobResult;
      const key = keys[i] as { level: number; ts: number; tu: number };
      expect(res.kind).toBe('plants');
      const expected = placePlants(ctx, key);
      expect(res.data.ringKey).toBe(ctx.ringKey);
      expect(res.data.key).toEqual(expected.key);
      expect(res.data.count).toBe(expected.count);
      expect(res.data.instances).toEqual(expected.instances);
    }

    // Direct handler transfer-list check: instances.buffer is transferred, not copied.
    const handler = handlers.get('genPlants');
    if (!handler) throw new Error('missing genPlants handler');
    const out = handler.handle(ctx, {
      kind: 'genPlants',
      ringKey: ctx.ringKey,
      key: keys[0] as (typeof keys)[number],
    } as unknown as GenJob);
    if (out instanceof Promise) throw new Error('expected sync handler');
    const resData = (out.result as unknown as Extract<PlantJobResult, { kind: 'plants' }>).data;
    expect(out.transfer).toEqual([resData.instances.buffer]);

    // Check genTreeMesh as well once `worldgen-tree-shapes` (#82) has landed.
    if (handlers.has('genTreeMesh')) {
      const treeJob = { kind: 'genTreeMesh', ringKey: ctx.ringKey, species: 0, variant: 0 };
      const treeRes = (await pool.submit(treeJob as unknown as GenJob, 10).result) as unknown as {
        kind: string;
        data: { species: number; variant: number; positions: Float32Array };
      };
      expect(treeRes.kind).toBe('treeMesh');
      expect(treeRes.data.species).toBe(0);
      expect(treeRes.data.variant).toBe(0);
      expect(treeRes.data.positions.length).toBeGreaterThan(0);
    }
  });
});
