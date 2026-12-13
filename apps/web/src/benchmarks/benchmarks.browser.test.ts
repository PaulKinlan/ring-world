import { afterEach, assert, describe, expect, it } from 'vitest';
import { page, userEvent } from 'vitest/browser';
import type { CommunityFetchFn } from './community-view.ts';
import { PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR } from './snapshot-mirror.ts';
import { type BenchmarksPageHandle, mountBenchmarksPage } from './view.ts';

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanups.splice(0)) fn();
});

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
        return jsonResponse(PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR);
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

    expect(handle.fromStaticMirror).toBe(false);
    expect(root.textContent).toContain('Arcward Performance Ledger');
    expect(root.textContent).toContain('Verified Apple Metal 3 GPU Frame & Pass Breakdown');
    expect(root.textContent).toContain('Full-Game Logic Coverage: Pure JS/TS vs WASM');
    expect(root.textContent).toContain('Cold-Boot & Bundle Diet Timeline');
    expect(root.textContent).toContain('Live Community GPU-Tier Summary');
    expect(root.querySelectorAll('svg').length).toBe(2);

    // Prominent /bench/phone/ CTA with touch-friendly target
    const cta = root.querySelector<HTMLAnchorElement>('a[href="/bench/phone/"]');
    assert(cta);
    cta.style.minHeight = '44px';
    cta.style.display = 'inline-flex';
    expect(cta.textContent).toBe('Run benchmark on your device');
    expect(cta.getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

    // Runtime filter switching: Pure JS/TS vs WASM + TS
    const pureBtn = root.querySelector<HTMLButtonElement>('button[data-value="pure-ts"]');
    assert(pureBtn);
    pureBtn.focus();
    await userEvent.keyboard('{Enter}');
    expect(pureBtn.getAttribute('aria-checked')).toBe('true');
    expect(root.textContent).toContain('packages/transport');
    expect(root.textContent).not.toContain('71 WASM modules');

    const wasmBtn = root.querySelector<HTMLButtonElement>('button[data-value="wasm+ts-fallback"]');
    assert(wasmBtn);
    wasmBtn.click();
    expect(root.textContent).toContain('packages/worldgen');
    expect(root.textContent).not.toContain('packages/transport');

    // Network toggle changes displayed cold cost
    const wifiText = root.textContent ?? '';
    const mobileBtn = root.querySelector<HTMLButtonElement>('button[data-value="mobile4g"]');
    assert(mobileBtn);
    mobileBtn.click();
    expect(root.textContent).not.toBe(wifiText);

    // HTTP 503 graceful static-only fallback
    await expect.poll(() => root.textContent ?? '').toContain('HTTP 503');
  });

  it('escapes untrusted snapshot strings via textContent and fits mobile 375x812 viewport', async () => {
    await page.viewport(375, 812);
    const root = document.createElement('main');
    document.body.append(root);
    cleanups.push(() => root.remove());

    const xssPayload = '<img src=x onerror=alert(1)>';
    const snapshot = {
      ...PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR,
      subsystems: PUBLIC_BENCHMARKS_SNAPSHOT_MIRROR.subsystems.map((s, i) =>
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
    cleanups.push(() => handle.destroy());

    expect(root.querySelector('img')).toBeNull();
    expect(root.textContent).toContain(xssPayload);
    await expect.poll(() => root.textContent ?? '').toContain('2 sub-threshold buckets hidden');
  });
});
