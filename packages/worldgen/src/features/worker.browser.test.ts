// End-to-end Chromium test for `genSectorFeatures` over a real worldgen Web Worker,
// verifying structured-clone parity and Chromium budgets (10x guard per AGENTS.md rule 9).
import { type GenBroadcast, type MainToGen, PROTOCOL_VERSION, TILE_BASE_M } from '@arcward/core';
import { presets, ringSpecFromName, sectorSizeM } from '@arcward/ringspec';
import { JobPool } from '@arcward/transport';
import { afterEach, describe, expect, it } from 'vitest';
import { ringContext } from '../context/ring-context.ts';
import { groundAndWaterAt } from '../terrain/layers.ts';
import { emptyWaterInfo } from '../water/carve/valley.ts';
import {
  EXPLORE_BUDGETS,
  featuresNear,
  type GenSectorFeaturesJob,
  type SectorFeaturesResult,
  sectorFeatures,
} from './index.ts';

const workers: Worker[] = [];
const pools: JobPool<GenSectorFeaturesJob, SectorFeaturesResult>[] = [];
const obsPorts: MessagePort[] = [];

afterEach(() => {
  for (const p of pools.splice(0)) p.close();
  for (const port of obsPorts.splice(0)) port.close();
  for (const w of workers.splice(0)) w.terminate();
});

function spawnWorkerPool(): JobPool<GenSectorFeaturesJob, SectorFeaturesResult> {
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
    index: 0,
    flags: [],
    jobs: jobsCh.port2,
    obs: obsCh.port2,
  };
  w.postMessage(initMsg, [jobsCh.port2, obsCh.port2]);
  const pool = new JobPool<GenSectorFeaturesJob, SectorFeaturesResult>([jobsCh.port1], {
    maxInFlightPerWorker: 2,
  });
  pools.push(pool);
  return pool;
}

describe('notable features worker & lookup (Chromium)', () => {
  it('serves genSectorFeatures from the worldgen worker matching sectorFeatures()', async () => {
    const pool = spawnWorkerPool();
    const { spec } = ringSpecFromName('worker-feat-small', presets.small);
    const ctx = ringContext(spec);
    const msg: GenBroadcast = { v: PROTOCOL_VERSION, type: 'setRing', spec };
    pool.broadcast(msg);

    const out = await pool.submit(
      { kind: 'genSectorFeatures', ringKey: ctx.ringKey, i: 0, j: 0 },
      0,
    ).result;

    expect(out.kind).toBe('sectorFeatures');
    expect(out.data).toEqual(sectorFeatures(ctx, 0, 0));
  });

  it('meets 10x sectorFeaturesMs and featureLookupUs budgets in Chromium', async () => {
    for (const presetName of ['small', 'great'] as const) {
      const { spec } = ringSpecFromName(`chr-perf-${presetName}`, presets[presetName]);
      const ctx = ringContext(spec);
      const S = sectorSizeM(spec);
      const waterInfo = emptyWaterInfo();
      let targetI = 0;
      let targetJ = 0;
      const nTiles = Math.round(spec.circumferenceM / TILE_BASE_M);
      for (let k = 0; k < 200; k++) {
        const ts0 = (k * 997) % nTiles;
        const u = (((k * 37) % 100) / 100 - 0.5) * spec.widthM * 0.85;
        const h = groundAndWaterAt(ctx, ts0, 16, u, waterInfo);
        if (h > ctx.waterLevelM + 5) {
          targetI = Math.floor((ts0 * TILE_BASE_M + 16) / S);
          targetJ = Math.round(u / S);
          break;
        }
      }

      const freshCtx = ringContext(spec);
      const t0 = performance.now();
      const sf = sectorFeatures(freshCtx, targetI, targetJ);
      const coldMs = performance.now() - t0;
      console.log(
        `[chromium-features] sectorFeatures (${presetName} sec(${targetI},${targetJ})): ${coldMs.toFixed(2)} ms, count=${sf.features.length} (budget ${EXPLORE_BUDGETS.sectorFeaturesMs} ms)`,
      );
      expect(sf.features.length).toBeGreaterThan(0);
      // Real budget: 30 ms (`BUDGETS.sectorFeaturesMs`); test limit 10x = 300 ms (AGENTS.md rule 9).
      expect(coldMs).toBeLessThan(EXPLORE_BUDGETS.sectorFeaturesMs * 10);

      // Warm featuresNear lookup timing in Chromium.
      const anchor = sf.features[0]?.pos;
      expect(anchor).toBeDefined();
      if (!anchor) continue;
      featuresNear(freshCtx, anchor, 250);
      const t1 = performance.now();
      let sink = 0;
      for (let r = 0; r < 1000; r++) {
        sink += featuresNear(freshCtx, anchor, 250).length;
      }
      const us = ((performance.now() - t1) * 1000) / 1000;
      console.log(
        `[chromium-features] featuresNear (${presetName}): ${us.toFixed(3)} us (budget ${EXPLORE_BUDGETS.featureLookupUs} us, sink=${sink})`,
      );
      // Real budget: 20 us (`BUDGETS.featureLookupUs`); test limit 10x = 200 us (AGENTS.md rule 9).
      expect(us).toBeLessThan(EXPLORE_BUDGETS.featureLookupUs * 10);
    }
  });
});
