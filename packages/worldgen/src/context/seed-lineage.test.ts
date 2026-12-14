import { presets, ringSpecFromName } from '@arcward/ringspec';
import { deriveSeed } from '@arcward/rng';
import { describe, expect, it } from 'vitest';
import { getCaveContext } from '../caves/types.ts';
import { ringClimate } from '../climate/climate.ts';
import { getHullContext } from '../hull/types.ts';
import { getPlantContext } from '../life/placement/density.ts';
import { modelSitesFor } from '../models/sites.ts';
import { generateTile } from '../terrain/tile.ts';
import { getTransitLayout } from '../transit/lattice.ts';
import { ringWaterGraph } from '../water/network/province.ts';
import { ringContext } from './ring-context.ts';
import { worldgenRootSeed, worldgenSeedSalt } from './seed-lineage.ts';

/** Drops fields that legitimately name the generator (`gen`, ring keys) before comparing. */
function stripLabels(value: unknown, seen = new WeakMap<object, unknown>()): unknown {
  if (typeof value === 'bigint') return value;
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  if (ArrayBuffer.isView(value)) return value;
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    seen.set(value, out);
    for (const v of value) out.push(stripLabels(v, seen));
    return out;
  }
  if (value instanceof Map) {
    const out = new Map();
    seen.set(value, out);
    for (const [k, v] of value) out.set(k, stripLabels(v, seen));
    return out;
  }
  const out: Record<string, unknown> = {};
  seen.set(value, out);
  for (const [k, v] of Object.entries(value)) {
    if (k === 'gen' || k === 'key' || k === 'ringKey') continue;
    if (typeof v === 'function') continue;
    out[k] = stripLabels(v, seen);
  }
  return out;
}

describe('worldgen seed lineage (#5923)', () => {
  it('maps release and pre-release labels of one lineage to the same salt', () => {
    expect(worldgenSeedSalt('1-dev')).toBe('1-dev');
    expect(worldgenSeedSalt('1')).toBe('1-dev');
    expect(worldgenSeedSalt('2')).toBe('2-dev');
    expect(worldgenSeedSalt('2-dev')).toBe('2-dev');
    expect(worldgenSeedSalt('12')).toBe('12-dev');
    // Anything that is not a plain release label keeps its own seeds.
    expect(worldgenSeedSalt('1-rc1')).toBe('1-rc1');
    expect(worldgenSeedSalt('1.1')).toBe('1.1');
    expect(worldgenSeedSalt('ring-v1')).toBe('ring-v1');
    expect(worldgenSeedSalt('test')).toBe('test');
  });

  it('keeps the 1-dev root seed and gives a new major its own', () => {
    const seed = 0x1234_5678_9abc_def0n;
    const devRoot = deriveSeed(seed, 'worldgen', '1-dev');
    expect(worldgenRootSeed({ seed, gen: '1-dev' })).toBe(devRoot);
    expect(worldgenRootSeed({ seed, gen: '1' })).toBe(devRoot);
    expect(worldgenRootSeed({ seed, gen: '2' })).not.toBe(devRoot);
    expect(worldgenRootSeed({ seed, gen: '2' })).toBe(worldgenRootSeed({ seed, gen: '2-dev' }));
  });

  it('builds identical worlds for gen 1-dev and gen 1 across every seeded subsystem', () => {
    for (const name of Object.keys(presets).sort()) {
      const { spec } = ringSpecFromName(`seed-lineage-${name}`, presets[name]);
      const dev = ringContext({ ...spec, gen: '1-dev' });
      const rel = ringContext({ ...spec, gen: '1' });
      // Ring keys name the generator, so they differ; everything they key must not.
      expect(rel.ringKey).not.toBe(dev.ringKey);
      expect(stripLabels(rel), `${name} ring context`).toEqual(stripLabels(dev));
      expect(stripLabels(ringClimate(rel)), `${name} climate`).toEqual(
        stripLabels(ringClimate(dev)),
      );
      expect(stripLabels(ringWaterGraph(rel)), `${name} water graph`).toEqual(
        stripLabels(ringWaterGraph(dev)),
      );
      expect(stripLabels(getCaveContext(rel)), `${name} caves`).toEqual(
        stripLabels(getCaveContext(dev)),
      );
      expect(stripLabels(getHullContext(rel)), `${name} hull`).toEqual(
        stripLabels(getHullContext(dev)),
      );
      expect(stripLabels(getPlantContext(rel)), `${name} plant density`).toEqual(
        stripLabels(getPlantContext(dev)),
      );
      expect(stripLabels(getTransitLayout(rel)), `${name} transit`).toEqual(
        stripLabels(getTransitLayout(dev)),
      );
      const tileKey = { level: 3, ts: 1, tu: 0 };
      expect(stripLabels(modelSitesFor(rel, tileKey)), `${name} model sites`).toEqual(
        stripLabels(modelSitesFor(dev, tileKey)),
      );
      const tile = { level: 2, ts: 3, tu: 0 };
      expect(stripLabels(generateTile(rel, tile)), `${name} terrain tile`).toEqual(
        stripLabels(generateTile(dev, tile)),
      );
    }
  });
});
