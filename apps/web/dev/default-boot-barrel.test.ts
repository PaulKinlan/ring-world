import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildDefaultBootBarrelSource,
  DEFAULT_BOOT_BARREL_ID,
  DEFAULT_BOOT_BARREL_MODULES,
  rewriteDefaultBootImports,
} from './default-boot-barrel.ts';

const WEB_ROOT = resolve(import.meta.dirname, '..');

describe('apps/web/dev/default-boot-barrel (#5607)', () => {
  it('references only existing default-on files and excludes opt-in/onboarding/worker modules', () => {
    const unique = new Set(DEFAULT_BOOT_BARREL_MODULES);
    expect(unique.size).toBe(DEFAULT_BOOT_BARREL_MODULES.length);
    for (const rel of DEFAULT_BOOT_BARREL_MODULES) {
      expect(existsSync(resolve(WEB_ROOT, rel)), `missing module ${rel}`).toBe(true);
      expect(rel).not.toMatch(/\.worker\.ts$/);
      expect(rel).not.toMatch(/^src\/workers\//);
      expect(rel).not.toMatch(/onboarding-boot/);
      expect(rel).not.toMatch(/audio-director\/engines\//);
    }
    for (const excluded of [
      'src/integration/detmath-seed.ts',
      'src/integration/start-view.ts',
      'src/integration/start-view-client.ts',
      'src/world-lab/boot.ts',
      'src/ring-minimap/boot.ts',
      'src/onboarding/onboarding-boot.ts',
      'src/audio-director/engines/volcanic.ts',
    ]) {
      expect(unique.has(excluded)).toBe(false);
    }
  });

  it('generates a static namespace map and rewrites only matching relative dynamic imports', () => {
    const src = buildDefaultBootBarrelSource(WEB_ROOT, ['src/tool-dock/boot.ts']);
    expect(src).toContain('import * as m0 from');
    expect(src).toContain('"src/tool-dock/boot.ts": m0');

    const barrelSet = new Set(DEFAULT_BOOT_BARREL_MODULES);
    const flagImporter = resolve(WEB_ROOT, 'src/flags/tool-dock.ts');
    const code = [
      "const a = () => import('../tool-dock/boot.ts');",
      "const b = () => import('../world-lab/boot.ts');",
      "const c = () => import('@arcward/ui');",
    ].join('\n');

    const rewritten = rewriteDefaultBootImports(code, flagImporter, WEB_ROOT, barrelSet);
    expect(rewritten).not.toBeNull();
    expect(rewritten).toContain(
      `(import("${DEFAULT_BOOT_BARREL_ID}").then((__b) => __b.default["src/tool-dock/boot.ts"]))`,
    );
    expect(rewritten).toContain("import('../world-lab/boot.ts')");
    expect(rewritten).toContain("import('@arcward/ui')");

    // Worker entries and test files must never be rewritten.
    const workerImporter = resolve(WEB_ROOT, 'src/workers/render.ts');
    expect(rewriteDefaultBootImports(code, workerImporter, WEB_ROOT, barrelSet)).toBeNull();
    const testImporter = resolve(WEB_ROOT, 'src/flags/tool-dock.test.ts');
    expect(rewriteDefaultBootImports(code, testImporter, WEB_ROOT, barrelSet)).toBeNull();
  });
});
