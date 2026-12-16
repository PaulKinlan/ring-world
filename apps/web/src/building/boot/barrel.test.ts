import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as buildingBoot from '../boot.ts';

const EXPECTED_RUNTIME_EXPORTS = [
  'BUILDING_BIOME_HINTS',
  'BUILDING_HINT_GENERATORS',
  'BUILDING_HOWTO_HINT',
  'BUILDING_V3_CSS',
  'BUILDING_V3_STYLE_ID',
  'BUILD_PLACED_FLASH_MS',
  'BUILD_PLACED_PULSE_MS',
  'BUILD_RETICLE_CLASS',
  'attachBuildingBridge',
  'classifyBuildingOptionBStrip',
  'hasCuratedBuildingBiomeHint',
  'resolveBuildingBiomeMaterialHint',
  'resolveBuildingPanelKeyAction',
  'shouldCloseBuildingOnEscape',
  'shouldIgnoreBuildingHotkey',
  'snapBuildingPos',
] as const;

describe('building boot barrel & submodule architecture', () => {
  it('preserves every named runtime export on boot.ts', () => {
    expect(Object.keys(buildingBoot).sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
  });

  it('keeps boot.ts and every boot submodule <= 600 LOC with an acyclic internal DAG', () => {
    const bootDir = dirname(fileURLToPath(import.meta.url));
    const barrelPath = resolve(bootDir, '../boot.ts');
    const barrelLines = readFileSync(barrelPath, 'utf8').split('\n').length;
    expect(barrelLines).toBeLessThanOrEqual(600);

    const moduleFiles = readdirSync(bootDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort();

    const graph = new Map<string, string[]>();
    for (const file of moduleFiles) {
      const text = readFileSync(resolve(bootDir, file), 'utf8');
      expect(text.split('\n').length).toBeLessThanOrEqual(600);
      const deps: string[] = [];
      for (const match of text.matchAll(/from\s+['"]\.\/([^'"]+\.ts)['"]/g)) {
        const dep = match[1];
        if (dep) deps.push(dep);
      }
      graph.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    function dfs(node: string): void {
      if (visited.has(node)) return;
      expect(visiting.has(node)).toBe(false);
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        dfs(dep);
      }
      visiting.delete(node);
      visited.add(node);
    }
    for (const file of moduleFiles) dfs(file);
  });
});
