import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { checkImports, stripNonImportCode } from './imports.ts';
import { formatCheckPassedComment, parseMergePrArgs } from './merge-pr.ts';
import {
  RECEIPT_VERSION,
  readCheckReceipt,
  readGitState,
  verifyCheckReceipt,
  writeCheckReceipt,
} from './receipt.ts';
import { isRootInputChanged, parseFileTimes } from './run-check.ts';
import { getActiveRepoSnapshot, withRepoSnapshot } from './snapshot.ts';
import { isDeletionOnlyPush } from './verify-receipt.ts';
import { GROUPS, readWorkspace } from './workspace.ts';

const REPO_ROOT = resolve(import.meta.dirname, '../../..');
const tempDirs: string[] = [];

function mkTmp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
});

function gitInitCommit(dir: string): void {
  const run = (args: string[]) => {
    const r = spawnSync('git', args, { cwd: dir, encoding: 'utf8' });
    if (r.status !== 0) {
      throw new Error(`git ${args.join(' ')} failed: ${r.stderr}`);
    }
  };
  run(['init']);
  run(['config', 'user.email', 'test@arcward.dev']);
  run(['config', 'user.name', 'Arcward Test']);
  writeFileSync(join(dir, 'README.md'), 'hello\n');
  run(['add', 'README.md']);
  run(['commit', '-m', 'init']);
}

