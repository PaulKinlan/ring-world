import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  buildPhase2bBrowserSchedule,
  CORE_BROWSER_SMOKE_FILES,
  planAffectedBrowserTests,
  resolveSharedTurboCacheArgs,
} from './affected-tests.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'arcward-affected-tests-'));
  tempDirs.push(root);
  return root;
}

function writeRepoFile(root: string, rel: string, content: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, content, 'utf8');
}

function seedSyntheticWorkspace(root: string): void {
  writeRepoFile(
    root,
    'packages/core/package.json',
    JSON.stringify({ name: '@arcward/core', arcward: { layer: 1 } }),
  );
  writeRepoFile(root, 'packages/core/src/index.ts', 'export const VERSION = 1;\n');

  writeRepoFile(
    root,
    'packages/render/package.json',
    JSON.stringify({
      name: '@arcward/render',
      arcward: { layer: 6 },
      dependencies: { '@arcward/core': 'workspace:*' },
      scripts: { 'test:browser': 'vitest run --project chromium-isolated --passWithNoTests' },
    }),
  );
  writeRepoFile(root, 'packages/render/src/index.ts', "export * from './glass-hud/pass.ts';\n");
  writeRepoFile(root, 'packages/render/src/frame/renderer.browser.test.ts', 'export {};\n');
  writeRepoFile(
    root,
    'packages/render/src/glass-hud/tonemap.wgsl',
    '@fragment fn main() -> @location(0) vec4<f32> { return vec4<f32>(0.0); }\n',
  );
  writeRepoFile(
    root,
    'packages/render/src/glass-hud/pass.ts',
    "import shader from './tonemap.wgsl?raw';\nexport const SHADER = shader;\n",
  );
  writeRepoFile(
    root,
    'packages/render/src/glass-hud/glass-hud-pass.browser.test.ts',
    "import { SHADER } from './pass.ts';\nconsole.log(SHADER);\n",
  );

  writeRepoFile(
    root,
    'apps/web/package.json',
    JSON.stringify({
      name: '@arcward/web',
      arcward: { layer: 7 },
      dependencies: { '@arcward/core': 'workspace:*', '@arcward/render': 'workspace:*' },
      scripts: {
        'test:browser':
          'vitest run --project chromium-isolated --passWithNoTests && vitest run --config vitest.copy.config.ts --project chromium --passWithNoTests',
      },
    }),
  );
  writeRepoFile(
    root,
    'apps/web/vitest.copy.config.ts',
    "const COPY_FALLBACK_BROWSER_TESTS = ['src/app.browser.test.ts'];\nexport default COPY_FALLBACK_BROWSER_TESTS;\n",
  );
  writeRepoFile(root, 'apps/web/src/boot-message.browser.test.ts', 'export {};\n');
  writeRepoFile(root, 'apps/web/src/app.browser.test.ts', 'export {};\n');
  writeRepoFile(root, 'apps/web/src/skeleton/minimal-hud.browser.test.ts', 'export {};\n');
  writeRepoFile(root, 'apps/web/src/skeleton/wire.ts', 'export const WIRE = true;\n');
  writeRepoFile(root, 'apps/web/src/leaf/math.ts', 'export const TWO = 2;\n');
  writeRepoFile(
    root,
    'apps/web/src/leaf/widget.ts',
    "import { TWO } from './math.ts';\nexport const VAL = TWO;\n",
  );
  writeRepoFile(
    root,
    'apps/web/src/leaf/widget.browser.test.ts',
    "import { VAL } from './widget.ts';\nconsole.log(VAL);\n",
  );
  writeRepoFile(root, 'apps/web/src/leaf/math.test.ts', 'export {};\n');
  writeRepoFile(root, 'apps/web/src/untested/orphan.ts', 'export const ORPHAN = 1;\n');
}

