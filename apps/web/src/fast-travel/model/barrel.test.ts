import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as fastTravelModel from '../model.ts';

const EXPECTED_RUNTIME_EXPORTS = [
  'FAST_TRAVEL_ARRIVAL_PROFILES',
  'FAST_TRAVEL_BEACON_EVENT',
  'FAST_TRAVEL_CATEGORIES',
  'FAST_TRAVEL_GENERATOR_CATALOG',
  'FAST_TRAVEL_MAX_BOOKMARKS_PER_RING',
  'FAST_TRAVEL_MAX_BREADCRUMB',
  'FAST_TRAVEL_MAX_HISTORY',
  'FAST_TRAVEL_MAX_NAME_LEN',
  'FAST_TRAVEL_RELAY_EVENT',
  'FAST_TRAVEL_STORAGE_KEY',
  'FAST_TRAVEL_SWOOP_DURATION_MS',
  'GENERATOR_CURATED_SPOTS',
  'MAX_FAST_TRAVEL_STORAGE_BYTES',
  'MAX_FAST_TRAVEL_STORED_RINGS',
  'addFastTravelBookmark',
  'applyArrivalProfile',
  'buildBookmarkShareUrl',
  'buildGeneratorCuratedDestinations',
  'buildOneillAxisVistaShortcut',
  'buildOneillLandStripShortcuts',
  'buildOnlineRelayDestination',
  'buildShelterBeaconDestination',
  'computeSwoopPose',
  'filterCuratedCatalogDestinations',
  'filterFastTravelDestinations',
  'formatDistanceM',
  'getArrivalProfile',
  'getFastTravelGeneratorMeta',
  'guardOneillWarpTarget',
  'hasCuratedFastTravelGenerator',
  'isWindowStripAt',
  'loadFastTravelBookmarks',
  'parseFastTravelImport',
  'posFromAbsS',
  'pushWarpHistory',
  'removeFastTravelBookmark',
  'resolveOneillBandPairs',
  'resolveOptionBStripCount',
  'sanitizeBookmarkName',
  'saveFastTravelBookmarks',
  'scanScenicDestinations',
  'shouldToggleFastTravelKey',
  'snapToSafeLandStripS',
  'wrapFastTravelAbsS',
] as const;

describe('fast-travel model barrel & submodule architecture', () => {
  it('preserves every named runtime export on the barrel', () => {
    expect(Object.keys(fastTravelModel).sort()).toEqual([...EXPECTED_RUNTIME_EXPORTS]);
  });

  it('keeps every module <= 600 LOC with an acyclic internal dependency graph', () => {
    const modelDir = dirname(fileURLToPath(import.meta.url));
    const barrelPath = resolve(modelDir, '../model.ts');
    const barrelLines = readFileSync(barrelPath, 'utf8').split('\n').length;
    expect(barrelLines).toBeLessThanOrEqual(600);

    const moduleFiles = readdirSync(modelDir)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort();

    const graph = new Map<string, string[]>();
    for (const file of moduleFiles) {
      const text = readFileSync(resolve(modelDir, file), 'utf8');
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
