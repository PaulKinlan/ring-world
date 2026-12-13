// Pure-TS batch ecology sampling, snapshot refresh, and budget verification (`packages/sim/src/ecology`).
import { measureBudget } from '@arcward/perfkit';
import { ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { createWorld, setRing } from '../core/world.ts';
import { createBatchSampleSummaryOutput } from './batch.ts';
import {
  exportEcologySnapshot,
  getEcologyGrid,
  importEcologySnapshot,
  queueEcologyDamage,
  queueEcologyDelta,
  sampleLocalEcologyAt,
  sampleLocalEcologyBatch,
  setEcologySimOptions,
  stepEcologySim,
} from './state.ts';
import { createEcologyLocalSample, ECOLOGY_SIM_FLAG } from './types.ts';

describe('sim/ecology batch sampling & budget (pure TS)', () => {
  it('matches scalar sampleLocalEcologyAt across mutations/snapshots and meets Rule-9 512-probe budget', async () => {
    const spec = ringSpecFromName('eco-batch-budget').spec;
    const world = createWorld([ECOLOGY_SIM_FLAG]);
    setRing(world, spec, { ts0: 0, s: 12, u: 0, h: 10 }, [0, 0]);
    setEcologySimOptions(world, { stepGameS: 600 });
    stepEcologySim(world);

    const grid = getEcologyGrid(world);
    expect(grid).not.toBeNull();
    if (!grid) return;
    const { cols, rows, speciesCount } = grid.layout;

    const probes = [
      { ts0: 0, s: 12, u: 0, h: 10 },
      { ts0: 10, s: 4, u: spec.widthM * 0.25, h: 10 },
      { ts0: 20, s: 8, u: -spec.widthM * 0.25, h: 10 },
    ];
    const scratch = new Float32Array(probes.length * 2);
    const batch = createBatchSampleSummaryOutput(probes.length, speciesCount);
    sampleLocalEcologyBatch(world, probes, scratch, batch);
    const scalar = createEcologyLocalSample(speciesCount);
    for (let i = 0; i < probes.length; i++) {
      const p = probes[i];
      if (!p) continue;
      sampleLocalEcologyAt(world, p, scalar);
      expect(batch.totalProducer[i]).toBeCloseTo(scalar.totalProducer, 5);
      expect(batch.totalConsumer[i]).toBeCloseTo(scalar.totalConsumer, 5);
      expect(batch.dominantDensity[i]).toBeCloseTo(scalar.dominantDensity, 5);
      expect(batch.damage[i]).toBeCloseTo(scalar.damage, 5);
    }

    // Mutate grid via state.ts queue APIs and snapshot restore cleanly.
    const snapBefore = exportEcologySnapshot(world);
    expect(snapBefore).not.toBeNull();
    if (!snapBefore) return;
    const cProbe = Math.min(cols - 1, Math.floor((12 / spec.circumferenceM) * cols));
    const rProbe = Math.floor(rows * 0.5);
    queueEcologyDelta(world, cProbe, rProbe, 0, 14_000);
    queueEcologyDamage(world, cProbe, rProbe, 42_000);

    const mutated = sampleLocalEcologyBatch(world, probes, scratch, batch);
    expect(mutated).not.toBeNull();
    sampleLocalEcologyAt(world, probes[0] ?? { ts0: 0, s: 0, u: 0, h: 0 }, scalar);
    expect(mutated?.damage[0]).toBeCloseTo(scalar.damage, 5);
    expect(mutated?.totalProducer[0]).toBeCloseTo(scalar.totalProducer, 5);

    expect(importEcologySnapshot(world, snapBefore)).toBe(true);
    const restored = sampleLocalEcologyBatch(world, probes, scratch, batch);
    sampleLocalEcologyAt(world, probes[0] ?? { ts0: 0, s: 0, u: 0, h: 0 }, scalar);
    expect(restored?.totalProducer[0]).toBeCloseTo(scalar.totalProducer, 5);
    expect(restored?.damage[0]).toBeCloseTo(scalar.damage, 5);

    const manyProbes = Array.from({ length: 512 }, (_, i) => ({
      ts0: 0,
      s: ((i * 0.6180339887) % 1) * spec.circumferenceM,
      u: (((i * 0.381966) % 1) * 2 - 1) * spec.widthM * 0.45,
      h: 10,
    }));
    const manyScratch = new Float32Array(manyProbes.length * 2);
    const manyOut = createBatchSampleSummaryOutput(manyProbes.length, speciesCount);
    const batchWorldBench = await measureBudget(
      () => {
        sampleLocalEcologyBatch(world, manyProbes, manyScratch, manyOut);
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    expect(batchWorldBench.normalisedMs).toBeLessThan(0.25 * 10);
  });
});
