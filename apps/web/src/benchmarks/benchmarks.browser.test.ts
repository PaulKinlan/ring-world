// Playwright Chromium browser tests for the standalone `/benchmarks` page
// (Task web-public-benchmarks-page #5629, Design 69 §3.5).
import { afterEach, describe, expect, it } from 'vitest';
import { page } from 'vitest/browser';
import rawBenchmarksHtml from '../../benchmarks/index.html?raw';
import { SAMPLE_COMMUNITY_SUMMARY, SAMPLE_SNAPSHOT } from './fixtures/sample-snapshot.ts';
import { type BenchmarksController, mountBenchmarksPage } from './mount.ts';

function parseRgb(color: string): [number, number, number] {
  const m = color.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)/);
  if (!m) return [0, 0, 0];
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function relativeLuminance([r, g, b]: [number, number, number]): number {
  const lin = [r, g, b].map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
}

function contrastRatio(fg: string, bg: string): number {
  const l1 = relativeLuminance(parseRgb(fg));
  const l2 = relativeLuminance(parseRgb(bg));
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

/** Mounts the real `apps/web/benchmarks/index.html` stylesheet and shell into `document` safely. */
function mountHtmlShell(): { style: HTMLStyleElement; root: HTMLElement } {
  const parsed = new DOMParser().parseFromString(rawBenchmarksHtml, 'text/html');
  const styleEl = parsed.querySelector('style');
  const appEl = parsed.getElementById('bench-app');
  if (!styleEl || !appEl) {
    throw new Error('benchmarks/index.html must include <style> and #bench-app');
  }
  const style = document.createElement('style');
  style.textContent = styleEl.textContent ?? '';
  document.head.append(style);

  const root = document.importNode(appEl, true);
  document.body.replaceChildren(root);
  return { style, root };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
}

describe('/benchmarks standalone page (Chromium, #5629)', () => {
  let controller: BenchmarksController | null = null;
  let injectedStyle: HTMLStyleElement | null = null;

  afterEach(() => {
    controller?.dispose();
    controller = null;
    injectedStyle?.remove();
    injectedStyle = null;
    document.body.replaceChildren();
  });

  it('renders all 5 sections, /bench/phone/ CTA, Metal 3 SVG chart, Pure JS/TS vs WASM filter & keyboard nav, and live k>=5 community table with WCAG AA contrast', async () => {
    await page.viewport(1280, 800);
    const { style, root } = mountHtmlShell();
    injectedStyle = style;

    const requestedUrls: string[] = [];
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      requestedUrls.push(url);
      if (url === '/benchmarks/data.json') {
        return jsonResponse(SAMPLE_SNAPSHOT);
      }
      if (url.startsWith('/_/benchmarks/summary')) {
        const win = new URL(url, 'https://arcward.app').searchParams.get('window');
        const days = win === '7d' ? 7 : win === '90d' ? 90 : 30;
        return jsonResponse({ ...SAMPLE_COMMUNITY_SUMMARY, windowDays: days });
      }
      return new Response('not found', { status: 404 });
    };

    controller = await mountBenchmarksPage(root, { fetchImpl: fetchMock });

    // Wait a microtask for community fetch to resolve.
    await new Promise((r) => setTimeout(r, 20));

    // Prominent /bench/phone/ CTA + nav links + WCAG AA contrast + >= 44px height.
    const cta = root.querySelector<HTMLAnchorElement>('[data-bench-cta="phone"]');
    expect(cta).not.toBeNull();
    expect(cta?.getAttribute('href')).toBe('/bench/phone/');
    expect(cta?.textContent?.trim()).toBe('Run benchmark on your device');
    expect(cta?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(44);
    if (cta) {
      const cs = getComputedStyle(cta);
      expect(contrastRatio(cs.color, cs.backgroundColor)).toBeGreaterThanOrEqual(4.5);
    }

    expect(root.querySelector('a[href="/changelog"]')?.textContent).toContain('Changelog');
    expect(root.querySelector('a[href="/"]')?.textContent).toContain('Play Arcward');

    // Section 1: KPI tiles
    expect(root.querySelectorAll('#bench-kpis-body .bench-kpi')).toHaveLength(4);
    expect(root.querySelector('#bench-kpis-body')?.textContent).toContain('4 / 19 pkgs');
    expect(root.querySelector('#bench-kpis-body')?.textContent).toContain('176 mods');

    // Section 2: Metal 3 GPU SVG chart & interactive run switcher
    const gpuSvg = root.querySelector('#bench-gpu-body svg[role="img"]');
    expect(gpuSvg).not.toBeNull();
    expect(root.querySelector('#bench-gpu-body')?.textContent).toContain('apple · metal-3');
    const secondRunRadio = root.querySelector<HTMLButtonElement>(
      '#bench-gpu-body [role="radio"][data-value="1"]',
    );
    secondRunRadio?.click();
    expect(root.querySelector('#bench-gpu-body')?.textContent).toContain('storm-rain');
    expect(root.querySelector('#bench-gpu-body')?.textContent).toContain('▲ Over');

    // Section 3: Full-game Pure JS/TS vs WASM scorecard (all 21 entries + interactive filter & keyboard nav)
    const countBanner = root.querySelector('[data-subsystems-count="true"]');
    expect(countBanner?.textContent).toContain('Showing 21 of 21 subsystems');
    expect(root.querySelector('#bench-subsystems-body')?.textContent).toContain('∞ (JS/TS wins)');
    expect(root.querySelector('#bench-subsystems-body')?.textContent).toContain('94 unbounded');
    expect(root.querySelector('#bench-subsystems-body')?.textContent).toContain(
      'shared-memory-candidate',
    );

    const pureTsBtn = root.querySelector<HTMLButtonElement>(
      '#bench-subsystems-body [role="radio"][data-value="pure-ts"]',
    );
    pureTsBtn?.click();
    expect(countBanner?.textContent).toContain('Showing 14 of 21 subsystems');
    expect(root.querySelectorAll('#bench-subsystems-body tbody tr')).toHaveLength(14);

    // ArrowRight keyboard navigation moves from Pure JS/TS -> WASM + TS cleanly.
    pureTsBtn?.focus();
    pureTsBtn?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    expect(countBanner?.textContent).toContain('Showing 6 of 21 subsystems');
    expect(document.activeElement?.getAttribute('data-value')).toBe('wasm+ts-fallback');

    // Toggle 10 Mbps 4G network reference updates cold fetch column.
    const mobile4gBtn = root.querySelector<HTMLButtonElement>(
      '#bench-subsystems-body [role="radio"][data-value="mobile4g"]',
    );
    mobile4gBtn?.click();
    expect(countBanner?.textContent).toContain('10 Mbps 4G');

    // Section 4: Cold-boot SVG chart & table
    expect(root.querySelector('#bench-cold-boot-body svg[role="img"]')).not.toBeNull();
    expect(root.querySelector('#bench-cold-boot-body')?.textContent).toContain('159.6 kB');

    // Section 5: Live k>=5 community table + window switch
    expect(root.querySelector('#bench-community-body')?.textContent).toContain(
      'k ≥ 5 anonymity enforced',
    );
    expect(root.querySelector('#bench-community-body')?.textContent).toContain(
      '3 buckets suppressed',
    );
    expect(root.querySelector('#bench-community-body')?.textContent).toContain('apple');

    const win7d = root.querySelector<HTMLButtonElement>(
      '#bench-community-body [role="radio"][data-value="7d"]',
    );
    win7d?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(requestedUrls).toContain('/_/benchmarks/summary?window=7d');
    expect(root.querySelector('#bench-community-body')?.textContent).toContain('last 7 days');

    // Responsive mobile viewport (375×812) keeps CTA >= 44px with zero horizontal body overflow.
    await page.viewport(375, 812);
    expect(cta?.getBoundingClientRect().height ?? 0).toBeGreaterThanOrEqual(44);
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(376);
  });

  it('handles offline / HTTP 503 / HTTP 429 / 0-bucket community states without breaking verified static sections', async () => {
    await page.viewport(1280, 800);
    const { style, root } = mountHtmlShell();
    injectedStyle = style;

    let communityMode: '503' | '429' | 'empty' | 'offline' = '503';
    const fetchMock: typeof fetch = async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (url === '/benchmarks/data.json') return jsonResponse(SAMPLE_SNAPSHOT);
      if (communityMode === 'offline') throw new TypeError('Failed to fetch');
      if (communityMode === '503') return new Response('down', { status: 503 });
      if (communityMode === '429') return new Response('rate limited', { status: 429 });
      return jsonResponse({
        ...SAMPLE_COMMUNITY_SUMMARY,
        communityTiers: [],
        rumGpuTiers: [],
        suppressedBuckets: 4,
      });
    };

    controller = await mountBenchmarksPage(root, { fetchImpl: fetchMock, communityTimeoutMs: 500 });
    await new Promise((r) => setTimeout(r, 20));

    // Verified static sections still rendered cleanly!
    expect(root.querySelectorAll('#bench-kpis-body .bench-kpi')).toHaveLength(4);
    expect(
      root.querySelector('#bench-community-body [data-community-fallback="true"]')?.textContent,
    ).toContain('HTTP 503');

    // Retry under 429
    communityMode = '429';
    root.querySelector<HTMLButtonElement>('[data-community-retry="true"]')?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      root.querySelector('#bench-community-body [data-community-fallback="true"]')?.textContent,
    ).toContain('HTTP 429');

    // Retry under 0 buckets meeting k >= 5
    communityMode = 'empty';
    root.querySelector<HTMLButtonElement>('[data-community-retry="true"]')?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      root.querySelector('#bench-community-body [data-community-fallback="true"]')?.textContent,
    ).toContain('k ≥ 5');
    expect(
      root.querySelector('#bench-community-body [data-community-fallback="true"]')?.textContent,
    ).toContain('4 small buckets');

    // Retry under offline network throw
    communityMode = 'offline';
    root.querySelector<HTMLButtonElement>('[data-community-retry="true"]')?.click();
    await new Promise((r) => setTimeout(r, 20));
    expect(
      root.querySelector('#bench-community-body [data-community-fallback="true"]')?.textContent,
    ).toContain('offline');
  });

  it('renders malicious XSS payload strings strictly as literal textContent with zero injected HTML nodes', async () => {
    const { style, root } = mountHtmlShell();
    injectedStyle = style;

    const payload = '<img src=x onerror="window.__xss=1"><script>window.__xss=2</script>';
    const firstGpu = SAMPLE_SNAPSHOT.gpuLedger[0];
    const firstSub = SAMPLE_SNAPSHOT.subsystems[0];
    if (!firstGpu || !firstSub) throw new Error('missing fixture');
    const xssSnapshot = {
      ...SAMPLE_SNAPSHOT,
      gpuLedger: [{ ...firstGpu, scene: payload }],
      subsystems: [{ ...firstSub, rationale: payload }],
    };

    controller = await mountBenchmarksPage(root, {
      fetchImpl: async (input) => {
        const url =
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url === '/benchmarks/data.json') return jsonResponse(xssSnapshot);
        return jsonResponse(SAMPLE_COMMUNITY_SUMMARY);
      },
    });
    await new Promise((r) => setTimeout(r, 20));

    expect(root.querySelectorAll('img')).toHaveLength(0);
    expect(root.querySelectorAll('script')).toHaveLength(0);
    expect((window as unknown as Record<string, unknown>).__xss).toBeUndefined();
    expect(root.querySelector('#bench-subsystems-body')?.textContent).toContain(payload);
  });
});
