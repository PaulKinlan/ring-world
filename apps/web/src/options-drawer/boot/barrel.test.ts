import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  attachOptionsDrawer,
  HABITAT_CHANGED_EVENT,
  HABITAT_SELECT_EVENT,
  isOptionsCleanViewActive,
  OPTIONS_DRAWER_CSS,
  OPTIONS_DRAWER_HOTKEY_LABEL,
  OPTIONS_DRAWER_STYLE_ID,
  shouldHandleOptionsDrawerEscape,
  shouldToggleOptionsDrawerKey,
} from '../boot.ts';
import { OPTIONS_DRAWER_CSS as STYLES_CSS } from '../styles.ts';

const BOOT_DIR = dirname(fileURLToPath(import.meta.url));
const PARENT_BOOT = join(BOOT_DIR, '..', 'boot.ts');

describe('options-drawer/boot modular barrel (#6955)', () => {
  it('preserves all runtime exports and CSS guarantees identically', () => {
    expect(OPTIONS_DRAWER_CSS).toBe(STYLES_CSS);
    expect(OPTIONS_DRAWER_STYLE_ID).toBe('aw-options-drawer-style');
    expect(OPTIONS_DRAWER_HOTKEY_LABEL).toBe('Alt+Shift+,');
    expect(HABITAT_SELECT_EVENT).toBe('arcward:select-habitat');
    expect(HABITAT_CHANGED_EVENT).toBe('arcward:habitat-changed');
    expect(typeof attachOptionsDrawer).toBe('function');
    expect(typeof isOptionsCleanViewActive).toBe('function');
    expect(typeof shouldToggleOptionsDrawerKey).toBe('function');
    expect(typeof shouldHandleOptionsDrawerEscape).toBe('function');
    expect(OPTIONS_DRAWER_CSS).toContain('@media (forced-colors: active)');
    expect(OPTIONS_DRAWER_CSS).not.toContain('!important');
  });

  it('keeps boot.ts and all boot/*.ts modules <= 600 LOC with an acyclic import graph', () => {
    const subFiles = readdirSync(BOOT_DIR).filter(
      (f) => f.endsWith('.ts') && !f.endsWith('.test.ts'),
    );
    expect(subFiles.length).toBeGreaterThanOrEqual(6);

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
