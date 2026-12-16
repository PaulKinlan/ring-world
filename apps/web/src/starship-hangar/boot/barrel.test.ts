// Barrel parity, LOC budget, and acyclic dependency-graph verification for starship-hangar/boot split.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as boot from '../boot.ts';

const BOOT_DIR = path.dirname(fileURLToPath(import.meta.url));
const FEATURE_DIR = path.dirname(BOOT_DIR);
const BOOT_FILE = path.join(FEATURE_DIR, 'boot.ts');

describe('starship-hangar/boot split barrel invariants', () => {
  it('preserves exact runtime exports from starship-hangar/boot.ts', () => {
    expect(Object.keys(boot).sort()).toEqual(['STARSHIP_HANGAR_CSS', 'attachStarshipHangar']);
    expect(typeof boot.STARSHIP_HANGAR_CSS).toBe('string');
    expect(typeof boot.attachStarshipHangar).toBe('function');
    expect(boot.STARSHIP_HANGAR_CSS).toContain('.aw-hangar-host');
    expect(boot.STARSHIP_HANGAR_CSS).toContain('html.aw-clean');
    expect(boot.STARSHIP_HANGAR_CSS).toContain('@media (forced-colors: active)');
  });

  it('keeps boot.ts and every boot/*.ts module at or below 600 LOC', () => {
    const entries = fs
      .readdirSync(BOOT_DIR)
      .filter((name) => name.endsWith('.ts') && name !== 'barrel.test.ts')
      .map((name) => path.join(BOOT_DIR, name));
    for (const file of [BOOT_FILE, ...entries]) {
      const lines = fs.readFileSync(file, 'utf8').split('\n').length;
      expect(lines, `${path.basename(file)} exceeded 600 LOC (${lines})`).toBeLessThanOrEqual(600);
    }
  });

  it('maintains a strictly acyclic import DAG across boot.ts and boot/*.ts', () => {
    const modNames = fs
      .readdirSync(BOOT_DIR)
      .filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'));
    const allFiles = new Map<string, string>();
    allFiles.set('boot.ts', BOOT_FILE);
    for (const name of modNames) {
      allFiles.set(`boot/${name}`, path.join(BOOT_DIR, name));
    }

    const graph = new Map<string, string[]>();
    const importRe = /(?:from|import)\s+['"](\.[^'"]+)['"]/g;
    for (const [id, filePath] of allFiles) {
      const src = fs.readFileSync(filePath, 'utf8');
      const deps: string[] = [];
      let m: RegExpExecArray | null = importRe.exec(src);
      while (m !== null) {
        const rel = path.relative(FEATURE_DIR, path.resolve(path.dirname(filePath), m[1] ?? ''));
        const norm = rel.replaceAll(path.sep, '/');
        if (allFiles.has(norm)) deps.push(norm);
        m = importRe.exec(src);
      }
      importRe.lastIndex = 0;
      graph.set(id, deps);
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
    for (const node of graph.keys()) visit(node);
  });
});
