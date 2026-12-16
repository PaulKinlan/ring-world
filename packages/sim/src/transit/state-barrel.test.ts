// Structural parity, LOC bound, acyclic DAG, and zero performance.now() tests for transit/state.ts.
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as stateExports from './state.ts';

const here = dirname(fileURLToPath(import.meta.url));
const stateDir = join(here, 'state');

const EXPECTED_EXPORTS = [
  'abortTransitRide',
  'discoverNearbyStations',
  'discoverTransitStation',
  'exportTransitSnapshot',
  'getTransitState',
  'importTransitSnapshot',
  'isTransitSegmentRepaired',
  'isTransitStationDiscovered',
  'listDiscoveredStationIds',
  'peekTransitState',
  'repairTransitSegment',
  'setTransitNetworkSource',
  'startTransitRide',
  'stepTransit',
  'transitEnabled',
] as const;

function collectSubmoduleFiles(): string[] {
  return readdirSync(stateDir)
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .sort()
    .map((f) => join(stateDir, f));
}

function localImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  for (const m of src.matchAll(/from\s+['"](\.[^'"]+)['"]/g)) {
    const spec = m[1];
    if (!spec) continue;
    const resolved = resolve(dirname(filePath), spec);
    if (resolved === resolve(here, 'state.ts') || resolved.startsWith(`${stateDir}/`)) {
      out.push(resolved);
    }
  }
  return out;
}

describe('transit/state modular barrel parity and structure', () => {
  it('preserves all 15 exported runtime functions', () => {
    const entries = new Map<string, unknown>(Object.entries(stateExports));
    expect([...entries.keys()].sort()).toEqual([...EXPECTED_EXPORTS]);
    for (const name of EXPECTED_EXPORTS) {
      expect(typeof entries.get(name), name).toBe('function');
    }
  });

  it('keeps state.ts and all submodules <= 600 LOC with an acyclic DAG and zero performance.now()', () => {
    const files = [join(here, 'state.ts'), ...collectSubmoduleFiles()];
    expect(files.length).toBeGreaterThanOrEqual(5);

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, `${file} exceeds 600 LOC`).toBeLessThanOrEqual(600);
      expect(src, `${file} must not call performance.now()`).not.toMatch(/\bperformance\.now\b/);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (file: string) => {
      if (visited.has(file)) return;
      expect(visiting.has(file), `cycle detected at ${file}`).toBe(false);
      visiting.add(file);
      for (const dep of localImports(file)) visit(dep);
      visiting.delete(file);
      visited.add(file);
    };
    for (const file of files) visit(file);
  });
});