describe('resolveSharedTurboCacheArgs', () => {
  it('forwards valid absolute ARCWARD_TURBO_CACHE_DIR normalized as --cache-dir=<dir>', () => {
    const res = resolveSharedTurboCacheArgs({
      ARCWARD_TURBO_CACHE_DIR: '  /tmp/arcward-shared-cache/  ',
    });
    expect(res.warning).toBeUndefined();
    expect(res.cacheDir).toBe('/tmp/arcward-shared-cache');
    expect(res.args).toEqual(['--cache-dir=/tmp/arcward-shared-cache']);
  });

  it('returns empty args with no warning when unset or whitespace', () => {
    expect(resolveSharedTurboCacheArgs({})).toEqual({ args: [] });
    expect(resolveSharedTurboCacheArgs({ ARCWARD_TURBO_CACHE_DIR: '   ' })).toEqual({ args: [] });
  });

  it('names the selected cache variable when the DAG cache path is invalid', () => {
    const res = resolveSharedTurboCacheArgs({
      ARCWARD_DAG_CACHE_DIR: 'relative/cache',
      ARCWARD_TURBO_CACHE_DIR: '/tmp/legacy-cache',
    });
    expect(res.args).toEqual([]);
    expect(res.warning).toBe(
      'ARCWARD_DAG_CACHE_DIR must be an absolute path; ignoring shared DAG cache.',
    );
  });

  it('ignores control characters and relative traversal paths with a warning', () => {
    const ctrl = resolveSharedTurboCacheArgs({
      ARCWARD_TURBO_CACHE_DIR: '/tmp/cache\nbad',
    });
    expect(ctrl.args).toEqual([]);
    expect(ctrl.warning).toBe(
      'ARCWARD_TURBO_CACHE_DIR contains control characters; ignoring shared DAG cache.',
    );

    const dotdot = resolveSharedTurboCacheArgs({
      ARCWARD_TURBO_CACHE_DIR: '/tmp/../escape-cache',
    });
    expect(dotdot.args).toEqual([]);
    expect(dotdot.warning).toBe(
      'ARCWARD_TURBO_CACHE_DIR contains relative traversal (..); ignoring shared DAG cache.',
    );

    const rel = resolveSharedTurboCacheArgs({
      ARCWARD_TURBO_CACHE_DIR: 'relative/cache',
    });
    expect(rel.args).toEqual([]);
    expect(rel.warning).toBe(
      'ARCWARD_TURBO_CACHE_DIR must be an absolute path; ignoring shared DAG cache.',
    );
  });
});

