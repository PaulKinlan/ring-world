// Opt-in disposable Node vs Vitest parity benchmark & blocker reporter (#6502).
// Usage: node tools/check/bench/dependency-parity/parity-bench.ts [--reps=5] [--json]
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { auditTestMigrationBlockers } from './blocker-audit.ts';

interface BenchmarkCase {
  readonly id: 'math' | 'timers-mocks' | 'import-transform';
  readonly label: string;
  readonly pkgDir: string;
  readonly relTestPath: string;
  readonly needsRawAndGlobHook: boolean;
}

interface SingleRunMetrics {
  readonly durationMs: number;
  readonly peakRssBytes: number;
  readonly exitCode: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
}

interface SeriesSummary {
  readonly reps: number;
  readonly medianMs: number;
  readonly p95Ms: number;
  readonly minMs: number;
  readonly maxMs: number;
  readonly medianPeakRssMiB: number;
  readonly maxPeakRssMiB: number;
  readonly passed: number;
  readonly failed: number;
  readonly skipped: number;
  readonly allZeroExit: boolean;
}

const CASES: readonly BenchmarkCase[] = [
  {
    id: 'math',
    label: 'Deterministic math (packages/detmath/src/basic.test.ts)',
    pkgDir: 'packages/detmath',
    relTestPath: 'src/basic.test.ts',
    needsRawAndGlobHook: false,
  },
  {
    id: 'timers-mocks',
    label: 'Timers & mocks (packages/obs/src/unclean-exit/watch.test.ts)',
    pkgDir: 'packages/obs',
    relTestPath: 'src/unclean-exit/watch.test.ts',
    needsRawAndGlobHook: false,
  },
  {
    id: 'import-transform',
    label:
      'Import transforms .wgsl?raw + import.meta.glob (packages/render/src/groundcover/season.test.ts)',
    pkgDir: 'packages/render',
    relTestPath: 'src/groundcover/season.test.ts',
    needsRawAndGlobHook: true,
  },
];

function percentile(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx] ?? 0;
}

function median(sorted: readonly number[]): number {
  if (sorted.length === 0) return 0;
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid] ?? 0;
  return ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

function summarizeSeries(runs: readonly SingleRunMetrics[]): SeriesSummary {
  const durations = runs.map((r) => r.durationMs).sort((a, b) => a - b);
  const rss = runs.map((r) => r.peakRssBytes / (1024 * 1024)).sort((a, b) => a - b);
  const last = runs[runs.length - 1];
  return {
    reps: runs.length,
    medianMs: Number(median(durations).toFixed(1)),
    p95Ms: Number(percentile(durations, 0.95).toFixed(1)),
    minMs: Number((durations[0] ?? 0).toFixed(1)),
    maxMs: Number((durations[durations.length - 1] ?? 0).toFixed(1)),
    medianPeakRssMiB: Number(median(rss).toFixed(2)),
    maxPeakRssMiB: Number((rss[rss.length - 1] ?? 0).toFixed(2)),
    passed: last?.passed ?? 0,
    failed: last?.failed ?? 0,
    skipped: last?.skipped ?? 0,
    allZeroExit: runs.every((r) => r.exitCode === 0),
  };
}

function parsePeakRssBytes(stderr: string, platform: string): number {
  if (platform === 'darwin') {
    const m = stderr.match(/(\d+)\s+maximum resident set size/i);
    return m?.[1] ? Number(m[1]) : 0;
  }
  const m = stderr.match(/Maximum resident set size \(kbytes\):\s*(\d+)/i);
  return m?.[1] ? Number(m[1]) * 1024 : 0;
}

const ANSI_ESC_RE = new RegExp(`${String.fromCharCode(0x1b)}\\[[0-9;]*m`, 'g');

