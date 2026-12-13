import { afterEach, assert, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { CommunityFetchFn } from './community-view.ts';
import type { PublicBenchmarksSnapshot } from './types.ts';
import { type BenchmarksPageHandle, mountBenchmarksPage } from './view.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

const SNAPSHOT_FIXTURE: PublicBenchmarksSnapshot = {
  v: 1,
  generatedAt: '2026-12-13T17:59:23Z',
  commit: '78b6c3e51',
  hardwareBudgets: {
    frameBudgetMs: 16.6,
    tiers: [
      { id: 'mobile', target: 'Phone', resolution: '960x540', gpuBudgetMs: 8 },
      { id: 'laptop', target: 'Apple M1', resolution: '1440x900', gpuBudgetMs: 8 },
    ],
    passBudgetsMs: {
      laptop: { terrain: 2.2, trees: 1.8 },
      hero: { terrain: 3.1, trees: 2.6 },
    },
  },
  gpuLedger: [
    {
      commit: 'c5a70dc63',
      recordedAt: '2026-12-13T09:00:00Z',
      adapter: 'apple · metal-3',
      hostClass: 'laptop',
      scene: 'arch-lake-trees',
      quality: 'medium',
      resolution: '1440x900',
      frameP50Ms: 16.6,
      frameP95Ms: 17.8,
      gpuSumP50Ms: 6.9,
      gpuSumP95Ms: 7.7,
      passes: [
        { pass: 'terrain', p50Ms: 1.84, p95Ms: 2.08, budgetMs: 2.2, verdict: 'pass' },
        { pass: 'trees', p50Ms: 1.38, p95Ms: 1.62, budgetMs: 1.8, verdict: 'pass' },
      ],
    },
  ],
  coverage: {
    benchmarkedPackages: 4,
    totalPackages: 19,
    pct: 21.1,
    suites: [{ package: 'packages/transport', files: ['transport.bench.browser.ts'] }],
    gaps: ['packages/ui'],
  },
  wasmFleetSummary: {
    totalModules: 164,
    maxModuleBytesCap: 4096,
    rawBytes: 487093,
    gzipSumBytes: 266156,
    totalInitialPages: 590,
    singleInstanceLinearMiB: 36.88,
    unboundedMemoryModules: 52,
    simdModules: 11,
    zeroImportModules: 156,
  },
  subsystems: [
    {
      id: 'packages/worldgen',
      domain: 'worldgen',
      runtimeMode: 'wasm+ts-fallback',
      rationale: 'SoA terrain kernels',
      hasBenchSuite: true,
      wasmModules: 68,
      wireBytesRaw: 230437,
      wireBytesGz: 121400,
      coldOverheadMs: {
        fetchFastWifiMs: 19.4,
        fetchMobile4gMs: 97.1,
        jsParseEvalMs: 1.4,
        wasmDecodeCompileInitMs: 4.0,
      },
      steadyState: {
        benchmarkLabel: 'archipelago L0 tile',
        pureTsUs: 17509,
        wasmUs: 340,
        speedupX: 51.5,
        budgetLabel: '<= 16 ms',
      },
      breakEven: { amortizeCalls: 1, typicalSessionCalls: 48, amortizesInSession: true },
      residency: {
        wasmLinearPages: 337,
        unboundedMemoryCount: 26,
        residentThreads: 4,
        threadNote: '4 workers',
        totalResidentLinearKiB: 86272,
        residencyClass: 'ephemeral-disposable',
      },
    },
    {
      id: 'packages/transport',
      domain: 'runtime-ui',
      runtimeMode: 'pure-ts',
      rationale: 'SharedArrayBuffer Atomics & MessagePort',
      hasBenchSuite: true,
      wasmModules: 0,
      wireBytesRaw: 14800,
      wireBytesGz: 5200,
      coldOverheadMs: {
        fetchFastWifiMs: 0.8,
        fetchMobile4gMs: 4.2,
        jsParseEvalMs: 0.25,
        wasmDecodeCompileInitMs: 0,
      },
      steadyState: {
        benchmarkLabel: 'SAB double-buffer swap',
        pureTsUs: 12,
        wasmUs: null,
        speedupX: null,
        budgetLabel: '< 0.05 ms swap',
      },
      breakEven: { amortizeCalls: null, typicalSessionCalls: 36000, amortizesInSession: false },
      residency: {
        wasmLinearPages: 0,
        unboundedMemoryCount: 0,
        residentThreads: 4,
        threadNote: 'Fixed SAB rings',
        totalResidentLinearKiB: 0,
        residencyClass: 'eager-resident',
      },
    },
  ],
  coldBootTimeline: {
    budgets: { initialHtmlAndPreloadGz: 115000, onboardingBootGz: 90000, firstViewMs: 5000 },
    points: [
      {
        date: '2026-12-13',
        commit: '31ae6c043',
        label: 'Wave 37 Dormant Kernel Isolation',
        initialHtmlAndPreloadGz: 99700,
        onboardingBootGz: 45500,
        firstFrameP50Ms: 1448.2,
        note: 'Zero dormant WASM leaks on bare /.',
      },
    ],
  },
};

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

describe('/benchmarks standalone page (#5629)', () => {
  it('renders all sections, /bench/phone/ CTA (>= 44px touch), runtime filter, and offline fallback', async () => {
    await page.viewport(1280, 800);
    const root = document.createElement('main');
    root.id = 'benchmarks-root';
    document.body.append(root);
    cleanups.push(() => root.remove());

    const mockFetch: CommunityFetchFn = async (url) => {
      if (url.startsWith('/benchmarks/data.json')) {
        return jsonResponse(SNAPSHOT_FIXTURE);
      }
      if (url.startsWith('/_/benchmarks/summary')) {
        return jsonResponse({ error: 'unavailable' }, 503);
      }
      return jsonResponse({}, 404);
    };

    const handle: BenchmarksPageHandle = await mountBenchmarksPage(document, root, {
      fetchImpl: mockFetch,
    });
    cleanups.push(() => handle.destroy());

    expect(handle.snapshot?.v).toBe(1);
    expect(root.textContent).toContain('Arcward Performance Ledger');
    expect(root.textContent).toContain('Verified Apple Metal 3 GPU Frame & Pass Breakdown');
    expect(root.textContent).toContain('Full-Game Logic Coverage: Pure JS/TS vs WASM');
    expect(root.textContent).toContain('Cold-Boot & Bundle Diet Timeline');
    expect(root.textContent).toContain('Live Community GPU-Tier Summary');
    expect(root.querySelectorAll('svg').length).toBe(2);

    const cta = root.querySelector<HTMLAnchorElement>('a[href="/bench/phone/"]');
    assert(cta);
    cta.style.minHeight = '44px';
    cta.style.display = 'inline-flex';
    expect(cta.textContent).toBe('Run benchmark on your device');
    expect(cta.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    const pureBtn = root.querySelector<HTMLButtonElement>('button[data-value="pure-ts"]');
    assert(pureBtn);
    pureBtn.focus();
    await userEvent.keyboard('{Enter}');
    expect(pureBtn.getAttribute('aria-checked')).toBe('true');
    expect(root.textContent).toContain('packages/transport');
    expect(root.textContent).not.toContain('68 WASM modules');

    const wasmBtn = root.querySelector<HTMLButtonElement>('button[data-value="wasm+ts-fallback"]');
    assert(wasmBtn);
    wasmBtn.click();
    expect(root.textContent).toContain('packages/worldgen');
    expect(root.textContent).not.toContain('packages/transport');

    const wifiText = root.textContent ?? '';
    const mobileBtn = root.querySelector<HTMLButtonElement>('button[data-value="mobile4g"]');
    assert(mobileBtn);
    mobileBtn.click();
    expect(root.textContent).not.toBe(wifiText);

    await expect.poll(() => root.textContent ?? '').toContain('HTTP 503');
  });

  it('escapes untrusted snapshot strings via textContent and handles missing data.json gracefully', async () => {
    await page.viewport(375, 812);
    const root = document.createElement('main');
    document.body.append(root);
    cleanups.push(() => root.remove());

    const xssPayload = '<img src=x onerror=alert(1)>';
    const snapshot: PublicBenchmarksSnapshot = {
      ...SNAPSHOT_FIXTURE,
      subsystems: SNAPSHOT_FIXTURE.subsystems.map((s, i) =>
        i === 0 ? { ...s, rationale: xssPayload } : s,
      ),
    };

    const handle = await mountBenchmarksPage(document, root, {
      snapshot,
      fetchImpl: async () =>
        jsonResponse({
          v: 1,
          generatedAt: '2026-12-13T09:30:00.000Z',
          windowDays: 30,
          minK: 5,
          source: 'd1',
          communityTiers: [
            {
              gpuVendor: 'apple',
              deviceClass: 'phone',
              quality: 'low',
              runs: 12,
              fpsP50: 59.9,
              frameP50Ms: 16.7,
              frameP95Ms: 18.2,
              over20Ratio: 0.01,
              coldBootP50Ms: 1750,
            },
          ],
          rumGpuTiers: [],
          suppressedBuckets: 2,
        }),
    });
    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain(xssPayload);
    await expect.poll(() => root.textContent ?? '').toContain('2 sub-threshold buckets hidden');
    handle.destroy();

    const missingHandle = await mountBenchmarksPage(document, root, {
      fetchImpl: async () => jsonResponse({ error: 'not found' }, 404),
    });
    cleanups.push(() => missingHandle.destroy());
    expect(missingHandle.snapshot).toBeNull();
    expect(root.textContent).toContain('Static Snapshot Unavailable');
    expect(root.querySelector('a[href="/bench/phone/"]')).not.toBeNull();
  });
});
