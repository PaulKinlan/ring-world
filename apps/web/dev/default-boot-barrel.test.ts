import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDefaultBootBarrelSource,
  DEFAULT_BOOT_BARREL_ID,
  DEFAULT_BOOT_BARREL_MODULES,
  rewriteBootBarrelImports,
  rewriteDefaultBootImports,
  WORLD_BOOT_BARREL_ID,
  WORLD_BOOT_BARREL_MODULES,
} from './default-boot-barrel.ts';

const WEB_ROOT = resolve(import.meta.dirname, '..');

describe('apps/web/dev/default-boot-barrel (#5607, #6443)', () => {
  it('references only existing default-on files, splits core vs world, and excludes opt-in/onboarding/worker modules', () => {
    const allModules = [...DEFAULT_BOOT_BARREL_MODULES, ...WORLD_BOOT_BARREL_MODULES];
    const unique = new Set(allModules);
    expect(unique.size).toBe(allModules.length);
    for (const rel of allModules) {
      expect(existsSync(resolve(WEB_ROOT, rel)), `missing module ${rel}`).toBe(true);
      expect(rel).not.toMatch(/\.worker\.ts$/);
      expect(rel).not.toMatch(/^src\/workers\//);
      expect(rel).not.toMatch(/onboarding-boot/);
      expect(rel).not.toMatch(/audio-director\/engines\//);
    }
    for (const excluded of [
      'src/compat-request/watch.ts',
      'src/mobile/quality/apply-tier.ts',
      'src/crash-replay/boot.ts',
      'src/four-tier-quality/boot.ts',
      'src/integration/detmath-seed.ts',
      'src/integration/start-view.ts',
      'src/integration/start-view-client.ts',
      'src/world-lab/boot.ts',
      'src/ring-minimap/boot.ts',
      'src/onboarding/onboarding-boot.ts',
      'src/audio-director/boot.ts',
      'src/audio-director/engines/volcanic.ts',
      'src/audio/ambience-boot.ts',
      'src/audio/soundscape-boot.ts',
      'src/audio/stings-boot.ts',
      'src/flag-hub/boot.ts',
      '../../packages/ui/src/panels/flag-hub/panel.ts',
      'src/glass-hud/options-toggle.ts',
      'src/options-drawer/bindings-editor.ts',
      'src/save-registry/persistence-ui.ts',
    ]) {
      expect(unique.has(excluded)).toBe(false);
    }
    expect(unique.has('src/flag-hub/stub.ts')).toBe(true);
  });

  it('keeps the accessibility settings out of the world barrel, since phones apply them too (#7566)', () => {
    // The boot module wakes the panel, which applies the text size, so both must stay out.
    for (const rel of [
      'src/a11y-settings/boot.ts',
      '../../packages/ui/src/panels/a11y-settings/panel.ts',
    ]) {
      expect(WORLD_BOOT_BARREL_MODULES).not.toContain(rel);
      expect(DEFAULT_BOOT_BARREL_MODULES).toContain(rel);
    }
  });

  it('generates a static namespace map and rewrites core vs world dynamic imports to separate barrels', () => {
    const src = buildDefaultBootBarrelSource(WEB_ROOT, ['src/tool-dock/boot.ts']);
    expect(src).toContain('import * as m0 from');
    expect(src).toContain('"src/tool-dock/boot.ts": m0');

    const barrelSet = new Set(DEFAULT_BOOT_BARREL_MODULES);
    const targetToBarrel = new Map<string, string>();
    for (const key of DEFAULT_BOOT_BARREL_MODULES) targetToBarrel.set(key, DEFAULT_BOOT_BARREL_ID);
    for (const key of WORLD_BOOT_BARREL_MODULES) targetToBarrel.set(key, WORLD_BOOT_BARREL_ID);

    const flagImporter = resolve(WEB_ROOT, 'src/flags/tool-dock.ts');
    const code = [
      "const a = () => import('../tool-dock/boot.ts');",
      "const w = () => import('../ecology/boot.ts');",
      "const b = () => import('../world-lab/boot.ts');",
      "const c = () => import('@arcward/ui');",
    ].join('\n');

    const rewrittenDefaultOnly = rewriteDefaultBootImports(code, flagImporter, WEB_ROOT, barrelSet);
    expect(rewrittenDefaultOnly).toContain(
      `(import("${DEFAULT_BOOT_BARREL_ID}").then((__b) => __b.default["src/tool-dock/boot.ts"]))`,
    );
    expect(rewrittenDefaultOnly).toContain("import('../ecology/boot.ts')");

    const rewrittenBoth = rewriteBootBarrelImports(code, flagImporter, WEB_ROOT, targetToBarrel);
    expect(rewrittenBoth).toContain(
      `(import("${DEFAULT_BOOT_BARREL_ID}").then((__b) => __b.default["src/tool-dock/boot.ts"]))`,
    );
    expect(rewrittenBoth).toContain(
      `(import("${WORLD_BOOT_BARREL_ID}").then((__b) => __b.default["src/ecology/boot.ts"]))`,
    );
    expect(rewrittenBoth).toContain("import('../world-lab/boot.ts')");
    expect(rewrittenBoth).toContain("import('@arcward/ui')");

    // Worker entries and test files must never be rewritten.
    const workerImporter = resolve(WEB_ROOT, 'src/workers/render.ts');
    expect(rewriteBootBarrelImports(code, workerImporter, WEB_ROOT, targetToBarrel)).toBeNull();
    const testImporter = resolve(WEB_ROOT, 'src/flags/tool-dock.test.ts');
    expect(rewriteBootBarrelImports(code, testImporter, WEB_ROOT, targetToBarrel)).toBeNull();
  });
});
