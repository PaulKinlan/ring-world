import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as carve from './carve.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const MODULES = ['carve.ts', 'carve-grid.ts', 'carve-prepare.ts', 'carve-buckets.ts'];
const MAX_MODULE_LOC = 600;
const REL_CARVE_IMPORT_RE = /(?:import|export)[^;]*?from\s+['"]\.\/(carve[^'"]*\.ts)['"]/g;

function localImports(fileName: string): string[] {
  const src = readFileSync(join(DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(REL_CARVE_IMPORT_RE)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('water/fine/carve barrel & DAG', () => {
  it('preserves exact runtime export surface on carve.ts', () => {
    expect(Object.keys(carve).sort()).toEqual([
      'clearFineCarveCache',
      'createFineCarveGrid',
      'fineBlockCacheKey',
      'fineBlockEdgeM',
      'fineCarveBlockAt',
      'gatherFineCarves',
      'prepareSubLattice',
      'prepareSubLatticeTs',
    ]);
  });

  it('keeps every carve module at or under 600 LOC with zero performance.now() calls', () => {
    for (const fileName of MODULES) {
      const src = readFileSync(join(DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} has ${lines} lines`).toBeLessThanOrEqual(MAX_MODULE_LOC);
      expect(src).not.toMatch(/performance\s*\.\s*now/);
    }
  });

  it('maintains a strictly acyclic import DAG across carve*.ts modules', () => {
    const graph = new Map<string, string[]>();
    for (const fileName of MODULES) {
      graph.set(fileName, localImports(fileName));
    }
    const state = new Map<string, 'visiting' | 'done'>();
    const visit = (node: string, stack: string[]): void => {
      const s = state.get(node);
      if (s === 'done') return;
      if (s === 'visiting') {
        throw new Error(`Cycle detected: ${[...stack, node].join(' -> ')}`);
      }
      state.set(node, 'visiting');
      for (const dep of graph.get(node) ?? []) {
        expect(MODULES).toContain(dep);
        visit(dep, [...stack, node]);
      }
      state.set(node, 'done');
    };
    for (const fileName of MODULES) visit(fileName, []);
  });
});
