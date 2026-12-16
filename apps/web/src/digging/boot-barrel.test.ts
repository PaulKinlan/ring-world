import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import * as boot from './boot.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const BOOT_DIR = path.join(HERE, 'boot');
const SUBMODULES = ['types.ts', 'hud.ts', 'hud-state.ts', 'sync-ops.ts', 'apply-ops.ts'] as const;

describe('digging/boot barrel split invariants', () => {
  it('re-exports every runtime symbol expected by callers', () => {
    expect(boot.DEFAULT_WEB_DIG_RADIUS_M).toBe(2.5);
    expect(boot.DEFAULT_WEB_DIG_STRENGTH).toBe(1.0);
    expect(boot.DIG_RETICLE_FLASH_MS).toBe(220);
    expect(boot.DIGGING_STATE_EVENT).toBe('arcward:digging-state');
    expect(boot.DIGGING_HUD_STYLE_ID).toBe('aw-digging-hud-styles');
    expect(boot.DIGGING_HUD_CSS).toContain('html.aw-clean .aw-digging-hud');
    expect(boot.DIG_MISS_LABEL).toContain('Too far');

    const exportedFns: readonly (readonly [string, unknown])[] = [
      ['attachDiggingBridge', boot.attachDiggingBridge],
      ['createDiggingSimSender', boot.createDiggingSimSender],
      ['isDiggingSimPortMessage', boot.isDiggingSimPortMessage],
      ['hasCuratedWebDigStrataProfile', boot.hasCuratedWebDigStrataProfile],
      ['isWebDigPosOnOptionBWindow', boot.isWebDigPosOnOptionBWindow],
      ['resolveDigAimHit', boot.resolveDigAimHit],
      ['resolveWebDigOptionBBandPairs', boot.resolveWebDigOptionBBandPairs],
      ['resolveWebDigStrataProfile', boot.resolveWebDigStrataProfile],
      ['shouldCloseDiggingOnEscape', boot.shouldCloseDiggingOnEscape],
      ['shouldIgnoreDiggingHotkey', boot.shouldIgnoreDiggingHotkey],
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
