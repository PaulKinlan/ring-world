import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as worldgenLinkBarrel from './worldgen-link.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const BARREL_FILE = path.join(DIR, 'worldgen-link.ts');
const SUBDIR = path.join(DIR, 'worldgen-link');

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

describe('worldgen-link barrel & modular DAG invariants (#7040)', () => {
  it('preserves full public runtime export parity on worldgen-link.ts', () => {
    const expectedFunctions = [
      'createWorldgenHeightSampler',
      'linkWorldgen',
      'planSpawnPrefetchKeys',
    ];
    for (const fn of expectedFunctions) {
      expect(typeof (worldgenLinkBarrel as Record<string, unknown>)[fn], fn).toBe('function');
    }

    const expectedConstants = [
      'INLAND_WATER_DEFER_TIMEOUT_MS',
      'INLAND_WATER_FLUSH_MS',
      'INLAND_WATER_IN_FLIGHT',
      'INLAND_WATER_PRIORITY',
      'INLAND_WATER_SLICE_BUDGET_MS',
      'MAX_IN_FLIGHT_PER_WORKER',
      'OVERVIEW_BAND_MAX_RETRIES',
      'OVERVIEW_CACHE_MAX_RINGS',
      'OVERVIEW_PRIORITY',
      'SPAWN_PREFETCH_PRIORITY',
      'WATER_CACHE_MIN_SLOTS',
      'WATER_COVERED_MAX',
      'WATER_FAR_FADE_END_M',
      'WATER_MAX_TILE_LEVEL',
      'WATER_SUPPRESS_FLAT_BEFORE_M',
      'WATERFALLS_IN_FLIGHT',
      'WATERFALLS_MAX_PROVINCES',
      'WATERFALLS_NETWORK_PRIORITY',
      'WATERFALLS_PROVINCE_WINDOW',
    ];
    for (const key of expectedConstants) {
      expect(typeof (worldgenLinkBarrel as Record<string, unknown>)[key], key).toBe('number');
    }
  });

  it('keeps worldgen-link.ts and every submodule <= 600 LOC, acyclic, and free of static @arcward/worldgen imports', () => {
    const subfiles = readdirSync(SUBDIR)
      .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
      .map((f) => path.join(SUBDIR, f));
    const files = [BARREL_FILE, ...subfiles];
    expect(subfiles.length).toBeGreaterThanOrEqual(3);

    const fileSet = new Set(files);
    const adj = new Map<string, string[]>();
    const nonTypeWorldgen = /^\s*import\s+(?!type\b)[^;]*?from\s+['"]@arcward\/worldgen['"]/m;
    const dynamicWorldgen = /\bimport\s*\(\s*['"]@arcward\/worldgen['"]\s*\)/;

    for (const file of files) {
      const src = readFileSync(file, 'utf8');
      const lines = src.split('\n').length;
      expect(lines, path.relative(DIR, file)).toBeLessThanOrEqual(600);
      expect(src, path.relative(DIR, file)).not.toMatch(nonTypeWorldgen);
      expect(src, path.relative(DIR, file)).not.toMatch(dynamicWorldgen);
      const deps = collectRelativeImports(file).filter((d) => fileSet.has(d));
      adj.set(file, deps);
    }

    // Standard 3-color DFS cycle check (0 = unvisited, 1 = visiting, 2 = done).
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
