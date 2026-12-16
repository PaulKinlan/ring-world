// Export parity, LOC budget, and acyclic dependency-graph verification for artifacts/log split.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as artifactsLog from './log.ts';

const ARTIFACTS_DIR = path.dirname(fileURLToPath(import.meta.url));
const LOG_MODULES = [
  'log.ts',
  'log-shared.ts',
  'log-validate.ts',
  'log-spatial.ts',
  'log-snapshot.ts',
  'log-replay.ts',
] as const;

describe('artifacts/log split invariants', () => {
  it('preserves exact runtime exports and RingArtifactLog member parity', () => {
    expect(Object.keys(artifactsLog).sort()).toEqual([
      'RingArtifactLog',
      'computeArtifactPatina',
      'computeChimeSeed',
      'replayArtifactOps',
      'validateBottlePlacement',
      'validateChimePlacement',
    ]);
    expect(typeof artifactsLog.computeChimeSeed).toBe('function');
    expect(typeof artifactsLog.computeArtifactPatina).toBe('function');
    expect(typeof artifactsLog.validateBottlePlacement).toBe('function');
    expect(typeof artifactsLog.validateChimePlacement).toBe('function');
    expect(typeof artifactsLog.replayArtifactOps).toBe('function');
    expect(typeof artifactsLog.RingArtifactLog.replay).toBe('function');

    const protoKeys = Object.getOwnPropertyNames(artifactsLog.RingArtifactLog.prototype).sort();
    expect(protoKeys).toEqual(
      [
        'applyPlaceBottle',
        'applyPlaceChime',
        'applyRemove',
        'bottleCount',
        'chimeCount',
        'clearDirty',
        'constructor',
        'count',
        'dirty',
        'driftingCount',
        'exportSnapshot',
        'get',
        'importSnapshot',
        'list',
        'nextSeq',
        'queryAudibleChimes',
        'queryVisible',
        'reanchorTimestamps',
        'stepDrifting',
      ].sort(),
    );
  });

  it('keeps log.ts and every log-*.ts module at or below 600 LOC with strictly acyclic imports', () => {
    const graph = new Map<string, string[]>();
    const moduleSet = new Set<string>(LOG_MODULES);
    const importRe = /(?:from|import)\s+['"]\.\/([^'"]+)['"]/g;

    for (const mod of LOG_MODULES) {
      const fullPath = path.join(ARTIFACTS_DIR, mod);
      const src = fs.readFileSync(fullPath, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${mod} exceeded 600 LOC (${lines})`).toBeLessThanOrEqual(600);

      const deps: string[] = [];
      let m: RegExpExecArray | null = importRe.exec(src);
      while (m !== null) {
        const dep = m[1] ?? '';
        if (moduleSet.has(dep)) deps.push(dep);
        m = importRe.exec(src);
      }
      importRe.lastIndex = 0;
      graph.set(mod, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      expect(visiting.has(node), `cycle detected at ${node}`).toBe(false);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const mod of LOG_MODULES) visit(mod);
  });
});
