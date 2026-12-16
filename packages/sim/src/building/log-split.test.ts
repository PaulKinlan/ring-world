// Architectural parity test locking building/log exports, <= 600 LOC ceiling, and acyclic DAG.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as buildingLog from './log.ts';
import * as buildingPublic from './public.ts';

const buildingDir = dirname(fileURLToPath(import.meta.url));
const MAX_LOC = 600;

describe('building/log.ts modularization invariants', () => {
  it('preserves exact log.ts export surface and public.ts pass-through bindings', () => {
    expect(Object.keys(buildingLog).sort()).toEqual([
      'RingBuildingLog',
      'createBuildingInstanceBuffer',
      'evaluateEnclosedShelterInto',
      'replayBuildingOps',
      'sanitizeBuildingAuthor',
      'sanitizeBuildingAuthorKind',
      'snapBuildingGridPos',
      'tilesForCircumference',
    ]);

    for (const name of [
      'RingBuildingLog',
      'createBuildingInstanceBuffer',
      'evaluateEnclosedShelterInto',
      'replayBuildingOps',
      'sanitizeBuildingAuthor',
      'sanitizeBuildingAuthorKind',
      'snapBuildingGridPos',
    ]) {
      expect(
        (buildingPublic as Record<string, unknown>)[name],
        `public.ts re-exports ${name}`,
      ).toBe((buildingLog as Record<string, unknown>)[name]);
    }
  });

  it('keeps every building/*.ts module <= 600 LOC with a strictly acyclic relative import DAG', () => {
    const files = readdirSync(buildingDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort();
    expect(files).toContain('log.ts');
    expect(files).toContain('log-shared.ts');
    expect(files).toContain('log-snapshot.ts');

    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = readFileSync(join(buildingDir, file), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} LOC (${lines}) <= ${MAX_LOC}`).toBeLessThanOrEqual(MAX_LOC);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+\.ts)['"]/g)) {
        const dep = match[1];
        if (dep && !dep.includes('/')) deps.push(dep);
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
