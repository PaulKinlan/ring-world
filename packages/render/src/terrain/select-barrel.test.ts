import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as selectMod from './select.ts';

const TERRAIN_DIR = path.dirname(fileURLToPath(import.meta.url));
const SPLIT_FILES = ['select-frustum.ts', 'select-wasm.ts', 'select-ts.ts', 'select.ts'] as const;

function parseLocalDeps(src: string): string[] {
  const deps: string[] = [];
  for (const m of src.matchAll(/\bfrom\s+['"]\.\/(select[^'"]+)['"]/g)) {
    if (m[1]) deps.push(m[1]);
  }
  return deps.sort();
}

describe('terrain/select modular split parity & structural invariants (#7111)', () => {
  it('keeps every split module <= 600 LOC with zero performance.now calls', () => {
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(TERRAIN_DIR, file), 'utf8');
      const loc = src.trimEnd().split('\n').length;
      expect(loc, `${file} LOC (${loc}) must be <= 600`).toBeLessThanOrEqual(600);
      expect(src).not.toContain('performance.now');
    }
  });

  it('forms a strictly acyclic dependency DAG across select submodules', () => {
    const graph = new Map<string, string[]>();
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(TERRAIN_DIR, file), 'utf8');
      graph.set(file, parseLocalDeps(src));
    }

    expect(graph.get('select-frustum.ts')).toEqual([]);
    expect(graph.get('select-wasm.ts')).toEqual(['select-frustum.ts']);
    expect(graph.get('select-ts.ts')).toEqual(['select-frustum.ts']);

    const state = new Map<string, 0 | 1 | 2>();
    function visit(node: string): void {
      const s = state.get(node) ?? 0;
      if (s === 1) throw new Error(`Cycle detected involving ${node}`);
      if (s === 2) return;
      state.set(node, 1);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      state.set(node, 2);
    }
    for (const file of SPLIT_FILES) visit(file);
  });

  it('preserves all public constants and selection helper exports', () => {
    expect(Object.keys(selectMod).sort()).toEqual([
      'HIGH_LOD_BASE_CAP',
      'MAX_TILE_LEVEL',
      'MIN_LOD_MULTIPLIER',
      'computeLodMultiplier',
      'computeMorphStartRatio',
      'createSelectScratch',
      'defaultMaxDrawDist',
      'maxTerrainLevelForCircumference',
      'selectTiles',
      'selectTilesInto',
    ]);
    expect(selectMod.MAX_TILE_LEVEL).toBe(12);
    expect(selectMod.MIN_LOD_MULTIPLIER).toBe(3.5);
    expect(selectMod.HIGH_LOD_BASE_CAP).toBe(3.85);
    const scratch = selectMod.createSelectScratch(64);
    expect(scratch.tiles.length).toBe(64);
    expect(scratch.planes.length).toBe(32);
  });
});
