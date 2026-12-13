// Unit tests for `/benchmarks` schema decoders, formatting, cold-cost math, and Pure JS/TS vs WASM
// filtering/sorting (Task web-public-benchmarks-page #5629).
import { describe, expect, it } from 'vitest';
import { COMMUNITY_SUMMARY_BASE_URL, DEFAULT_COMMUNITY_TIMEOUT_MS } from './community-view.ts';
import { decodeCommunityBenchmarksSummary, decodePublicBenchmarksSnapshot } from './decoders.ts';
import { SVG_NS } from './dom.ts';
import { SAMPLE_COMMUNITY_SUMMARY, SAMPLE_SNAPSHOT } from './fixtures/sample-snapshot.ts';
import { BENCHMARKS_SNAPSHOT_URL } from './mount.ts';
import { filterAndSortSubsystems } from './subsystems-view.ts';
import {
  computeColdTotalMs,
  formatAmortizeCalls,
  formatBytes,
  formatLinearKiB,
  formatMs,
  formatUs,
} from './types.ts';

describe('/benchmarks schema decoders & math (#5629)', () => {
  it('exposes canonical endpoint constants and SVG namespace', () => {
    expect(BENCHMARKS_SNAPSHOT_URL).toBe('/benchmarks/data.json');
    expect(COMMUNITY_SUMMARY_BASE_URL).toBe('/_/benchmarks/summary');
    expect(DEFAULT_COMMUNITY_TIMEOUT_MS).toBe(5_000);
    expect(SVG_NS).toBe('http://www.w3.org/2000/svg');
  });

  it('decodes a valid Design 69 v1 PublicBenchmarksSnapshot covering all 19 packages + 2 apps', () => {
    const decoded = decodePublicBenchmarksSnapshot(structuredClone(SAMPLE_SNAPSHOT));
    expect(decoded).not.toBeNull();
    expect(decoded?.subsystems).toHaveLength(21);
    expect(decoded?.coverage.benchmarkedPackages).toBe(4);
    expect(decoded?.coverage.totalPackages).toBe(19);
    expect(decoded?.wasmFleetSummary.totalModules).toBe(176);
    expect(decoded?.wasmFleetSummary.unboundedMemoryModules).toBe(94);
  });

  it('rejects malformed snapshots, wrong versions, NaN/negative values, and software GPU adapters', () => {
    expect(decodePublicBenchmarksSnapshot(null)).toBeNull();
    expect(decodePublicBenchmarksSnapshot([])).toBeNull();
    expect(decodePublicBenchmarksSnapshot({ ...SAMPLE_SNAPSHOT, v: 2 })).toBeNull();

    const firstGpu = SAMPLE_SNAPSHOT.gpuLedger[0];
    if (!firstGpu) throw new Error('fixture missing gpuLedger[0]');
    for (const softwareAdapter of [
      'Google SwiftShader',
      'Mesa llvmpipe',
      'Microsoft Basic Render Driver',
      'WARP software adapter',
    ]) {
      const badGpu = {
        ...SAMPLE_SNAPSHOT,
        gpuLedger: [{ ...firstGpu, adapter: softwareAdapter }],
      };
      expect(decodePublicBenchmarksSnapshot(badGpu), softwareAdapter).toBeNull();
    }

    const nanFrame = {
      ...SAMPLE_SNAPSHOT,
      gpuLedger: [{ ...firstGpu, frameP50Ms: Number.NaN }],
    };
    expect(decodePublicBenchmarksSnapshot(nanFrame)).toBeNull();

    const sub0 = SAMPLE_SNAPSHOT.subsystems[0];
    if (!sub0) throw new Error('fixture missing subsystems[0]');
    const badMode = {
      ...SAMPLE_SNAPSHOT,
      subsystems: [{ ...sub0, runtimeMode: 'rust-native' as never }],
    };
    expect(decodePublicBenchmarksSnapshot(badMode)).toBeNull();

    const negModules = {
      ...SAMPLE_SNAPSHOT,
      wasmFleetSummary: { ...SAMPLE_SNAPSHOT.wasmFleetSummary, totalModules: -1 },
    };
    expect(decodePublicBenchmarksSnapshot(negModules)).toBeNull();
  });

  it('decodes valid k>=5 community summaries and rejects k<5 buckets or non-allowlisted GPU vendors', () => {
    const decoded = decodeCommunityBenchmarksSummary(structuredClone(SAMPLE_COMMUNITY_SUMMARY));
    expect(decoded).not.toBeNull();
    expect(decoded?.communityTiers).toHaveLength(2);
    expect(decoded?.suppressedBuckets).toBe(3);

    // Empty 0-bucket payload is valid (renders calm k>=5 empty state).
    const empty = decodeCommunityBenchmarksSummary({
      ...SAMPLE_COMMUNITY_SUMMARY,
      communityTiers: [],
      rumGpuTiers: [],
      suppressedBuckets: 2,
    });
    expect(empty).not.toBeNull();
    expect(empty?.communityTiers).toEqual([]);

    // Reject minK < 5
    expect(decodeCommunityBenchmarksSummary({ ...SAMPLE_COMMUNITY_SUMMARY, minK: 4 })).toBeNull();

    // Reject bucket with runs < minK
    const row0 = SAMPLE_COMMUNITY_SUMMARY.communityTiers[0];
    if (!row0) throw new Error('fixture missing communityTiers[0]');
    expect(
      decodeCommunityBenchmarksSummary({
        ...SAMPLE_COMMUNITY_SUMMARY,
        communityTiers: [{ ...row0, runs: 4 }],
      }),
    ).toBeNull();

    // Reject unallowlisted / XSS gpuVendor
    expect(
      decodeCommunityBenchmarksSummary({
        ...SAMPLE_COMMUNITY_SUMMARY,
        communityTiers: [{ ...row0, gpuVendor: '<script>alert(1)</script>' as never }],
      }),
    ).toBeNull();

    // Reject over20Ratio > 1
    expect(
      decodeCommunityBenchmarksSummary({
        ...SAMPLE_COMMUNITY_SUMMARY,
        communityTiers: [{ ...row0, over20Ratio: 1.2 }],
      }),
    ).toBeNull();
  });

  it('formats bytes, linear KiB, timings, and N_amortize edge cases accurately', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(950)).toBe('950 B');
    expect(formatBytes(159_584)).toBe('159.6 kB');
    expect(formatBytes(1_250_000)).toBe('1.25 MB');

    expect(formatLinearKiB(0)).toBe('0 KiB');
    expect(formatLinearKiB(512)).toBe('512 KiB');
    expect(formatLinearKiB(93_184)).toBe('91.00 MiB');

    expect(formatMs(0.52)).toBe('0.52 ms');
    expect(formatMs(16.67)).toBe('16.7 ms');
    expect(formatMs(1820)).toBe('1820 ms');

    expect(formatUs(13.4)).toBe('13.4 µs');
    expect(formatUs(595)).toBe('595 µs');
    expect(formatUs(17_510)).toBe('17.51 ms');

    expect(formatAmortizeCalls(null)).toBe('∞ (JS/TS wins)');
    expect(formatAmortizeCalls(0)).toBe('0 (immediate)');
    expect(formatAmortizeCalls(1)).toBe('1 call');
    expect(formatAmortizeCalls(1200)).toBe('1,200 calls');
  });

  it('computes cold overhead across 50 Mbps Wi-Fi vs 10 Mbps 4G and filters/sorts Pure JS/TS vs WASM', () => {
    const subs = SAMPLE_SNAPSHOT.subsystems;
    const wg = subs[0];
    if (!wg) throw new Error('missing worldgen fixture');

    expect(computeColdTotalMs(wg, 'wifi50')).toBeCloseTo(25.5, 2);
    expect(computeColdTotalMs(wg, 'mobile4g')).toBeCloseTo(103.2, 2);

    const pureTs = filterAndSortSubsystems(subs, 'pure-ts', 'default', 'wifi50');
    const wasmTs = filterAndSortSubsystems(subs, 'wasm+ts-fallback', 'default', 'wifi50');
    const gpuWgsl = filterAndSortSubsystems(subs, 'wgsl-gpu', 'default', 'wifi50');
    expect(pureTs.every((s) => s.runtimeMode === 'pure-ts')).toBe(true);
    expect(wasmTs.every((s) => s.runtimeMode === 'wasm+ts-fallback')).toBe(true);
    expect(gpuWgsl.every((s) => s.runtimeMode === 'wgsl-gpu')).toBe(true);
    expect(pureTs.length + wasmTs.length + gpuWgsl.length).toBe(subs.length);
    expect(pureTs.length).toBe(14); // 12 pure-ts packages + apps/web + apps/collector
    expect(wasmTs.length).toBe(6);
    expect(gpuWgsl.length).toBe(1);

    const byMem = filterAndSortSubsystems(subs, 'all', 'memory-kib', 'wifi50');
    expect(byMem[0]?.id).toBe('packages/worldgen');

    const bySpeedup = filterAndSortSubsystems(subs, 'all', 'speedup', 'wifi50');
    expect(bySpeedup[0]?.id).toBe('packages/worldgen');
    expect(bySpeedup[1]?.id).toBe('packages/noise');

    const byCold4g = filterAndSortSubsystems(subs, 'all', 'cold-ms', 'mobile4g');
    expect(byCold4g[0]?.id).toBe('apps/web');

    const byName = filterAndSortSubsystems(subs, 'all', 'id', 'wifi50');
    expect(byName[0]?.id).toBe('apps/collector');
  });
});
