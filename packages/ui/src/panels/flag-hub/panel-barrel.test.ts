import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as flagHubPanelBarrel from './panel.ts';

const DIR = path.dirname(fileURLToPath(import.meta.url));
const BARREL_FILE = path.join(DIR, 'panel.ts');
const SUBDIR = path.join(DIR, 'panel');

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

describe('flag-hub/panel barrel & modular DAG invariants (#7117)', () => {
  it('preserves full public runtime export parity on flag-hub/panel.ts', () => {
    const expectedValues: Record<string, string> = {
      FLAG_HUB_CSS: 'string',
      default: 'object',
      mountFlagHubPanel: 'function',
    };

    const barrelObj = flagHubPanelBarrel as Record<string, unknown>;
    expect(Object.keys(barrelObj).sort()).toEqual(Object.keys(expectedValues).sort());
    for (const [key, kind] of Object.entries(expectedValues)) {
      expect(typeof barrelObj[key], key).toBe(kind);
    }
    expect(flagHubPanelBarrel.default.id).toBe('flag-hub');
  });

  it('keeps flag-hub/panel.ts and every submodule <= 600 LOC, acyclic, and free of performance.now()', () => {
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
      expect(src, path.relative(DIR, file)).not.toMatch(/\bperformance\.now\s*\(/);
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