describe('workspace-tasks.json & workspace script architecture', () => {
  type TaskDef = { inputs?: string[]; dependsOn?: string[]; env?: string[] };
  const readWorkspaceTasks = () =>
    JSON.parse(readFileSync(join(REPO_ROOT, 'workspace-tasks.json'), 'utf8')) as {
      tasks: Record<string, TaskDef>;
      packages: Record<string, Record<string, TaskDef>>;
    };

  it('scopes asset dependencies out of root tasks and onto asset-reading packages', () => {
    const manifest = readWorkspaceTasks();
    expect(existsSync(join(REPO_ROOT, 'turbo.json'))).toBe(false);
    expect(Object.keys(manifest.tasks)).toEqual(
      expect.arrayContaining(['typecheck', 'lint', 'test', 'test:node', 'test:browser', 'build']),
    );
    for (const task of Object.values(manifest.tasks)) {
      expect(task.inputs ?? []).not.toContain('$ROOT$/assets/surfaces/**');
      expect(task.inputs ?? []).not.toContain('$ROOT$/assets/models/**');
      expect(task.inputs ?? []).not.toContain('$ROOT$/assets/flora/fronds/**');
    }

    const fronds = '$ROOT$/assets/flora/fronds/**';
    for (const task of ['test', 'test:node']) {
      expect(manifest.packages['@arcward/tool-surfaces']?.[task]?.inputs).toContain(fronds);
    }
    const webTasks = manifest.packages['@arcward/web'];
    for (const task of ['test', 'test:node', 'test:browser', 'build']) {
      expect(webTasks?.[task]?.inputs).toContain(fronds);
      expect(webTasks?.[task]?.inputs).toEqual(
        expect.arrayContaining(['$ROOT$/assets/surfaces/**', '$ROOT$/assets/models/**']),
      );
    }

    const renderTasks = manifest.packages['@arcward/render'];
    for (const task of ['test', 'test:node', 'test:browser']) {
      expect(renderTasks?.[task]?.inputs).toContain(fronds);
      expect(renderTasks?.[task]?.inputs).toEqual(
        expect.arrayContaining(['$ROOT$/assets/surfaces/**', '$ROOT$/assets/models/**']),
      );
    }
  });

  it('hashes the Chromium selector for browser-capable tests, including the bench override', () => {
    const manifest = readWorkspaceTasks();
    expect(manifest.tasks.test?.env).toContain('ARCWARD_CHROMIUM');
    expect(manifest.tasks['test:browser']?.env).toContain('ARCWARD_CHROMIUM');
    expect(manifest.tasks['test:node']?.env ?? []).not.toContain('ARCWARD_CHROMIUM');
    expect(manifest.packages['@arcward/tool-bench']?.['test:browser']?.env).toEqual(
      expect.arrayContaining(['$EXTENDS$', 'ARCWARD_WEBGPU_SOFTWARE', 'VK_DRIVER_FILES']),
    );
  });

  it('closes all 8 package workspace-tasks.json false-cache-hit holes', () => {
    const { packages } = readWorkspaceTasks();

    expect(packages['@arcward/tool-models']?.['test:node']?.inputs).toContain('generate/**');
    expect(packages['@arcward/tool-bench']?.['test:node']?.inputs).toEqual(
      expect.arrayContaining(['visual/**', 'gpu-checks/**', 'scenes/**']),
    );
    expect(packages['@arcward/detmath']?.['test:node']?.inputs).toEqual(
      expect.arrayContaining(['wasm/**', 'test-support/**']),
    );
    expect(packages['@arcward/noise']?.['test:node']?.inputs).toContain('wasm/**');
    expect(packages['@arcward/collector']?.['test:node']?.inputs).toEqual(
      expect.arrayContaining(['scripts/**', 'wrangler.preview-migrations.jsonc']),
    );
    expect(packages['@arcward/collector']?.build?.dependsOn).toContain('@arcward/web#build');
    expect(packages['@arcward/web']?.['test:node']?.inputs).toEqual(
      expect.arrayContaining(['public/**', 'bench/**', 'dev/**']),
    );
    expect(packages['@arcward/tool-surfaces']?.['test:node']?.inputs).toContain(
      '$ROOT$/assets/surfaces/**',
    );
  });

  it('defines test:node across every tested workspace package and splits browser tests cleanly', () => {
    for (const group of GROUPS) {
      const pkgs = readWorkspace(REPO_ROOT).filter((p) => p.dir.startsWith(`${group}/`));
      for (const pkg of pkgs) {
        const pj = JSON.parse(readFileSync(join(REPO_ROOT, pkg.dir, 'package.json'), 'utf8')) as {
          scripts?: Record<string, string>;
        };
        if (pj.scripts?.test) {
          expect(pj.scripts['test:node'], `${pkg.dir} missing test:node`).toBeTruthy();
        }
        const vcPath = join(REPO_ROOT, pkg.dir, 'vitest.config.ts');
        if (existsSync(vcPath) && readFileSync(vcPath, 'utf8').includes('browserTest(')) {
          expect(pj.scripts?.['test:browser'], `${pkg.dir} missing test:browser`).toBeTruthy();
        }
      }
    }

    const benchPkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'tools/bench/package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(benchPkg.scripts['test:node']).toContain('--exclude visual/visual.test.ts');
    expect(benchPkg.scripts['test:browser']).toContain('visual/visual.test.ts');

    const tracePkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'tools/trace/package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(tracePkg.scripts['test:node']).toContain('--exclude src/record.test.ts');
    expect(tracePkg.scripts['test:browser']).toContain('src/record.test.ts');

    const collectorPkg = JSON.parse(
      readFileSync(join(REPO_ROOT, 'apps/collector/package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    expect(collectorPkg.scripts.build).toContain('collector-build.ts');
  });
});

describe('run-check root inputs & split-task timing parser', () => {
  it('treats shared asset libraries and .githooks as global root inputs', () => {
    expect(isRootInputChanged(['assets/flora/fronds/manifest.json'])).toBe(true);
    expect(isRootInputChanged(['assets/flora/fronds-other/manifest.json'])).toBe(false);
    expect(isRootInputChanged(['workspace-tasks.json'])).toBe(true);
    expect(isRootInputChanged(['assets/models/manifest.json'])).toBe(true);
    expect(isRootInputChanged(['assets/surfaces/1k/bc/rock.ktx2'])).toBe(true);
    expect(isRootInputChanged(['.githooks/pre-push'])).toBe(true);
    expect(isRootInputChanged(['packages/core/src/index.ts', 'docs/log/a.md'])).toBe(false);
  });

  it('parses file timings for test, test:node, and test:browser turbo prefixes', () => {
    const out = [
      '@arcward/web:test:node: ✓ |node| src/app.test.ts (12 tests) 1450ms',
      '@arcward/render:test:browser: ✓ |chromium-isolated| src/sky/pass.browser.test.ts (4 tests) 2.3s',
      '@arcward/sim:test: ✓ src/fly/fly.test.ts (8 tests) 310ms',
    ].join('\n');
    expect(parseFileTimes(out)).toEqual([
      { pkg: '@arcward/web', file: 'src/app.test.ts', seconds: 1.45 },
      { pkg: '@arcward/render', file: 'src/sky/pass.browser.test.ts', seconds: 2.3 },
      { pkg: '@arcward/sim', file: 'src/fly/fly.test.ts', seconds: 0.31 },
    ]);
  });
});

describe('check receipt, pre-push verification & merge-pr CLI', () => {
  it('writes and verifies SHA-bound check receipts and rejects dirty or stale commits', () => {
    const repo = mkTmp('arcward-receipt-');
    gitInitCommit(repo);
    const state = readGitState(repo);
    expect(state.headSha).toBeTruthy();
    expect(state.treeHash).toBeTruthy();
    expect(state.dirty).toBe(false);

    // No receipt yet -> fails verification.
    expect(verifyCheckReceipt(repo).ok).toBe(false);

    writeCheckReceipt(repo, {
      version: RECEIPT_VERSION,
      headSha: state.headSha as string,
      shortSha: state.shortSha as string,
      treeHash: state.treeHash as string,
      originMainSha: null,
      originMainMerged: true,
      dirty: false,
      mode: 'affected',
      browser: 'changed',
      tasks: ['repo-checks', 'typecheck', 'lint', 'test:node', 'build'],
      durationSec: 4.2,
      timestamp: new Date().toISOString(),
    });
    expect(readCheckReceipt(repo)?.headSha).toBe(state.headSha);
    expect(verifyCheckReceipt(repo).ok).toBe(true);

    // Dirtying working tree invalidates strict verification.
    writeFileSync(join(repo, 'README.md'), 'changed\n');
    const dirtyRes = verifyCheckReceipt(repo);
    expect(dirtyRes.ok).toBe(false);
    expect(dirtyRes.reasons.some((r) => r.includes('uncommitted changes'))).toBe(true);

    // Committing a new SHA invalidates the old commit's receipt.
    spawnSync('git', ['add', 'README.md'], { cwd: repo });
    spawnSync('git', ['commit', '-m', 'second'], { cwd: repo });
    const staleRes = verifyCheckReceipt(repo);
    expect(staleRes.ok).toBe(false);
    expect(staleRes.reasons.some((r) => r.includes('receipt is for commit'))).toBe(true);
  });

  it('detects branch-deletion-only pre-push inputs and parses merge-pr arguments', () => {
    expect(
      isDeletionOnlyPush(
        '(delete) 0000000000000000000000000000000000000000 refs/heads/old 1234567890abcdef1234567890abcdef12345678\n',
      ),
    ).toBe(true);
    expect(
      isDeletionOnlyPush(
        'refs/heads/feat 1234567890abcdef1234567890abcdef12345678 refs/heads/feat 0000000000000000000000000000000000000000\n',
      ),
    ).toBe(false);

    const parsed = parseMergePrArgs(['4601', '--dry-run', '--agent=[antigravity]']);
    expect('error' in parsed).toBe(false);
    if (!('error' in parsed)) {
      expect(parsed.prNumber).toBe(4601);
      expect(parsed.dryRun).toBe(true);
      expect(parsed.agentPrefix).toBe('[antigravity]');
    }
    expect('error' in parseMergePrArgs([])).toBe(true);
    expect('error' in parseMergePrArgs(['--bogus'])).toBe(true);

    const comment = formatCheckPassedComment(
      {
        version: RECEIPT_VERSION,
        headSha: 'abcdef1234567890',
        shortSha: 'abcdef12',
        treeHash: '111111',
        originMainSha: null,
        originMainMerged: true,
        dirty: false,
        mode: 'affected',
        browser: 'changed',
        tasks: ['repo-checks', 'typecheck', 'lint', 'test:node', 'build'],
        durationSec: 12.4,
        timestamp: '2026-12-10T00:00:00Z',
      },
      '[antigravity]',
    );
    expect(comment).toContain('[antigravity] pnpm check passed on abcdef12');
    expect(comment).toContain('mode=affected');
  });
});

describe('RepoSnapshot & O(N) import scanning', () => {
  it('restores active snapshot cleanly even if callback throws and avoids quadratic regex backtracking', () => {
    const dir = mkTmp('arcward-snap-');
    mkdirSync(join(dir, 'packages/demo/src'), { recursive: true });
    writeFileSync(
      join(dir, 'packages/demo/package.json'),
      JSON.stringify({ name: '@arcward/demo', dependencies: {} }),
    );
    const bigTemplate = `export const CSS = \`\n${'  .foo { color: red; }\n'.repeat(1200)}\`;\nimport { bad } from '@arcward/undeclared';\n`;
    writeFileSync(join(dir, 'packages/demo/src/index.ts'), bigTemplate);

    expect(getActiveRepoSnapshot()).toBeNull();
    expect(() =>
      withRepoSnapshot(dir, () => {
        expect(getActiveRepoSnapshot()).not.toBeNull();
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(getActiveRepoSnapshot()).toBeNull();

    const errors = withRepoSnapshot(dir, () => checkImports(dir, readWorkspace(dir)));
    expect(errors).toHaveLength(1);
    expect(errors[0]).toContain('@arcward/undeclared');
    expect(stripNonImportCode("export { a } from './b.ts';\nconst x = 'from';")).toContain(
      "from './b.ts'",
    );
  });
});

describe('run-check browser test serialization (#4620)', () => {
  it('runs browser tests with --concurrency=1 after the Node DAG instead of overlapping --concurrency=2', () => {
    const src = readFileSync(join(REPO_ROOT, 'tools/check/src/run-check.ts'), 'utf8');
    expect(src).toContain("'--concurrency=1'");
    expect(src).not.toContain("'--concurrency=2'");
    expect(src).not.toContain('Promise.all([');
  });
});
