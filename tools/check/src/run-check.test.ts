import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withRenderSlot } from './render-slot.ts';
import {
  changedBrowserPackageDirs,
  changedPackageDirs,
  collectBrowserImportedFiles,
  createBrowserSession,
  resolveChangedBrowserNames,
} from './run-check.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');

function withTempRepo(fn: (root: string) => void): void {
  const root = mkdtempSync(join(tmpdir(), 'arcward-run-check-'));
  try {
    fn(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function writeRepoFile(root: string, rel: string, contents: string): void {
  const abs = join(root, rel);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, contents, 'utf8');
}

describe('shared browser admission', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'arcward-browser-'));
    vi.stubEnv('ARCWARD_BROWSER_WS_ENDPOINT', undefined);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('leaves external endpoints inherited and disabled sharing untouched', async () => {
    const start = vi.fn(async () => ({ handle: null }));
    for (const enabled of [false, true]) {
      if (enabled) vi.stubEnv('ARCWARD_BROWSER_WS_ENDPOINT', 'ws://external');
      const session = createBrowserSession(enabled, start);
      session.warm();
      expect(await session.run(true, { dir }, async (env) => env)).toEqual({
        ARCWARD_BROWSER_WORKERS: '1',
      });
      await session.close();
    }
    expect(start).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    'drops idle Chromium on contention (renderOnly=%s)',
    async (renderOnly) => {
      vi.useFakeTimers();
      const closed: string[] = [];
      let launches = 0;
      const session = createBrowserSession(true, async () => {
        const wsEndpoint = `ws://${++launches}`;
        return {
          handle: {
            wsEndpoint,
            async close() {
              closed.push(wsEndpoint);
            },
          },
        };
      });
      const run = () =>
        session.run(renderOnly, { dir }, async (env) => env.ARCWARD_BROWSER_WS_ENDPOINT);
      try {
        session.warm();
        expect(launches).toBe(1);
        for (const n of [1, 2]) {
          // Block first at the gate, or (for render) draining an active peer.
          const pending = await withRenderSlot(!renderOnly, { dir }, async () => {
            const result = run();
            await vi.advanceTimersByTimeAsync(0);
            expect(closed).toContain(`ws://${n}`);
            expect(launches).toBe(n);
            return { result };
          });
          await vi.runOnlyPendingTimersAsync();
          expect(await pending.result).toBe(`ws://${n + 1}`);
          expect(await run()).toBe(`ws://${n + 1}`);
        }
      } finally {
        vi.useRealTimers();
        await session.close();
      }
      expect(closed).toEqual(['ws://1', 'ws://2', 'ws://3']);
    },
  );

  it('shares cancellation cleanup with a pending launch and never runs after abort', async () => {
    const close = vi.fn(async () => {});
    let cancelled = false;
    let cleanup: Promise<unknown> | undefined;
    const session = createBrowserSession(true, async () => {
      queueMicrotask(() => {
        cancelled = true;
        cleanup = Promise.all([session.close(), session.close()]);
      });
      return { handle: { wsEndpoint: 'ws://managed', close } };
    });
    const run = vi.fn(async () => {});
    const result = session.run(false, { dir, shouldAbort: () => cancelled }, run);
    await expect(result).rejects.toThrow(/abort/i);
    await cleanup;
    expect(run).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledTimes(1);
  });
});

