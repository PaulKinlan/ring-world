// `pnpm check`: the merge gate every agent runs itself (decision 2026-12-10-agents-run-the-check).
//
// It does only what the change needs:
//   1. repo checks (layers, imports, determinism, ...) - a few seconds;
//   2. typecheck and lint of packages the branch affects;
//   3. tests of affected packages. Browser (Chromium/WebGPU) tests run only in packages whose
//      own files changed; packages that merely depend on a change run their Node tests.
// "Affected" is measured from the merge base with origin/main, never a stale local `main`.
// Turbo's cache skips any package whose inputs did not change since its last green run.
//
//   pnpm check                 the gate
//   pnpm check --all           every package, every test (what CI used to run on main)
//   pnpm check --browser=all   browser tests in every affected package
//   pnpm check --browser=none  Node tests only
//
// Slow test files: a test file not listed in slow-tests.json that takes over
// SLOW_FILE_LIMIT_S fails the check; the listed ones are printed so they get faster.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const SLOW_FILE_LIMIT_S = 20;
const ROOT = join(dirname(fileURLToPath(import.meta.url)), '../../..');
const WORKSPACE_DIRS = ['packages', 'apps', 'tools'];
// A change to one of these can affect every package, so every package's Node tests run.
const ROOT_INPUTS = [
  'package.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'turbo.json',
  'tsconfig.base.json',
  'biome.json',
  '.nvmrc',
];

type BrowserMode = 'changed' | 'all' | 'none';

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

function packageName(dir: string): string | undefined {
  try {
    return JSON.parse(readFileSync(join(ROOT, dir, 'package.json'), 'utf8')).name;
  } catch {
    return undefined;
  }
}

interface FileTime {
  pkg: string;
  file: string;
  seconds: number;
}

// Vitest's default reporter prints "✓ [project] src/x.test.ts (12 tests) 3456ms" per file;
// turbo prefixes each line with "<package>:test: ".
const FILE_LINE =
  /^(\S+):test:\s+[✓❯×↓]\s+(?:\S+\s+)?(\S+\.test\.ts)\s+\(\d+ tests?[^)]*\)\s+([\d.]+)(ms|s)\s*$/;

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

function run(label: string, cmd: string, args: string[], env: NodeJS.ProcessEnv = {}) {
  const start = performance.now();
  console.log(`\n▶ ${label}`);
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['inherit', 'pipe', 'inherit'],
    maxBuffer: 256 * 1024 * 1024,
  });
  process.stdout.write(r.stdout ?? '');
  const seconds = (performance.now() - start) / 1000;
  console.log(`  ${label}: ${r.status === 0 ? 'passed' : 'FAILED'} in ${seconds.toFixed(0)} s`);
  return { ok: r.status === 0, output: r.stdout ?? '' };
}

function main() {
  const args = process.argv.slice(2);
  const all = args.includes('--all');
  const browserArg = args.find((a) => a.startsWith('--browser='))?.split('=')[1];
  const browser: BrowserMode =
    browserArg === 'all' || browserArg === 'none' ? browserArg : all ? 'all' : 'changed';
  const start = performance.now();

  const base = all ? undefined : findBase();
  const env: NodeJS.ProcessEnv = base ? { TURBO_SCM_BASE: base } : {};
  if (!all && !base) console.log('No origin/main to compare with: checking everything.');
  const scope = base ? ['--affected'] : [];
  const turbo = ['exec', 'turbo', 'run'];
  const quiet = ['--output-logs=new-only'];

  let ok = run('repo checks', 'node', ['tools/check/src/cli.ts']).ok;
  ok =
    run('typecheck and lint', 'pnpm', [...turbo, 'typecheck', 'lint', ...scope, ...quiet], env)
      .ok && ok;

  const outputs: string[] = [];
  if (browser === 'all' || !base) {
    const nodeOnly = browser === 'none' ? { ARCWARD_NODE_ONLY: '1' } : {};
    const r = run('tests', 'pnpm', [...turbo, 'test', ...scope, ...quiet], { ...env, ...nodeOnly });
    ok = r.ok && ok;
    outputs.push(r.output);
  } else {
    // Browser tests where the code changed; Node tests in everything that depends on it.
    const files = changedFiles(base);
    const rootChanged = files.some((f) => ROOT_INPUTS.includes(f));
    const names =
      browser === 'changed'
        ? changedPackageDirs(files)
            .map(packageName)
            .filter((n): n is string => !!n)
        : [];
    if (names.length > 0) {
      const filters = names.map((n) => `--filter=${n}`);
      const r = run(
        'tests with browser (changed packages)',
        'pnpm',
        [...turbo, 'test', ...filters, ...quiet],
        env,
      );
      ok = r.ok && ok;
      outputs.push(r.output);
    }
    const exclude = names.map((n) => `--filter=!${n}`);
    const r = run(
      'Node tests (packages that depend on the change)',
      'pnpm',
      [
        ...turbo,
        'test',
        rootChanged ? '--filter=*' : `--filter=...[${base}]`,
        ...exclude,
        ...quiet,
      ],
      { ...env, ARCWARD_NODE_ONLY: '1' },
    );
    ok = r.ok && ok;
    outputs.push(r.output);
  }

  const allowed = new Set<string>(
    JSON.parse(readFileSync(join(ROOT, 'tools/check/slow-tests.json'), 'utf8')).files,
  );
  const times = outputs.flatMap(parseFileTimes).sort((a, b) => b.seconds - a.seconds);
  const tooSlow = times.filter(
    (t) => t.seconds > SLOW_FILE_LIMIT_S && !allowed.has(`${t.pkg}/${t.file}`),
  );
  if (times.length > 0) {
    console.log('\nSlowest test files this run:');
    for (const t of times.slice(0, 8))
      console.log(`  ${t.seconds.toFixed(1)} s  ${t.pkg} ${t.file}`);
  }
  for (const t of tooSlow) {
    console.error(
      `✗ ${t.pkg} ${t.file} took ${t.seconds.toFixed(1)} s (limit ${SLOW_FILE_LIMIT_S} s): make it faster or split it.`,
    );
  }
  ok = tooSlow.length === 0 && ok;

  const total = (performance.now() - start) / 1000;
  const head = git(['rev-parse', '--short', 'HEAD']);
  console.log(`\npnpm check ${ok ? 'passed' : 'FAILED'} on ${head} in ${total.toFixed(0)} s`);
  process.exit(ok ? 0 : 1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();
