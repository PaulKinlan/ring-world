import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { beforeAll, describe, expect, it } from 'vitest';
import { REPO_ROOT } from '../discover.ts';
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
