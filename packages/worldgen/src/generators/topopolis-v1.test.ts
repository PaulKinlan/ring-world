import { TILE_HEIGHT_SAMPLES } from '@arcward/core';
import { cylinderPresets, ringSpecFromName } from '@arcward/ringspec';
import { beforeAll, describe, expect, it } from 'vitest';
import { ringContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { oneillHabitatV1Generator } from './oneill-habitat-v1.ts';
import { getWorldGenerator, registerAllWorldGenerators } from './registry.ts';
import { topopolisV1Generator } from './topopolis-v1.ts';

function topopolisCtx() {
  const { spec } = ringSpecFromName('heavens-river', cylinderPresets.heavensRiver);
  return ringContext(spec);
}

/** Counts the separate stretches of water along one circumferential lane at axial offset `uM`. */
function waterStretches(ctx: ReturnType<typeof topopolisCtx>, uM: number): number {
  const steps = 4000;
  const water: boolean[] = [];
  for (let i = 0; i < steps; i++) {
    const s = (i / steps) * ctx.spec.circumferenceM;
    water.push(topopolisV1Generator.heightAt(ctx, 0, s, uM) <= SEA_LEVEL_M);
  }
  let runs = 0;
  for (let i = 0; i < steps; i++) {
    const prev = water[(i + steps - 1) % steps];
    if (water[i] && !prev) runs++;
  }
  return runs;
}

describe('topopolis-v1 generator', () => {
  beforeAll(() => {
    registerAllWorldGenerators();
  });
  it('is registered under its id and supports closed ends only', () => {
    expect(getWorldGenerator('topopolis-v1')).toBe(topopolisV1Generator);
    expect(topopolisV1Generator.supportsEnds).toEqual(['caps']);
  });

  it('crosses the interior with exactly four separate rivers at every axial offset', () => {
    const ctx = topopolisCtx();
    for (const frac of [-0.7, -0.4, -0.1, 0, 0.23, 0.5, 0.8]) {
      expect(waterStretches(ctx, frac * ctx.halfWidthM)).toBe(4);
    }
  });

  it('closes both ends with mountains higher than any interior land and no river water', () => {
    const ctx = topopolisCtx();
    let interiorMax = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < 400; i++) {
      const s = (i / 400) * ctx.spec.circumferenceM;
      interiorMax = Math.max(interiorMax, topopolisV1Generator.heightAt(ctx, 0, s, 0));
    }
    for (const sign of [-1, 1]) {
      const u = sign * ctx.halfWidthM;
      expect(waterStretches(ctx, u)).toBe(0);
      expect(topopolisV1Generator.heightAt(ctx, 0, 100, u)).toBeGreaterThan(interiorMax);
    }
  });

  it('is deterministic and wraps exactly around the circumference', () => {
    const ctx = topopolisCtx();
    const c = ctx.spec.circumferenceM;
    expect(topopolisV1Generator.heightAt(ctx, 0, 1234, 500)).toBe(
      topopolisV1Generator.heightAt(ctx, 0, 1234, 500),
    );
    expect(topopolisV1Generator.heightAt(ctx, 0, 0, 500)).toBeCloseTo(
      topopolisV1Generator.heightAt(ctx, 0, c, 500),
      6,
    );
  });

  it('generates finite tiles at coarse and fine levels', () => {
    const ctx = topopolisCtx();
    for (const level of [0, 1, 3]) {
      const tile = topopolisV1Generator.generateTile(ctx, { level, ts: 2, tu: 0 });
      expect(tile.heights).toHaveLength(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
      expect(tile.heights.every(Number.isFinite)).toBe(true);
      expect(tile.minH).toBeLessThanOrEqual(tile.maxH);
    }
  });
});

describe('oneill-habitat-v1 after the shared cylinder factory', () => {
  it('keeps its point lookup, coarse sample and overview consistent with its own tiles', () => {
    const { spec } = ringSpecFromName('island-habitat', cylinderPresets.islandThree);
    const ctx = ringContext(spec);
    const tile = oneillHabitatV1Generator.generateTile(ctx, { level: 0, ts: 3, tu: 0 });
    const g = oneillHabitatV1Generator;
    const sample = g.sampleCoarse(ctx, 0.2, 0.1);
    const sM = 0.2 * ctx.spec.circumferenceM;
    const uM = 0.1 * ctx.halfWidthM;
    expect(sample.heightM).toBe(g.heightAt(ctx, 0, sM, uM, 3));
    expect(tile.heights.every(Number.isFinite)).toBe(true);
    expect(g.generateOverview(ctx, 8, 4).heights).toHaveLength(32);
  });
});
