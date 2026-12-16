// Architectural invariant test locking features/probe.ts exports, <= 600 LOC ceiling, and acyclic DAG.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as featuresProbe from './probe.ts';

const featuresDir = dirname(fileURLToPath(import.meta.url));
const MAX_LOC = 600;

describe('features probe modularization invariants', () => {
  it('preserves exact probe.ts value export surface', () => {
    expect(Object.keys(featuresProbe).sort()).toEqual([
      'EYE_HEIGHT_M',
      'MAX_STANDABLE_SLOPE',
      'SECTOR_ID_OFFSET',
      'WALK_CELL_M',
      'WALK_ROW_STRIDE',
      'analyseStencil',
      'baseHeightAtAbs',
      'baseHeightAtAbsTs',
      'collectBlockWaterfalls',
      'computeNameSeed',
      'evalStencilHeightsInto',
      'evalVistaEye17',
      'evalVistaEye17Ts',
      'findCellWaterfall',
      'heightAtAbs',
      'makeNormPos',
      'normaliseRingPos',
      'posToAbsS',
      'probeAdjacentWaterM',
      'probeStandableAbs',
      'scoreShoreFeature',
      'scoreWaterfallFeature',
      'shortestDeltaS',
      'snapToStandableNear',
      'snapToStandableNearTs',
    ]);
  });

  it('keeps every probe*.ts module <= 600 LOC with a strictly acyclic relative import DAG', () => {
    const files = readdirSync(featuresDir)
      .filter((name) => /^probe(?:-[a-z]+)?\.ts$/.test(name))
      .sort();
    expect(files).toContain('probe.ts');

    const fileSet = new Set(files);
    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = readFileSync(join(featuresDir, file), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} LOC (${lines}) <= ${MAX_LOC}`).toBeLessThanOrEqual(MAX_LOC);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+\.ts)['"]/g)) {
        const dep = match[1];
        if (dep && fileSet.has(dep)) deps.push(dep);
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
