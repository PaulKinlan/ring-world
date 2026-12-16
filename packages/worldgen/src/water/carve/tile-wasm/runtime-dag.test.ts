// Architectural parity test locking tile-wasm exports, <= 600 LOC ceiling, and acyclic import DAG.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as tileWasmRuntime from './runtime.ts';

const tileWasmDir = dirname(fileURLToPath(import.meta.url));
const MAX_LOC = 600;

describe('tile-wasm runtime modularization invariants', () => {
  it('preserves exact runtime.ts value export surface', () => {
    expect(Object.keys(tileWasmRuntime).sort()).toEqual([
      'carveTileGridWasm',
      'disposeTileCarveWasmInstances',
      'getTileCarveWasmMemoryBytesForTest',
      'getTileGullyLakeKernelWasmBytes',
      'getTileSegKernelWasmBytes',
      'hasTileCarveWasmRuntime',
      'setForceTileCarveTsFallback',
    ]);
  });

  it('keeps every tile-wasm/*.ts module <= 600 LOC with a strictly acyclic relative import DAG', () => {
    const files = readdirSync(tileWasmDir)
      .filter((name) => name.endsWith('.ts'))
      .sort();
    expect(files).toContain('runtime.ts');

    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = readFileSync(join(tileWasmDir, file), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} LOC (${lines}) <= ${MAX_LOC}`).toBeLessThanOrEqual(MAX_LOC);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+\.ts)['"]/g)) {
        const dep = match[1];
        if (dep) deps.push(dep);
      }
      edges.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      if (visited.has(node)) return;
      if (visiting.has(node)) {
        throw new Error(`Circular import detected involving ${node}`);
      }
      visiting.add(node);
      for (const dep of edges.get(node) ?? []) {
        expect(files, `${node} imports existing ${dep}`).toContain(dep);
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };

    for (const file of files) {
      visit(file);
    }
  });
});
