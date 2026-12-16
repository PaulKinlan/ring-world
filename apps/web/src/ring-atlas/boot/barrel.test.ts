import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ATLAS_CSS as BARREL_CSS, attachRingAtlas as barrelAttach } from '../boot.ts';
import { ATLAS_CSS } from './styles.ts';

const BOOT_DIR = dirname(fileURLToPath(import.meta.url));
const PARENT_BOOT = join(BOOT_DIR, '..', 'boot.ts');

describe('ring-atlas/boot modular barrel (#6926)', () => {
  it('re-exports ATLAS_CSS and attachRingAtlas identically', () => {
    expect(BARREL_CSS).toBe(ATLAS_CSS);
    expect(typeof barrelAttach).toBe('function');
    expect(BARREL_CSS).toContain('@media (forced-colors: active)');
    expect(BARREL_CSS).not.toContain('!important');
  });

  it('keeps boot.ts and all boot/*.ts modules <= 600 LOC with an acyclic import graph', () => {
    const subFiles = readdirSync(BOOT_DIR).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(subFiles.length).toBeGreaterThanOrEqual(5);

    const files = new Map<string, string>();
    files.set('boot.ts', readFileSync(PARENT_BOOT, 'utf8'));
    for (const f of subFiles) {
      files.set(`boot/${f}`, readFileSync(join(BOOT_DIR, f), 'utf8'));
    }

    const adj = new Map<string, string[]>();
    for (const [name, src] of files) {
      const lines = src.split('\n').length - (src.endsWith('\n') ? 1 : 0);
      expect(lines, `${name} exceeds 600 LOC (${lines})`).toBeLessThanOrEqual(600);

      const deps: string[] = [];
      const importRe = /from\s+['"](\.[^'"]+\.ts)['"]/g;
      for (const m of src.matchAll(importRe)) {
        const rel = m[1];
        if (!rel) continue;
        if (name === 'boot.ts' && rel.startsWith('./boot/')) {
          deps.push(rel.slice(2));
        } else if (name.startsWith('boot/') && rel.startsWith('./')) {
          deps.push(`boot/${rel.slice(2)}`);
        }
      }
      adj.set(name, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const hasCycle = (node: string): boolean => {
      if (visiting.has(node)) return true;
      if (visited.has(node)) return false;
      visiting.add(node);
      for (const dep of adj.get(node) ?? []) {
        if (files.has(dep) && hasCycle(dep)) return true;
      }
      visiting.delete(node);
      visited.add(node);
      return false;
    };

    for (const node of files.keys()) {
      expect(hasCycle(node), `circular import detected at ${node}`).toBe(false);
    }
  });
});
