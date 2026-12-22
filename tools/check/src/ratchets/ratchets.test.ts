import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { readSnapshotText, withRepoSnapshot } from '../snapshot.ts';
import { listTs } from '../workspace.ts';
import {
  COLD_BOOT_BUDGET_BYTES,
  checkBundleBudget,
  didWebBuildSucceed,
  MAX_INITIAL_PRELOAD_ASSETS,
  runPostBuildBundleBudget,
} from './bundle-budget.ts';
import { checkDeadPassesAndExports, LEGACY_UNREFERENCED_PASSES } from './dead-code.ts';
import { checkDefaultFlagsCeiling, MAX_DEFAULT_ON_FLAGS } from './default-flags-ceiling.ts';
import { type RatchetOptions, runRatchets } from './index.ts';
import { checkMaxSourceLoc, LEGACY_GOD_FILE_LOC_CAPS, MAX_SOURCE_LOC } from './max-loc.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

function withTempRepo(files: Record<string, string>, fn: (root: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'ratchets-test-'));
  try {
    for (const [rel, content] of Object.entries(files)) {
      const full = join(dir, rel);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content, 'utf8');
    }
    withRepoSnapshot(dir, () => fn(dir));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('anti-bloat ratchets (#5445)', () => {
  describe('bundle-budget', () => {
    it('passes when cold-boot gzip totals are under budget and fails over ceiling with breakdown', () => {
      const compressibleChunk = 'export const x = 1;\n'.repeat(20);
      const html = [
        '<!doctype html><html><head>',
        '<link rel="modulepreload" href="/assets/main-abc.js">',
        '<script type="module" src="/assets/boot-xyz.js"></script>',
        '</head></html>',
      ].join('\n');

      withTempRepo(
        {
          'apps/web/dist/index.html': html,
          'apps/web/dist/assets/main-abc.js': compressibleChunk,
          'apps/web/dist/assets/boot-xyz.js': compressibleChunk,
          'apps/web/dist/assets/onboarding-boot-123.js': compressibleChunk,
          'apps/web/dist/assets/default-passes-123.js': compressibleChunk,
        },
        (root) => {
          expect(
            checkBundleBudget(root, {
              requireDist: true,
              budgets: {
                initialHtmlAndPreloadGz: 5000,
                onboardingBootGz: 5000,
                frame1DefaultPassesGz: 5000,
              },
            }),
          ).toEqual([]);

          const overErrs = checkBundleBudget(root, {
            requireDist: true,
            budgets: {
              initialHtmlAndPreloadGz: 10,
              onboardingBootGz: 10,
              frame1DefaultPassesGz: 10,
            },
          });
          expect(overErrs.length).toBe(3);
          expect(overErrs[0]).toContain('bundle-budget:');
          expect(overErrs[0]).toContain('index.html');
          expect(overErrs[1]).toContain('onboarding-boot-123.js');
          expect(overErrs[2]).toContain('default-passes-123.js');
        },
      );
    });

    it('enforces the initial preload asset count ceiling (#6943)', () => {
      const chunk = 'export const x = 1;\n';
      const files: Record<string, string> = {};
      const links: string[] = [];
      for (let i = 0; i < 9; i++) {
        links.push(`<link rel="modulepreload" href="/assets/p-${i}.js">`);
        files[`apps/web/dist/assets/p-${i}.js`] = chunk;
      }
      files['apps/web/dist/index.html'] =
        `<!doctype html><html><head>${links.join('')}</head></html>`;
      withTempRepo(files, (root) => {
        const errs = checkBundleBudget(root, {
          requireDist: true,
          budgets: { initialHtmlAndPreloadGz: 50_000, onboardingBootGz: 50_000 },
        });
        expect(errs).toHaveLength(1);
        expect(errs[0]).toContain('9 initial preload items (budget 8');
      });
    });

    it('skips missing dist cleanly unless requireDist is true', () => {
      withTempRepo({ 'apps/web/src/main.ts': 'export const ok = true;\n' }, (root) => {
        expect(checkBundleBudget(root)).toEqual([]);
        const strictErrs = checkBundleBudget(root, { requireDist: true });
        expect(strictErrs).toHaveLength(1);
        expect(strictErrs[0]).toContain('apps/web/dist/index.html');
      });
    });

    it('exports positive explicit COLD_BOOT_BUDGET_BYTES ceilings', () => {
      expect(COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz).toBeGreaterThan(60_000);
      expect(COLD_BOOT_BUDGET_BYTES.initialHtmlAndPreloadGz).toBeLessThanOrEqual(72_500);
      expect(MAX_INITIAL_PRELOAD_ASSETS).toBeGreaterThanOrEqual(6);
      expect(MAX_INITIAL_PRELOAD_ASSETS).toBeLessThanOrEqual(8);
      expect(COLD_BOOT_BUDGET_BYTES.onboardingBootGz).toBeGreaterThan(40_000);
      expect(COLD_BOOT_BUDGET_BYTES.onboardingBootGz).toBeLessThanOrEqual(48_000);
      expect(COLD_BOOT_BUDGET_BYTES.bootFeaturesGz).toBeGreaterThan(45_000);
      expect(COLD_BOOT_BUDGET_BYTES.bootFeaturesGz).toBeLessThanOrEqual(54_500);
      expect(COLD_BOOT_BUDGET_BYTES.worldgenBootGz).toBeGreaterThan(5_000);
      expect(COLD_BOOT_BUDGET_BYTES.worldgenBootGz).toBeLessThanOrEqual(8_000);
      expect(COLD_BOOT_BUDGET_BYTES.frame1DefaultPassesGz).toBeGreaterThan(150_000);
      expect(COLD_BOOT_BUDGET_BYTES.frame1DefaultPassesGz).toBeLessThanOrEqual(188_200);
    });

    it('ratchets the active boot-features and worldgen-boot chunks reached from index.html, ignoring stale generations (#6529)', () => {
      const makeChunk = (tag: string) =>
        Array.from({ length: 40 }, (_, i) => `export const ${tag}_${i} = ${i * 2654435761};`).join(
          '\n',
        );
      withTempRepo(
        {
          'apps/web/dist/index.html':
            '<!doctype html><html><head><script type="module" src="/assets/boot-shell-new.js"></script></head></html>',
          'apps/web/dist/assets/boot-shell-new.js': [
            'export const f = () => import("./boot-features-NEW1.js");',
            'export const w = () => import("./worldgen-NEW1.js");',
          ].join('\n'),
          'apps/web/dist/assets/worldgen-NEW1.js':
            'export const spawn = () => new URL("assets/worldgen-boot-NEW1.js", import.meta.url);\n',
          'apps/web/dist/assets/boot-features-NEW1.js': makeChunk('features'),
          'apps/web/dist/assets/boot-features-OLD9.js': makeChunk('staleFeatures'),
          'apps/web/dist/assets/worldgen-boot-NEW1.js': makeChunk('worldgen'),
          'apps/web/dist/assets/worldgen-boot-OLD9.js': makeChunk('staleWorldgen'),
        },
        (root) => {
          const base = { initialHtmlAndPreloadGz: 5000, onboardingBootGz: 5000 };
          expect(
            checkBundleBudget(root, {
              requireDist: true,
              budgets: { ...base, bootFeaturesGz: 550, worldgenBootGz: 550 },
            }),
          ).toEqual([]);

          const overErrs = checkBundleBudget(root, {
            requireDist: true,
            budgets: { ...base, bootFeaturesGz: 100, worldgenBootGz: 100 },
          });
          expect(overErrs).toHaveLength(2);
          expect(overErrs[0]).toContain('boot-features chunk');
          expect(overErrs[0]).toContain('boot-features-NEW1.js');
          expect(overErrs[0]).not.toContain('boot-features-OLD9.js');
          expect(overErrs[1]).toContain('worldgen-boot chunk');
          expect(overErrs[1]).toContain('worldgen-boot-NEW1.js');
          expect(overErrs[1]).not.toContain('worldgen-boot-OLD9.js');
        },
      );
    });

    it('detects whether Phase 2a Turbo output ran @arcward/web:build cleanly (#5477)', () => {
      expect(didWebBuildSucceed('@arcward/web:build: cache miss, executing abc123\n')).toBe(false);
      expect(didWebBuildSucceed('@arcward/web:build: task succeeded\n')).toBe(true);
      expect(didWebBuildSucceed('\u001b[32m@arcward/web:build:\u001b[0m cache hit\n')).toBe(true);
      expect(
        didWebBuildSucceed(
          '@arcward/web:build: cache miss, executing abc123\n@arcward/web#build: ERROR\n',
        ),
      ).toBe(false);
      expect(didWebBuildSucceed('@arcward/tool-bench:test:node: cache hit\n')).toBe(false);
    });

    it('evaluates runPostBuildBundleBudget only when @arcward/web:build succeeded and enforces requireDist (#5477)', () => {
      const html =
        '<!doctype html><html><head><script type="module" src="/assets/boot-xyz.js"></script></head></html>';
      const chunk = 'export const x = 1;\n'.repeat(20);
      const webBuiltLog = '@arcward/web:build: task succeeded\n';
      const otherPkgLog = '@arcward/tool-bench:lint: cache hit\n';

      withTempRepo(
        {
          'apps/web/dist/index.html': html,
          'apps/web/dist/assets/boot-xyz.js': chunk,
        },
        (root) => {
          // Stale oversized dist is ignored when @arcward/web:build did not run or --no-build was set.
          expect(
            runPostBuildBundleBudget(root, otherPkgLog, false, {
              budgets: { initialHtmlAndPreloadGz: 10, onboardingBootGz: 10 },
            }),
          ).toBe(true);
          expect(
            runPostBuildBundleBudget(root, webBuiltLog, true, {
              budgets: { initialHtmlAndPreloadGz: 10, onboardingBootGz: 10 },
            }),
          ).toBe(true);

          // Once @arcward/web:build succeeds, budget failures fail the gate and clean builds pass.
          expect(
            runPostBuildBundleBudget(root, webBuiltLog, false, {
              budgets: { initialHtmlAndPreloadGz: 10, onboardingBootGz: 10 },
            }),
          ).toBe(false);
          expect(
            runPostBuildBundleBudget(root, webBuiltLog, false, {
              budgets: { initialHtmlAndPreloadGz: 5000, onboardingBootGz: 5000 },
            }),
          ).toBe(true);
        },
      );

      // Missing dist after a purported @arcward/web:build fails with requireDist: true.
      withTempRepo({ 'apps/web/src/main.ts': 'export const ok = true;\n' }, (root) => {
        expect(runPostBuildBundleBudget(root, webBuiltLog, false)).toBe(false);
      });
    });

    it('counts only the active build onboarding-boot chunk when stale hashed generations remain in dist (#5527)', () => {
      const html = [
        '<!doctype html><html><head>',
        '<link rel="modulepreload" href="/assets/layout-new.js">',
        '<script type="module" src="/assets/main-new.js"></script>',
        '</head></html>',
      ].join('\n');

      // Generate ~600 B incompressible-ish JS chunks (> 300 B gz each) so 1 passes 500 B gz while 2 exceed it.
      const makeChunk = (tag: string) =>
        Array.from({ length: 40 }, (_, i) => `export const ${tag}_${i} = ${i * 2654435761};`).join(
          '\n',
        );
      const activeOb = makeChunk('active');
      const staleOb = makeChunk('stale');

      withTempRepo(
        {
          'apps/web/dist/index.html': html,
          'apps/web/dist/assets/main-new.js': 'import "./layout-new.js";\n',
          'apps/web/dist/assets/layout-new.js':
            'export async function load() { return import("./onboarding-boot-NEW12345.js"); }\n',
          'apps/web/dist/assets/layout-old.js':
            'export async function load() { return import("./onboarding-boot-OLD99999.js"); }\n',
          'apps/web/dist/assets/onboarding-boot-NEW12345.js': activeOb,
          'apps/web/dist/assets/onboarding-boot-OLD99999.js': staleOb,
        },
        (root) => {
          // Each chunk is ~350-450 B gz: combined > 550 B gz, single <= 550 B gz.
          expect(
            checkBundleBudget(root, {
              requireDist: true,
              budgets: { initialHtmlAndPreloadGz: 5000, onboardingBootGz: 550 },
            }),
          ).toEqual([]);

          // When the active chunk genuinely exceeds the ceiling, it still fails and names only the active chunk.
          const overErrs = checkBundleBudget(root, {
            requireDist: true,
            budgets: { initialHtmlAndPreloadGz: 5000, onboardingBootGz: 100 },
          });
          expect(overErrs).toHaveLength(1);
          expect(overErrs[0]).toContain('onboarding-boot-NEW12345.js');
          expect(overErrs[0]).not.toContain('onboarding-boot-OLD99999.js');
        },
      );

      // Multi-hop active graph (index.html -> main-new.js -> helper-new.js -> onboarding-boot-NEW12345.js)
      // also resolves only the active chunk while ignoring stale unreferenced generations.
      withTempRepo(
        {
          'apps/web/dist/index.html':
            '<!doctype html><html><head><script type="module" src="/assets/main-new.js"></script></head></html>',
          'apps/web/dist/assets/main-new.js': 'import "./helper-new.js";\n',
          'apps/web/dist/assets/helper-new.js':
            'export const load = () => import("assets/onboarding-boot-NEW12345.js");\n',
          'apps/web/dist/assets/onboarding-boot-NEW12345.js': activeOb,
          'apps/web/dist/assets/onboarding-boot-OLD99999.js': staleOb,
        },
        (root) => {
          expect(
            checkBundleBudget(root, {
              requireDist: true,
              budgets: { initialHtmlAndPreloadGz: 5000, onboardingBootGz: 550 },
            }),
          ).toEqual([]);
        },
      );
    });
  });

  describe('default-flags-ceiling', () => {
    it('keeps literal names and ignores commented defaults after other snapshot scans', () => {
      withTempRepo(
        {
          'apps/web/src/flags/file.ts':
            "export default { name: 'actual', defaultEnabled /* on */: true };",
          'apps/web/src/flags/off.ts': "export default { name: 'off' }; // defaults: {}",
        },
        (root) => {
          withRepoSnapshot(root, (snap) => {
            snap.readStrippedCode(join(root, 'apps/web/src/flags/file.ts'), (src) =>
              src.replace(/'[^']*'/g, '_'),
            );
            expect(checkDefaultFlagsCeiling(root, { maxFlags: 0 })).toEqual([
              expect.stringContaining(
                '1 default-on flags (max 0; flags/: 1, render-only: 0, scenery: 0): actual',
              ),
            ]);
          });
        },
      );
    });

    it('passes on live repository at pinned MAX_DEFAULT_ON_FLAGS and fails when exceeding ceiling', () => {
      withRepoSnapshot(REPO_ROOT, () => {
        expect(checkDefaultFlagsCeiling(REPO_ROOT)).toEqual([]);
      });
      expect(MAX_DEFAULT_ON_FLAGS).toBeGreaterThan(0);

      withTempRepo(
        {
          'apps/web/src/flags/alpha.ts':
            "export default { name: 'alpha', task: 't', turnsOn: 'a', defaults: { group: 'core', order: 0 } };\n",
          'apps/web/src/flags/beta.ts':
            "export default { name: 'beta', task: 't', turnsOn: 'b', defaultEnabled: true };\n",
          'apps/web/src/flags/optin.ts':
            "export default { name: 'optin', task: 't', turnsOn: 'o' };\n",
          'apps/web/src/skeleton/default-flags.ts':
            "export const RENDER_ONLY_DEFAULTS = [{ name: 'gamma', group: 'core', order: 1 }];\n",
          'apps/web/src/skeleton/scenery-defaults.ts':
            "export const SCENERY_DEFAULT_FLAGS = ['delta'];\n",
        },
        (root) => {
          expect(checkDefaultFlagsCeiling(root, { maxFlags: 4 })).toEqual([]);
          const errs = checkDefaultFlagsCeiling(root, { maxFlags: 3 });
          expect(errs).toHaveLength(1);
          expect(errs[0]).toContain('4 default-on flags (max 3;');
          expect(errs[0]).toContain('alpha');
          expect(errs[0]).toContain('beta');
          expect(errs[0]).toContain('gamma');
          expect(errs[0]).toContain('delta');
        },
      );
    });
  });

  describe('max-loc', () => {
    it('blocks new >600 LOC source files, blocks legacy god-file growth, allows shrinking, and skips tests', () => {
      const lines = (n: number) =>
        `${Array.from({ length: n }, (_, i) => `const v${i} = ${i};`).join('\n')}\n`;

      withTempRepo(
        {
          'apps/web/src/new-bloated.ts': lines(601),
          'apps/web/src/new-ok.ts': lines(600),
          'apps/web/src/big-test.test.ts': lines(750),
          'apps/web/src/generated.ts': `// @generated\n${lines(700)}`,
          'packages/render/src/legacy-grew.ts': lines(652),
          'packages/render/src/legacy-shrank.ts': lines(620),
        },
        (root) => {
          const errs = checkMaxSourceLoc(root, {
            allowlist: {
              'packages/render/src/legacy-grew.ts': 650,
              'packages/render/src/legacy-shrank.ts': 650,
            },
          });
          expect(errs).toHaveLength(2);
          expect(
            errs.some((e) => e.includes('apps/web/src/new-bloated.ts') && e.includes('601 LOC')),
          ).toBe(true);
          expect(
            errs.some(
              (e) =>
                e.includes('packages/render/src/legacy-grew.ts') &&
                e.includes('652 LOC') &&
                e.includes('cap 650'),
            ),
          ).toBe(true);
          expect(errs.some((e) => e.includes('legacy-shrank.ts'))).toBe(false);
          expect(errs.some((e) => e.includes('big-test.test.ts'))).toBe(false);
          expect(errs.some((e) => e.includes('generated.ts'))).toBe(false);
        },
      );
    });

    it('keeps frozen LEGACY_GOD_FILE_LOC_CAPS valid against MAX_SOURCE_LOC and live repo', () => {
      expect(MAX_SOURCE_LOC).toBe(600);
      const keys = Object.keys(LEGACY_GOD_FILE_LOC_CAPS);
      expect(keys.length).toBeGreaterThan(100);
      for (const k of keys) {
        expect(LEGACY_GOD_FILE_LOC_CAPS[k]).toBeGreaterThan(MAX_SOURCE_LOC);
      }
      withRepoSnapshot(REPO_ROOT, () => {
        expect(checkMaxSourceLoc(REPO_ROOT)).toEqual([]);
      });
    });
  });

  describe('dead-code', () => {
    it('flags orphaned render passes and unused new internal exports while exempting public/glob targets', () => {
      expect(LEGACY_UNREFERENCED_PASSES.size).toBe(0);

      withTempRepo(
        {
          'packages/render/src/wired-fog/pass.ts': "export const flag = 'wired-fog';\n",
          'packages/render/src/ghost-haze/pass.ts': "export const flag = 'ghost-haze';\n",
          'packages/render/src/frame/passes-lazy.ts':
            "export const PASS_METADATA = { 'wired-fog': { order: 1 } };\n",
          'apps/web/src/flags/new-feature.ts':
            "export default { name: 'new-feature', task: 't', turnsOn: 'x' };\nexport const flagHelper = 1;\n",
          'packages/render/src/index.ts': "export { unusedBarrelThing } from './a.ts';\n",
          'packages/sim/src/public.ts': 'export const simPublicApi = 42;\n',
          'packages/sim/src/internal-mod.ts':
            'export function usedFn() { return 1; }\nexport function unusedHelper() { return 2; }\nexport type UnusedType = string;\n',
          'packages/sim/src/caller.ts':
            "import { usedFn } from './internal-mod.ts';\nconst result = usedFn();\nvoid result;\n",
        },
        (root) => {
          const errs = checkDeadPassesAndExports(root, {
            checkGitNewFiles: false,
            newInternalFiles: [
              'apps/web/src/flags/new-feature.ts',
              'packages/render/src/index.ts',
              'packages/sim/src/public.ts',
              'packages/sim/src/internal-mod.ts',
              'packages/sim/src/caller.ts',
            ],
          });
          expect(errs.some((e) => e.includes('packages/render/src/ghost-haze/pass.ts'))).toBe(true);
          expect(errs.some((e) => e.includes('wired-fog'))).toBe(false);
          expect(
            errs.some((e) => e.includes('internal-mod.ts') && e.includes('unusedHelper')),
          ).toBe(true);
          expect(errs.some((e) => e.includes('internal-mod.ts') && e.includes('UnusedType'))).toBe(
            true,
          );
          expect(errs.some((e) => e.includes('usedFn'))).toBe(false);
          expect(errs.some((e) => e.includes('flagHelper'))).toBe(false);
          expect(errs.some((e) => e.includes('unusedBarrelThing'))).toBe(false);
          expect(errs.some((e) => e.includes('simPublicApi'))).toBe(false);
          expect(errs.some((e) => e.includes('result'))).toBe(false);
        },
      );
    });

    it('passes cleanly on live repository with zero unreferenced render passes', () => {
      withRepoSnapshot(REPO_ROOT, () => {
        expect(checkDeadPassesAndExports(REPO_ROOT, { checkGitNewFiles: false })).toEqual([]);
      });
    });
  });

  describe('performance on warm RepoSnapshot', () => {
    it('adds < 250 ms CPU time on a pre-warmed RepoSnapshot across all 4 ratchets', () => {
      let cpuMs = 0;
      let errs: string[] = [];
      withRepoSnapshot(REPO_ROOT, () => {
        // Warm snapshot caches identically to cli.ts running prior checks first.
        for (const group of ['apps', 'packages', 'tools']) {
          for (const file of listTs(join(REPO_ROOT, group))) {
            readSnapshotText(file);
          }
        }
        // Phase 2a runs `@arcward/web:build` concurrently with `@arcward/tool-check:test:node`;
        // isolate live source ratchets from parallel `apps/web/dist/` writes (#7043).
        const opts: RatchetOptions = {
          skipBundleBudget: true,
          deadCode: { checkGitNewFiles: false },
        };
        const cpu0 = process.cpuUsage();
        errs = runRatchets(REPO_ROOT, opts);
        const cpu = process.cpuUsage(cpu0);
        cpuMs = (cpu.user + cpu.system) / 1000;
      });
      expect(errs).toEqual([]);
      expect(cpuMs).toBeLessThan(250);
    });

    it('ignores transient apps/web/dist mismatches when skipBundleBudget is true (#7043)', () => {
      withTempRepo(
        {
          'apps/web/dist/index.html':
            '<!doctype html><html><head><script type="module" src="/assets/stale-hash.js"></script></head></html>\n',
        },
        (root) => {
          expect(
            runRatchets(root, {
              skipBundleBudget: true,
              deadCode: { checkGitNewFiles: false },
            }),
          ).toEqual([]);
          const distErrs = runRatchets(root, { deadCode: { checkGitNewFiles: false } });
          expect(distErrs.some((e) => e.includes('stale-hash.js'))).toBe(true);
        },
      );
    });
  });
});
