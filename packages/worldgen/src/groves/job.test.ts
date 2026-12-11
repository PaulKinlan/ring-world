// Tests for the `genGrovePlants` job handler (#5133, design 56).
import {
  GROVE_REACH_M,
  PLANT_TILE_LEVEL,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
} from '@arcward/core';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { type RingContext, ringContext } from '../context/ring-context.ts';
import { getPlantContext, PLANT_TILE_EDGE_M } from '../life/placement/density.ts';
import { placePlants } from '../life/placement/place.ts';
import { GROVE_FULL_S, GROVE_MAX_RADIUS_M } from './extent.ts';
import { jobHandler } from './job.ts';
import { grovePlants, withGrovePlants } from './plants.ts';
import type { Planting } from './types.ts';

const { spec } = ringSpecFromName('amber-hollow', presets.small) as { spec: RingSpec };
const ctx: RingContext = ringContext(spec);

function tileOf(p: Planting): TileKey {
  const sM = p.pos.ts0 * TILE_BASE_M + p.pos.s;
  return {
    level: PLANT_TILE_LEVEL,
    ts: Math.floor(sM / PLANT_TILE_EDGE_M),
    tu: Math.floor(p.pos.u / PLANT_TILE_EDGE_M),
  };
}

/** A planting whose grove has trees in its own tile at full age (deterministic search). */
function findPlanting(): Planting {
  const trees = [...getPlantContext(ctx).treeIndices];
  for (let i = 0; i < 200; i++) {
    const ts0 = Math.floor(((i * 0.618034) % 1) * ctx.tilesAround0);
    const u = (((i * 0.3819) % 1) * 1.2 - 0.6) * ctx.halfWidthM;
    for (const speciesIndex of trees) {
      const p: Planting = { id: `job-${i}`, speciesIndex, pos: { ts0, s: 17, u }, plantedAtS: 0 };
      if (grovePlants(ctx, [p], tileOf(p), GROVE_FULL_S * 3).count > 0) return p;
    }
  }
  throw new Error('no planting with trees found');
}

describe('genGrovePlants job', () => {
  it('keeps the render reach equal to the worldgen size limit', () => {
    expect(GROVE_REACH_M).toBe(GROVE_MAX_RADIUS_M);
  });

  it('lays the groves over the wild plants of the tile', () => {
    const p = findPlanting();
    const key = tileOf(p);
    const timeS = GROVE_FULL_S * 3;
    const out = jobHandler.handle(ctx, {
      kind: 'genGrovePlants',
      ringKey: ctx.ringKey,
      key,
      plantings: [p],
      timeS,
    });
    expect(out).not.toBeInstanceOf(Promise);
    const { result, transfer } = out as Exclude<typeof out, Promise<unknown>>;
    const want = withGrovePlants(placePlants(ctx, key), grovePlants(ctx, [p], key, timeS));
    expect(result.kind).toBe('plants');
    expect(result.data.count).toBe(want.count);
    expect(result.data.instances).toEqual(want.instances);
    expect(result.data.count).toBeGreaterThan(placePlants(ctx, key).count);
    expect(transfer).toEqual([result.data.instances.buffer]);
  });

  it('gives the wild tile byte for byte with no planting or before planting', () => {
    const p = findPlanting();
    const key = tileOf(p);
    const wild = placePlants(ctx, key);
    for (const job of [
      { plantings: [] as Planting[], timeS: GROVE_FULL_S },
      { plantings: [{ ...p, plantedAtS: 1e9 }], timeS: 1e6 },
    ]) {
      const out = jobHandler.handle(ctx, {
        kind: 'genGrovePlants',
        ringKey: ctx.ringKey,
        key,
        ...job,
      });
      const { result } = out as Exclude<typeof out, Promise<unknown>>;
      expect(result.data.count).toBe(wild.count);
      expect(result.data.instances).toEqual(wild.instances);
    }
  });
});
