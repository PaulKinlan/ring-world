import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GVS_READER_HELD_ENV, withGvsStoreAccess } from '../gvs-install.ts';
import { didWebBuildSucceed } from '../ratchets/bundle-budget.ts';
import { parseFileTimes } from '../run-check.ts';
import {
  captureOutputManifest,
  computeTaskHash,
  createDagHashContext,
  DAG_CACHE_VERSION,
  DEFAULT_DAG_CACHE_MAX_BYTES,
  DEFAULT_DAG_CACHE_MIN_AGE_MS,
  evictDagCacheLru,
  isForceBypassEnv,
  matchGlob,
  readDagCacheReceipt,
  resolveDagCacheDir,
  verifyOutputManifest,
  writeDagCacheReceipt,
} from './cache.ts';
import {
  buildTaskDag,
  loadWorkspaceGraph,
  resolveAffectedPackages,
  resolveTaskRule,
  resolveUpstreamPackages,
  selectTargetPackages,
} from './graph.ts';
import { parseDagCliArgs, runDag, runDagCli } from './runner.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');
const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeJson(filePath: string, value: unknown): void {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
}

function writeText(filePath: string, text: string): void {
  mkdirSync(resolve(filePath, '..'), { recursive: true });
  writeFileSync(filePath, text, 'utf8');
}

