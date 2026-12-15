import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { REPO_ROOT } from '../discover.ts';
import { buildAbComparisons, buildRankedBottlenecks, buildSubsystemSummaries } from './compare.ts';
import { discoverLogicSuites, parseVariantFilter } from './discover.ts';
import {
  matchesVariantFilter,
  mergeSuiteTasks,
  parseSuiteStdout,
  parseVitestBenchJson,
} from './parsers.ts';
import {
  type DiscoveredLogicSuite,
  LOGIC_LEDGER_VERSION,
  type LogicLedgerReport,
  type LogicSuiteOutcome,
  type LogicTaskResult,
} from './types.ts';

interface RunLogicBenchmarksOptions {
  readonly repoRoot?: string;
  readonly filter?: string;
  readonly variants?: readonly string[];
  readonly timeoutMs?: number;
  readonly now?: () => Date;
}

const DEFAULT_SUITE_TIMEOUT_MS = 180_000;
const MAX_CAPTURE_BYTES = 16 * 1024 * 1024;

function readGitShortSha(repoRoot: string): string {
  try {
    return execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return 'unknown';
  }
}

function buildChildEnv(
  suite: DiscoveredLogicSuite,
  variants: readonly string[],
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    ARCWARD_NODE_ONLY: '1',
    CI: process.env.CI ?? '1',
  };
  if (variants.length > 0) {
    env.ARCWARD_BENCH_VARIANTS = variants.join(',');
  }
  if (suite.needsVmModules) {
    const existing = env.NODE_OPTIONS ?? '';
    if (!existing.includes('--experimental-vm-modules')) {
      env.NODE_OPTIONS = existing
        ? `${existing} --experimental-vm-modules`
        : '--experimental-vm-modules';
    }
  }
  return env;
}

function resolveVitestCliPath(repoRoot: string): string | null {
  const direct = resolve(repoRoot, 'node_modules/vitest/vitest.mjs');
  return existsSync(direct) ? direct : null;
}

function spawnCaptured(
  cmd: string,
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv,
  timeoutMs: number,
): Promise<{
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
}> {
  return new Promise((resolvePromise) => {
    const child = spawn(cmd, args, {
      cwd,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const outChunks: Buffer[] = [];
    const errChunks: Buffer[] = [];
    let capturedBytes = 0;
    let timedOut = false;

    const pushChunk = (target: Buffer[], chunk: Buffer) => {
      if (capturedBytes >= MAX_CAPTURE_BYTES) return;
      target.push(chunk);
      capturedBytes += chunk.byteLength;
    };

    child.stdout.on('data', (chunk: Buffer) => pushChunk(outChunks, chunk));
    child.stderr.on('data', (chunk: Buffer) => pushChunk(errChunks, chunk));

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGTERM');
      setTimeout(() => child.kill('SIGKILL'), 2000).unref();
    }, timeoutMs);
    timer.unref();

    child.on('error', (err) => {
      clearTimeout(timer);
      resolvePromise({
        exitCode: 1,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: `${Buffer.concat(errChunks).toString('utf8')}\n${err.message}`.trim(),
        timedOut,
      });
    });

    child.on('close', (code) => {
      clearTimeout(timer);
      resolvePromise({
        exitCode: code ?? (timedOut ? 124 : 1),
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
        timedOut,
      });
    });
  });
}

