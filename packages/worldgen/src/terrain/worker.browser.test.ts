import {
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type MainToGen,
  PROTOCOL_VERSION,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  tilesAround,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateTile } from './tile.ts';

const workers: Worker[] = [];
const pools: JobPool<GenJob, GenResult>[] = [];

afterEach(() => {
  for (const p of pools.splice(0)) p.close();
  for (const w of workers.splice(0)) w.terminate();
});

function spawnPool(workerCount: number): JobPool<GenJob, GenResult> {
  const ports: MessagePort[] = [];
  for (let i = 0; i < workerCount; i++) {
    const w = new Worker(new URL('./test-worldgen.worker.ts', import.meta.url), {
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

describe('worldgen worker (Chromium)', () => {
  it('receives setRing broadcasts and generates bit-exact tiles via JobPool', async () => {
    const pool = spawnPool(2);
    const { spec } = ringSpecFromName('worker-browser-great', presets.great);
    const ctx = ringContext(spec);
    const broadcast: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(broadcast);

    const count0 = tilesAround(0, spec.circumferenceM);
    const keys = [
      { level: 0, ts: 0, tu: 0 },
      { level: 0, ts: count0 - 1, tu: 0 },
      { level: 4, ts: 12, tu: -3 },
      { level: 10, ts: 1, tu: 2 },
    ];

    const results = await Promise.all(
      keys.map(
        (key, idx) => pool.submit({ kind: 'genTile', ringKey: ctx.ringKey, key }, idx).result,
      ),
    );

    for (let i = 0; i < keys.length; i++) {
      const res = results[i] as GenResult;
      const key = keys[i] as { level: number; ts: number; tu: number };
      expect(res.kind).toBe('tile');
      if (res.kind !== 'tile') throw new Error('unreachable');
      const expected = generateTile(ctx, key);
      expect(res.data.ringKey).toBe(ctx.ringKey);
      expect(res.data.key).toEqual(key);
      expect(res.data.heights).toHaveLength(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      expect(res.data.material).toHaveLength(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES);
      expect(res.data.minH).toBe(expected.minH);
      expect(res.data.maxH).toBe(expected.maxH);
      expect(res.data.heights).toEqual(expected.heights);
      expect(res.data.material).toEqual(expected.material);
    }

    // Requesting a tile for an unknown ringKey rejects cleanly instead of hanging.
    await expect(
      pool.submit(
        { kind: 'genTile', ringKey: 'unknown:0000:0000', key: { level: 0, ts: 0, tu: 0 } },
        0,
      ).result,
    ).rejects.toThrow(/no RingContext/);
  });

  it('refreshes LRU recency on reselected rings so A -> B -> A -> C keeps A and C', async () => {
    const pool = spawnPool(1);
    const specA = ringSpecFromName('ring-lru-a', presets.small).spec;
    const specB = ringSpecFromName('ring-lru-b', presets.tuned).spec;
    const specC = ringSpecFromName('ring-lru-c', presets.bishop).spec;
    const ctxA = ringContext(specA);
    const ctxB = ringContext(specB);
    const ctxC = ringContext(specC);

    const sendRing = (spec: GenBroadcast['spec']): void => {
      const msg: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
      pool.broadcast(msg);
    };
    sendRing(specA);
    sendRing(specB);
    sendRing(specA);
    sendRing(specC);

    const tileA = await pool.submit(
      { kind: 'genTile', ringKey: ctxA.ringKey, key: { level: 6, ts: 0, tu: 0 } },
      0,
    ).result;
    const tileC = await pool.submit(
      { kind: 'genTile', ringKey: ctxC.ringKey, key: { level: 6, ts: 0, tu: 0 } },
      0,
    ).result;
    expect(tileA.kind).toBe('tile');
    expect(tileC.kind).toBe('tile');

    // Ring B was least recently used and evicted when C arrived.
    await expect(
      pool.submit({ kind: 'genTile', ringKey: ctxB.ringKey, key: { level: 6, ts: 0, tu: 0 } }, 0)
        .result,
    ).rejects.toThrow(/no RingContext/);
  });
});
