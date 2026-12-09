// End-to-end Chromium test for `genOverview` over a multi-worker JobPool, plus budget timing
// against BUDGETS.overviewMs (300 ms split across the pool; asserts at 10x per AGENTS.md rule 9).
import {
  BUDGETS,
  type GenBroadcast,
  type GenJob,
  type GenResult,
  type MainToGen,
  PROTOCOL_VERSION,
} from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { generateOverview, overviewSize, splitOverviewRows } from './overview.ts';

const workers: Worker[] = [];
const pools: JobPool<GenJob, GenResult>[] = [];
const obsPorts: MessagePort[] = [];

afterEach(() => {
  for (const p of pools.splice(0)) p.close();
  for (const port of obsPorts.splice(0)) port.close();
  for (const w of workers.splice(0)) w.terminate();
});

function spawnPool(workerCount: number): JobPool<GenJob, GenResult> {
  const ports: MessagePort[] = [];
  for (let i = 0; i < workerCount; i++) {
    const w = new Worker(new URL('../terrain/test-worldgen.worker.ts', import.meta.url), {
      type: 'module',
    });
    workers.push(w);
    const jobsCh = new MessageChannel();
    const obsCh = new MessageChannel();
    obsCh.port1.start();
    obsPorts.push(obsCh.port1);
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

describe('worldgen overview worker & budget (Chromium)', () => {
  it('generates split row bands via JobPool matching generateOverview bit for bit', async () => {
    const pool = spawnPool(4);
    const { spec } = ringSpecFromName('ov-worker-tuned', presets.tuned);
    const ctx = ringContext(spec);
    const msg: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(msg);

    const width = 512;
    const height = 32;
    const bands = splitOverviewRows(height, 4);
    const results = await Promise.all(
      bands.map(
        (rows, idx) =>
          pool.submit({ kind: 'genOverview', ringKey: ctx.ringKey, width, height, rows }, idx)
            .result,
      ),
    );

    const full = generateOverview(ctx, width, height);
    for (let i = 0; i < bands.length; i++) {
      const res = results[i] as GenResult;
      const [r0, r1] = bands[i] as [number, number];
      expect(res.kind).toBe('overview');
      if (res.kind !== 'overview') throw new Error('unreachable');
      expect(res.data.ringKey).toBe(ctx.ringKey);
      expect(res.data.width).toBe(width);
      expect(res.data.height).toBe(height);
      expect(res.data.rows).toEqual([r0, r1]);
      expect(res.data.heights).toEqual(full.heights.subarray(r0 * width, r1 * width));
      expect(res.data.albedo).toEqual(full.albedo.subarray(r0 * width * 4, r1 * width * 4));
    }

    // Confirm genTile and genOverview both serve seamlessly on the same worker pool.
    const tileRes = await pool.submit(
      { kind: 'genTile', ringKey: ctx.ringKey, key: { level: 6, ts: 0, tu: 0 } },
      0,
    ).result;
    expect(tileRes.kind).toBe('tile');
  });

  it('meets 10x overviewMs budget for full 8192x64 and 16384x32 maps over a 4-worker pool (real budget 300 ms)', async () => {
    const pool = spawnPool(4);

    for (const presetName of ['tuned', 'great', 'orbital', 'small'] as const) {
      const { spec } = ringSpecFromName(`ov-bench-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const [width, height] = overviewSize(spec);
      const msg: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
      pool.broadcast(msg);

      // Warm up workers on a tiny overview first so module load / JIT aren't counted.
      const warmBands = splitOverviewRows(8, 4);
      await Promise.all(
        warmBands.map(
          (rows, idx) =>
            pool.submit(
              { kind: 'genOverview', ringKey: ctx.ringKey, width: 256, height: 8, rows },
              idx,
            ).result,
        ),
      );

      // Measure full default overview split into 8 row bands across 4 workers.
      const bands = splitOverviewRows(height, 8);
      let results: GenResult[] = [];
      const poolM = await measureBudget(
        async () => {
          results = await Promise.all(
            bands.map(
              (rows, idx) =>
                pool.submit({ kind: 'genOverview', ringKey: ctx.ringKey, width, height, rows }, idx)
                  .result,
            ),
          );
        },
        { rounds: 3, warmups: 0 },
      );

      // Also measure single-threaded generateOverview in Chromium for comparison.
      const t1 = Date.now();
      const single = generateOverview(ctx, width, height);
      const singleMs = Date.now() - t1;

      console.log(
        `[chromium-overview] ${presetName} (${width}x${height}): pool(4w) = ${poolM.ms.toFixed(1)} ms (${poolM.normalisedMs.toFixed(1)} ms norm, runner ${poolM.runnerFactor.toFixed(2)}), single = ${singleMs.toFixed(1)} ms (budget ${BUDGETS.overviewMs} ms)`,
      );

      let totalHeights = 0;
      for (const r of results) {
        expect(r.kind).toBe('overview');
        if (r.kind === 'overview') totalHeights += r.data.heights.length;
      }
      expect(totalHeights).toBe(width * height);
      expect(single.heights).toHaveLength(width * height);
      // Real budget: BUDGETS.overviewMs (300 ms); test limit: 10x = 3000 ms (AGENTS.md rule 9).
      expect(poolM.normalisedMs).toBeLessThan(BUDGETS.overviewMs * 10);
    }
  });
});
