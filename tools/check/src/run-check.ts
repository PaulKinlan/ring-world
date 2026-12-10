// `pnpm check`: the local merge gate every agent and contributor runs (decision 2026-12-10-agents-run-the-check).
//
// It does only what the change needs, as fast as possible:
//   1. Repo checks (`tools/check/src/cli.ts`) using a shared file snapshot;
//   2. Turbo DAG (`typecheck`, `lint`, `test:node`, `build`) for affected packages, followed by
//      serialized `test:browser` (`--concurrency=1`, #4620)
//      for packages whose own files changed (using one shared Playwright Chromium server when
//      available via `ARCWARD_BROWSER_WS_ENDPOINT`);
//   3. Writes a SHA-bound `.git/arcward-check-receipt.json` on pass so `.githooks/pre-push` and
//      `pnpm pr:merge <pr>` can verify the exact commit was checked.
//
//   pnpm check                 the gate
//   pnpm check --strict        also fail if working tree is dirty or origin/main is not merged
//   pnpm check --all           every package, every test (Node + Browser + Build)
//   pnpm check --browser=all   browser tests in every affected package
//   pnpm check --browser=none  Node tests + build only
//   pnpm check --no-build      skip build tasks during fast local iteration
//   pnpm check --no-shared-browser  disable shared Chromium server reuse
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RECEIPT_VERSION, readGitState, writeCheckReceipt } from './receipt.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKSPACE_DIRS = ['packages', 'apps', 'tools'];

// Exact root files whose edits can affect every package.
export const ROOT_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
  'biome.json',
  '.nvmrc',
] as const;

// Repo-wide asset/hook directories whose edits should trigger broad verification.
export const ROOT_INPUT_PREFIXES = ['assets/models/', 'assets/surfaces/', '.githooks/'] as const;

export type BrowserMode = 'changed' | 'all' | 'none';

function git(args: string[]): string | undefined {
  const r = spawnSync('git', args, { cwd: ROOT, encoding: 'utf8' });
  return r.status === 0 ? r.stdout.trim() : undefined;
}

/** Merge base with origin/main (or main); undefined means "test everything". */
export function findBase(): string | undefined {
  for (const ref of ['origin/main', 'main']) {
    const base = git(['merge-base', 'HEAD', ref]);
    if (base) return base;
  }
  return undefined;
}

/** True when any changed file is a root config or global asset input. */
export function isRootInputChanged(files: readonly string[]): boolean {
  for (const f of files) {
    if ((ROOT_INPUTS as readonly string[]).includes(f)) return true;
    for (const prefix of ROOT_INPUT_PREFIXES) {
      if (f.startsWith(prefix)) return true;
    }
  }
  return false;
}

/** Workspace package directories (e.g. packages/render) with files changed since base. */
export function changedPackageDirs(files: readonly string[]): string[] {
  const dirs = new Set<string>();
  for (const f of files) {
    const [top, name] = f.split('/');
    if (top && name && WORKSPACE_DIRS.includes(top)) dirs.add(`${top}/${name}`);
  }
  return [...dirs].sort();
}

function changedFiles(base: string): string[] {
  const committed = git(['diff', '--name-only', base]) ?? '';
  const untracked = git(['ls-files', '--others', '--exclude-standard']) ?? '';
  return [...committed.split('\n'), ...untracked.split('\n')].filter(Boolean);
}

interface PackageMeta {
  readonly name: string;
  readonly hasBrowserTest: boolean;
}

function readPackageMeta(dir: string): PackageMeta | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')) as {
      name?: unknown;
      scripts?: Record<string, unknown>;
    };
    if (typeof parsed.name !== 'string' || !parsed.name) return undefined;
    const scripts = parsed.scripts && typeof parsed.scripts === 'object' ? parsed.scripts : {};
    return {
      name: parsed.name,
      hasBrowserTest:
        typeof scripts['test:browser'] === 'string' && scripts['test:browser'].length > 0,
    };
  } catch {
    return undefined;
  }
}

export interface FileTime {
  pkg: string;
  file: string;
  seconds: number;
}

// Vitest's default reporter prints "✓ [|project|] src/x.test.ts (12 tests) 3456ms" per file;
// turbo prefixes each line with "<package>:test: " / "<package>:test:node: " / "<package>:test:browser: ".
const FILE_LINE =
  /^(\S+):test(?::(?:node|browser))?:\s+[✓❯×↓]\s+(?:\|[^|]+\|\s+|\S+\s+)?(\S+\.test\.ts)\s+\(\d+ tests?[^)]*\)\s+([\d.]+)(ms|s)\s*$/;

