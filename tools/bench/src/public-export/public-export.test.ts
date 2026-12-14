import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../discover.ts';
import { buildRankedBottlenecks } from '../logic/compare.ts';
import { LOGIC_LEDGER_VERSION, type LogicLedgerReport } from '../logic/types.ts';
import { buildPublicBenchmarksSnapshot, serializePublicBenchmarksSnapshot } from './build.ts';
import {
  computeAmortizeCalls,
  computeColdFetchMs,
  computeTotalResidentLinearKiB,
  MAX_PUBLIC_SNAPSHOT_GZIP_BYTES,
  MAX_PUBLIC_SNAPSHOT_RAW_BYTES,
  PUBLIC_BENCHMARKS_SNAPSHOT_VERSION,
  type PublicBenchmarksSnapshot,
  validatePublicBenchmarksSnapshot,
} from './schema.ts';
import { parseWatMemoryBounds } from './wasm-scan.ts';

let sharedSnapshot: PublicBenchmarksSnapshot;

beforeAll(() => {
  sharedSnapshot = buildPublicBenchmarksSnapshot({
    repoRoot: REPO_ROOT,
    generatedAt: '2026-12-13T18:00:00.000Z',
    commit: '78b6c3e51',
  });
});

describe('public-export schema math & WAT parsing', () => {
  it('computes N_amortize edge cases accurately including null when pure TS wins', () => {
    // WASM slower or equal per-call -> Infinity represented as null
    expect(computeAmortizeCalls(10, 2, 100, 100)).toBeNull();
    expect(computeAmortizeCalls(10, 2, 50, 80)).toBeNull();
    expect(computeAmortizeCalls(10, 2, null, 20)).toBeNull();
    expect(computeAmortizeCalls(10, 2, 50, null)).toBeNull();

    // T_cold_wasm <= T_cold_ts -> amortizes in 0 calls (never negative)
    expect(computeAmortizeCalls(2, 5, 200, 50)).toBe(0);

    // T_cold_delta = 3 ms, saved = 0.25 ms/call -> ceil(3 / 0.25) = 12 calls
    expect(computeAmortizeCalls(8, 5, 500, 250)).toBe(12);
  });

  it('computes cold wire fetch timing and linear residency KiB cleanly', () => {
    // 10_000 bytes = 80_000 bits; at 10 Mbps -> 8 ms
    expect(computeColdFetchMs(10_000, 10)).toBe(8);
    expect(computeTotalResidentLinearKiB(96, 4)).toBe(96 * 64 * 4);
  });

  it('parses bounded, unbounded, exported, and imported .wat (memory ...) forms', () => {
    expect(parseWatMemoryBounds('(module (memory 12 4096))')).toEqual({
      declared: true,
      imported: false,
      initialPages: 12,
      maxPages: 4096,
      unbounded: false,
    });
    expect(parseWatMemoryBounds('(module (memory (export "mem") 22))')).toEqual({
      declared: true,
      imported: false,
      initialPages: 22,
      maxPages: null,
      unbounded: true,
    });
    expect(parseWatMemoryBounds('(module (import "rem" "mem" (memory 2)))')).toEqual({
      declared: true,
      imported: true,
      initialPages: 2,
      maxPages: null,
      unbounded: false,
    });
  });

  it('rejects software adapters, prototype-pollution keys, and inconsistent coverage pct', () => {
    const valid = sharedSnapshot;
    expect(validatePublicBenchmarksSnapshot(valid)).toEqual([]);

    const withSoftware = {
      ...valid,
      gpuLedger: [
        ...valid.gpuLedger,
        {
          ...valid.gpuLedger[0],
          adapter: 'Google SwiftShader Subzero',
        },
      ],
    };
    const swErrors = validatePublicBenchmarksSnapshot(withSoftware);
    expect(swErrors.some((e) => e.includes('software adapter'))).toBe(true);

    const polluted = JSON.parse(`{"v":1,"__proto__":{"polluted":true}}`) as Record<string, unknown>;
    expect(
      validatePublicBenchmarksSnapshot(polluted).some((e) =>
        e.includes('forbidden prototype key "__proto__"'),
      ),
    ).toBe(true);

    const badPct = {
      ...valid,
      coverage: { ...valid.coverage, pct: 12.3 },
    };
    expect(validatePublicBenchmarksSnapshot(badPct).some((e) => e.includes('coverage.pct'))).toBe(
      true,
    );
  });
});

