import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../discover.ts';
import { parseLogicCliArgs, runLogicCli } from './cli.ts';
import {
  buildAbComparisons,
  buildRankedBottlenecks,
  buildSubsystemSummaries,
  compareLogicReports,
  validateLogicLedger,
} from './compare.ts';
import { discoverLogicSuites, parseVariantFilter } from './discover.ts';
import { formatLogicRunSummary, formatSuiteDiscoveryList } from './format.ts';
import {
  extractVariantAndBenchmark,
  matchesVariantFilter,
  mergeSuiteTasks,
  parseSuiteStdout,
  parseVitestBenchJson,
} from './parsers.ts';
import { LOGIC_LEDGER_VERSION, type LogicLedgerReport, type LogicTaskResult } from './types.ts';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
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

function makeTask(
  overrides: Partial<LogicTaskResult> & { readonly benchmark: string },
): LogicTaskResult {
  const p50Us = overrides.p50Us ?? 10;
  const suiteId = overrides.suiteId ?? 'packages/detmath/src/wasm-compare.bench.ts';
  const variant = overrides.variant ?? 'pure-ts';
  return {
    id: overrides.id ?? `${suiteId}::${overrides.benchmark}::${variant}`,
    suiteId,
    packageId: overrides.packageId ?? 'packages/detmath',
    packageName: overrides.packageName ?? '@arcward/detmath',
    group: overrides.group ?? overrides.benchmark,
    benchmark: overrides.benchmark,
    rawName: overrides.rawName ?? `${overrides.benchmark} (${variant})`,
    variant,
    sourceFormat: overrides.sourceFormat ?? 'vitest-json',
    p50Us,
    p95Us: overrides.p95Us ?? p50Us * 1.2,
    meanUs: overrides.meanUs ?? p50Us,
    iqrLoUs: overrides.iqrLoUs ?? p50Us * 0.9,
    iqrHiUs: overrides.iqrHiUs ?? p50Us * 1.1,
    opsPerSec: overrides.opsPerSec ?? (p50Us > 0 ? 1_000_000 / p50Us : 0),
    samplesCount: overrides.samplesCount ?? 50,
    parityOk: overrides.parityOk ?? true,
    ...(overrides.lifecycle ? { lifecycle: overrides.lifecycle } : {}),
  };
}

