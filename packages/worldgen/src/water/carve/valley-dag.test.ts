import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as valley from './valley.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const MODULES = [
  'valley.ts',
  'valley-carve.ts',
  'valley-eval.ts',
  'valley-gather.ts',
  'valley-types.ts',
];
const MAX_MODULE_LOC = 600;
const REL_VALLEY_IMPORT_RE = /(?:import|export)[^;]*?from\s+['"]\.\/(valley[^'"]*\.ts)['"]/g;

function localImports(fileName: string): string[] {
  const src = readFileSync(join(DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(REL_VALLEY_IMPORT_RE)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('water/carve/valley DAG & contract', () => {
  it('preserves exact runtime export surface on valley.ts facade', () => {
    expect(Object.keys(valley).sort()).toEqual([
      'BANK_INNER_SLOPE',
      'BANK_M',
      'carveInSet',
      'carvePoint',
      'createCarveSet',
      'emptyWaterInfo',
      'gatherRegion',
      'resetPointCache',
    ]);
  });

  it('keeps every valley module at or under 600 LOC', () => {
    for (const fileName of MODULES) {
      const lines = readFileSync(join(DIR, fileName), 'utf8').split('\n').length;
      expect(lines, `${fileName} has ${lines} lines`).toBeLessThanOrEqual(MAX_MODULE_LOC);
    }
  });

  it('maintains a strictly acyclic import DAG across valley*.ts submodules', () => {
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