describe('planAffectedBrowserTests', () => {
  it('targets leaf browser tests (including transitive imports + ?raw shaders) and smoke tests', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);

    const webPlan = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/leaf/math.ts', 'docs/log/2026-12-12-leaf.md'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: root,
    });

    expect(webPlan.mode).toBe('targeted');
    expect(webPlan.affectedFiles).toEqual(['src/leaf/widget.browser.test.ts']);
    expect(webPlan.smokeFiles).toEqual([...(CORE_BROWSER_SMOKE_FILES['@arcward/web'] ?? [])]);
    expect(webPlan.vitestArgs).toEqual([
      '--project',
      'chromium-isolated',
      '--passWithNoTests',
      'src/app.browser.test.ts',
      'src/boot-message.browser.test.ts',
      'src/leaf/widget.browser.test.ts',
      'src/skeleton/minimal-hud.browser.test.ts',
    ]);
    expect(webPlan.copyVitestArgs).toEqual([
      '--config',
      'vitest.copy.config.ts',
      '--project',
      'chromium',
      '--passWithNoTests',
      'src/app.browser.test.ts',
    ]);

    const renderPlan = planAffectedBrowserTests({
      pkgName: '@arcward/render',
      pkgDir: 'packages/render',
      changedFiles: ['packages/render/src/glass-hud/tonemap.wgsl'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: root,
    });
    expect(renderPlan.mode).toBe('targeted');
    expect(renderPlan.affectedFiles).toEqual(['src/glass-hud/glass-hud-pass.browser.test.ts']);
    expect(renderPlan.smokeFiles).toEqual(['src/frame/renderer.browser.test.ts']);
  });

  it('runs only smoke tests when only Node-only tests change inside a leaf module', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);

    const plan = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/leaf/math.test.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: root,
    });

    expect(plan.mode).toBe('targeted');
    expect(plan.affectedFiles).toEqual([]);
    expect(plan.smokeFiles).toEqual([...(CORE_BROWSER_SMOKE_FILES['@arcward/web'] ?? [])]);
  });

  it('recognizes shared frond inputs even without a root change hint', () => {
    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/render',
        pkgDir: 'packages/render',
        changedFiles: ['assets/flora/fronds/manifest.json'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
      }),
    ).toMatchObject({ mode: 'full', reason: 'shared asset files changed' });
  });

  it('falls back conservatively to full suite for shared core, configs, assets, multi-package, --all, and --full-tests', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/src/skeleton/wire.ts'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/vite.config.ts'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['packages/core/src/index.ts', 'apps/web/src/leaf/widget.ts'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/render',
        pkgDir: 'packages/render',
        changedFiles: ['assets/models/pine.glb'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/src/leaf/widget.ts'],
        base: 'origin/main',
        all: true,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/src/leaf/widget.ts'],
        base: 'origin/main',
        all: false,
        fullTests: true,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/src/leaf/widget.ts'],
        base: 'origin/main',
        all: false,
        rootChanged: true,
        repoRoot: root,
      }).mode,
    ).toBe('full');

    expect(
      planAffectedBrowserTests({
        pkgName: '@arcward/web',
        pkgDir: 'apps/web',
        changedFiles: ['apps/web/src/untested/orphan.ts'],
        base: 'origin/main',
        all: false,
        rootChanged: false,
        repoRoot: root,
      }).mode,
    ).toBe('full');
  });

  it('handles missing smoke files gracefully without failing or dropping targeted tests', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);
    rmSync(join(root, 'apps/web/src/skeleton/minimal-hud.browser.test.ts'));
    rmSync(join(root, 'apps/web/src/app.browser.test.ts'));

    const partialSmoke = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/leaf/widget.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: root,
    });
    expect(partialSmoke.mode).toBe('targeted');
    expect(partialSmoke.smokeFiles).toEqual(['src/boot-message.browser.test.ts']);
    expect(partialSmoke.copyVitestArgs).toEqual([]);

    rmSync(join(root, 'apps/web/src/boot-message.browser.test.ts'));
    const noTestsLeft = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/leaf/math.test.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: root,
    });
    expect(noTestsLeft.mode).toBe('full');
  });

  it('resolves real repository leaf vs shared paths cleanly', () => {
    const renderLeaf = planAffectedBrowserTests({
      pkgName: '@arcward/render',
      pkgDir: 'packages/render',
      changedFiles: ['packages/render/src/glass-hud/glass-hud-pass.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: REPO_ROOT,
    });
    expect(renderLeaf.mode).toBe('targeted');
    expect(renderLeaf.affectedFiles).toContain('src/glass-hud/glass-hud-pass.browser.test.ts');
    expect(renderLeaf.smokeFiles).toEqual(['src/frame/renderer.browser.test.ts']);

    const webLeaf = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/day-gallery/gallery.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: REPO_ROOT,
    });
    expect(webLeaf.mode).toBe('targeted');
    expect(webLeaf.affectedFiles).toContain('src/day-gallery/day-gallery.browser.test.ts');
    expect(webLeaf.smokeFiles).toEqual([...(CORE_BROWSER_SMOKE_FILES['@arcward/web'] ?? [])]);

    const webShared = planAffectedBrowserTests({
      pkgName: '@arcward/web',
      pkgDir: 'apps/web',
      changedFiles: ['apps/web/src/skeleton/wire.ts'],
      base: 'origin/main',
      all: false,
      rootChanged: false,
      repoRoot: REPO_ROOT,
    });
    expect(webShared.mode).toBe('full');
  });

  it('isolates render in targeted, full, changed and workspace-wide schedules (#5307)', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);
    const opts = {
      browser: 'affected' as const,
      runAllBrowser: false,
      fullTests: false,
      base: 'origin/main',
      all: false,
      rootChanged: false,
      changedFiles: ['packages/render/src/glass-hud/tonemap.wgsl', 'apps/web/src/leaf/widget.ts'],
      changedBrowserNames: ['@arcward/render', '@arcward/web'],
      coreScope: ['--affected'],
      turboPrefix: ['exec', 'turbo', 'run'],
      cacheArgs: [],
      quiet: ['--continue'],
      repoRoot: root,
    };
    const targeted = buildPhase2bBrowserSchedule(opts).commands;
    expect(targeted.filter((c) => c.renderOnly)).toHaveLength(1);
    expect(targeted.find((c) => c.renderOnly)?.args).toContain(
      'src/glass-hud/glass-hud-pass.browser.test.ts',
    );
    for (const overrides of [
      { fullTests: true },
      { browser: 'changed' as const },
      { rootChanged: true },
    ]) {
      const commands = buildPhase2bBrowserSchedule({ ...opts, ...overrides }).commands;
      expect(commands).toHaveLength(2);
      expect(
        commands.find((c) => c.renderOnly)?.args.filter((a) => a.startsWith('--filter')),
      ).toEqual(['--filter=@arcward/render']);
      expect(
        commands.find((c) => !c.renderOnly)?.args.filter((a) => a.startsWith('--filter')),
      ).toEqual(['--filter=@arcward/web']);
    }
    for (const coreScope of [[], ['--affected']]) {
      const commands = buildPhase2bBrowserSchedule({
        ...opts,
        runAllBrowser: true,
        coreScope,
      }).commands;
      expect(commands).toHaveLength(2);
      for (const cmd of commands) {
        expect(cmd.args).toEqual([
          ...opts.turboPrefix,
          'test:browser',
          ...coreScope,
          cmd.renderOnly ? '--filter=@arcward/render' : '--filter=!@arcward/render',
          '--continue',
          '--concurrency=1',
        ]);
      }
    }
  });

  it('builds serialized Phase 2b schedules with cacheArgs for full runs and direct vitest for targeted runs', () => {
    const root = makeTempRepo();
    seedSyntheticWorkspace(root);

    const targeted = buildPhase2bBrowserSchedule({
      browser: 'affected',
      runAllBrowser: false,
      fullTests: false,
      base: 'origin/main',
      all: false,
      rootChanged: false,
      changedFiles: ['apps/web/src/leaf/widget.ts'],
      changedBrowserNames: ['@arcward/web'],
      coreScope: ['--affected'],
      turboPrefix: ['exec', 'turbo', 'run'],
      cacheArgs: ['--cache-dir=/tmp/shared-turbo'],
      quiet: ['--output-logs=new-only', '--continue'],
      repoRoot: root,
    });
    expect(targeted.logs).toHaveLength(1);
    expect(targeted.logs[0]).toContain('@arcward/web: targeted');
    expect(targeted.commands).toHaveLength(2);
    expect(targeted.commands[0]?.args.slice(0, 5)).toEqual([
      '--filter',
      '@arcward/web',
      'exec',
      'vitest',
      'run',
    ]);
    expect(targeted.commands[1]?.args).toContain('vitest.copy.config.ts');
    for (const command of targeted.commands) {
      expect(command.args).toContain('--reporter=default');
      expect(command.args).toContainEqual(
        expect.stringMatching(/^--reporter=.*browser-progress\.ts$/),
      );
    }

    const full = buildPhase2bBrowserSchedule({
      browser: 'affected',
      runAllBrowser: false,
      fullTests: true,
      base: 'origin/main',
      all: false,
      rootChanged: false,
      changedFiles: ['apps/web/src/leaf/widget.ts'],
      changedBrowserNames: ['@arcward/web'],
      coreScope: ['--affected'],
      turboPrefix: ['exec', 'turbo', 'run'],
      cacheArgs: ['--cache-dir=/tmp/shared-turbo'],
      quiet: ['--output-logs=new-only', '--continue'],
      repoRoot: root,
    });
    expect(full.commands).toHaveLength(1);
    expect(full.commands[0]?.args).toEqual([
      'exec',
      'turbo',
      'run',
      'test:browser',
      '--filter=@arcward/web',
      '--cache-dir=/tmp/shared-turbo',
      '--output-logs=new-only',
      '--continue',
      '--concurrency=1',
    ]);
  });
});
