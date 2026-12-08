import { describe, expect, it } from 'vitest';
import type { GenJob, GenResultOf } from './messages.ts';
import {
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  TREE_VARIANTS,
  type TreeMesh,
} from './plants.ts';
import { PASS_ORDER } from './render-pass.ts';

describe('plant contracts', () => {
  it('defines distinct instance field offsets strictly below PLANT_INSTANCE_FLOATS', () => {
    const offsets = Object.values(PLANT_FIELD);
    expect(offsets).toHaveLength(PLANT_INSTANCE_FLOATS);
    expect(new Set(offsets).size).toBe(offsets.length);
    for (const o of offsets) {
      expect(Number.isInteger(o)).toBe(true);
      expect(o).toBeGreaterThanOrEqual(0);
      expect(o).toBeLessThan(PLANT_INSTANCE_FLOATS);
    }
    expect(PLANT_TILE_LEVEL).toBe(2);
    expect(TREE_VARIANTS).toBe(4);
  });

  it('keeps render pass orders strictly increasing including trees and groundcover', () => {
    const ordered = [
      PASS_ORDER.sky,
      PASS_ORDER.terrain,
      PASS_ORDER.trees,
      PASS_ORDER.groundcover,
      PASS_ORDER.atmosphere,
      PASS_ORDER.debug,
    ];
    expect(PASS_ORDER.trees).toBe(220);
    expect(PASS_ORDER.groundcover).toBe(240);
    for (let i = 1; i < ordered.length; i++) {
      expect(ordered[i]).toBeGreaterThan(ordered[i - 1] as number);
    }
    const allValues = Object.values(PASS_ORDER);
    expect(new Set(allValues).size).toBe(allValues.length);
  });

  it('includes PlantJob and PlantJobResult in GenJob and GenResultOf', () => {
    const plantsJob: GenJob = {
      kind: 'genPlants',
      ringKey: '1-dev:0:0',
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
    };
    const treeJob: GenJob = {
      kind: 'genTreeMesh',
      ringKey: '1-dev:0:0',
      species: 0,
      variant: 0,
    };
    const plantsTile: PlantTile = {
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
      ringKey: '1-dev:0:0',
      count: 0,
      instances: new Float32Array(0),
    };
    const treeMesh: TreeMesh = {
      species: 0,
      variant: 0,
      positions: new Float32Array(0),
      normals: new Float32Array(0),
      attrs: new Float32Array(0),
      indices: new Uint32Array(0),
      lods: [
        { first: 0, count: 0 },
        { first: 0, count: 0 },
      ],
      heightM: 1,
      radiusM: 0.5,
    };
    const r1: GenResultOf<typeof plantsJob> = { kind: 'plants', data: plantsTile };
    const r2: GenResultOf<typeof treeJob> = { kind: 'treeMesh', data: treeMesh };
    expect(r1.kind).toBe('plants');
    expect(r2.kind).toBe('treeMesh');
  });
});
