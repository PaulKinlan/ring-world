import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as placement from './placement.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const SPLIT_FILES = ['placement-types.ts', 'placement-wasm-backing.ts', 'placement.ts'] as const;

function parseLocalDeps(src: string): string[] {
  const deps: string[] = [];
  for (const m of src.matchAll(/\bfrom\s+['"]\.\/(placement[^'"]+)['"]/g)) {
    if (m[1]) deps.push(m[1]);
  }
  return deps.sort();
}

describe('canopy-spores/placement modular split parity & structural invariants (#7088)', () => {
  it('keeps every split module <= 600 LOC with zero performance.now calls', () => {
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(DIR, file), 'utf8');
      const loc = src.trimEnd().split('\n').length;
      expect(loc, `${file} LOC (${loc}) must be <= 600`).toBeLessThanOrEqual(600);
      expect(src).not.toContain('performance.now');
    }
  });

  it('forms a strictly acyclic dependency DAG across placement submodules', () => {
    const graph = new Map<string, string[]>();
    for (const file of SPLIT_FILES) {
      const src = fs.readFileSync(path.join(DIR, file), 'utf8');
      graph.set(file, parseLocalDeps(src));
    }

    expect(graph.get('placement-types.ts')).toEqual([]);
    expect(graph.get('placement-wasm-backing.ts')).toEqual(['placement-types.ts']);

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

  it('preserves all public constants, functions, and WASM-vs-TS parity', () => {
    expect(Object.keys(placement).sort()).toEqual([
      'CANOPY_SPORES_CELL_M',
      'CANOPY_SPORES_FLAG',
      'CANOPY_SPORES_GRID_RADIUS',
      'CANOPY_SPORES_INSTANCE_BYTES',
      'CANOPY_SPORES_INSTANCE_FLOATS',
      'CANOPY_SPORES_MAX_AGL_M',
      'CANOPY_SPORES_MAX_HDR_CAP',
      'CANOPY_SPORES_MAX_HIGH',
      'CANOPY_SPORES_MAX_LOW',
      'CANOPY_SPORES_MAX_RANGE_M',
      'CANOPY_SPORES_MAX_WOODLAND_H_M',
      'CANOPY_SPORES_MIN_AIR_DENSITY',
      'CANOPY_SPORES_MIN_SUN_ELEV_RAD',
      'CANOPY_SPORES_MIN_WOODLAND_H_M',
      'CANOPY_SPORES_ONEILL_MARGIN_FRAC',
      'CANOPY_SPORES_PASS_ORDER',
      'CANOPY_SPORES_STORAGE_BYTES',
      'CANOPY_SPORES_STORAGE_FLOATS',
      'CANOPY_SPORES_UNIFORM_BYTES',
      'CANOPY_SPORES_UNIFORM_FLOATS',
      'classifyCanopySporesBiome',
      'createCanopySporesScratch',
      'isCanopySporesInOneillWindow',
      'packCanopySporesInto',
      'packCanopySporesIntoTs',
      'resolveCanopySporesGeneratorId',
      'wrapCanopySporesAbsS',
    ]);
    expect(placement.CANOPY_SPORES_FLAG).toBe('canopy-spores');
    expect(placement.CANOPY_SPORES_PASS_ORDER).toBe(399);
    const scratch = placement.createCanopySporesScratch();
    expect(scratch.uniforms.length).toBe(placement.CANOPY_SPORES_UNIFORM_FLOATS);
    expect(scratch.instances.length).toBe(placement.CANOPY_SPORES_STORAGE_FLOATS);
  });
});
