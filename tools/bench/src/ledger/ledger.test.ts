import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  appendLedgerEntry,
  DEFAULT_MIN_ABS_DELTA_MS,
  DEFAULT_REGRESSION_THRESHOLD_PCT,
  detectLedgerRegressions,
  findRegressionWindow,
  formatLedgerDiffMarkdown,
  type LedgerRegression,
  type PassTiming,
  type PerfLedgerEntry,
  readLedger,
  validateLedgerEntry,
} from './index.ts';

function makeEntry(overrides: Partial<PerfLedgerEntry> = {}): PerfLedgerEntry {
  return {
    v: 1,
    commit: 'abc1111',
    recordedAt: '2026-12-12T20:00:00.000Z',
    hostClass: 'macbook-pro-m3',
    adapter: 'Apple M3 Pro',
    isSoftwareAdapter: false,
    gpuPassesMs: {
      'gpu.sky': { p50: 0.4, p95: 0.5 },
      'gpu.terrain': { p50: 1.0, p95: 1.2 },
    },
    frameTotalMs: {
      'great-noon-walk': { p50: 4.0, p95: 5.0 },
    },
    bundleGzipKb: {
      'cold-boot': 159.6,
    },
    watVsTsRatio: {
      'terrain-noise': 4.0,
    },
    ...overrides,
  };
}

