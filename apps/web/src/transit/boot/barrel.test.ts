import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as bootBarrel from '../boot.ts';

const BOOT_DIR = dirname(fileURLToPath(import.meta.url));
const BOOT_FILE = join(BOOT_DIR, '..', 'boot.ts');

const EXPECTED_RUNTIME_EXPORTS = [
  'MAX_TRANSIT_STATION_ID_CHARS',
  'TRANSIT_FLAVOR_GENERATORS',
  'TRANSIT_GENERATOR_FLAVORS',
  'TRANSIT_HOTKEY_CODE',
  'TRANSIT_POLL_MS',
  'TRANSIT_RELAY_REPAIRED_EVENT',
  'TRANSIT_RIDE_STEP_MS',
  'TRANSIT_V3_CSS',
  'TRANSIT_V3_STYLE_ID',
  'attachTransitBoot',
  'resolveWebTransitGeneratorFlavor',
  'safeTransitDeltaS',
  'shouldCloseTransitOnEscape',
  'shouldIgnoreTransitHotkey',
  'wrapTransitPosAbsS',
].sort();

describe('transit/boot modular barrel', () => {
  it('preserves exact runtime named export parity on boot.ts', () => {
    expect(Object.keys(bootBarrel).sort()).toEqual(EXPECTED_RUNTIME_EXPORTS);
  });

  it('keeps boot.ts and every boot/* module <= 600 lines and acyclic', () => {
    const bootLines = readFileSync(BOOT_FILE, 'utf8').split('\n').length;
    expect(bootLines).toBeLessThanOrEqual(600);

    const files = readdirSync(BOOT_DIR)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))
      .sort();
    expect(files).toEqual(['actions.ts', 'discovery.ts', 'events.ts', 'helpers.ts', 'ui.ts']);

    const graph = new Map<string, string[]>();
    for (const file of files) {
      const src = readFileSync(join(BOOT_DIR, file), 'utf8');
      expect(src.split('\n').length).toBeLessThanOrEqual(600);
      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
        const dep = match[1];
        if (dep) deps.push(dep);
      }
      graph.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      expect(visiting.has(node)).toBe(false);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of graph.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const file of files) visit(file);
  });
});