describe('logic benchmark discovery', () => {
  it('discovers all workspace *.bench.ts suites while excluding browser-only suites', () => {
    const all = discoverLogicSuites(REPO_ROOT);
    const packages = new Set(all.map((s) => s.packageId));
    expect(packages.size).toBeGreaterThanOrEqual(18);
    expect(all.length).toBeGreaterThanOrEqual(30);
    expect(all.some((s) => s.suiteId.endsWith('.bench.browser.ts'))).toBe(false);
    expect(
      all.some(
        (s) => s.suiteId === 'packages/noise/src/noise.bench.ts' && s.runnerKind === 'node-script',
      ),
    ).toBe(true);
    expect(
      all.some(
        (s) => s.suiteId === 'packages/rng/src/rng.bench.ts' && s.runnerKind === 'node-script',
      ),
    ).toBe(true);
    expect(
      all.some(
        (s) =>
          s.suiteId === 'packages/detmath/src/wasm-compare.bench.ts' &&
          s.runnerKind === 'vitest-bench',
      ),
    ).toBe(true);
    expect(all.some((s) => s.packageId === 'apps/web' && s.needsVmModules)).toBe(true);
    expect(
      all.some(
        (s) =>
          s.suiteId === 'tools/models/src/sculpt/sculpt.bench.ts' &&
          s.packageId === 'tools/models' &&
          s.packageName === '@arcward/tool-models' &&
          s.runnerKind === 'node-script',
      ),
    ).toBe(true);
  });

  it('filters suites by package name, comma list, or wildcard glob', () => {
    const pair = discoverLogicSuites(REPO_ROOT, { filter: 'detmath,ringspec' });
    expect(pair.length).toBeGreaterThanOrEqual(4);
    expect(
      pair.every((s) => s.packageId === 'packages/detmath' || s.packageId === 'packages/ringspec'),
    ).toBe(true);

    const glob = discoverLogicSuites(REPO_ROOT, { filter: '*lifecycle*' });
    expect(glob.some((s) => s.suiteId === 'packages/noise/src/lifecycle.bench.ts')).toBe(true);
    expect(glob.some((s) => s.suiteId === 'packages/ringspec/src/ringspec.bench.ts')).toBe(false);

    const sculpt = discoverLogicSuites(REPO_ROOT, { filter: 'sculpt' });
    expect(sculpt.map((s) => s.suiteId)).toEqual(['tools/models/src/sculpt/sculpt.bench.ts']);
  });

  it('discovers tools/* suites in a synthetic workspace and ignores browser-only tool suites', () => {
    const workspace = makeTempDir('arcward-logic-tools-');
    const toolDir = join(workspace, 'tools', 'demo-tool');
    mkdirSync(join(toolDir, 'src'), { recursive: true });
    writeFileSync(join(toolDir, 'package.json'), JSON.stringify({ name: '@arcward/tool-demo' }));
    writeFileSync(join(toolDir, 'src', 'fast.bench.ts'), 'console.log("ok");\n');
    writeFileSync(join(toolDir, 'src', 'gpu.bench.browser.ts'), 'console.log("skip");\n');

    const found = discoverLogicSuites(workspace);
    expect(found).toHaveLength(1);
    expect(found[0]?.suiteId).toBe('tools/demo-tool/src/fast.bench.ts');
    expect(found[0]?.packageId).toBe('tools/demo-tool');
    expect(found[0]?.packageName).toBe('@arcward/tool-demo');
    expect(found[0]?.runnerKind).toBe('node-script');
  });

  it('normalizes --variants tokens and aliases ts/wasm families', () => {
    const variants = parseVariantFilter('pure-ts, wasm batch');
    expect(variants).toEqual(['pure-ts', 'wasm-batch']);
    expect(matchesVariantFilter('ts', ['pure-ts'])).toBe(true);
    expect(matchesVariantFilter('wasm-scalar', ['wasm'])).toBe(true);
    expect(matchesVariantFilter('wasm-scalar', ['wasm-batch'])).toBe(false);
  });
});

