import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR } from './snapshot-mirror.ts';
import {
  decodeCommunityBenchmarksSummary,
  decodePublicBenchmarksSnapshot,
  filterSubsystems,
  formatAmortizeCalls,
  formatBytes,
  sortSubsystems,
  totalColdCostMs,
} from './types.ts';

describe('public benchmarks snapshot decoder and helpers (#5629)', () => {
  it('validates the full-game snapshot mirror covering all 19 packages + apps/web + apps/collector', () => {
    const decoded = decodePublicBenchmarksSnapshot(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR);
    expect(decoded).not.toBeNull();
    expect(decoded?.v).toBe(1);
    expect(decoded?.coverage.benchmarkedPackages).toBe(4);
    expect(decoded?.coverage.totalPackages).toBe(19);
    expect(decoded?.wasmFleetSummary.totalModules).toBe(176);
    expect(decoded?.wasmFleetSummary.unboundedMemoryModules).toBe(94);

    const ids = new Set(decoded?.subsystems.map((s) => s.id));
    for (const requiredId of [
      'packages/worldgen',
      'packages/audio',
      'packages/render',
      'packages/sim',
      'packages/detmath',
      'packages/noise',
      'packages/light',
      'packages/rng',
      'packages/transport',
      'packages/ringspec',
      'packages/address',
      'packages/obs',
      'packages/ui',
      'packages/input',
      'packages/content',
      'packages/capabilities',
      'packages/core',
      'packages/perfkit',
      'packages/testkit',
      'apps/web',
      'apps/collector',
    ]) {
      expect(ids.has(requiredId), `missing subsystem ${requiredId}`).toBe(true);
    }
    expect(decoded?.subsystems).toHaveLength(21);
  });

  it('rejects malformed snapshots, software adapters, negative sizes, and prototype pollution keys', () => {
    expect(decodePublicBenchmarksSnapshot(null)).toBeNull();
    expect(decodePublicBenchmarksSnapshot({ ...PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR, v: 2 })).toBeNull();

    const withSoftwareGpu = {
      ...PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR,
      gpuLedger: [
        {
          ...PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.gpuLedger[0],
          adapter: 'google · swiftshader',
        },
      ],
    };
    expect(decodePublicBenchmarksSnapshot(withSoftwareGpu)).toBeNull();

    const withNegativeWire = {
      ...PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR,
      subsystems: PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems.map((s, idx) =>
        idx === 0 ? { ...s, wireBytesGz: -1 } : s,
      ),
    };
    expect(decodePublicBenchmarksSnapshot(withNegativeWire)).toBeNull();

    const polluted = JSON.parse(
      `{"v":1,"__proto__":{"polluted":true}}`,
    ) as Record<string, unknown>;
    expect(decodePublicBenchmarksSnapshot(polluted)).toBeNull();
  });

  it('decodes anonymized k >= 5 community summaries and drops undersized or unknown buckets', () => {
    const valid = decodeCommunityBenchmarksSummary({
      v: 1,
      generatedAt: '2026-12-13T09:30:00.000Z',
      windowDays: 30,
      minK: 5,
      source: 'd1+ae',
      communityTiers: [
        {
          gpuVendor: 'apple',
          deviceClass: 'phone',
          quality: 'low',
          runs: 14,
          fpsP50: 59.8,
          frameP50Ms: 16.7,
          frameP95Ms: 18.4,
          over20Ratio: 0.012,
          coldBootP50Ms: 1820,
        },
        {
          gpuVendor: 'nvidia',
          deviceClass: 'desktop',
          quality: 'high',
          runs: 4, // Below k >= 5: defensively dropped even if server sent it
          fpsP50: 60,
          frameP50Ms: 8.2,
          frameP95Ms: 10.1,
          over20Ratio: 0,
          coldBootP50Ms: 900,
        },
      ],
      rumGpuTiers: [
        {
          gpuVendor: 'apple',
          windows: 120,
          samples: 18400,
          fpsP50: 60,
          frameP50Ms: 16.7,
          frameP95Ms: 17.8,
        },
      ],
      suppressedBuckets: 3,
    });
    expect(valid).not.toBeNull();
    expect(valid?.communityTiers).toHaveLength(1);
    expect(valid?.communityTiers[0]?.gpuVendor).toBe('apple');

    expect(
      decodeCommunityBenchmarksSummary({
        v: 1,
        generatedAt: '2026-12-13T09:30:00.000Z',
        windowDays: 30,
        minK: 3,
        source: 'd1',
        communityTiers: [],
        rumGpuTiers: [],
        suppressedBuckets: 0,
      }),
    ).toBeNull();

    expect(
      decodeCommunityBenchmarksSummary({
        v: 1,
        generatedAt: '2026-12-13T09:30:00.000Z',
        windowDays: 30,
        minK: 5,
        source: 'd1',
        communityTiers: [
          {
            gpuVendor: '<script>alert(1)</script>',
            deviceClass: 'phone',
            quality: 'low',
            runs: 9,
            fpsP50: 60,
            frameP50Ms: 16.6,
            frameP95Ms: 18,
            over20Ratio: 0,
            coldBootP50Ms: 1400,
          },
        ],
        rumGpuTiers: [],
        suppressedBuckets: 0,
      }),
    ).toBeNull();
  });

  it('formats N_amortize, byte counts, cold overhead, and filters/sorts subsystems accurately', () => {
    expect(formatAmortizeCalls(null)).toBe('∞ (JS/TS wins)');
    expect(formatAmortizeCalls(0)).toBe('0');
    expect(formatAmortizeCalls(1500)).toBe('1,500');
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 kB');

    const pureTs = filterSubsystems(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems, 'pure-ts');
    expect(pureTs.length).toBeGreaterThanOrEqual(12);
    expect(pureTs.every((e) => e.runtimeMode === 'pure-ts')).toBe(true);

    const wasm = filterSubsystems(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems, 'wasm+ts-fallback');
    expect(wasm.length).toBeGreaterThanOrEqual(6);
    expect(wasm.every((e) => e.runtimeMode === 'wasm+ts-fallback')).toBe(true);

    const wgsl = filterSubsystems(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems, 'wgsl-gpu');
    expect(wgsl.some((e) => e.id === 'packages/render')).toBe(true);

    const worldgen = PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems.find(
      (s) => s.id === 'packages/worldgen',
    );
    expect(worldgen).toBeDefined();
    if (worldgen) {
      const wifiCold = totalColdCostMs(worldgen, 'wifi50');
      const mobileCold = totalColdCostMs(worldgen, 'mobile4g');
      expect(mobileCold).toBeGreaterThan(wifiCold);
    }

    const byMem = sortSubsystems(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems, 'residentMem');
    expect(byMem[0]?.residency.totalResidentLinearKiB).toBeGreaterThanOrEqual(
      byMem[byMem.length - 1]?.residency.totalResidentLinearKiB ?? 0,
    );
  });

  it('contains zero unsafe HTML sinks (innerHTML/outerHTML/insertAdjacentHTML) or inline scripts', () => {
    const srcDir = resolve(import.meta.dirname);
    for (const file of [
      'types.ts',
      'dom.ts',
      'charts.ts',
      'subsystems-view.ts',
      'community-view.ts',
      'view.ts',
      'entry.ts',
      'snapshot-mirror.ts',
    ]) {
      const text = readFileSync(resolve(srcDir, file), 'utf8');
      expect(text).not.toMatch(/innerHTML|outerHTML|insertAdjacentHTML/i);
    }
    const html = readFileSync(resolve(srcDir, '../../benchmarks/index.html'), 'utf8');
    expect(html).not.toMatch(/<script(?![^>]*\bsrc=)/i);
    expect(html).toContain('/src/benchmarks/entry.ts');
    expect(html).toContain('/bench/phone/');
  });
});