function parseCounts(
  runner: 'vitest' | 'node',
  stdout: string,
): { passed: number; failed: number; skipped: number } {
  if (runner === 'vitest') {
    const clean = stdout.replace(ANSI_ESC_RE, '');
    const line = clean.match(/Tests\s+([^\n]+)/)?.[1] ?? '';
    const passed = Number(line.match(/(\d+)\s+passed/)?.[1] ?? 0);
    const failed = Number(line.match(/(\d+)\s+failed/)?.[1] ?? 0);
    const skipped = Number(line.match(/(\d+)\s+skipped/)?.[1] ?? 0);
    return { passed, failed, skipped };
  }
  const passed = Number(stdout.match(/ℹ\s+pass\s+(\d+)/)?.[1] ?? 0);
  const failed = Number(stdout.match(/ℹ\s+fail\s+(\d+)/)?.[1] ?? 0);
  const skipped = Number(stdout.match(/ℹ\s+skipped\s+(\d+)/)?.[1] ?? 0);
  return { passed, failed, skipped };
}

function runTimed(
  runner: 'vitest' | 'node',
  cmd: string,
  args: readonly string[],
  cwd: string,
  env: Record<string, string | undefined>,
): SingleRunMetrics {
  const useMacTime = process.platform === 'darwin' && existsSync('/usr/bin/time');
  const useLinuxTime = process.platform === 'linux' && existsSync('/usr/bin/time');
  const actualCmd = useMacTime || useLinuxTime ? '/usr/bin/time' : cmd;
  const actualArgs = useMacTime
    ? ['-l', cmd, ...args]
    : useLinuxTime
      ? ['-v', cmd, ...args]
      : [...args];

  const childEnv = { ...process.env, ...env };
  delete childEnv.NODE_TEST_CONTEXT;
  const t0 = process.hrtime.bigint();
  const res = spawnSync(actualCmd, actualArgs, {
    cwd,
    env: childEnv,
    encoding: 'utf8',
    maxBuffer: 16 * 1024 * 1024,
  });
  const t1 = process.hrtime.bigint();
  const durationMs = Number(t1 - t0) / 1e6;
  const stdout = res.stdout ?? '';
  const stderr = res.stderr ?? '';
  const peakRssBytes = parsePeakRssBytes(stderr, process.platform);
  const counts = parseCounts(runner, stdout);
  return {
    durationMs,
    peakRssBytes,
    exitCode: res.status ?? 1,
    ...counts,
  };
}

function runIntentionalFailureProbes(repoRoot: string, stageDir: string, loaderPath: string) {
  const nodeFailFile = join(stageDir, 'node-fail-canary.mjs');
  writeFileSync(
    nodeFailFile,
    `import { describe, expect, it } from 'vitest';
describe('intentional failure canary', () => {
  it('surfaces failure and exits nonzero', () => {
    expect(2 + 2).toBe(5);
  });
});
`,
  );
  const nodeProbe = runTimed(
    'node',
    'node',
    ['--import', loaderPath, '--test', nodeFailFile],
    repoRoot,
    { NODE_DISABLE_COMPILE_CACHE: '1' },
  );

  // Vitest canary: run inside packages/detmath against a disposable test file in repo/tmp?
  // Never write inside repo; use vitest --root or inline config pointing to stageDir!
  const vitestCfg = join(stageDir, 'vitest.canary.config.mjs');
  const vitestFailFile = join(stageDir, 'vitest-fail-canary.test.ts');
  writeFileSync(
    vitestFailFile,
    `import { describe, expect, it } from 'vitest';
describe('intentional failure canary', () => {
  it('surfaces failure and exits nonzero', () => {
    expect(2 + 2).toBe(5);
  });
});
`,
  );
  writeFileSync(
    vitestCfg,
    `export default { test: { pool: 'forks', maxWorkers: 1, isolate: false, include: ['vitest-fail-canary.test.ts'] } };\n`,
  );
  const vitestBin = join(repoRoot, 'node_modules', '.bin', 'vitest');
  const vitestProbe = runTimed(
    'vitest',
    vitestBin,
    ['run', '--config', vitestCfg, '--root', stageDir],
    repoRoot,
    { ARCWARD_EPHEMERAL_CACHE: '1', ARCWARD_VITEST_FS_CACHE: '0' },
  );

  return {
    vitest: {
      exitCode: vitestProbe.exitCode,
      passed: vitestProbe.passed,
      failed: vitestProbe.failed,
      nonzeroExit: vitestProbe.exitCode !== 0,
    },
    nodeTest: {
      exitCode: nodeProbe.exitCode,
      passed: nodeProbe.passed,
      failed: nodeProbe.failed,
      nonzeroExit: nodeProbe.exitCode !== 0,
    },
  };
}