export function parseFileTimes(output: string): FileTime[] {
  const times: FileTime[] = [];
  for (const raw of output.split('\n')) {
    // biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colours
    const m = FILE_LINE.exec(raw.replace(/\x1b\[[0-9;]*m/g, ''));
    if (!m?.[1] || !m[2]) continue;
    const value = Number(m[3]);
    times.push({ pkg: m[1], file: m[2], seconds: m[4] === 'ms' ? value / 1000 : value });
  }
  return times;
}

function runStreaming(
  label: string,
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
): Promise<{ ok: boolean; output: string; seconds: number }> {
  const start = performance.now();
  console.log(`\n▶ ${label}`);
  return new Promise((resolve) => {
    const chunks: string[] = [];
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
    });
    child.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString('utf8');
      chunks.push(text);
      process.stdout.write(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      process.stderr.write(chunk);
    });
    child.on('error', (err) => {
      const seconds = (performance.now() - start) / 1000;
      console.error(`  ${label}: FAILED to spawn (${err.message})`);
      resolve({ ok: false, output: chunks.join(''), seconds });
    });
    child.on('close', (code) => {
      const seconds = (performance.now() - start) / 1000;
      const ok = code === 0;
      console.log(`  ${label}: ${ok ? 'passed' : 'FAILED'} in ${seconds.toFixed(1)} s`);
      resolve({ ok, output: chunks.join(''), seconds });
    });
  });
}

interface SharedBrowserHandle {
  readonly wsEndpoint: string;
  close(): Promise<void>;
}

/**
 * Starts one shared Playwright Chromium server (`ARCWARD_BROWSER_WS_ENDPOINT`) so multiple
 * workspace packages running `test:browser` reuse one browser + GPU process instead of
 * spawning Chromium per package. Gracefully returns `null` if unavailable (e.g. sandbox).
 */
