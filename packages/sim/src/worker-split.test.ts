// Architectural parity test locking packages/sim/src/worker.ts exports, <= 600 LOC ceiling, and acyclic DAG.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as corePublic from './core/public.ts';
import * as simWorker from './worker.ts';

const simSrcDir = dirname(fileURLToPath(import.meta.url));
const MAX_LOC = 600;
const WORKER_MODULES = ['worker.ts', 'worker-actions.ts', 'worker-shared.ts'] as const;

describe('worker.ts modularization invariants', () => {
  it('preserves exact worker.ts export surface and core/public.ts pass-through bindings', () => {
    expect(Object.keys(simWorker).sort()).toEqual([
      'CRAFT_TELEMETRY_EVERY',
      'VIEW_MESSAGE_EVERY',
      'isCameraFovSimMessage',
      'isDiggingSimPortMessage',
      'isSidekickPlaceSimMessage',
      'isSidekickSessionSimMessage',
      'startSimWorker',
    ]);

    for (const name of [
      'CRAFT_TELEMETRY_EVERY',
      'VIEW_MESSAGE_EVERY',
      'isCameraFovSimMessage',
      'isSidekickPlaceSimMessage',
      'isSidekickSessionSimMessage',
      'startSimWorker',
    ]) {
      expect(
        (corePublic as Record<string, unknown>)[name],
        `core/public.ts re-exports ${name}`,
      ).toBe((simWorker as Record<string, unknown>)[name]);
    }
  });

  it('keeps worker.ts and worker-*.ts <= 600 LOC with a strictly acyclic relative import DAG', () => {
    const allowed = new Set<string>(WORKER_MODULES);
    const edges = new Map<string, string[]>();

    for (const file of WORKER_MODULES) {
      const src = readFileSync(join(simSrcDir, file), 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} LOC (${lines}) <= ${MAX_LOC}`).toBeLessThanOrEqual(MAX_LOC);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^/'"]+\.ts)['"]/g)) {
        const dep = match[1];
        if (dep && allowed.has(dep)) deps.push(dep);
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

    for (const file of WORKER_MODULES) {
      visit(file);
    }
  });
});