function runUnsupportedTransformProbe(repoRoot: string, loaderPath: string) {
  const res = spawnSync(
    'node',
    ['--import', loaderPath, '--test', 'packages/render/src/groundcover/season.test.ts'],
    {
      cwd: repoRoot,
      env: {
        ...process.env,
        ARCWARD_NODE_PARITY_RAW: '0',
        NODE_DISABLE_COMPILE_CACHE: '1',
      },
      encoding: 'utf8',
    },
  );
  const combined = `${res.stdout ?? ''}\n${res.stderr ?? ''}`;
  const rawMatch = combined.match(/TypeError[^\n]+|SyntaxError[^\n]+/)?.[0] ?? 'failed';
  const errorMatch = rawMatch.replace(`${repoRoot}/`, '');
  return {
    file: 'packages/render/src/groundcover/season.test.ts',
    exitCode: res.status ?? 1,
    nonzeroExit: (res.status ?? 0) !== 0,
    errorSummary: errorMatch.trim(),
  };
}

function runAllBenchmarks(repoRoot: string, reps: number) {
  const stageDir = mkdtempSync(join(tmpdir(), 'arcward-parity-'));
  const loaderPath = join(repoRoot, 'tools/check/bench/dependency-parity/node-loader.mjs');
  const vitestBin = join(repoRoot, 'node_modules', '.bin', 'vitest');

  try {
    const warmVitestCache = join(stageDir, 'vitest-warm-cache');
    const warmNodeCache = join(stageDir, 'node-warm-cache');
    mkdirSync(warmVitestCache, { recursive: true });
    mkdirSync(warmNodeCache, { recursive: true });

    const caseResults = [];

    for (const c of CASES) {
      const pkgAbs = join(repoRoot, c.pkgDir);
      const testAbs = join(pkgAbs, c.relTestPath);
      const rawFlag = c.needsRawAndGlobHook ? '1' : '0';

      // Pre-warm both caches once before timed warm series.
      runTimed(
        'vitest',
        vitestBin,
        ['run', c.relTestPath, '--maxWorkers=1', '--no-file-parallelism'],
        pkgAbs,
        {
          ARCWARD_EPHEMERAL_CACHE: '0',
          ARCWARD_VITEST_FS_CACHE: '1',
          ARCWARD_CACHE_DIR: warmVitestCache,
        },
      );
      runTimed(
        'node',
        'node',
        ['--import', loaderPath, '--test', '--test-concurrency=1', testAbs],
        repoRoot,
        {
          ARCWARD_NODE_PARITY_RAW: rawFlag,
          NODE_COMPILE_CACHE: warmNodeCache,
        },
      );

      const coldVitestRuns: SingleRunMetrics[] = [];
      const coldNodeRuns: SingleRunMetrics[] = [];
      const warmVitestRuns: SingleRunMetrics[] = [];
      const warmNodeRuns: SingleRunMetrics[] = [];

      // Interleave cold/warm Vitest vs node:test to balance thermal/OS cache variance.
      for (let i = 0; i < reps; i++) {
        const freshCache = join(stageDir, `cold-vitest-${c.id}-${i}`);
        mkdirSync(freshCache, { recursive: true });
        coldVitestRuns.push(
          runTimed(
            'vitest',
            vitestBin,
            ['run', c.relTestPath, '--maxWorkers=1', '--no-file-parallelism'],
            pkgAbs,
            {
              ARCWARD_EPHEMERAL_CACHE: '1',
              ARCWARD_VITEST_FS_CACHE: '0',
              ARCWARD_CACHE_DIR: freshCache,
            },
          ),
        );
        coldNodeRuns.push(
          runTimed(
            'node',
            'node',
            ['--import', loaderPath, '--test', '--test-concurrency=1', testAbs],
            repoRoot,
            {
              ARCWARD_NODE_PARITY_RAW: rawFlag,
              NODE_DISABLE_COMPILE_CACHE: '1',
            },
          ),
        );
        warmVitestRuns.push(
          runTimed(
            'vitest',
            vitestBin,
            ['run', c.relTestPath, '--maxWorkers=1', '--no-file-parallelism'],
            pkgAbs,
            {
              ARCWARD_EPHEMERAL_CACHE: '0',
              ARCWARD_VITEST_FS_CACHE: '1',
              ARCWARD_CACHE_DIR: warmVitestCache,
            },
          ),
        );
        warmNodeRuns.push(
          runTimed(
            'node',
            'node',
            ['--import', loaderPath, '--test', '--test-concurrency=1', testAbs],
            repoRoot,
            {
              ARCWARD_NODE_PARITY_RAW: rawFlag,
              NODE_COMPILE_CACHE: warmNodeCache,
            },
          ),
        );
      }

      caseResults.push({
        id: c.id,
        label: c.label,
        vitest: {
          cold: summarizeSeries(coldVitestRuns),
          warm: summarizeSeries(warmVitestRuns),
        },
        nodeTest: {
          cold: summarizeSeries(coldNodeRuns),
          warm: summarizeSeries(warmNodeRuns),
        },
      });
    }

    const intentionalFailureCanaries = runIntentionalFailureProbes(repoRoot, stageDir, loaderPath);
    const unsupportedTransformProbe = runUnsupportedTransformProbe(repoRoot, loaderPath);
    const blockerAudit = auditTestMigrationBlockers(repoRoot);

    return {
      environment: {
        nodeVersion: process.version,
        platform: process.platform,
        arch: process.arch,
        reps,
        concurrency: 1,
      },
      cases: caseResults,
      intentionalFailureCanaries,
      unsupportedTransformProbe,
      blockerAudit,
    };
  } finally {
    rmSync(stageDir, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  const asJson = args.includes('--json');
  const repsArg = args.find((a) => a.startsWith('--reps='));
  const reps = Math.max(1, Number(repsArg?.slice('--reps='.length) ?? 5) || 5);
  const repoRoot = resolve(import.meta.dirname, '../../../..');
  const result = runAllBenchmarks(repoRoot, reps);

  if (asJson) {
    console.log(JSON.stringify(result, null, 2));
  } else {
    console.log(
      `Parity Benchmark (${result.environment.nodeVersion}, ${result.environment.platform}-${result.environment.arch}, reps=${reps}, concurrency=1):`,
    );
    for (const c of result.cases) {
      console.log(`\n- ${c.label}`);
      console.log(
        `  Vitest    cold: med=${c.vitest.cold.medianMs}ms p95=${c.vitest.cold.p95Ms}ms rss=${c.vitest.cold.medianPeakRssMiB}MiB (${c.vitest.cold.passed}/${c.vitest.cold.failed}/${c.vitest.cold.skipped})`,
      );
      console.log(
        `  node:test cold: med=${c.nodeTest.cold.medianMs}ms p95=${c.nodeTest.cold.p95Ms}ms rss=${c.nodeTest.cold.medianPeakRssMiB}MiB (${c.nodeTest.cold.passed}/${c.nodeTest.cold.failed}/${c.nodeTest.cold.skipped})`,
      );
      console.log(
        `  Vitest    warm: med=${c.vitest.warm.medianMs}ms p95=${c.vitest.warm.p95Ms}ms rss=${c.vitest.warm.medianPeakRssMiB}MiB`,
      );
      console.log(
        `  node:test warm: med=${c.nodeTest.warm.medianMs}ms p95=${c.nodeTest.warm.p95Ms}ms rss=${c.nodeTest.warm.medianPeakRssMiB}MiB`,
      );
    }
    console.log('\nCanaries:', JSON.stringify(result.intentionalFailureCanaries));
    console.log('Unsupported transform:', JSON.stringify(result.unsupportedTransformProbe));
  }
}