describe('public-export deterministic snapshot builder & checked-in artifact', () => {
  it('produces byte-identical JSON across repeated invocations under size budgets', () => {
    const opts = {
      repoRoot: REPO_ROOT,
      generatedAt: '2026-12-13T18:00:00.000Z',
      commit: '78b6c3e51',
    };
    const first = serializePublicBenchmarksSnapshot(sharedSnapshot);
    const second = serializePublicBenchmarksSnapshot(buildPublicBenchmarksSnapshot(opts));

    expect(first.json).toBe(second.json);
    expect(first.rawBytes).toBeLessThanOrEqual(MAX_PUBLIC_SNAPSHOT_RAW_BYTES);
    expect(first.gzipBytes).toBeLessThanOrEqual(MAX_PUBLIC_SNAPSHOT_GZIP_BYTES);
  });

  it('covers all 19 packages + apps/web + apps/collector without software adapters', () => {
    const snapshot = sharedSnapshot;

    expect(snapshot.v).toBe(PUBLIC_BENCHMARKS_SNAPSHOT_VERSION);
    expect(snapshot.coverage.totalPackages).toBe(19);
    expect(snapshot.coverage.benchmarkedPackages).toBeGreaterThanOrEqual(16);
    expect(snapshot.coverage.pct).toBe(
      Number(
        ((snapshot.coverage.benchmarkedPackages / snapshot.coverage.totalPackages) * 100).toFixed(
          1,
        ),
      ),
    );
    expect(snapshot.subsystems.length).toBeGreaterThanOrEqual(21);
    expect(snapshot.subsystems.some((s) => s.id === 'apps/web')).toBe(true);
    expect(snapshot.subsystems.some((s) => s.id === 'apps/collector')).toBe(true);
    expect(snapshot.subsystems.some((s) => s.runtimeMode === 'pure-ts')).toBe(true);
    expect(snapshot.subsystems.some((s) => s.runtimeMode === 'wasm+ts-fallback')).toBe(true);
    expect(snapshot.gpuLedger.length).toBeGreaterThanOrEqual(10);
    expect(snapshot.wasmFleetSummary.totalModules).toBeGreaterThan(100);
    expect(snapshot.wasmFleetSummary.simdModules).toBeGreaterThan(0);
    expect(snapshot.wasmFleetSummary.simdModules).toBeLessThan(
      snapshot.wasmFleetSummary.totalModules,
    );
    const noise = snapshot.subsystems.find((s) => s.id === 'packages/noise');
    expect(noise?.runtimeMode).toBe('pure-ts');
    expect(noise?.wasmModules).toBe(0);
    expect(noise?.residency.wasmLinearPages).toBe(0);
    expect(noise?.steadyState.wasmUs).toBeNull();
    expect(snapshot.coldBootTimeline.budgets.initialHtmlAndPreloadGz).toBe(102_000);
    expect(
      snapshot.coverage.suites.some((s) => s.files.some((f) => f.includes('vitest.bench.config'))),
    ).toBe(false);
  });

  it('validates the checked-in docs/perf/public-benchmarks-snapshot.json artifact', () => {
    const snapshotPath = join(REPO_ROOT, 'docs', 'perf', 'public-benchmarks-snapshot.json');
    expect(existsSync(snapshotPath)).toBe(true);
    const raw = readFileSync(snapshotPath, 'utf8');
    const rawBuf = Buffer.from(raw, 'utf8');
    expect(rawBuf.byteLength).toBeLessThanOrEqual(MAX_PUBLIC_SNAPSHOT_RAW_BYTES);
    expect(gzipSync(rawBuf, { level: 9 }).byteLength).toBeLessThanOrEqual(
      MAX_PUBLIC_SNAPSHOT_GZIP_BYTES,
    );
    const parsed = JSON.parse(raw) as unknown;
    expect(validatePublicBenchmarksSnapshot(parsed)).toEqual([]);
  });
});

