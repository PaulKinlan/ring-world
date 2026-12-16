import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as boot from './boot.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOOT_DIR = path.join(HERE, 'boot');
const SUBMODULES = ['types.ts', 'guards.ts', 'hud.ts', 'drawer.ts', 'input.ts'] as const;

describe('agent-explorer/boot barrel split invariants', () => {
  it('re-exports every runtime symbol expected by callers', () => {
    expect(boot.EXPLORER_AVATARS_EVENT).toBe('arcward:explorer-avatars');
    expect(boot.AGENT_EXPLORER_STATUS_EVENT).toBe('arcward:agent-explorer-status');
    expect(boot.AGENT_EXPLORER_TICK_MS).toBe(100);
    expect(boot.AGENT_EXPLORER_CSS).toContain('html.aw-clean .aw-ae-root');

    const exportedFns: readonly (readonly [string, unknown])[] = [
      ['isSharedWorldPath', boot.isSharedWorldPath],
      ['shouldToggleAgentExplorerKey', boot.shouldToggleAgentExplorerKey],
      ['attachAgentExplorer', boot.attachAgentExplorer],
    ];
    for (const [name, val] of exportedFns) {
      expect(typeof val, `${name} should be exported`).toBe('function');
    }
  });

  it('keeps boot.ts and all boot/*.ts submodules at <= 600 LOC with an acyclic import graph', () => {
    const barrelLoc = fs.readFileSync(path.join(HERE, 'boot.ts'), 'utf8').split('\n').length;
    expect(barrelLoc).toBeLessThanOrEqual(600);

    const edges = new Map<string, string[]>();
    for (const file of SUBMODULES) {
      const src = fs.readFileSync(path.join(BOOT_DIR, file), 'utf8');
      expect(src.split('\n').length).toBeLessThanOrEqual(600);

      const deps: string[] = [];
      for (const match of src.matchAll(/from\s+['"]\.\/([^'"]+)['"]/g)) {
        const target = match[1];
        if (target) deps.push(target);
      }
      edges.set(file, deps);
    }

    const visiting = new Set<string>();
    const visited = new Set<string>();
    const visit = (node: string): void => {
      expect(visiting.has(node)).toBe(false);
      if (visited.has(node)) return;
      visiting.add(node);
      for (const dep of edges.get(node) ?? []) {
        visit(dep);
      }
      visiting.delete(node);
      visited.add(node);
    };
    for (const file of SUBMODULES) visit(file);
  });
});