describe('perf commit ledger (#5449)', () => {
  it('appends and reads NDJSON entries, rejects malformed lines, and blocks software adapters by default', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bench-ledger-'));
    const ledgerPath = join(dir, 'nested', 'perf-ledger.ndjson');
    try {
      expect(await readLedger(ledgerPath)).toEqual([]);

      const e1 = makeEntry({ commit: 'commit-1' });
      const e2 = makeEntry({ commit: 'commit-2' });
      await appendLedgerEntry(ledgerPath, e1);
      await appendLedgerEntry(ledgerPath, e2);

      const loaded = await readLedger(ledgerPath);
      expect(loaded.map((e) => e.commit)).toEqual(['commit-1', 'commit-2']);

      const swEntry = makeEntry({
        commit: 'commit-sw',
        adapter: 'Google SwiftShader Subzero',
        isSoftwareAdapter: true,
      });
      await expect(appendLedgerEntry(ledgerPath, swEntry)).rejects.toThrow(/software adapter/i);

      await appendLedgerEntry(ledgerPath, swEntry, { allowSoftware: true });
      expect((await readLedger(ledgerPath)).map((e) => e.commit)).toEqual([
        'commit-1',
        'commit-2',
        'commit-sw',
      ]);

      const badPath = join(dir, 'bad.ndjson');
      writeFileSync(badPath, `${JSON.stringify(e1)}\n\n{"v":1,"commit":""}\n`, 'utf8');
      await expect(readLedger(badPath)).rejects.toThrow(/line 3/);
      expect(() => validateLedgerEntry({ ...e1, v: 2 })).toThrow(/v === 1/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('detects >5% GPU pass, bundle kB, and WAT-vs-TS regressions while ignoring <5% or sub-0.05ms jitter', () => {
    expect(DEFAULT_REGRESSION_THRESHOLD_PCT).toBe(5);
    expect(DEFAULT_MIN_ABS_DELTA_MS).toBe(0.05);
    const skyTiming: PassTiming = { p50: 0.4, p95: 0.5 };
    expect(skyTiming.p95).toBe(0.5);
    const base = makeEntry({
      commit: 'good-1',
      gpuPassesMs: {
        'gpu.terrain': { p50: 1.0, p95: 1.0 },
        'gpu.tiny': { p50: 0.1, p95: 0.2 },
        'gpu.edge': { p50: 1.0, p95: 1.0 },
      },
      bundleGzipKb: { 'cold-boot': 100 },
      watVsTsRatio: { 'terrain-noise': 4.0 },
    });

    const cur = makeEntry({
      commit: 'bad-2',
      gpuPassesMs: {
        'gpu.terrain': { p50: 1.049, p95: 1.051 }, // p50 +4.9% ignored, p95 +5.1% flagged
        'gpu.tiny': { p50: 0.12, p95: 0.22 }, // +10% but +0.02ms < 0.05ms ignored
        'gpu.edge': { p50: 1.0, p95: 1.049 }, // +4.9% ignored
      },
      bundleGzipKb: { 'cold-boot': 106.5 }, // +6.5% flagged
      watVsTsRatio: { 'terrain-noise': 3.6 }, // -10% speedup drop flagged
    });

    const regs: LedgerRegression[] = detectLedgerRegressions([base, cur]);
    expect(regs.some((r) => r.metricKey === 'gpu.terrain.p95' && r.deltaPct === 5.1)).toBe(true);
    expect(regs.some((r) => r.metricKey === 'gpu.terrain.p50')).toBe(false);
    expect(regs.some((r) => r.metricKey.startsWith('gpu.tiny'))).toBe(false);
    expect(regs.some((r) => r.metricKey.startsWith('gpu.edge'))).toBe(false);
    expect(regs.some((r) => r.metricKey === 'bundleGzipKb:cold-boot' && r.deltaPct === 6.5)).toBe(
      true,
    );
    expect(
      regs.some((r) => r.metricKey === 'watVsTsRatio:terrain-noise' && r.deltaPct === -10),
    ).toBe(true);

    const md = formatLedgerDiffMarkdown([base, cur], regs);
    expect(md).toContain('good-1');
    expect(md).toContain('bad-2');
    expect(md).toContain('gpu.terrain.p95');

    const withInterleavedSw = [
      base,
      makeEntry({ commit: 'other-host', hostClass: 'linux-rtx', adapter: 'RTX 4090' }),
      makeEntry({
        commit: 'sw-mid',
        adapter: 'SwiftShader',
        isSoftwareAdapter: true,
      }),
      cur,
    ];
    expect(
      formatLedgerDiffMarkdown(withInterleavedSw, detectLedgerRegressions(withInterleavedSw)),
    ).toContain('(good-1 -> bad-2)');
  });

  it('discovers exact (goodCommit, badCommit) bisect window across multi-commit history', () => {
    const history: PerfLedgerEntry[] = [
      makeEntry({ commit: 'c0', gpuPassesMs: { 'gpu.clouds': { p50: 0.5, p95: 0.8 } } }),
      makeEntry({ commit: 'c1', gpuPassesMs: { 'gpu.clouds': { p50: 0.51, p95: 0.82 } } }),
      makeEntry({ commit: 'c2', gpuPassesMs: { 'gpu.clouds': { p50: 0.52, p95: 1.1 } } }),
      makeEntry({ commit: 'c3', gpuPassesMs: { 'gpu.clouds': { p50: 0.52, p95: 1.12 } } }),
    ];

    const win = findRegressionWindow(history, 'gpu.clouds.p95');
    expect(win).toEqual({
      goodCommit: 'c1',
      badCommit: 'c2',
      deltaPct: 34.1,
    });

    expect(findRegressionWindow(history, 'gpu.clouds.p50')).toBeNull();
  });

  it('validates optional lifecycle fields while preserving v1 backward compatibility (#5636)', () => {
    const enriched = validateLedgerEntry(
      makeEntry({
        lifecycle: {
          wasmCount: 175,
          wasmResidentDesktopMiB: 14.5,
          wasmResidentMobileMiB: 7.25,
          wasmColdCompileMs: 6.4,
          wasmDistDuplicationFactor: 1.8,
          jsDistParseMs: 12.3,
          benchCoverageWorkspaces: 4,
        },
      }),
    );
    expect(enriched.lifecycle?.wasmCount).toBe(175);
    expect(enriched.lifecycle?.wasmDistDuplicationFactor).toBe(1.8);

    const legacy = validateLedgerEntry(makeEntry());
    expect('lifecycle' in legacy).toBe(false);

    expect(() =>
      validateLedgerEntry({
        ...makeEntry(),
        lifecycle: {
          wasmCount: 1.5,
          wasmResidentDesktopMiB: 1,
          wasmResidentMobileMiB: 1,
          wasmColdCompileMs: 1,
          wasmDistDuplicationFactor: 1,
          jsDistParseMs: 1,
        },
      }),
    ).toThrow(/non-negative integer/);
  });
});