describe('public-export live logic-ledger ingestion', () => {
  const dirs: string[] = [];
  afterEach(() => {
    while (dirs.length > 0) {
      const dir = dirs.pop();
      if (dir) rmSync(dir, { recursive: true, force: true });
    }
  });

  it('ingests live logic-ledger.json metrics while preserving static fallback for absent packages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'arcward-public-export-logic-'));
    dirs.push(dir);
    mkdirSync(dir, { recursive: true });
    const ledgerPath = join(dir, 'logic-ledger.json');

    const detmathTask = {
      id: 'packages/detmath/src/wasm-compare.bench.ts::sin/cos 4096::pure-ts',
      suiteId: 'packages/detmath/src/wasm-compare.bench.ts',
      packageId: 'packages/detmath',
      packageName: '@arcward/detmath',
      group: 'detmath',
      benchmark: 'sin/cos 4096 (live)',
      rawName: 'sin/cos 4096 (TS)',
      variant: 'pure-ts',
      sourceFormat: 'vitest-json' as const,
      p50Us: 120,
      p95Us: 132,
      meanUs: 122,
      iqrLoUs: 114,
      iqrHiUs: 126,
      opsPerSec: 8333,
      samplesCount: 200,
      parityOk: true,
    };

    const scalarNoiseTask = {
      id: 'packages/noise/src/lifecycle.bench.ts::ridged2 scalar 1024::pure-ts',
      suiteId: 'packages/noise/src/lifecycle.bench.ts',
      packageId: 'packages/noise',
      packageName: '@arcward/noise',
      group: 'noise',
      benchmark: 'ridged2 scalar 1024',
      rawName: 'ridged2 scalar 1024 (TS)',
      variant: 'pure-ts',
      sourceFormat: 'vitest-json' as const,
      p50Us: 3018,
      p95Us: 3200,
      meanUs: 3050,
      iqrLoUs: 2950,
      iqrHiUs: 3100,
      opsPerSec: 331,
      samplesCount: 25,
      parityOk: true,
    };
    const tileNoiseTask = {
      id: 'packages/noise/src/lifecycle.bench.ts::warp2Tile 65x65::pure-ts',
      suiteId: 'packages/noise/src/lifecycle.bench.ts',
      packageId: 'packages/noise',
      packageName: '@arcward/noise',
      group: 'noise',
      benchmark: 'warp2Tile 65x65',
      rawName: 'warp2Tile 65x65 (TS)',
      variant: 'pure-ts',
      sourceFormat: 'vitest-json' as const,
      p50Us: 626,
      p95Us: 699,
      meanUs: 640,
      iqrLoUs: 617,
      iqrHiUs: 638,
      opsPerSec: 1597,
      samplesCount: 40,
      parityOk: true,
    };

    const ledger: LogicLedgerReport = {
      v: LOGIC_LEDGER_VERSION,
      generatedAt: '2026-12-13T21:00:00.000Z',
      commit: 'live123',
      filter: null,
      variants: ['pure-ts', 'wasm-batch'],
      suites: [],
      tasks: [detmathTask, scalarNoiseTask, tileNoiseTask],
      comparisons: [],
      bottlenecks: buildRankedBottlenecks([detmathTask, scalarNoiseTask, tileNoiseTask]),
      subsystems: {
        'packages/detmath': {
          packageId: 'packages/detmath',
          benchmarkLabel: 'sin/cos 4096 (live)',
          pureTsUs: 120,
          wasmUs: 24,
          speedupX: 5,
          p95Us: 132,
          taskCount: 2,
        },
        'packages/ringspec': {
          packageId: 'packages/ringspec',
          benchmarkLabel: 'ringSpecFromName live (8 names)',
          pureTsUs: 31.5,
          wasmUs: null,
          speedupX: null,
          p95Us: 36,
          taskCount: 4,
        },
        'packages/noise': {
          packageId: 'packages/noise',
          benchmarkLabel: 'ridged2 scalar 1024',
          pureTsUs: 3018,
          wasmUs: null,
          speedupX: null,
          p95Us: 3200,
          taskCount: 2,
        },
      },
    };
    writeFileSync(ledgerPath, JSON.stringify(ledger));

    const staticSnap = buildPublicBenchmarksSnapshot({
      repoRoot: REPO_ROOT,
      logicLedger: null,
    });
    const liveSnap = buildPublicBenchmarksSnapshot({
      repoRoot: REPO_ROOT,
      logicLedgerPath: ledgerPath,
    });

    expect(validatePublicBenchmarksSnapshot(liveSnap)).toEqual([]);

    const detmath = liveSnap.subsystems.find((s) => s.id === 'packages/detmath');
    expect(detmath?.steadyState.benchmarkLabel).toBe('sin/cos 4096 (live)');
    expect(detmath?.steadyState.pureTsUs).toBe(120);
    expect(detmath?.steadyState.wasmUs).toBe(24);
    expect(detmath?.steadyState.speedupX).toBe(5);
    expect(detmath?.breakEven.amortizeCalls).not.toBeNull();

    const ringspec = liveSnap.subsystems.find((s) => s.id === 'packages/ringspec');
    expect(ringspec?.steadyState.benchmarkLabel).toBe('ringSpecFromName live (8 names)');
    expect(ringspec?.steadyState.pureTsUs).toBe(31.5);
    expect(ringspec?.steadyState.wasmUs).toBeNull();

    const noiseLive = liveSnap.subsystems.find((s) => s.id === 'packages/noise');
    expect(noiseLive?.runtimeMode).toBe('pure-ts');
    expect(noiseLive?.steadyState.benchmarkLabel).toBe('warp2Tile 65x65');
    expect(noiseLive?.steadyState.pureTsUs).toBe(626);
    expect(noiseLive?.steadyState.wasmUs).toBeNull();

    // Subsystems omitted from a partial ledger fall back cleanly to static SUBSYSTEM_CATALOG.
    const staticAudio = staticSnap.subsystems.find((s) => s.id === 'packages/audio');
    const liveAudio = liveSnap.subsystems.find((s) => s.id === 'packages/audio');
    expect(liveAudio).toEqual(staticAudio);

    // Absent ledger file also falls back cleanly without failing.
    const fallbackSnap = buildPublicBenchmarksSnapshot({
      repoRoot: REPO_ROOT,
      logicLedgerPath: join(dir, 'does-not-exist.json'),
    });
    expect(fallbackSnap.subsystems).toEqual(staticSnap.subsystems);
  });

  it('rejects prototype-polluting keys or malformed numbers in logic-ledger.json', () => {
    const poisoned = JSON.parse('{"v":1,"__proto__":{},"tasks":[]}');
    expect(() =>
      buildPublicBenchmarksSnapshot({
        repoRoot: REPO_ROOT,
        logicLedger: poisoned,
      }),
    ).toThrow(/forbidden property/);
  });
});
