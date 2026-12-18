// `pnpm check`: the local merge gate every agent and contributor runs (decision 2026-12-10-agents-run-the-check).
//   1. Repo checks (`tools/check/src/cli.ts --skip-bundle-budget`) using a shared file snapshot;
//   2. Turbo DAG (`typecheck`, `lint`, `test:node`, `build`) + post-build `bundle-budget` ratchet (#5477),
//      followed by serialized `test:browser` (`--concurrency=1`, #4620) with shared Playwright Chromium;
//   3. Writes a SHA-bound `.git/arcward-check-receipt.json` on pass for pre-push / `pnpm pr:merge`.
//
//   pnpm check                 the gate (leaf-targeted browser tests + smoke by default)
//   pnpm check --strict        also fail if working tree is dirty or origin/main is not merged
//   pnpm check --all           every package, every test (Node + Browser + Build)
//   pnpm check --full-tests    force full-package browser suites for affected packages
//   pnpm check --browser=affected  targeted leaf browser tests + core smoke (default)
//   pnpm check --browser=changed   full-package browser tests for changed browser packages
//   pnpm check --browser=all   browser tests in every affected package
//   pnpm check --browser=none  Node tests + build only
//   pnpm check --no-build      skip build tasks during fast local iteration
//   pnpm check --no-shared-browser  disable shared Chromium server reuse
//   ARCWARD_TURBO_CACHE_DIR=/abs/dir  opt-in shared cross-worktree Turbo cache
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPhase2bBrowserSchedule, resolveSharedTurboCacheArgs } from './affected-tests.ts';
import { pruneBuildCaches } from './cache-prune.ts';
import {
  formatCheckSlotWaitStatus,
  isLowMemoryHost,
  resolveCheckNodeWorkers,
} from './check-budget.ts';
import {
  acquireCheckSlot,
  type CheckSlotLease,
  resolveCheckConcurrency,
  resolveCheckSlots,
} from './check-slots.ts';
import { withGvsStoreAccess } from './gvs-install.ts';
import { stripNonImportCode } from './imports.ts';
import { runPostBuildBundleBudget } from './ratchets/bundle-budget.ts';
import { RECEIPT_VERSION, readGitState, writeCheckReceipt } from './receipt.ts';
import { withRenderSlot } from './render-slot.ts';
import { type SharedBrowserHandle, startSharedBrowserServer } from './shared-browser.ts';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKSPACE_DIRS = ['packages', 'apps', 'tools'];

// Exact root files whose edits can affect every package.
export const ROOT_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'workspace-tasks.json',
  'tsconfig.base.json',
  'biome.json',
  '.nvmrc',
] as const;

// Repo-wide asset/hook directories whose edits should trigger broad verification.
export const ROOT_INPUT_PREFIXES = ['assets/models/', 'assets/surfaces/', '.githooks/'] as const;

export type BrowserMode = 'changed' | 'affected' | 'all' | 'none';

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
    const [top, name] = f.replace(/\\/g, '/').split('/');
    if (top && name && WORKSPACE_DIRS.includes(top)) dirs.add(`${top}/${name}`);
  }
  return [...dirs].sort();
}