/** Executes one discovered logic benchmark suite cleanly in an isolated child process. */
async function executeLogicSuite(
  suite: DiscoveredLogicSuite,
  options: {
    readonly repoRoot: string;
    readonly variants?: readonly string[];
    readonly timeoutMs?: number;
  },
): Promise<{
  readonly outcome: LogicSuiteOutcome;
  readonly tasks: readonly LogicTaskResult[];
}> {
  const startedAt = Date.now();
  const timeoutMs = options.timeoutMs ?? DEFAULT_SUITE_TIMEOUT_MS;
  const variants = options.variants ?? [];
  const env = buildChildEnv(suite, variants);
  const ctx = {
    suiteId: suite.suiteId,
    packageId: suite.packageId,
    packageName: suite.packageName,
  };

  if (suite.runnerKind === 'node-script') {
    const res = await spawnCaptured(
      process.execPath,
      [...(suite.needsVmModules ? ['--experimental-vm-modules'] : []), suite.absPath],
      suite.packageDir,
      env,
      timeoutMs,
    );
    const stdoutTasks = parseSuiteStdout(res.stdout, ctx).filter((t) =>
      matchesVariantFilter(t.variant, variants),
    );
    const parityFailures = stdoutTasks.filter((t) => !t.parityOk).length;
    const ok = res.exitCode === 0 && !res.timedOut && parityFailures === 0;
    return {
      outcome: {
        suiteId: suite.suiteId,
        packageId: suite.packageId,
        packageName: suite.packageName,
        runnerKind: suite.runnerKind,
        ok,
        durationMs: Math.max(0, Date.now() - startedAt),
        taskCount: stdoutTasks.length,
        parityFailures,
        ...(ok
          ? {}
          : {
              error: res.timedOut
                ? `timed out after ${timeoutMs}ms`
                : parityFailures > 0
                  ? `${parityFailures} parity failure(s)`
                  : res.stderr.trim() || `exited with code ${res.exitCode}`,
            }),
      },
      tasks: stdoutTasks,
    };
  }

  const tmpDir = mkdtempSync(join(tmpdir(), 'arcward-logic-bench-'));
  const jsonOut = join(tmpDir, 'vitest-bench.json');
  try {
    const vitestCli = resolveVitestCliPath(options.repoRoot);
    const vitestArgs = [
      'bench',
      '--run',
      suite.absPath,
      '--reporter=default',
      '--reporter=json',
      `--outputFile.json=${jsonOut}`,
      ...(suite.needsVmModules ? ['--execArgv=--experimental-vm-modules'] : []),
    ];
    const cmd = vitestCli ? process.execPath : 'pnpm';
    const cmdArgs = vitestCli ? [vitestCli, ...vitestArgs] : ['exec', 'vitest', ...vitestArgs];
    const res = await spawnCaptured(cmd, cmdArgs, suite.packageDir, env, timeoutMs);

    let vitestTasks: readonly LogicTaskResult[] = [];
    let parityFailures = 0;
    let jsonError: string | undefined;
    if (existsSync(jsonOut)) {
      try {
        const rawJson = JSON.parse(readFileSync(jsonOut, 'utf8')) as unknown;
        const parsed = parseVitestBenchJson(rawJson, ctx);
        vitestTasks = parsed.tasks;
        parityFailures = parsed.parityFailures;
      } catch (err) {
        jsonError = err instanceof Error ? err.message : String(err);
      }
    }

    const stdoutTasks = parseSuiteStdout(res.stdout, ctx);
    const mergedTasks = mergeSuiteTasks(vitestTasks, stdoutTasks).filter((t) =>
      matchesVariantFilter(t.variant, variants),
    );
    const ok = res.exitCode === 0 && !res.timedOut && !jsonError && parityFailures === 0;
    const errMsg = !ok
      ? res.timedOut
        ? `timed out after ${timeoutMs}ms`
        : (jsonError ?? (res.stderr.trim() || `exited with code ${res.exitCode}`))
      : undefined;

    return {
      outcome: {
        suiteId: suite.suiteId,
        packageId: suite.packageId,
        packageName: suite.packageName,
        runnerKind: suite.runnerKind,
        ok,
        durationMs: Math.max(0, Date.now() - startedAt),
        taskCount: mergedTasks.length,
        parityFailures,
        ...(errMsg ? { error: errMsg } : {}),
      },
      tasks: mergedTasks,
    };
  } finally {
    rmSync(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Discovers, executes, aggregates, and ranks all matching logic benchmark suites across
 * `packages/*`, `apps/*`, and `tools/*`.
 */
export async function runLogicBenchmarks(
  options: RunLogicBenchmarksOptions = {},
): Promise<LogicLedgerReport> {
  const repoRoot = resolve(options.repoRoot ?? REPO_ROOT);
  const variants = options.variants ? parseVariantFilter(options.variants.join(',')) : [];
  const suites = discoverLogicSuites(repoRoot, { filter: options.filter });
  const now = options.now ?? (() => new Date());

  const outcomes: LogicSuiteOutcome[] = [];
  const allTasks: LogicTaskResult[] = [];

  for (const suite of suites) {
    const res = await executeLogicSuite(suite, {
      repoRoot,
      variants,
      timeoutMs: options.timeoutMs,
    });
    outcomes.push(res.outcome);
    for (const t of res.tasks) allTasks.push(t);
  }

  const comparisons = buildAbComparisons(allTasks);
  const bottlenecks = buildRankedBottlenecks(allTasks);
  const subsystems = buildSubsystemSummaries(allTasks, comparisons);

  return {
    v: LOGIC_LEDGER_VERSION,
    generatedAt: now().toISOString(),
    commit: readGitShortSha(repoRoot),
    filter: options.filter?.trim() ? options.filter.trim() : null,
    variants,
    suites: outcomes,
    tasks: allTasks,
    comparisons,
    bottlenecks,
    subsystems,
  };
}