async function startSharedBrowserServer(): Promise<SharedBrowserHandle | null> {
  if (process.env.ARCWARD_BROWSER_WS_ENDPOINT) {
    return null;
  }
  try {
    const pw = await import('playwright');
    const executablePath = process.env.ARCWARD_CHROMIUM?.trim();
    const args =
      process.platform === 'linux'
        ? ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=vulkan']
        : ['--enable-unsafe-webgpu'];
    const server = await pw.chromium.launchServer({
      // Bind IPv4 loopback explicitly: Playwright's default `::1` bind stalls Vitest browser
      // connect/openPage for 5–30 s per package on macOS.
      host: '127.0.0.1',
      headless: true,
      ...(executablePath
        ? { executablePath }
        : process.platform === 'darwin'
          ? { channel: 'chromium' as const }
          : {}),
      args,
    });
    const wsEndpoint = server.wsEndpoint();
    let closed = false;
    return {
      wsEndpoint,
      async close() {
        if (closed) return;
        closed = true;
        try {
          await server.close();
        } catch {
          // Best-effort browser server shutdown.
        }
      },
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.log(
      `  [shared-browser] skipped shared Chromium server (${msg.split('\n')[0] ?? 'unavailable'}); packages will launch directly.`,
    );
    return null;
  }
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const strict = args.includes('--strict');
  const noBuild = args.includes('--no-build');
  const noSharedBrowser = args.includes('--no-shared-browser');
  const browserArg = args.find((a) => a.startsWith('--browser='))?.split('=')[1];
  const browser: BrowserMode =
    browserArg === 'all' || browserArg === 'none' ? browserArg : all ? 'all' : 'changed';
  const start = performance.now();

  const gitState = readGitState(ROOT);
  if (gitState.dirty) {
    const msg = 'Working tree has uncommitted changes (receipt will be marked dirty).';
    if (strict) {
      console.error(`pnpm check --strict FAILED: ${msg}`);
      process.exit(1);
    }
    console.warn(`⚠ ${msg}`);
  }
  if (gitState.originMainSha && !gitState.originMainMerged) {
    const msg = `HEAD is behind origin/main (${gitState.originMainSha.slice(0, 8)}); merge origin/main before merging.`;
    if (strict) {
      console.error(`pnpm check --strict FAILED: ${msg}`);
      process.exit(1);
    }
    console.warn(`⚠ ${msg}`);
  }

  const base = all ? undefined : findBase();
  const env: NodeJS.ProcessEnv = base ? { TURBO_SCM_BASE: base } : {};
  if (!all && !base) console.log('No origin/main to compare with: checking everything.');

  const files = base ? changedFiles(base) : [];
  const rootChanged = base ? isRootInputChanged(files) : true;
  const changedMetas = base
    ? changedPackageDirs(files)
        .map(readPackageMeta)
        .filter((m): m is PackageMeta => !!m)
    : [];
  const changedBrowserSet = new Set(
    changedMetas.filter((m) => m.hasBrowserTest).map((m) => m.name),
  );
  if (
    base &&
    browser === 'changed' &&
    files.some((f) => f.startsWith('assets/models/') || f.startsWith('assets/surfaces/'))
  ) {
    changedBrowserSet.add('@arcward/render');
    changedBrowserSet.add('@arcward/web');
  }
  const changedBrowserNames = [...changedBrowserSet].sort();

  const runAllBrowser = browser === 'all' || (!base && browser !== 'none');
  const willRunBrowser = runAllBrowser || (browser === 'changed' && changedBrowserNames.length > 0);

  const turboPrefix = ['exec', 'turbo', 'run'];
  const quiet = ['--output-logs=new-only', '--continue'];
  // Each Vitest package spawns its own worker pool; capping Turbo package concurrency to
  // ~cores/4 (minimum 2, max 4) avoids 80+ concurrent Node forks oversubscribing the host.
  const dagConcurrency = String(Math.min(4, Math.max(2, Math.floor(availableParallelism() / 4))));
  const coreTasks = ['typecheck', 'lint', 'test:node', ...(noBuild ? [] : ['build'])];
  const recordedTasks = ['repo-checks', ...coreTasks, ...(willRunBrowser ? ['test:browser'] : [])];

  // Phase 1: fast repository static checks (~1-2 s with shared RepoSnapshot).
  const repoRes = await runStreaming('repo checks', 'node', ['tools/check/src/cli.ts']);
  let ok = repoRes.ok;

  // Phase 2: Node DAG first, then serialized browser tests against one shared Chromium server.
  let sharedBrowser: SharedBrowserHandle | null = null;
  const onSignal = () => {
    void sharedBrowser?.close().finally(() => process.exit(130));
  };

  const outputs: string[] = [];
  try {
    const coreScope = !base || rootChanged ? [] : ['--affected'];

    // Phase 2a: run the Node DAG (typecheck, lint, test:node, build) first so heavy Vitest
    // Node worker pools and Vite builds never CPU-starve Playwright browser Vite servers (#4620).
    const mainLabel =
      !base || rootChanged || all
        ? 'typecheck, lint, Node tests, and build (all packages)'
        : 'typecheck, lint, Node tests, and build (affected)';
    const mainRes = await runStreaming(
      mainLabel,
      'pnpm',
      [...turboPrefix, ...coreTasks, ...coreScope, ...quiet, `--concurrency=${dagConcurrency}`],
      env,
    );
    ok = mainRes.ok && ok;
    outputs.push(mainRes.output);

    // Phase 2b: run browser tests strictly one package at a time (`--concurrency=1`) so
    // `@arcward/render` and `@arcward/web` never contend on one Chromium GPU process (#4620).
    if (willRunBrowser) {
      if (!noSharedBrowser) {
        sharedBrowser = await startSharedBrowserServer();
        if (sharedBrowser) {
          process.once('SIGINT', onSignal);
          process.once('SIGTERM', onSignal);
        }
      }
      const existingNoProxy = process.env.NO_PROXY ?? process.env.no_proxy ?? '';
      const loopbackNoProxy = existingNoProxy
        ? `${existingNoProxy},127.0.0.1,localhost`
        : '127.0.0.1,localhost';
      const turboEnv: NodeJS.ProcessEnv = sharedBrowser
        ? {
            ...env,
            ARCWARD_BROWSER_WS_ENDPOINT: sharedBrowser.wsEndpoint,
            NO_PROXY: loopbackNoProxy,
            no_proxy: loopbackNoProxy,
          }
        : env;
      const browserFilters = runAllBrowser
        ? coreScope
        : changedBrowserNames.map((n) => `--filter=${n}`);
      const browserLabel = runAllBrowser
        ? 'browser tests (all affected)'
        : `browser tests (${changedBrowserNames.join(', ')})`;
      const browserRes = await runStreaming(
        browserLabel,
        'pnpm',
        [...turboPrefix, 'test:browser', ...browserFilters, ...quiet, '--concurrency=1'],
        turboEnv,
      );
      ok = browserRes.ok && ok;
      outputs.push(browserRes.output);
    }
  } finally {
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await sharedBrowser?.close();
  }

  const times = outputs.flatMap(parseFileTimes).sort((a, b) => b.seconds - a.seconds);
  if (times.length > 0) {
    console.log('\nSlowest test files this run (if you touch one, make it faster):');
    for (const t of times.slice(0, 8)) {
      console.log(`  ${t.seconds.toFixed(1)} s  ${t.pkg} ${t.file}`);
    }
  }

  const total = (performance.now() - start) / 1000;
  const finalState = readGitState(ROOT);
  const head = finalState.shortSha ?? 'unknown';

  if (ok && finalState.headSha && finalState.treeHash) {
    writeCheckReceipt(ROOT, {
      version: RECEIPT_VERSION,
      headSha: finalState.headSha,
      shortSha: head,
      treeHash: finalState.treeHash,
      originMainSha: finalState.originMainSha,
      originMainMerged: finalState.originMainMerged,
      dirty: finalState.dirty,
      mode: !base || all ? 'all' : 'affected',
      browser,
      tasks: recordedTasks,
      durationSec: Number(total.toFixed(2)),
      timestamp: new Date().toISOString(),
    });
  }

  console.log(`\npnpm check ${ok ? 'passed' : 'FAILED'} on ${head} in ${total.toFixed(0)} s`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}