const BROWSER_TEST_FILE_RE = /\.browser\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/i;
const VITEST_CONFIG_RE = /^vitest(?:\.[^/]+)?\.config\.[cm]?[jt]s$/i;
const CODE_OR_CONFIG_EXT_RE = /\.[cm]?[jt]sx?$/i;
const RELATIVE_SPEC_IMPORT_RE =
  /^[ \t]*(?:import|export)\b[^;'"=():]*?\bfrom\s*['"](\.[^'"]+)['"]|\bimport\s*\(\s*['"](\.[^'"]+)['"]\s*\)|^[ \t]*import[ \t]*['"](\.[^'"]+)['"]/gm;
const VITEST_RELATIVE_STRING_RE = /['"](\.[^'"]+)['"]/g;

function walkBrowserCheckSources(dirAbs: string, rootPkgAbs: string, out: string[]): void {
  if (!existsSync(dirAbs)) return;
  for (const entry of readdirSync(dirAbs, { withFileTypes: true })) {
    const name = entry.name;
    if (
      name === 'node_modules' ||
      name === 'dist' ||
      name === '.git' ||
      name === 'fixtures' ||
      name.startsWith('.vite')
    ) {
      continue;
    }
    const full = join(dirAbs, name);
    if (entry.isDirectory()) {
      walkBrowserCheckSources(full, rootPkgAbs, out);
      continue;
    }
    const rel = relative(rootPkgAbs, full).replace(/\\/g, '/');
    if (
      BROWSER_TEST_FILE_RE.test(rel) ||
      (!rel.includes('/') && VITEST_CONFIG_RE.test(name)) ||
      (CODE_OR_CONFIG_EXT_RE.test(name) && !TEST_FILE_RE.test(name))
    ) {
      out.push(full);
    }
  }
}

function addResolvedSpecTarget(
  pkgDirAbs: string,
  fromFileAbs: string,
  rawSpec: string,
  out: Set<string>,
): void {
  if (rawSpec.includes('*')) return;
  const q = rawSpec.search(/[?#]/);
  const cleanSpec = q >= 0 ? rawSpec.slice(0, q) : rawSpec;
  if (!cleanSpec) return;
  const resolved = resolve(dirname(fromFileAbs), cleanSpec);
  const rel = relative(pkgDirAbs, resolved).replace(/\\/g, '/');
  if (!rel || rel.startsWith('..')) return;
  out.add(rel);
  out.add(rel.replace(CODE_OR_CONFIG_EXT_RE, ''));
}

function stripConfigComments(src: string): string {
  let out = '';
  let i = 0;
  let quote = 0;
  while (i < src.length) {
    const ch = src.charCodeAt(i);
    if (quote !== 0) {
      out += src[i];
      if (ch === 0x5c && i + 1 < src.length) {
        out += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = 0;
      i++;
      continue;
    }
    if (ch === 0x27 || ch === 0x22 || ch === 0x60) {
      quote = ch;
      out += src[i];
      i++;
      continue;
    }
    if (ch === 0x2f && src.charCodeAt(i + 1) === 0x2f) {
      const nl = src.indexOf('\n', i + 2);
      if (nl === -1) break;
      out += '\n';
      i = nl + 1;
      continue;
    }
    if (ch === 0x2f && src.charCodeAt(i + 1) === 0x2a) {
      const end = src.indexOf('*/', i + 2);
      if (end === -1) break;
      out += ' ';
      i = end + 2;
      continue;
    }
    out += src[i];
    i++;
  }
  return out;
}

/**
 * Collects package-relative paths (exact and extension-stripped) referenced by any
 * `*.browser.test.*`, `vitest*.config.*`, or non-test source file inside `pkgDirAbs`.
 */
export function collectBrowserImportedFiles(pkgDirAbs: string): Set<string> {
  const imported = new Set<string>();
  const sources: string[] = [];
  walkBrowserCheckSources(pkgDirAbs, pkgDirAbs, sources);
  for (const fileAbs of sources) {
    let raw: string;
    try {
      raw = readFileSync(fileAbs, 'utf8');
    } catch {
      continue;
    }
    const relFromPkg = relative(pkgDirAbs, fileAbs).replace(/\\/g, '/');
    const isVitestConfig = !relFromPkg.includes('/') && VITEST_CONFIG_RE.test(relFromPkg);
    if (!isVitestConfig && !raw.includes('import') && !raw.includes('from')) continue;
    if (isVitestConfig) {
      const stripped = stripConfigComments(raw);
      for (const m of stripped.matchAll(VITEST_RELATIVE_STRING_RE)) {
        if (m[1]) addResolvedSpecTarget(pkgDirAbs, fileAbs, m[1], imported);
      }
      continue;
    }
    const stripped = stripNonImportCode(raw);
    for (const m of stripped.matchAll(RELATIVE_SPEC_IMPORT_RE)) {
      const spec = m[1] ?? m[2] ?? m[3];
      if (spec) addResolvedSpecTarget(pkgDirAbs, fileAbs, spec, imported);
    }
  }
  return imported;
}

/**
 * Workspace package directories that should run `test:browser` under `--browser=changed`.
 * Skips package-local `.md`/`.txt` docs and pure Node-only `*.test.*` files unless imported
 * by a browser test, `vitest*.config.*`, or non-test runtime source in the same package.
 */
export function changedBrowserPackageDirs(
  files: readonly string[],
  repoRoot: string = ROOT,
): string[] {
  const dirs = new Set<string>();
  const importedByPkg = new Map<string, Set<string>>();

  const getImported = (pkgDir: string): Set<string> => {
    let set = importedByPkg.get(pkgDir);
    if (!set) {
      set = collectBrowserImportedFiles(resolve(repoRoot, pkgDir));
      importedByPkg.set(pkgDir, set);
    }
    return set;
  };

  for (const rawFile of files) {
    const norm = rawFile.replace(/\\/g, '/');
    const parts = norm.split('/');
    const top = parts[0];
    const name = parts[1];
    if (!top || !name || parts.length < 3 || !WORKSPACE_DIRS.includes(top)) continue;
    const pkgDir = `${top}/${name}`;
    if (dirs.has(pkgDir)) continue;

    const relInPkg = parts.slice(2).join('/');
    const lower = relInPkg.toLowerCase();
    if (lower.endsWith('.md') || lower.endsWith('.txt')) continue;
    if (BROWSER_TEST_FILE_RE.test(relInPkg)) {
      dirs.add(pkgDir);
      continue;
    }
    if (TEST_FILE_RE.test(relInPkg)) {
      const imported = getImported(pkgDir);
      const stem = relInPkg.replace(CODE_OR_CONFIG_EXT_RE, '');
      if (imported.has(relInPkg) || imported.has(stem)) {
        dirs.add(pkgDir);
      }
      continue;
    }
    dirs.add(pkgDir);
  }
  return [...dirs].sort();
}

/**
 * Resolves package names requiring `test:browser` under `--browser=changed`, ignoring
 * pure Node-only unit test edits (not imported by browser/runtime/vitest files) and `.md`/`.txt`.
 */
export function resolveChangedBrowserNames(
  files: readonly string[],
  browser: BrowserMode,
  repoRoot: string = ROOT,
): string[] {
  if (browser !== 'changed') return [];
  const dirs = new Set(changedBrowserPackageDirs(files, repoRoot));
  if (files.some((f) => f.startsWith('assets/models/') || f.startsWith('assets/surfaces/'))) {
    dirs.add('packages/render');
    dirs.add('apps/web');
  }
  // Web's Vite tests use report-only CSP. Also exercise its bundle through the collector.
  if (dirs.has('apps/web')) dirs.add('apps/collector');
  const metas = [...dirs].map((dir) => readPackageMeta(dir, repoRoot));
  return metas.flatMap((m) => (m?.hasBrowserTest ? [m.name] : [])).sort();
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

function readPackageMeta(dir: string, repoRoot: string = ROOT): PackageMeta | undefined {
  try {
    const parsed = JSON.parse(readFileSync(join(repoRoot, dir, 'package.json'), 'utf8')) as {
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

// Allow testkit's five-minute browser slot wait plus connection and test startup.
// Vitest's in-page timeout cannot report back from a wedged renderer (#7167).
const BROWSER_SILENCE_MS = 8 * 60_000;

export function runStreaming(
  label: string,
  cmd: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = {},
  browserSignal?: AbortSignal,
): Promise<{ ok: boolean; output: string; seconds: number }> {
  const start = performance.now();
  console.log(`\n▶ ${label}`);
  return new Promise((resolve, reject) => {
    browserSignal?.throwIfAborted();
    const chunks: string[] = [];
    const grouped = !!browserSignal && process.platform !== 'win32';
    const child = spawn(cmd, args, {
      cwd: ROOT,
      env: { ...process.env, ...env },
      stdio: ['inherit', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      detached: grouped,
    });
    let watchdog: NodeJS.Timeout | undefined;
    const cleanup = () => {
      clearTimeout(watchdog);
      watchdog = undefined;
      browserSignal?.removeEventListener('abort', abort);
    };
    const stop = (reason: string) => {
      cleanup();
      // Stop the DAG/pnpm wrappers AND Vitest. The shared server belongs to
      // the parent session, which closes it in finally rather than reusing it.
      if (child.pid) {
        if (grouped) {
          try {
            process.kill(-child.pid, 'SIGKILL');
          } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== 'ESRCH') console.error(err);
          }
        } else {
          spawnSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], { timeout: 5000 });
        }
      }
      // A descendant holding a pipe open must not keep the gate waiting for close.
      child.stdout.destroy();
      child.stderr.destroy();
      child.unref();
      reject(new Error(`${label}: ${reason} (pid ${child.pid})`));
    };
    const abort = () => stop('aborted');
    if (browserSignal) {
      browserSignal.addEventListener('abort', abort, { once: true });
      watchdog = setTimeout(
        () => stop(`no output for ${BROWSER_SILENCE_MS / 1000} s`),
        BROWSER_SILENCE_MS,
      );
    }
    child.stdout?.on('data', (chunk: Buffer) => {
      watchdog?.refresh();
      const text = chunk.toString('utf8');
      chunks.push(text);
      process.stdout.write(text);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      watchdog?.refresh();
      process.stderr.write(chunk);
    });
    child.on('error', (err) => {
      cleanup();
      const seconds = (performance.now() - start) / 1000;
      console.error(`  ${label}: FAILED to spawn (${err.message})`);
      resolve({ ok: false, output: chunks.join(''), seconds });
    });
    child.on('close', (code) => {
      if (browserSignal && !watchdog) return;
      cleanup();
      const seconds = (performance.now() - start) / 1000;
      const ok = code === 0;
      console.log(`  ${label}: ${ok ? 'passed' : 'FAILED'} in ${seconds.toFixed(1)} s`);
      resolve({ ok, output: chunks.join(''), seconds });
    });
  });
}

/** Serial browser commands share a launch until admission actually has to wait. */
export function createBrowserSession(enabled: boolean, start = startSharedBrowserServer) {
  let launch: Promise<SharedBrowserHandle | null> | undefined;
  let closing: Promise<void> | undefined;
  const warm = () => {
    if (!enabled || process.env.ARCWARD_BROWSER_WS_ENDPOINT) return;
    launch ??= start().then(({ handle, skippedReason }) => {
      if (skippedReason) {
        console.log(
          `  [shared-browser] skipped shared Chromium server (${skippedReason}); packages will launch directly.`,
        );
      }
      return handle;
    });
    return launch;
  };
  // Signals and finally must await the same close, even mid-launch or mid-eviction.
  const close = async () => {
    if (launch) {
      closing = launch.then((handle) => handle?.close());
      launch = undefined;
    }
    await closing;
  };
  function run<T>(
    renderOnly: boolean,
    admission: Parameters<typeof withRenderSlot>[1],
    command: (env: NodeJS.ProcessEnv) => Promise<T>,
  ) {
    return withRenderSlot(renderOnly, { ...admission, onWait: close }, async (workers) => {
      const handle = await warm();
      if (admission.shouldAbort?.()) throw new Error('Aborted browser command');
      if (!handle) return command(workers);
      const existing = process.env.NO_PROXY ?? process.env.no_proxy;
      const loopback = existing ? `${existing},127.0.0.1,localhost` : '127.0.0.1,localhost';
      return command({
        ...workers,
        ARCWARD_BROWSER_WS_ENDPOINT: handle.wsEndpoint,
        NO_PROXY: loopback,
        no_proxy: loopback,
      });
    });
  }
  return { warm, close, run };
}

async function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const strict = args.includes('--strict');
  const noBuild = args.includes('--no-build');
  const noSharedBrowser = args.includes('--no-shared-browser');
  const fullTests = args.includes('--full-tests');
  const browserArg = args.find((a) => a.startsWith('--browser='))?.split('=')[1];
  const browser: BrowserMode =
    browserArg === 'all' ||
    browserArg === 'none' ||
    browserArg === 'changed' ||
    browserArg === 'affected'
      ? browserArg
      : all
        ? 'all'
        : fullTests
          ? 'changed'
          : 'affected';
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

  const sharedCache = resolveSharedTurboCacheArgs(process.env);
  if (sharedCache.warning) {
    console.warn(`⚠ ${sharedCache.warning}`);
  } else if (sharedCache.cacheDir) {
    console.log(`  [turbo-cache] using shared cache dir: ${sharedCache.cacheDir}`);
  }

  const base = all ? undefined : findBase();
  const env: NodeJS.ProcessEnv = base ? { ARCWARD_SCM_BASE: base, TURBO_SCM_BASE: base } : {};
  if (!all && !base) console.log('No origin/main to compare with: checking everything.');

  const files = base ? changedFiles(base) : [];
  const rootChanged = base ? isRootInputChanged(files) : true;
  const lookupBrowser: 'changed' | 'all' | 'none' = browser === 'affected' ? 'changed' : browser;
  const changedBrowserNames = base ? resolveChangedBrowserNames(files, lookupBrowser, ROOT) : [];

  const runAllBrowser = browser === 'all' || (!base && browser !== 'none');
  const willRunBrowser =
    runAllBrowser ||
    ((browser === 'changed' || browser === 'affected') && changedBrowserNames.length > 0);

  const dagPrefix = ['tools/check/src/dag/runner.ts', 'run'];
  const quiet = ['--output-logs=new-only', '--continue'];
  // Bound DAG package concurrency across active Phase 2a check slots and tighten defaults on
  // low-memory (<= 10 GiB) hosts so concurrent checks never saturate swap (#5389, #5752).
  const checkSlots = resolveCheckSlots();
  const dagConcurrency = String(resolveCheckConcurrency({ slots: checkSlots }));
  const nodeWorkers = resolveCheckNodeWorkers();
  if (isLowMemoryHost()) {
    console.log(
      `  [check-slots] low-memory host (<=10 GiB RAM): slots=${checkSlots}, concurrency=${dagConcurrency}${nodeWorkers ? `, node-workers=${nodeWorkers}` : ''}`,
    );
  }
  const coreTasks = ['typecheck', 'lint', 'test:node', ...(noBuild ? [] : ['build'])];
  const recordedTasks = ['repo-checks', ...coreTasks, ...(willRunBrowser ? ['test:browser'] : [])];

  // Phase 1: fast repository static checks (defer bundle-budget until after Phase 2a web:build, #5477).
  const cliArgs = ['tools/check/src/cli.ts', '--skip-bundle-budget'];
  const repoRes = await runStreaming('repo checks', 'node', cliArgs);
  let ok = repoRes.ok;

  // Phase 2: acquire cross-worktree Phase 2a slot, run Node DAG, release slot BEFORE Phase 2b
  // (`test:browser`) so check and browser locks can never nest or deadlock (#5389).
  let cancelled = false;
  let checkLease: CheckSlotLease | null = null;
  const session = createBrowserSession(willRunBrowser && !noSharedBrowser);
  const releaseCheckLease = () => {
    const lease = checkLease;
    checkLease = null;
    lease?.release();
  };
  const browserAbort = new AbortController();
  const onSignal = () => {
    cancelled = true;
    browserAbort.abort();
    releaseCheckLease();
    void session.close().finally(() => process.exit(130));
  };

  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  const admission = { shouldAbort: () => cancelled };
  const outputs: string[] = [];
  try {
    const coreScope = !base || rootChanged ? [] : ['--affected'];
    await withGvsStoreAccess(
      'read',
      {
        ...admission,
        onWait: () => console.log('  [gvs-lock] waiting for active worktree pnpm install...'),
      },
      async (gvsEnv) => {
        const phaseEnv: NodeJS.ProcessEnv = {
          ...env,
          ...gvsEnv,
          ...(nodeWorkers !== undefined ? { ARCWARD_NODE_WORKERS: String(nodeWorkers) } : {}),
        };
        let slotReady = false;
        // Wait outside the Phase 2a pool so a long render cannot exhaust its leases.
        await withRenderSlot(false, admission, async () => {
          try {
            checkLease = await acquireCheckSlot({
              slots: checkSlots,
              ...admission,
              onProgress: (info) => console.log(formatCheckSlotWaitStatus(info)),
            });
            slotReady = !cancelled;
            if (slotReady) {
              // Defer pre-warming the shared Playwright Chromium server until after the Phase 2a slot
              // is acquired so queued worktrees do not hold idle Chromium servers in memory (#5389).
              void session.warm();

              // Phase 2a: run the Node DAG (typecheck, lint, test:node, build) first so heavy Vitest
              // Node worker pools and Vite builds never CPU-starve Playwright browser Vite servers (#4620).
              const mainLabel =
                !base || rootChanged || all
                  ? 'typecheck, lint, Node tests, and build (all packages)'
                  : 'typecheck, lint, Node tests, and build (affected)';
              const mainRes = await runStreaming(
                mainLabel,
                'node',
                [
                  ...dagPrefix,
                  ...coreTasks,
                  ...coreScope,
                  ...sharedCache.args,
                  ...quiet,
                  `--concurrency=${dagConcurrency}`,
                ],
                phaseEnv,
              );
              ok = mainRes.ok && ok;
              outputs.push(mainRes.output);
              if (!runPostBuildBundleBudget(ROOT, mainRes.output, noBuild)) ok = false;
            }
          } finally {
            releaseCheckLease();
          }
        });

        // Phase 2b: run browser tests strictly one package at a time (`--concurrency=1`) so
        // `@arcward/render` and `@arcward/web` never contend on one Chromium GPU process (#4620).
        if (willRunBrowser && slotReady && !cancelled) {
          const schedule = buildPhase2bBrowserSchedule({
            browser,
            runAllBrowser,
            fullTests,
            base,
            all,
            rootChanged,
            changedFiles: files,
            changedBrowserNames,
            coreScope,
            turboPrefix: dagPrefix,
            cacheArgs: sharedCache.args,
            quiet,
            concurrencyFlag: '--concurrency=1',
            repoRoot: ROOT,
          });
          for (const line of schedule.logs) console.log(line);
          for (const cmd of schedule.commands) {
            if (cancelled) break;
            const browserRes = await session.run(cmd.renderOnly, admission, (browserEnv) =>
              runStreaming(
                cmd.label,
                cmd.cmd ?? 'pnpm',
                cmd.args,
                { ...phaseEnv, ...browserEnv },
                browserAbort.signal,
              ),
            );
            ok = browserRes.ok && ok;
            outputs.push(browserRes.output);
          }
        }
      },
    );
  } catch (err) {
    ok = false;
    console.error('  Package checks failed:', err);
  } finally {
    cancelled = true;
    releaseCheckLease();
    process.off('SIGINT', onSignal);
    process.off('SIGTERM', onSignal);
    await session.close();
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
      browser: browser === 'affected' ? 'changed' : browser,
      tasks: recordedTasks,
      durationSec: Number(total.toFixed(2)),
      timestamp: new Date().toISOString(),
    });
  }

  try {
    const pruned = pruneBuildCaches({ repoRoot: ROOT, sharedTurboCacheDir: sharedCache.cacheDir });
    if (pruned.totalDeletedFiles > 0) {
      const mib = (pruned.totalReclaimedBytes / (1024 * 1024)).toFixed(1);
      console.log(
        `  [cache-prune] reclaimed ${mib} MiB (${pruned.totalDeletedFiles} stale cache files)`,
      );
    }
  } catch (err) {
    console.warn(`  [cache-prune] skipped (${err instanceof Error ? err.message : String(err)})`);
  }

  console.log(`\npnpm check ${ok ? 'passed' : 'FAILED'} on ${head} in ${total.toFixed(0)} s`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  void main();
}
