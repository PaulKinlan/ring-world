import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as tree from './tree.ts';

const DIR = dirname(fileURLToPath(import.meta.url));
const MODULES = ['tree.ts', 'tree-build.ts', 'tree-ground.ts', 'tree-types.ts'];
const MAX_MODULE_LOC = 600;
const REL_TREE_IMPORT_RE = /(?:import|export)[^;]*?from\s+['"]\.\/(tree[^'"]*\.ts)['"]/g;

function localImports(fileName: string): string[] {
  const src = readFileSync(join(DIR, fileName), 'utf8');
  const deps: string[] = [];
  for (const m of src.matchAll(REL_TREE_IMPORT_RE)) {
    const dep = m[1];
    if (dep) deps.push(dep);
  }
  return deps;
}

describe('water/network/tree barrel & DAG', () => {
  it('preserves exact runtime export surface on tree.ts', () => {
    expect(Object.keys(tree).sort()).toEqual([
      'CELL_BRAIDED',
      'CELL_EPHEMERAL',
      'CELL_IN',
      'CELL_LAKE',
      'CELL_OUTLET',
      'CELL_RIVER',
      'CELL_SEA',
      'CELL_STREAM',
      'CHANNEL_MIN_CELLS',
      'DOWN_DI',
      'DOWN_DJ',
      'DOWN_NONE',
      'DOWN_OUTFLOW',
      'MAX_CELLS_PER_AXIS',
      'MIN_CELL_M',
      'RIVER_Q',
      'STREAM_Q',
      'buildTree',
      'buildTreePooled',
      'buildTreeTs',
      'channelShape',
      'downIndex',
      'finishTree',
      'latticeCellM',
      'provinceLatticeBoundsInto',
    ]);
  });

  it('keeps every tree module at or under 600 LOC with zero performance.now() calls', () => {
    for (const fileName of MODULES) {
      const src = readFileSync(join(DIR, fileName), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${fileName} has ${lines} lines`).toBeLessThanOrEqual(MAX_MODULE_LOC);
      expect(src).not.toMatch(/performance\s*\.\s*now/);
    }
  });

  it('maintains a strictly acyclic import DAG across tree*.ts modules', () => {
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