describe('run-check smart browser filtering', () => {
  it('excludes package docs and pure Node-only test files from browser runs', () => {
    withTempRepo((root) => {
      writeRepoFile(
        root,
        'packages/render/package.json',
        JSON.stringify({
          name: '@arcward/render',
          scripts: { 'test:node': 'vitest', 'test:browser': 'vitest' },
        }),
      );
      writeRepoFile(root, 'packages/render/AGENTS.md', '# rules\n');
      writeRepoFile(root, 'packages/render/src/math.ts', 'export const one = 1;\n');
      writeRepoFile(
        root,
        'packages/render/src/math.test.ts',
        "import { one } from './math.ts';\nexport const two = one + 1;\n",
      );
      writeRepoFile(
        root,
        'packages/render/src/math.browser.test.ts',
        "// note: covered in math.test.ts\nimport { one } from './math.ts';\nvoid one;\n",
      );
      writeRepoFile(
        root,
        'packages/render/vitest.config.ts',
        "export default { nodeInclude: ['src/**/*.test.ts'], include: ['src/**/*.browser.test.ts'] };\n",
      );

      const nodeOnlyFiles = [
        'packages/render/AGENTS.md',
        'packages/render/README.txt',
        'packages/render/src/math.test.ts',
      ];
      expect(changedPackageDirs(nodeOnlyFiles)).toEqual(['packages/render']);
      expect(changedBrowserPackageDirs(nodeOnlyFiles, root)).toEqual([]);
      expect(resolveChangedBrowserNames(nodeOnlyFiles, 'changed', root)).toEqual([]);

      expect(
        resolveChangedBrowserNames(['packages/render/src/math.browser.test.ts'], 'changed', root),
      ).toEqual(['@arcward/render']);
      expect(resolveChangedBrowserNames(['packages/render/src/math.ts'], 'changed', root)).toEqual([
        '@arcward/render',
      ]);
      expect(resolveChangedBrowserNames(['packages/render/src/math.ts'], 'all', root)).toEqual([]);
      expect(resolveChangedBrowserNames(['packages/render/src/math.ts'], 'none', root)).toEqual([]);
    });
  });

  it('keeps test:browser enabled if a Node test file is actually imported by browser tests or vitest setup', () => {
    withTempRepo((root) => {
      writeRepoFile(
        root,
        'apps/web/package.json',
        JSON.stringify({
          name: '@arcward/web',
          scripts: { 'test:browser': 'vitest' },
        }),
      );
      writeRepoFile(root, 'apps/web/src/shared.test.ts', 'export const helper = 42;\n');
      writeRepoFile(root, 'apps/web/src/dyn.test.ts', 'export const dyn = 7;\n');
      writeRepoFile(root, 'apps/web/src/setup.test.ts', 'export const setup = true;\n');
      writeRepoFile(root, 'apps/web/src/unused.test.ts', 'export const unused = 0;\n');
      writeRepoFile(
        root,
        'apps/web/src/app.browser.test.ts',
        "import { helper } from './shared.test.ts';\nconst m = await import('./dyn.test');\nvoid helper;\nvoid m;\n",
      );
      writeRepoFile(
        root,
        'apps/web/vitest.copy.config.ts',
        "export default { setupFiles: ['./src/setup.test.ts'], include: ['src/app.browser.test.ts'] };\n",
      );

      const imported = collectBrowserImportedFiles(join(root, 'apps/web'));
      expect(imported.has('src/shared.test.ts')).toBe(true);
      expect(imported.has('src/dyn.test')).toBe(true);
      expect(imported.has('src/setup.test.ts')).toBe(true);
      expect(imported.has('src/unused.test.ts')).toBe(false);

      expect(resolveChangedBrowserNames(['apps/web/src/shared.test.ts'], 'changed', root)).toEqual([
        '@arcward/web',
      ]);
      expect(resolveChangedBrowserNames(['apps/web/src/dyn.test.ts'], 'changed', root)).toEqual([
        '@arcward/web',
      ]);
      expect(resolveChangedBrowserNames(['apps/web/src/setup.test.ts'], 'changed', root)).toEqual([
        '@arcward/web',
      ]);
      expect(resolveChangedBrowserNames(['apps/web/src/unused.test.ts'], 'changed', root)).toEqual(
        [],
      );
    });
  });

  it('checks enforced CSP for both web bundle and collector changes', () => {
    expect(
      resolveChangedBrowserNames(['apps/web/src/skeleton/speculation-rules.ts'], 'changed'),
    ).toEqual(['@arcward/collector', '@arcward/web']);
    expect(resolveChangedBrowserNames(['apps/collector/src/headers.ts'], 'changed')).toEqual([
      '@arcward/collector',
    ]);
  });

  it('retains asset triggers and does not treat real repo Node-only tests as browser inputs', () => {
    expect(
      resolveChangedBrowserNames(['assets/models/manifest.json'], 'changed', REPO_ROOT),
    ).toEqual(['@arcward/collector', '@arcward/render', '@arcward/web']);
    expect(
      resolveChangedBrowserNames(['assets/surfaces/1k/rock.ktx2'], 'changed', REPO_ROOT),
    ).toEqual(['@arcward/collector', '@arcward/render', '@arcward/web']);

    expect(
      resolveChangedBrowserNames(
        ['apps/web/src/flags/clean-view-coverage.test.ts', 'packages/render/AGENTS.md'],
        'changed',
        REPO_ROOT,
      ),
    ).toEqual([]);
    expect(
      resolveChangedBrowserNames(
        ['packages/render/src/shadows/cascade-part.test.ts'],
        'changed',
        REPO_ROOT,
      ),
    ).toEqual([]);
    expect(
      resolveChangedBrowserNames(
        ['packages/render/src/shadows/cascade-part.browser.test.ts'],
        'changed',
        REPO_ROOT,
      ),
    ).toEqual(['@arcward/render']);
  });

  it('pre-warms shared Chromium server before Phase 2a with cleanup in finally', () => {
    const src = readFileSync(join(REPO_ROOT, 'tools/check/src/run-check.ts'), 'utf8');
    const prewarmIdx = src.indexOf('void session.warm()');
    const mainIdx = src.indexOf('const mainRes = await runStreaming(');
    const cleanupIdx = src.indexOf('await session.close()');
    expect(prewarmIdx).toBeGreaterThan(-1);
    expect(mainIdx).toBeGreaterThan(prewarmIdx);
    expect(cleanupIdx).toBeGreaterThan(mainIdx);
  });

  it('acquires Phase 2a check slot before Chromium pre-warm, releases it before Phase 2b, and handles signals', () => {
    const src = readFileSync(join(REPO_ROOT, 'tools/check/src/run-check.ts'), 'utf8');
    const slotAcquireIdx = src.indexOf('checkLease = await acquireCheckSlot(');
    const prewarmIdx = src.indexOf('void session.warm()');
    const mainIdx = src.indexOf('const mainRes = await runStreaming(');
    const releaseBeforeBrowserIdx = src.indexOf('releaseCheckLease();', mainIdx);
    const phase2bIdx = src.indexOf('if (willRunBrowser && slotReady && !cancelled)');
    expect(slotAcquireIdx).toBeGreaterThan(-1);
    expect(prewarmIdx).toBeGreaterThan(slotAcquireIdx);
    expect(mainIdx).toBeGreaterThan(prewarmIdx);
    expect(releaseBeforeBrowserIdx).toBeGreaterThan(mainIdx);
    expect(phase2bIdx).toBeGreaterThan(releaseBeforeBrowserIdx);
    expect(src).toContain('resolveCheckConcurrency');
    expect(src).toContain("process.once('SIGINT', onSignal)");
    expect(src).toContain("process.once('SIGTERM', onSignal)");
  });

  it('wires resolveSharedTurboCacheArgs, buildPhase2bBrowserSchedule, and receipt browser mapping', () => {
    const src = readFileSync(join(REPO_ROOT, 'tools/check/src/run-check.ts'), 'utf8');
    expect(src).toContain('resolveSharedTurboCacheArgs(process.env)');
    expect(src).toContain('...sharedCache.args');
    expect(src).toContain('buildPhase2bBrowserSchedule({');
    expect(src).toContain("args.includes('--full-tests')");
    expect(src).toContain("browserArg === 'affected'");
    expect(src).toContain("browser: browser === 'affected' ? 'changed' : browser");
  });
});