function createSyntheticWorkspace(): string {
  const root = mkTmp('arcward-dag-ws-');
  writeText(join(root, 'pnpm-lock.yaml'), 'lockfileVersion: 9.0\n');
  writeText(join(root, 'tsconfig.base.json'), '{"compilerOptions":{}}\n');
  writeText(join(root, 'biome.json'), '{"linter":{}}\n');
  writeJson(join(root, 'turbo.json'), {
    tasks: {
      transit: { dependsOn: ['^transit'] },
      typecheck: {
        inputs: ['src/**', 'tsconfig.json', 'package.json', '$TURBO_ROOT$/tsconfig.base.json'],
        outputs: [],
        dependsOn: ['transit'],
      },
      build: {
        inputs: ['src/**', 'package.json'],
        outputs: ['dist/**'],
        dependsOn: ['transit'],
      },
      'test:node': {
        inputs: ['src/**', 'package.json'],
        outputs: [],
        dependsOn: ['transit'],
        env: ['ARCWARD_TEST_FLAG'],
      },
    },
  });

  // Layer 0: @arcward/core
  writeJson(join(root, 'packages/core/package.json'), {
    name: '@arcward/core',
    arcward: { layer: 0 },
    exports: './src/index.ts',
    scripts: { typecheck: 'echo tc', 'test:node': 'echo test' },
  });
  writeText(join(root, 'packages/core/src/index.ts'), 'export const CORE = 1;\n');

  // Layer 1: @arcward/sim -> @arcward/core
  writeJson(join(root, 'packages/sim/package.json'), {
    name: '@arcward/sim',
    arcward: { layer: 1 },
    exports: './src/index.ts',
    dependencies: { '@arcward/core': 'workspace:*' },
    scripts: { typecheck: 'echo tc', 'test:node': 'echo test' },
  });
  writeText(join(root, 'packages/sim/src/index.ts'), 'export const SIM = 2;\n');

  // Layer 6: @arcward/web -> @arcward/sim
  writeJson(join(root, 'apps/web/package.json'), {
    name: '@arcward/web',
    arcward: { layer: 6 },
    exports: './src/index.ts',
    dependencies: { '@arcward/sim': 'workspace:*' },
    scripts: { typecheck: 'echo tc', build: 'echo build', 'test:node': 'echo test' },
  });
  writeText(join(root, 'apps/web/src/index.ts'), 'export const WEB = 3;\n');

  // Layer 7: @arcward/collector -> @arcward/core, explicit build dep on @arcward/web#build
  writeJson(join(root, 'apps/collector/package.json'), {
    name: '@arcward/collector',
    arcward: { layer: 7 },
    exports: './src/index.ts',
    dependencies: { '@arcward/core': 'workspace:*' },
    scripts: { typecheck: 'echo tc', build: 'echo build', 'test:node': 'echo test' },
  });
  writeJson(join(root, 'apps/collector/turbo.json'), {
    extends: ['//'],
    tasks: {
      build: {
        inputs: ['src/**', 'package.json'],
        outputs: [],
        dependsOn: ['transit', '@arcward/web#build'],
      },
    },
  });
  writeText(join(root, 'apps/collector/src/index.ts'), 'export const COLLECTOR = 4;\n');

  return root;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

describe('DAG workspace graph, topological sort, cycles, and affected selection (#5694)', () => {
  it('orders explicit cross-package edges (@arcward/web#build before @arcward/collector#build) and rejects cycles', () => {
    const root = createSyntheticWorkspace();
    const graph = loadWorkspaceGraph(root);

    // Selecting only @arcward/collector build must automatically pull in @arcward/web#build first.
    const nodes = buildTaskDag(graph, ['build'], new Set(['@arcward/collector']));
    expect(nodes.map((n) => n.id)).toEqual(['@arcward/web#build', '@arcward/collector#build']);
    expect(resolveUpstreamPackages(graph, '@arcward/web')).toEqual([
      '@arcward/core',
      '@arcward/sim',
    ]);

    // Introduce a cycle: @arcward/web#build -> @arcward/collector#build -> @arcward/web#build.
    writeJson(join(root, 'apps/web/turbo.json'), {
      extends: ['//'],
      tasks: {
        build: { dependsOn: ['@arcward/collector#build'] },
      },
    });
    const cyclicGraph = loadWorkspaceGraph(root);
    expect(() => buildTaskDag(cyclicGraph, ['build'], new Set(['@arcward/collector']))).toThrow(
      /cycle detected/i,
    );
  });

  it('expands affected packages transitively across reverse deps and honors --filter selectors', () => {
    const root = createSyntheticWorkspace();
    const graph = loadWorkspaceGraph(root);

    // Changing core affects core, sim, web, and collector.
    expect([...resolveAffectedPackages(graph, ['packages/core/src/index.ts'])].sort()).toEqual([
      '@arcward/collector',
      '@arcward/core',
      '@arcward/sim',
      '@arcward/web',
    ]);

    // Changing sim affects sim and web, NOT core or collector.
    expect([...resolveAffectedPackages(graph, ['packages/sim/src/index.ts'])].sort()).toEqual([
      '@arcward/sim',
      '@arcward/web',
    ]);

    // Changing global root config or assets affects every package.
    expect(resolveAffectedPackages(graph, ['assets/flora/fronds/manifest.json'])).toEqual(
      resolveAffectedPackages(graph, ['assets/models/manifest.json']),
    );
    expect([...resolveAffectedPackages(graph, ['tsconfig.base.json'])].sort()).toEqual([
      '@arcward/collector',
      '@arcward/core',
      '@arcward/sim',
      '@arcward/web',
    ]);
    expect([...resolveAffectedPackages(graph, ['assets/models/manifest.json'])].sort()).toEqual([
      '@arcward/collector',
      '@arcward/core',
      '@arcward/sim',
      '@arcward/web',
    ]);

    // Filter include, exclude, and ...[base] SCM filter.
    const filtered = selectTargetPackages(graph, {
      filters: ['...[origin/main]', '!@arcward/web'],
      listChanged: () => ['packages/sim/src/index.ts'],
    });
    expect([...filtered]).toEqual(['@arcward/sim']);
  });

  it('parses turbo-compatible CLI flags cleanly', () => {
    const parsed = parseDagCliArgs(
      [
        'run',
        'typecheck',
        'test:node',
        '--affected',
        '--filter=!@arcward/render',
        '--concurrency=3',
        '--continue',
        '--output-logs=new-only',
        '--cache-dir=/tmp/custom-dag',
      ],
      { TURBO_FORCE: 'true' },
    );
    expect(parsed.tasks).toEqual(['typecheck', 'test:node']);
    expect(parsed.affected).toBe(true);
    expect(parsed.filters).toEqual(['!@arcward/render']);
    expect(parsed.concurrency).toBe(3);
    expect(parsed.continueOnError).toBe(true);
    expect(parsed.outputLogs).toBe('new-only');
    expect(parsed.cacheDir).toBe('/tmp/custom-dag');
    expect(parsed.force).toBe(true);
    expect(isForceBypassEnv({ ARCWARD_DAG_FORCE: '1' })).toBe(true);
    expect(isForceBypassEnv({})).toBe(false);
  });
});

describe('DAG content-hash cache, output validation, and bounded LRU eviction (#5694)', () => {
  it('validates external cache dir paths and matches globs accurately', () => {
    const fallback = resolve('/tmp/dag-fallback');
    expect(
      resolveDagCacheDir({ ARCWARD_DAG_CACHE_DIR: '/var/cache/dag/' }, undefined, fallback),
    ).toBe(resolve('/var/cache/dag'));
    expect(
      resolveDagCacheDir({ ARCWARD_TURBO_CACHE_DIR: '/var/cache/turbo' }, undefined, fallback),
    ).toBe(resolve('/var/cache/turbo'));
    expect(resolveDagCacheDir({ ARCWARD_CACHE_DIR: '/var/cache/arc' }, undefined, fallback)).toBe(
      resolve('/var/cache/arc/dag'),
    );
    expect(resolveDagCacheDir({ ARCWARD_DAG_CACHE_DIR: '../escape' }, undefined, fallback)).toBe(
      join(fallback, 'arcward-cache', 'dag'),
    );
    expect(
      resolveDagCacheDir({}, undefined, undefined, 'darwin').startsWith('/tmp/arcward-cache-'),
    ).toBe(true);

    expect(matchGlob('src/a/b/c.ts', 'src/**')).toBe(true);
    expect(matchGlob('vitest.config.ts', '*.config.ts')).toBe(true);
    expect(matchGlob('nested/vitest.config.ts', '*.config.ts')).toBe(false);
    expect(matchGlob('tsconfig.node.json', 'tsconfig*.json')).toBe(true);
  });

  it('invalidates hashes on source, upstream transit, and declared env edits, ignoring undeclared env', () => {
    const root = createSyntheticWorkspace();
    const graph = loadWorkspaceGraph(root);
    const webNode = buildTaskDag(graph, ['test:node'], new Set(['@arcward/web']))[0];
    if (!webNode) throw new Error('expected web node');

    const h1 = computeTaskHash(
      graph,
      webNode,
      createDagHashContext(root, { ARCWARD_TEST_FLAG: 'a' }),
    );
    const hSame = computeTaskHash(
      graph,
      webNode,
      createDagHashContext(root, { ARCWARD_TEST_FLAG: 'a', UNRELATED_ENV: 'xyz' }),
    );
    expect(hSame).toBe(h1);

    // Declared env var change invalidates hash.
    const hEnv = computeTaskHash(
      graph,
      webNode,
      createDagHashContext(root, { ARCWARD_TEST_FLAG: 'b' }),
    );
    expect(hEnv).not.toBe(h1);

    // Upstream workspace package source change invalidates downstream transit hash.
    writeText(join(root, 'packages/core/src/index.ts'), 'export const CORE = 999;\n');
    const hUp = computeTaskHash(
      graph,
      webNode,
      createDagHashContext(root, { ARCWARD_TEST_FLAG: 'a' }),
    );
    expect(hUp).not.toBe(h1);
  });

  it('never tarballs dist/** and requires local dist/index.html match before accepting a build cache hit', () => {
    const root = createSyntheticWorkspace();
    const cacheDir = mkTmp('arcward-dag-cache-');
    const webAbs = join(root, 'apps/web');
    const distHtml = join(webAbs, 'dist/index.html');
    writeText(distHtml, '<!doctype html><script src="/assets/boot.js"></script>\n');
    writeText(join(webAbs, 'dist/assets/boot.js'), 'console.log("boot");\n');

    const manifest = captureOutputManifest(webAbs, ['dist/**']);
    if (!manifest) throw new Error('expected output manifest');
    expect(manifest.fileCount).toBe(2);
    expect(manifest.anchorRel).toBe('dist/index.html');
    expect(verifyOutputManifest(webAbs, manifest)).toBe(true);

    writeDagCacheReceipt(cacheDir, {
      version: DAG_CACHE_VERSION,
      hash: 'abc123',
      pkg: '@arcward/web',
      task: 'build',
      timestamp: new Date().toISOString(),
      durationMs: 50,
      outputManifest: manifest,
      logTail: 'built ok',
    });

    // Receipt stored as compact JSON only — zero tarballs or dist copies in cacheDir.
    const cacheEntries = readdirSync(cacheDir);
    expect(cacheEntries).toEqual(['abc123.json']);
    expect(readDagCacheReceipt(cacheDir, 'abc123', webAbs, true)).toBeDefined();

    // Deleting dist/ in a fresh worktree forces a cache miss.
    rmSync(join(webAbs, 'dist'), { recursive: true, force: true });
    expect(readDagCacheReceipt(cacheDir, 'abc123', webAbs, true)).toBeUndefined();
  });

  it('evicts oldest receipts first to <= maxBytes, protects recent files & symlinks', () => {
    const cacheDir = mkTmp('arcward-dag-lru-');
    const outside = mkTmp('arcward-dag-outside-');
    const now = 2_000_000_000_000;
    const oldMs = now - DEFAULT_DAG_CACHE_MIN_AGE_MS - 60_000;

    const put = (name: string, size: number, mt: number) => {
      const p = join(cacheDir, name);
      writeFileSync(p, Buffer.alloc(size, 0x78));
      utimesSync(p, mt / 1000, mt / 1000);
      return p;
    };

    const f1 = put('1.json', 1000, oldMs - 20_000);
    const f2 = put('2.json', 1000, oldMs - 10_000);
    const fRecent = put('3.json', 1000, now - 30_000);
    const protectedTarget = join(outside, 'keep.txt');
    writeFileSync(protectedTarget, 'keep');
    symlinkSync(protectedTarget, join(cacheDir, 'sym.json'));

    expect(DEFAULT_DAG_CACHE_MAX_BYTES).toBe(1024 * 1024 * 1024);
    const res = evictDagCacheLru({ cacheDir, maxBytes: 1500, nowMs: now });
    expect(res.deletedFiles).toBe(2);
    expect(res.skippedRecentFiles).toBe(1);
    expect(res.afterBytes).toBe(1000);
    expect(existsSync(f1)).toBe(false);
    expect(existsSync(f2)).toBe(false);
    expect(existsSync(fRecent)).toBe(true);
    expect(existsSync(protectedTarget)).toBe(true);
  });
});

describe('DAG runner execution, concurrency, cache hits, and run-check compatibility (#5694)', () => {
  it('enforces bounded concurrency, respects dependency order, caches hits, honors TURBO_FORCE, and matches parseFileTimes/didWebBuildSucceed', async () => {
    const root = createSyntheticWorkspace();
    const cacheDir = mkTmp('arcward-dag-run-cache-');
    const order: string[] = [];
    let active = 0;
    let maxActive = 0;

    const runOnce = (extra: { force?: boolean; env?: Record<string, string> } = {}) =>
      runDag({
        root,
        tasks: ['build', 'test:node'],
        concurrency: 2,
        cacheDir,
        env: {},
        outputLogs: 'full',
        writeStdout: () => {},
        writeStderr: () => {},
        ...extra,
        executeTask: async (node, onLine) => {
          active++;
          maxActive = Math.max(maxActive, active);
          order.push(node.id);
          await new Promise((r) => setTimeout(r, 15));
          if (node.id === '@arcward/web#build') {
            writeText(join(root, 'apps/web/dist/index.html'), '<!doctype html>\n');
            onLine('dist/index.html built', false);
          } else if (node.task === 'test:node') {
            onLine('✓ |node| src/index.test.ts (3 tests) 120ms', false);
          }
          active--;
          return {
            ok: true,
            output: node.task === 'test:node' ? '✓ |node| src/index.test.ts (3 tests) 120ms' : 'ok',
            durationMs: 15,
          };
        },
      });

    // Cold run executes all 6 tasks, bounded to concurrency <= 2, web#build before collector#build.
    const cold = await runOnce();
    expect(cold.ok).toBe(true);
    expect(cold.total).toBe(6);
    expect(cold.cached).toBe(0);
    expect(maxActive).toBeLessThanOrEqual(2);
    expect(order.indexOf('@arcward/web#build')).toBeLessThan(
      order.indexOf('@arcward/collector#build'),
    );
    expect(didWebBuildSucceed(cold.output)).toBe(true);
    expect(parseFileTimes(cold.output)).toContainEqual({
      pkg: '@arcward/web',
      file: 'src/index.test.ts',
      seconds: 0.12,
    });

    // Warm run gets 6/6 cache hits with 0 executions.
    order.length = 0;
    const warm = await runOnce();
    expect(warm.ok).toBe(true);
    expect(warm.cached).toBe(6);
    expect(order).toEqual([]);
    expect(didWebBuildSucceed(warm.output)).toBe(true);

    // TURBO_FORCE=true bypasses cache and re-executes all 6 tasks.
    const forced = await runOnce({ env: { TURBO_FORCE: 'true' } });
    expect(forced.ok).toBe(true);
    expect(forced.cached).toBe(0);
    expect(order.length).toBe(6);

    // --continue aggregates failures and emits `<pkg>#<task>` marker that didWebBuildSucceed rejects.
    // runStreaming captures only stdout; the failure marker goes to stderr (#7355).
    let stdout = '';
    const failedRun = await runDag({
      root,
      tasks: ['build'],
      continueOnError: true,
      force: true,
      cacheDir,
      writeStdout: (text) => {
        stdout += text;
      },
      writeStderr: () => {},
      executeTask: async (node) => ({
        ok: node.id !== '@arcward/web#build',
        output: '',
        durationMs: 1,
      }),
    });
    expect(failedRun.ok).toBe(false);
    expect(failedRun.failed).toEqual(['@arcward/web#build']);
    expect(didWebBuildSucceed(stdout)).toBe(false);
    expect(didWebBuildSucceed(failedRun.output)).toBe(false);
  });

  it('maintains 100% parity with live repository workspace-tasks.json across all 29 packages', () => {
    const graph = loadWorkspaceGraph(REPO_ROOT);
    expect(graph.packages.length).toBeGreaterThanOrEqual(28);
    expect(existsSync(join(REPO_ROOT, 'turbo.json'))).toBe(false);

    // All 4 core tasks form an acyclic DAG across the entire live repository.
    const allNames = new Set(graph.packages.map((p) => p.name));
    const coreDag = buildTaskDag(graph, ['typecheck', 'lint', 'test:node', 'build'], allNames);
    const ids = coreDag.map((n) => n.id);
    expect(ids.indexOf('@arcward/web#build')).toBeLessThan(ids.indexOf('@arcward/collector#build'));

    // Verify all 8 false-cache-hit contracts from workspace-tasks.json are faithfully loaded.
    expect(resolveTaskRule(graph, '@arcward/tool-models', 'test:node').inputs).toContain(
      'generate/**',
    );
    expect(resolveTaskRule(graph, '@arcward/tool-bench', 'test:node').inputs).toEqual(
      expect.arrayContaining(['visual/**', 'gpu-checks/**', 'scenes/**']),
    );
    expect(resolveTaskRule(graph, '@arcward/tool-bench', 'test:browser').env).toEqual(
      expect.arrayContaining(['ARCWARD_CHROMIUM', 'ARCWARD_WEBGPU_SOFTWARE', 'VK_DRIVER_FILES']),
    );
    expect(resolveTaskRule(graph, '@arcward/detmath', 'test:node').inputs).toEqual(
      expect.arrayContaining(['wasm/**', 'test-support/**']),
    );
    expect(resolveTaskRule(graph, '@arcward/noise', 'test:node').inputs).toContain('wasm/**');
    expect(resolveTaskRule(graph, '@arcward/render', 'test:node').inputs).toEqual(
      expect.arrayContaining(['$ROOT$/assets/surfaces/**', '$ROOT$/assets/models/**']),
    );
    expect(resolveTaskRule(graph, '@arcward/collector', 'test:node').inputs).toEqual(
      expect.arrayContaining(['scripts/**', 'wrangler.preview-migrations.jsonc']),
    );
    expect(resolveTaskRule(graph, '@arcward/collector', 'build').dependsOn).toContain(
      '@arcward/web#build',
    );
    expect(resolveTaskRule(graph, '@arcward/web', 'test:node').inputs).toEqual(
      expect.arrayContaining(['public/**', 'bench/**', 'dev/**', '*.config.test.ts']),
    );
    expect(resolveTaskRule(graph, '@arcward/tool-surfaces', 'test:node').inputs).toContain(
      '$ROOT$/assets/surfaces/**',
    );

    // Ensure workspace-tasks.json exists and every default task is loaded.
    const rawTasks = JSON.parse(readFileSync(join(REPO_ROOT, 'workspace-tasks.json'), 'utf8')) as {
      tasks: Record<string, unknown>;
    };
    for (const key of Object.keys(rawTasks.tasks)) {
      expect(graph.defaultTasks.has(key)).toBe(true);
    }
  });

  it('guards standalone CLI invocations (pnpm test* / build) with a GVS reader lease (#6206)', async () => {
    const slotDir = mkdtempSync(join(tmpdir(), 'dag-gvs-cli-'));
    try {
      const seenEnvs: Record<string, string | undefined>[] = [];
      const seenLocks: string[][] = [];
      const timeline: string[] = [];
      let cliPromise: Promise<number> | undefined;

      await withGvsStoreAccess('write', { dir: slotDir, waitTimeoutMs: 0, env: {} }, async () => {
        cliPromise = runDagCli(
          ['run', 'test:browser', '--filter=@arcward/web'],
          { ARCWARD_CHECK_SLOT_DIR: slotDir },
          REPO_ROOT,
          async (opts) => {
            timeline.push('dag:exec');
            seenEnvs.push(opts.env ?? {});
            seenLocks.push(readdirSync(slotDir));
            return {
              ok: true,
              total: 1,
              succeeded: 1,
              cached: 0,
              failed: [],
              durationMs: 1,
              output: '',
            };
          },
        );
        await new Promise((r) => setTimeout(r, 120));
        timeline.push('writer:done');
      });

      expect(await cliPromise).toBe(0);
      expect(timeline).toEqual(['writer:done', 'dag:exec']);
      expect(seenEnvs[0]?.[GVS_READER_HELD_ENV]).toBe('1');
      expect(seenLocks[0]?.some((f) => /^gvs-reader-[a-f0-9]+-0\.lock$/.test(f))).toBe(true);
      expect(readdirSync(slotDir)).toEqual([]);

      expect(await runDagCli(['run'], {}, REPO_ROOT)).toBe(2);
    } finally {
      rmSync(slotDir, { recursive: true, force: true });
    }
  });
});
