import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import {
  collectFlagManifestEntries,
  FLAG_DEFAULT_LAZY_VIRTUAL_ID,
  FLAG_MANIFEST_VIRTUAL_ID,
  FLAG_OPTIN_LAZY_VIRTUAL_ID,
  flagManifest,
} from './flag-manifest.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function makeFlagsFixture(files: Readonly<Record<string, string>>): string {
  const root = mkdtempSync(join(tmpdir(), 'arcward-flag-manifest-'));
  tempDirs.push(root);
  const flagsDir = join(root, 'apps', 'web', 'src', 'flags');
  mkdirSync(flagsDir, { recursive: true });
  for (const [name, content] of Object.entries(files)) {
    writeFileSync(join(flagsDir, name), content, 'utf8');
  }
  return root;
}

describe('vite flag-manifest plugin (#5374)', () => {
  it('discovers all live flags including imported constants cleanly', async () => {
    const entries = await collectFlagManifestEntries(REPO_ROOT);
    expect(entries.length).toBeGreaterThan(150);

    const byName = new Map(entries.map((e) => [e.name, e]));
    // Resolved through `@arcward/core` barrel `export *` re-export:
    expect(byName.get('craft')).toMatchObject({
      name: 'craft',
      file: 'craft.ts',
      defaultEnabled: true,
      hasConfigure: false,
      hasApply: true,
    });
    // Opt-in flag with configure must NOT be marked eager default configure:
    expect(byName.get('living-explore')).toMatchObject({
      name: 'living-explore',
      defaultEnabled: false,
      hasConfigure: true,
      hasApply: true,
    });
    // Declarative strip-worker-flag default (`atmo-hifi`) stays lazy (`hasConfigure: false`):
    expect(byName.get('atmo-hifi')).toMatchObject({
      name: 'atmo-hifi',
      defaults: { group: 'm15-hifi', order: 1 },
      hasConfigure: false,
      hasApply: false,
      bootStripWorkerFlags: ['render-sky', 'render-atmosphere'],
    });
    // Declarative smart-quality default (`four-tier-quality`) stays lazy (`hasConfigure: false`):
    expect(byName.get('four-tier-quality')).toMatchObject({
      name: 'four-tier-quality',
      defaultEnabled: true,
      hasConfigure: false,
      hasApply: true,
      bootEnableSmartQualityDefault: true,
    });
    // Coarse-pointer gated mobile-shell stays lazy on desktop cold boot:
    expect(byName.get('mobile-shell')).toMatchObject({
      name: 'mobile-shell',
      coarsePointerOnly: true,
      hasConfigure: true,
      hasApply: true,
    });
    // Replaces skeleton HUD flag:
    expect(byName.get('ui-onboarding-and-privacy')).toMatchObject({
      name: 'ui-onboarding-and-privacy',
      replacesSkeletonHud: true,
      hasConfigure: true,
      hasApply: true,
    });
  });

  it('emits only default-active configure flags as static imports in virtual module', async () => {
    const plugin = flagManifest(REPO_ROOT);
    const resolveId = plugin.resolveId as (id: string) => string | undefined;
    const load = plugin.load as (id: string) => Promise<string | undefined>;

    const resolved = resolveId(FLAG_MANIFEST_VIRTUAL_ID);
    expect(resolved).toBeDefined();
    const code = await load(resolved as string);
    expect(code).toBeDefined();
    expect(code).toContain('export const EAGER_DEFAULT_CONFIGURE_FLAGS');
    expect(code).toContain('export const DEFAULT_FLAG_ENTRIES');
    expect(code).toContain('export const BOOT_FLAG_DESCRIPTORS');
    expect(code).not.toContain('flags/living-explore.ts');
    expect(code).not.toContain('flags/ringworld-flight.ts');
    expect(code).not.toContain('flags/craft.ts');
    expect(code).not.toContain('flags/atmo-hifi.ts');
    expect(code).not.toContain('flags/four-tier-quality.ts');
    expect(code).not.toContain('flags/mobile-shell.ts');
    expect(code).toContain('flags/walking-skeleton.ts');
    expect(code).toContain('flags/keyboard-look.ts');

    const defaultLazyId = resolveId(FLAG_DEFAULT_LAZY_VIRTUAL_ID);
    expect(defaultLazyId).toBeDefined();
    const defaultLazyCode = await load(defaultLazyId as string);
    expect(defaultLazyCode).toContain('DEFAULT_APPLY_FLAGS');
    expect(defaultLazyCode).toContain('flags/craft.ts');
    expect(defaultLazyCode).toContain('flags/four-tier-quality.ts');
    expect(defaultLazyCode).toContain('flags/mobile-shell.ts');
    expect(defaultLazyCode).not.toContain('flags/living-explore.ts');
    expect(defaultLazyCode).not.toContain('flags/atmo-hifi.ts');

    const optInLazyId = resolveId(FLAG_OPTIN_LAZY_VIRTUAL_ID);
    expect(optInLazyId).toBeDefined();
    const optInLazyCode = await load(optInLazyId as string);
    expect(optInLazyCode).toContain('OPTIN_LAZY_FLAGS');
    expect(optInLazyCode).toContain('flags/living-explore.ts');
    expect(optInLazyCode).not.toContain('flags/walking-skeleton.ts');
    expect(optInLazyCode).not.toContain('flags/keyboard-look.ts');
    expect(optInLazyCode).not.toContain('flags/craft.ts');
    expect(optInLazyCode).not.toContain('flags/atmo-hifi.ts');
  });

  it('rejects duplicate flag names or invalid default exports deterministically', async () => {
    const dupRoot = makeFlagsFixture({
      'a.ts': "export default { name: 'same-flag', task: 't', turnsOn: 'a' };",
      'b.ts': "export default { name: 'same-flag', task: 't', turnsOn: 'b' };",
    });
    await expect(collectFlagManifestEntries(dupRoot)).rejects.toThrow(/already defined/);

    const badRoot = makeFlagsFixture({
      'broken.ts': 'export const helper = 1;',
    });
    await expect(collectFlagManifestEntries(badRoot)).rejects.toThrow(/default-export/);
  });
});
