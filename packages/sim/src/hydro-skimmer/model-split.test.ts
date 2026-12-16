// Architectural parity test locking hydro-skimmer model exports, <= 600 LOC ceiling, and acyclic DAG.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as hydroSkimmerModel from './model.ts';
import * as hydroSkimmerPublic from './public.ts';

const hydroSkimmerDir = dirname(fileURLToPath(import.meta.url));
const MAX_LOC = 600;

describe('hydro-skimmer/model.ts modularization invariants', () => {
  it('preserves exact model.ts export surface and public.ts pass-through bindings', () => {
    expect(Object.keys(hydroSkimmerModel).sort()).toEqual([
      'compareHydroSkimmerDirections',
      'createHydroSkimmerState',
      'createHydroSkimmerTelemetry',
      'evaluateHydroSkimmer',
      'evaluateHydroSkimmerInto',
      'exactSkimmerHypot2',
      'exactSkimmerHypot3',
      'exactSkimmerSqrt',
      'isFiniteHydroSkimmerPos',
      'isValidHydroSkimmerRing',
      'offsetHydroSkimmerPosInPlace',
      'solveRiverSkimRun',
      'stepHydroSkimmer',
    ]);

    for (const [name, fn] of Object.entries(hydroSkimmerModel)) {
      expect(
        (hydroSkimmerPublic as Record<string, unknown>)[name],
        `public.ts re-exports ${name}`,
      ).toBe(fn);
    }
  });

  it('keeps every hydro-skimmer/*.ts module <= 600 LOC with a strictly acyclic relative import DAG', () => {
    const files = readdirSync(hydroSkimmerDir)
      .filter((name) => name.endsWith('.ts'))
      .sort();
    expect(files).toContain('model.ts');
    expect(files).toContain('model-math.ts');
    expect(files).toContain('model-evaluate.ts');
    expect(files).toContain('model-step.ts');
    expect(files).toContain('model-run.ts');

    const edges = new Map<string, string[]>();
    for (const file of files) {
      const src = readFileSync(join(hydroSkimmerDir, file), 'utf8');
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