describe('logic benchmark parsers', () => {
  it('extracts normalized variant names from both compare labels and suffix patterns', () => {
    expect(
      extractVariantAndBenchmark('wasm-batch', 'node: sin (ts vs wasm-scalar vs wasm-batch)'),
    ).toEqual({
      benchmark: 'sin',
      variant: 'wasm-batch',
    });
    expect(extractVariantAndBenchmark('glb.scanBounds 16k (TS)', 'render-cold')).toEqual({
      benchmark: 'glb.scanBounds 16k',
      variant: 'pure-ts',
    });
    expect(extractVariantAndBenchmark('waterAt wasm', 'water suite')).toEqual({
      benchmark: 'waterAt',
      variant: 'wasm',
    });
    expect(extractVariantAndBenchmark('js-fbm8', '8-octave FBM')).toEqual({
      benchmark: 'fbm8',
      variant: 'pure-ts',
    });
    expect(extractVariantAndBenchmark('wasm-fbm8', '8-octave FBM')).toEqual({
      benchmark: 'fbm8',
      variant: 'wasm',
    });
  });

  it('parses Vitest bench JSON output into us timings and parity flags', () => {
    const vitestJson = {
      testResults: [
        {
          assertionResults: [
            {
              fullName: 'node: sin (ts vs wasm-scalar vs wasm-batch)',
              status: 'passed',
              benchmarks: [
                {
                  name: 'node: sin (ts vs wasm-scalar vs wasm-batch)',
                  tasks: [
                    {
                      name: 'ts',
                      latency: {
                        min: 0.08,
                        p50: 0.1,
                        p75: 0.12,
                        p99: 0.18,
                        mean: 0.105,
                        mad: 0.015,
                        samplesCount: 250,
                      },
                      throughput: { mean: 9523.8 },
                    },
                    {
                      name: 'wasm-batch',
                      latency: {
                        min: 0.018,
                        p50: 0.02,
                        p75: 0.024,
                        p99: 0.036,
                        mean: 0.021,
                        mad: 0.002,
                        samplesCount: 900,
                      },
                      throughput: { mean: 47619 },
                    },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };

    const parsed = parseVitestBenchJson(vitestJson, {
      suiteId: 'packages/detmath/src/wasm-compare.bench.ts',
      packageId: 'packages/detmath',
      packageName: '@arcward/detmath',
    });
    expect(parsed.parityFailures).toBe(0);
    expect(parsed.tasks).toHaveLength(2);
    expect(parsed.tasks[0]?.variant).toBe('pure-ts');
    expect(parsed.tasks[0]?.p50Us).toBe(100);
    expect(parsed.tasks[0]?.iqrLoUs).toBe(85);
    expect(parsed.tasks[0]?.iqrHiUs).toBe(120);
    expect(parsed.tasks[1]?.variant).toBe('wasm-batch');
    expect(parsed.tasks[1]?.p50Us).toBe(20);
  });

  it('parses perfkit LogicBenchReport JSON, sim-tick stdout, and standalone script rates', () => {
    const stdout = [
      'LOGIC_BENCH_JSON:{"name":"fbm2-grid","lifecycle":{"wireBytesGz":1420,"coldInitMs":0.42,"linearMemPages":2,"breakEvenCalls":180},"variants":[{"variant":"pure-ts","p50Us":90,"p95Us":108,"iqrLoUs":84,"iqrHiUs":95,"parityOk":true},{"variant":"wasm-v128-simd","p50Us":22.5,"p95Us":27,"iqrLoUs":21,"iqrHiUs":24,"parityOk":false}]}',
      '=== sim-tick [24 systems] scenario=cruise-60 (budget=2.0 ms = 2000 us) ===',
      '  Pure TS : p50=412.50 us (20.6%), p95=505.00 us, max=610.00 us',
      '  WASM    : p50=195.25 us (9.8%), p95=240.00 us, max=290.00 us (speedup=2.11x)',
      'hash2                      950.0 M/s  (best of 5 x 1M, sink 0)',
      'fbm2 8 octaves            73.3 ns/call  (best of 5 x 1M, sink 1)',
    ].join('\n');

    const tasks = parseSuiteStdout(stdout, {
      suiteId: 'packages/test/src/sample.bench.ts',
      packageId: 'packages/test',
      packageName: '@arcward/test',
    });
    expect(tasks).toHaveLength(6);
    expect(tasks[0]?.sourceFormat).toBe('logic-bench-report');
    expect(tasks[0]?.lifecycle?.wireBytesGz).toBe(1420);
    expect(tasks[1]?.parityOk).toBe(false);
    expect(tasks[2]?.benchmark).toBe('sim-tick:cruise-60');
    expect(tasks[4]?.benchmark).toBe('hash2');
    expect(tasks[4]?.p50Us).toBeCloseTo(0.001, 3);
    expect(tasks[5]?.p50Us).toBeCloseTo(0.073, 3);

    const vitestFallback = [
      makeTask({
        benchmark: 'fbm2-grid',
        packageId: 'packages/test',
        suiteId: 'packages/test/src/sample.bench.ts',
        variant: 'pure-ts',
        p50Us: 99,
      }),
    ];
    const merged = mergeSuiteTasks(vitestFallback, [tasks[0] as LogicTaskResult]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.p50Us).toBe(90);

    const perfkitReportLine = JSON.stringify({
      v: 1,
      id: 'mesh-smooth',
      domain: 'render',
      label: 'mesh smooth kernel',
      referenceVariantId: 'ref-ts',
      parity: { mode: '0-ulp', passed: true, checkedVariants: ['ref-ts', 'simd'], caseCount: 4 },
      variants: [
        {
          id: 'ref-ts',
          kind: 'ts',
          label: 'TS reference',
          parityPassed: true,
          samplesUs: [120, 122, 124, 126],
          minUs: 120,
          p50Us: 123,
          p95Us: 126,
          maxUs: 126,
          iqr: { q1Us: 121, q3Us: 125, iqrUs: 4 },
          iqrOverlap: false,
          speedupX: 1,
          allocBytesPerCall: 64,
          lifecycle: {
            wireBytesGz: null,
            coldInitMs: null,
            linearMemPages: null,
            breakEvenCalls: null,
          },
        },
        {
          id: 'simd',
          kind: 'wasmSimd',
          label: 'WASM v128',
          parityPassed: true,
          samplesUs: [28, 30, 31, 32],
          minUs: 28,
          p50Us: 30.5,
          p95Us: 32,
          maxUs: 32,
          iqr: { q1Us: 29, q3Us: 31.5, iqrUs: 2.5 },
          iqrOverlap: false,
          speedupX: 4.03,
          allocBytesPerCall: 0,
          lifecycle: { wireBytesGz: 980, coldInitMs: 0.3, linearMemPages: 2, breakEvenCalls: 12 },
        },
      ],
    });
    const perfkitTasks = parseSuiteStdout(perfkitReportLine, {
      suiteId: 'packages/render/src/mesh-ops.bench.ts',
      packageId: 'packages/render',
      packageName: '@arcward/render',
    });
    expect(perfkitTasks).toHaveLength(2);
    expect(perfkitTasks[0]?.benchmark).toBe('mesh smooth kernel');
    expect(perfkitTasks[0]?.variant).toBe('pure-ts');
    expect(perfkitTasks[0]?.iqrLoUs).toBe(121);
    expect(perfkitTasks[0]?.iqrHiUs).toBe(125);
    expect(perfkitTasks[0]?.lifecycle?.heapDeltaBytesPerOp).toBe(64);
    expect(perfkitTasks[1]?.variant).toBe('wasm-v128-simd');
    expect(perfkitTasks[1]?.samplesCount).toBe(4);
    expect(perfkitTasks[1]?.lifecycle?.wireBytesGz).toBe(980);
  });

  it('rejects prototype pollution keys in untrusted JSON inputs', () => {
    const poisoned = JSON.parse('{"__proto__":{"polluted":true},"testResults":[]}');
    expect(() =>
      parseVitestBenchJson(poisoned, {
        suiteId: 's',
        packageId: 'p',
        packageName: 'n',
      }),
    ).toThrow(/forbidden property/);

    const poisonedLedger = JSON.parse('{"v":1,"__proto__":{},"tasks":[]}');
    expect(() => validateLogicLedger(poisonedLedger)).toThrow(/forbidden property/);
  });
});

describe('AB comparisons, bottleneck ranking, and >5% non-overlapping IQR gate', () => {
  it('computes A/B verdicts, ranked bottlenecks, and subsystem summaries cleanly', () => {
    const tasks: LogicTaskResult[] = [
      makeTask({
        benchmark: 'terrain-tile',
        packageId: 'packages/worldgen',
        variant: 'pure-ts',
        p50Us: 400,
        iqrLoUs: 380,
        iqrHiUs: 420,
      }),
      makeTask({
        benchmark: 'terrain-tile',
        packageId: 'packages/worldgen',
        variant: 'wasm',
        p50Us: 100,
        iqrLoUs: 95,
        iqrHiUs: 105,
      }),
      makeTask({
        benchmark: 'ring-key',
        packageId: 'packages/ringspec',
        variant: 'pure-ts',
        p50Us: 20,
        iqrLoUs: 18,
        iqrHiUs: 22,
      }),
      makeTask({
        benchmark: 'ring-key',
        packageId: 'packages/ringspec',
        variant: 'wasm',
        p50Us: 30,
        iqrLoUs: 28,
        iqrHiUs: 32,
      }),
    ];

    const comparisons = buildAbComparisons(tasks);
    expect(comparisons).toHaveLength(2);
    expect(comparisons[0]?.verdict).toBe('WASM_WINS');
    expect(comparisons[0]?.speedupX).toBe(4);
    expect(comparisons[1]?.verdict).toBe('TS_WINS');

    const ranked = buildRankedBottlenecks(tasks);
    expect(ranked.map((t) => t.p50Us)).toEqual([400, 100, 30, 20]);

    const summaries = buildSubsystemSummaries(tasks, comparisons);
    expect(summaries['packages/worldgen']?.pureTsUs).toBe(400);
    expect(summaries['packages/worldgen']?.wasmUs).toBe(100);
    expect(summaries['packages/worldgen']?.speedupX).toBe(4);

    // Pure-TS packages prefer batched/tile tasks over unbatched `scalar` comparison loops (#6304).
    const noiseTasks: LogicTaskResult[] = [
      makeTask({
        benchmark: 'ridged2 scalar 1024',
        packageId: 'packages/noise',
        variant: 'pure-ts',
        p50Us: 3018,
      }),
      makeTask({
        benchmark: 'warp2Tile 65x65',
        packageId: 'packages/noise',
        variant: 'pure-ts',
        p50Us: 626,
      }),
    ];
    const noiseSummaries = buildSubsystemSummaries(noiseTasks, []);
    expect(noiseSummaries['packages/noise']?.benchmarkLabel).toBe('warp2Tile 65x65');
    expect(noiseSummaries['packages/noise']?.pureTsUs).toBe(626);
    expect(noiseSummaries['packages/noise']?.wasmUs).toBeNull();
  });

  it('flags >5% non-overlapping IQR regressions and ignores overlapping IQR jitter', () => {
    const makeReport = (tasks: LogicTaskResult[]): LogicLedgerReport => {
      const comparisons = buildAbComparisons(tasks);
      return {
        v: LOGIC_LEDGER_VERSION,
        generatedAt: '2026-12-13T20:00:00.000Z',
        commit: 'abc1234',
        filter: null,
        variants: [],
        suites: [],
        tasks,
        comparisons,
        bottlenecks: buildRankedBottlenecks(tasks),
        subsystems: buildSubsystemSummaries(tasks, comparisons),
      };
    };

    const baseline = makeReport([
      makeTask({ benchmark: 'noisy-op', p50Us: 100, iqrLoUs: 90, iqrHiUs: 112 }),
      makeTask({ benchmark: 'small-shift', p50Us: 100, iqrLoUs: 98, iqrHiUs: 101 }),
      makeTask({ benchmark: 'real-reg', p50Us: 100, iqrLoUs: 97, iqrHiUs: 102 }),
      makeTask({ benchmark: 'fast-path', p50Us: 100, iqrLoUs: 98, iqrHiUs: 102 }),
    ]);

    const currentNoReg = makeReport([
      makeTask({ benchmark: 'noisy-op', p50Us: 112, iqrLoUs: 108, iqrHiUs: 118 }),
      makeTask({ benchmark: 'small-shift', p50Us: 104, iqrLoUs: 102, iqrHiUs: 106 }),
      makeTask({ benchmark: 'real-reg', p50Us: 101, iqrLoUs: 99, iqrHiUs: 103 }),
      makeTask({ benchmark: 'fast-path', p50Us: 80, iqrLoUs: 76, iqrHiUs: 84 }),
    ]);

    const passDiff = compareLogicReports(currentNoReg, baseline);
    expect(passDiff.ok).toBe(true);
    expect(passDiff.overlapNoise).toHaveLength(1);
    expect(passDiff.improvements).toHaveLength(1);
    expect(passDiff.regressions).toHaveLength(0);

    const currentReg = makeReport([
      makeTask({ benchmark: 'noisy-op', p50Us: 100, iqrLoUs: 95, iqrHiUs: 105 }),
      makeTask({ benchmark: 'small-shift', p50Us: 104, iqrLoUs: 102, iqrHiUs: 106 }),
      makeTask({ benchmark: 'real-reg', p50Us: 110, iqrLoUs: 106, iqrHiUs: 114 }),
      makeTask({ benchmark: 'fast-path', p50Us: 100, iqrLoUs: 98, iqrHiUs: 102, parityOk: false }),
    ]);

    const failDiff = compareLogicReports(currentReg, baseline);
    expect(failDiff.ok).toBe(false);
    expect(failDiff.regressions).toHaveLength(1);
    expect(failDiff.regressions[0]?.benchmark).toBe('real-reg');
    expect(failDiff.parityRegressions).toHaveLength(1);
    expect(failDiff.parityRegressions[0]?.benchmark).toBe('fast-path');
  });
});

describe('logic benchmark CLI workflow', () => {
  it('parses CLI options and validates defaults', () => {
    const parsed = parseLogicCliArgs([
      '--filter',
      'detmath,ringspec',
      '--variants=pure-ts,wasm-batch',
      '--json',
      'out.json',
      '--compare',
      'base.json',
      '--max-regression-pct',
      '7.5',
      '--top',
      '10',
      '--list',
      '--quiet',
    ]);
    expect(parsed.filter).toBe('detmath,ringspec');
    expect(parsed.variants).toEqual(['pure-ts', 'wasm-batch']);
    expect(parsed.jsonOut).toBe('out.json');
    expect(parsed.comparePath).toBe('base.json');
    expect(parsed.maxRegressionPct).toBe(7.5);
    expect(parsed.top).toBe(10);
    expect(parsed.list).toBe(true);
    expect(parsed.quiet).toBe(true);
  });

  it('runs a synthetic suite end-to-end, writes JSON, and gates regressions via --compare', async () => {
    const workspace = makeTempDir('arcward-logic-cli-');
    const pkgDir = join(workspace, 'packages', 'demo-math');
    mkdirSync(join(pkgDir, 'src'), { recursive: true });
    writeFileSync(join(pkgDir, 'package.json'), JSON.stringify({ name: '@arcward/demo-math' }));
    writeFileSync(
      join(pkgDir, 'src', 'demo.bench.ts'),
      [
        'console.log(\'LOGIC_BENCH_JSON:{"name":"demo-vec","variants":[{"variant":"pure-ts","p50Us":40,"p95Us":44,"iqrLoUs":38,"iqrHiUs":42,"parityOk":true},{"variant":"wasm-batch","p50Us":10,"p95Us":12,"iqrLoUs":9,"iqrHiUs":11,"parityOk":true}]}\');',
      ].join('\n'),
    );

    const listCode = await runLogicCli(['--list', '--filter', 'demo-math'], {
      repoRoot: workspace,
    });
    expect(listCode).toBe(0);

    const outJson = join(workspace, 'out', 'logic-ledger.json');
    const runCode = await runLogicCli(['--filter', 'demo-math', '--json', outJson, '--quiet'], {
      repoRoot: workspace,
    });
    expect(runCode).toBe(0);

    const ledger = validateLogicLedger(JSON.parse(readFileSync(outJson, 'utf8')) as unknown);
    expect(ledger.tasks).toHaveLength(2);
    expect(ledger.comparisons).toHaveLength(1);
    expect(ledger.comparisons[0]?.verdict).toBe('WASM_WINS');
    expect(ledger.subsystems['packages/demo-math']?.speedupX).toBe(4);

    const summary = formatLogicRunSummary(ledger);
    expect(summary).toContain('Ranked Bottleneck Scoreboard');
    expect(summary).toContain('WASM_WINS');

    const fasterBaseline: LogicLedgerReport = {
      ...ledger,
      tasks: ledger.tasks.map((t) =>
        t.variant === 'wasm-batch' ? { ...t, p50Us: 5, iqrLoUs: 4, iqrHiUs: 6 } : t,
      ),
    };
    const baseJson = join(workspace, 'out', 'baseline.json');
    writeFileSync(baseJson, JSON.stringify(fasterBaseline));

    const compareCode = await runLogicCli(
      ['--filter', 'demo-math', '--compare', baseJson, '--quiet'],
      { repoRoot: workspace },
    );
    expect(compareCode).toBe(1);

    expect(formatSuiteDiscoveryList(discoverLogicSuites(workspace))).toContain('demo-math');
  });

  it('counts parityOk=false tasks from node-script LogicBenchReport output as suite failures', async () => {
    const workspace = makeTempDir('arcward-logic-parity-');
    const toolDir = join(workspace, 'tools', 'bad-parity');
    mkdirSync(join(toolDir, 'src'), { recursive: true });
    writeFileSync(join(toolDir, 'package.json'), JSON.stringify({ name: '@arcward/tool-bad' }));
    writeFileSync(
      join(toolDir, 'src', 'bad.bench.ts'),
      'console.log(\'LOGIC_BENCH_JSON:{"name":"bad-kernel","variants":[{"variant":"pure-ts","p50Us":20,"parityOk":true},{"variant":"wasm","p50Us":5,"parityOk":false}]}\');\n',
    );

    const outJson = join(workspace, 'out', 'bad-ledger.json');
    const code = await runLogicCli(['--filter', 'bad-parity', '--json', outJson, '--quiet'], {
      repoRoot: workspace,
    });
    expect(code).toBe(1);

    const ledger = validateLogicLedger(JSON.parse(readFileSync(outJson, 'utf8')) as unknown);
    expect(ledger.suites).toHaveLength(1);
    expect(ledger.suites[0]?.ok).toBe(false);
    expect(ledger.suites[0]?.parityFailures).toBe(1);
  });
});
