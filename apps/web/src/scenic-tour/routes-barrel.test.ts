import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as routesBarrel from './routes.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const BARREL_FILE = path.join(DIR, 'routes.ts');
const SUBDIR = path.join(DIR, 'routes');

function collectRelativeImports(filePath: string): string[] {
  const src = readFileSync(filePath, 'utf8');
  const out: string[] = [];
  const re = /^\s*(?:import|export)\s+(?:type\s+)?[\s\S]*?from\s+['"](\.[^'"]+)['"]/gm;
  for (const m of src.matchAll(re)) {
    const spec = m[1];
    if (spec) out.push(path.resolve(path.dirname(filePath), spec));
  }
  return out;
}

describe('scenic-tour/routes barrel & modular DAG invariants (#7050)', () => {
  it('preserves full public runtime export parity on scenic-tour/routes.ts', () => {
    const expectedValues: Record<string, string> = {
      SCENIC_TOUR_FLAG: 'string',
      SCENIC_TOUR_HOTKEY_CODE: 'string',
      CYLINDER_MAX_H_FRAC: 'number',
      SCENIC_ALTITUDE_PROFILES: 'object',
      SCENIC_ALTITUDE_PROFILE_LABELS: 'object',
      SCENIC_ALTITUDE_PROFILE_SCALES: 'object',
      SCENIC_TOUR_CURATED_GENERATORS: 'object',
      normalizeOptionBBandPairs: 'function',
      wrapScenicAbsS: 'function',
      isScenicPosOnOptionBWindow: 'function',
      classifyScenicWorldKind: 'function',
      hasCuratedScenicGeneratorProfile: 'function',
      getScenicGeneratorProfile: 'function',
      computeScenicLegMetrics: 'function',
      formatScenicLegDistance: 'function',
      buildScenicTourShareUrl: 'function',
      buildScenicTourRoute: 'function',
    };

    const barrelObj = routesBarrel as Record<string, unknown>;
    expect(Object.keys(barrelObj).sort()).toEqual(Object.keys(expectedValues).sort());
    for (const [key, kind] of Object.entries(expectedValues)) {
      expect(typeof barrelObj[key], key).toBe(kind);
    }
  });

  it('keeps scenic-tour/routes.ts and every submodule <= 600 LOC with an acyclic import DAG', () => {
    const subfiles = readdirSync(SUBDIR)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => path.join(SUBDIR, f));
    const files = [BARREL_FILE, ...subfiles];
    expect(subfiles.length).toBeGreaterThanOrEqual(4);

    const fileSet = new Set(files);
    const adj = new Map<string, string[]>();

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, path.relative(DIR, file)).toBeLessThanOrEqual(600);
      adj.set(
        file,
        collectRelativeImports(file).filter((d) => fileSet.has(d)),
      );
    }

    const color = new Map<string, number>();
    const dfs = (node: string): void => {
      const c = color.get(node) ?? 0;
      if (c === 1) throw new Error(`Cycle detected involving ${path.relative(DIR, node)}`);
      if (c === 2) return;
      color.set(node, 1);
      for (const next of adj.get(node) ?? []) dfs(next);
      color.set(node, 2);
    };
    for (const file of files) dfs(file);
  });
});
