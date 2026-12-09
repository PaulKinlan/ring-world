import {
  FRAME_INTERVAL_METRIC,
  frameMetric,
  gpuPassMetric,
  type ObsRecord,
  renderPhaseMetric,
  tickMetric,
  tilesMetric,
} from '@arcward/core';
import { describe, expect, it, vi } from 'vitest';
import { mountFake } from '../../test-mount.ts';

const SUMMARY_RE = /Main thread [\d.]+ ms avg, \d+ fps/;
// perf-hud invalidates on a 250 ms interval and needs 2 rAF ticks plus a ResizeObserver callback;
// under concurrent 2-core CI (`pnpm check:all --concurrency=3`), SwiftShader load can stall initial
// rAF delivery past 3 s (#549), so wait up to 15 s without loosening the measured-state assertions.
const MEASURED_TIMEOUT_MS = 15_000;

async function waitForMeasuredGraph(
  ui: { flush(): void },
  el: HTMLElement,
  canvas: HTMLCanvasElement,
): Promise<void> {
  await vi.waitFor(
    () => {
      ui.flush();
      expect(el.textContent).toMatch(SUMMARY_RE);
      expect(canvas.width).toBeGreaterThan(0);
    },
    { timeout: MEASURED_TIMEOUT_MS, interval: 5 },
  );
}

const hist = (th: ObsRecord['th'], n: string, p95: number): ObsRecord => ({
  k: 'hist',
  n,
  th,
  t: Date.now(),
  count: 60,
  p50: p95 / 2,
  p95,
  p99: p95,
  max: p95,
});

describe('perf-hud', () => {
  it('measures main-thread frames and draws the graph while shown', async () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    const el = panel('perf-hud');
    const canvas = el.querySelector('canvas') as HTMLCanvasElement;
    await waitForMeasuredGraph(ui, el, canvas);
  });

  it('shows per-thread and per-pass bars with non-colour budget indicators and counters', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.sink.write([
      hist('render', frameMetric('render'), 2.6), // 86.7% of 3 ms -> WARN
      hist('sim', tickMetric('sim'), 3), // 150% of 2 ms -> OVER
      hist('render', gpuPassMetric('sky'), 1), // 12.5% of 8 ms -> OK
      hist('render', renderPhaseMetric('upload'), 0.5), // 16.7% of 3 ms -> OK
      { k: 'count', n: tilesMetric('queue'), th: 'render', t: Date.now(), v: 7 },
    ]);
    ui.flush();
    const el = panel('perf-hud');
    const names = [...el.querySelectorAll('.aw-name')].map((n) => n.textContent);
    expect(names).toEqual(['render', 'sim', 'sky', 'upload']);
    const bars = [...el.querySelectorAll('.aw-bar')];
    expect(bars[0]?.classList.contains('aw-near')).toBe(true);
    expect(bars[1]?.classList.contains('aw-over')).toBe(true);
    expect(bars[2]?.classList.contains('aw-over')).toBe(false);
    expect(bars[2]?.classList.contains('aw-near')).toBe(false);
    // Non-colour status badges + meter ARIA values (30-accessibility).
    const badges = [...el.querySelectorAll<HTMLElement>('.aw-badge')];
    expect(badges.map((b) => b.dataset.status)).toEqual(['warn', 'over', 'ok', 'ok']);
    expect(badges[0]?.textContent).toContain('WARN');
    expect(badges[1]?.textContent).toContain('OVER');
    expect(badges[2]?.textContent).toContain('OK');
    expect(bars[0]?.getAttribute('role')).toBe('meter');
    expect(bars[0]?.getAttribute('aria-valuetext')).toContain('near budget');
    expect(bars[1]?.getAttribute('aria-valuetext')).toBe('3.00 ms of 2.00 ms (over budget)');
    // Over-budget aria-valuenow must stay clamped within [aria-valuemin, aria-valuemax].
    expect(bars[1]?.getAttribute('aria-valuenow')).toBe('2.00');
    expect(bars[1]?.getAttribute('aria-valuemax')).toBe('2');
    expect(bars[2]?.getAttribute('aria-valuetext')).toContain('within budget');
    expect(el.textContent).toContain('tiles.queue (render)');
  });

  it('keeps distinct DOM rows when two metrics share a display label', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.sink.write([
      hist('render', frameMetric('render'), 1.2),
      hist('render', tickMetric('render'), 2.7),
    ]);
    ui.flush();
    const el = panel('perf-hud');
    const firstRows = [...el.querySelectorAll('.aw-bar-row')];
    expect(firstRows.length).toBe(2);
    expect([...el.querySelectorAll('.aw-bar-val')].map((v) => v.textContent)).toEqual([
      '1.20 ms',
      '2.70 ms',
    ]);

    ui.sink.write([
      hist('render', frameMetric('render'), 1.5),
      hist('render', tickMetric('render'), 3.4),
    ]);
    ui.flush();
    const nextRows = [...el.querySelectorAll('.aw-bar-row')];
    expect(nextRows.length).toBe(2);
    expect(nextRows[0]).toBe(firstRows[0]);
    expect(nextRows[1]).toBe(firstRows[1]);
    expect([...el.querySelectorAll('.aw-bar-val')].map((v) => v.textContent)).toEqual([
      '1.50 ms',
      '3.40 ms',
    ]);
  });

  it('reuses bar DOM nodes across updates so hover tooltips survive', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.sink.write([
      hist('render', frameMetric('render'), 1.2),
      hist('sim', tickMetric('sim'), 0.8),
      hist('render', gpuPassMetric('sky'), 1.0),
    ]);
    ui.flush();
    const el = panel('perf-hud');
    const firstRows = [...el.querySelectorAll('.aw-bar-row')];
    const firstBars = [...el.querySelectorAll('.aw-bar')];
    const firstBadges = [...el.querySelectorAll('.aw-badge')];
    expect(firstRows.length).toBe(3);

    // Push updated timings for the same labels — nodes must remain strictly identical.
    ui.sink.write([
      hist('render', frameMetric('render'), 2.7),
      hist('sim', tickMetric('sim'), 2.5),
      hist('render', gpuPassMetric('sky'), 1.4),
    ]);
    ui.flush();
    const nextRows = [...el.querySelectorAll('.aw-bar-row')];
    const nextBars = [...el.querySelectorAll('.aw-bar')];
    const nextBadges = [...el.querySelectorAll('.aw-badge')];
    expect(nextRows.length).toBe(3);
    for (let i = 0; i < firstRows.length; i++) {
      expect(nextRows[i]).toBe(firstRows[i]);
      expect(nextBars[i]).toBe(firstBars[i]);
      expect(nextBadges[i]).toBe(firstBadges[i]);
    }
    expect(nextBars[0]?.classList.contains('aw-near')).toBe(true);
    expect(nextBars[1]?.classList.contains('aw-over')).toBe(true);
    expect((nextBadges[1] as HTMLElement).dataset.status).toBe('over');
  });

  it('hides sections with no data', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.flush();
    const subs = [...panel('perf-hud').querySelectorAll('.aw-sub')];
    for (const s of subs) expect((s.parentElement as HTMLElement).hidden).toBe(true);
  });

  it('never reads canvas.clientWidth or canvas.clientHeight during flush (no forced layout)', async () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    const el = panel('perf-hud');
    const canvas = el.querySelector('canvas') as HTMLCanvasElement;
    let layoutReads = 0;
    const widthDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientWidth');
    const heightDesc = Object.getOwnPropertyDescriptor(Element.prototype, 'clientHeight');
    Object.defineProperty(canvas, 'clientWidth', {
      configurable: true,
      get() {
        layoutReads++;
        return widthDesc?.get?.call(this) ?? 0;
      },
    });
    Object.defineProperty(canvas, 'clientHeight', {
      configurable: true,
      get() {
        layoutReads++;
        return heightDesc?.get?.call(this) ?? 0;
      },
    });
    try {
      ui.update({ dayFraction: 0.75, mode: 'fly' });
      ui.flush();
      ui.sink.write([hist('render', gpuPassMetric('sky'), 1.3)]);
      ui.flush();
      await waitForMeasuredGraph(ui, el, canvas);
      expect(layoutReads).toBe(0);
    } finally {
      delete (canvas as { clientWidth?: number }).clientWidth;
      delete (canvas as { clientHeight?: number }).clientHeight;
    }
  });

  it('plots a click-selected pass sparkline and toggles selection back off (#288)', async () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    const el = panel('perf-hud');
    const canvas = el.querySelector('canvas') as HTMLCanvasElement;
    await waitForMeasuredGraph(ui, el, canvas);

    ui.sink.write([
      hist('render', gpuPassMetric('sky'), 1.2),
      hist('render', gpuPassMetric('terrain'), 3.4),
    ]);
    ui.flush();

    const inspect = el.querySelector<HTMLElement>('.aw-hud-inspect') as HTMLElement;
    expect(inspect.hidden).toBe(true);

    const skyRow = el.querySelector<HTMLElement>('[data-metric="sky"]') as HTMLElement;
    const skyBtn = skyRow.querySelector<HTMLButtonElement>('button.aw-name') as HTMLButtonElement;
    skyRow.click();
    ui.flush();

    expect(skyRow.classList.contains('aw-selected')).toBe(true);
    expect(skyBtn.getAttribute('aria-pressed')).toBe('true');
    expect(inspect.hidden).toBe(false);
    expect(inspect.textContent).toContain('Inspecting sky:');
    expect(inspect.textContent).toContain('1.20 ms');
    expect(inspect.textContent).toContain('1 sample');

    // Subsequent histogram arrivals append samples to the selected sparkline without replacing row nodes.
    ui.sink.write([hist('render', gpuPassMetric('sky'), 2.4)]);
    ui.flush();
    expect(el.querySelector('[data-metric="sky"]')).toBe(skyRow);
    expect(inspect.textContent).toContain('2.40 ms');
    expect(inspect.textContent).toContain('2 samples');

    // Second click deselects and hides the inspect caption cleanly.
    skyBtn.click();
    ui.flush();
    expect(skyRow.classList.contains('aw-selected')).toBe(false);
    expect(skyBtn.getAttribute('aria-pressed')).toBe('false');
    expect(inspect.hidden).toBe(true);
  });

  it('exports perf JSON via 1-click Copy JSON and falls back cleanly if clipboard refuses (#288)', async () => {
    const copied: string[] = [];
    let shouldFail = false;
    const { panel, ui } = mountFake({
      origin: 'https://arcward.example',
      copyText: async (text) => {
        if (shouldFail) throw new Error('denied');
        copied.push(text);
      },
    });
    ui.toggleHud(true);
    ui.sink.write([
      {
        k: 'event',
        n: 'gpu',
        th: 'render',
        t: Date.now(),
        d: { vendor: 'apple', architecture: 'metal-3', timestamps: true },
      },
      {
        k: 'event',
        n: 'quality.start',
        th: 'main',
        t: Date.now(),
        d: { quality: 'high', reason: 'default' },
      },
      hist('render', gpuPassMetric('sky'), 1.6),
      { k: 'count', n: tilesMetric('queue'), th: 'render', t: Date.now(), v: 5 },
    ]);
    ui.flush();

    const el = panel('perf-hud');
    const copyBtn = el.querySelector<HTMLButtonElement>('button.aw-hud-copy') as HTMLButtonElement;
    copyBtn.click();
    await vi.waitFor(
      () => {
        expect(copied.length).toBe(1);
      },
      { interval: 5 },
    );

    const parsed = JSON.parse(copied[0] ?? '{}') as {
      url: string;
      adapter: Record<string, unknown> | null;
      quality: string | null;
      histograms: Record<string, { p95: number; p50: number; status: string }>;
      counters: Record<string, { value: number }>;
    };
    expect(parsed.url).toContain('https://arcward.example/r/');
    expect(parsed.adapter).toEqual({
      vendor: 'apple',
      architecture: 'metal-3',
      timestamps: true,
    });
    expect(parsed.quality).toBe('high');
    expect(parsed.histograms['gpu.sky']?.p95).toBe(1.6);
    expect(parsed.histograms['gpu.sky']?.p50).toBe(0.8);
    expect(parsed.histograms['gpu.sky']?.status).toBe('ok');
    expect(parsed.counters['tiles.queue (render)']?.value).toBe(5);

    const copyBox = el.querySelector<HTMLInputElement>('input.aw-link') as HTMLInputElement;
    expect(copyBox.hidden).toBe(true);

    shouldFail = true;
    copyBtn.click();
    await vi.waitFor(
      () => {
        expect(copyBox.hidden).toBe(false);
      },
      { interval: 5 },
    );
    expect(copyBox.value).toContain('"gpu.sky"');
  });

  it('omits the quality bar when no quality callbacks are provided (#300)', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    expect(panel('perf-hud').querySelector('[data-role="quality-bar"]')).toBeNull();
  });

  it('renders High/Low quality toggle and updates backing resolution in place (#300)', () => {
    let current = { quality: 'high' as 'low' | 'high', width: 1920, height: 1080, dpr: 2 };
    const listeners = new Set<(info: typeof current) => void>();
    const switched: ('low' | 'high')[] = [];
    const { panel, ui, root } = mountFake({
      getQualityInfo: () => current,
      subscribeQuality(fn) {
        listeners.add(fn);
        return () => {
          listeners.delete(fn);
        };
      },
      setQuality(q) {
        switched.push(q);
        current =
          q === 'low'
            ? { quality: 'low', width: 1440, height: 810, dpr: 1.5 }
            : { quality: 'high', width: 1920, height: 1080, dpr: 2 };
        for (const fn of listeners) fn(current);
      },
    });
    ui.toggleHud(true);
    const el = panel('perf-hud');
    const badge = el.querySelector<HTMLElement>('[data-role="quality-res"]');
    const highBtn = el.querySelector<HTMLButtonElement>('button[data-quality="high"]');
    const lowBtn = el.querySelector<HTMLButtonElement>('button[data-quality="low"]');

    expect(badge?.textContent).toBe('1920×1080 · high');
    expect(highBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(lowBtn?.getAttribute('aria-pressed')).toBe('false');

    // Clicking already-active High is a no-op; pointer click on Low blurs focus (#327),
    // while keyboard activation (detail === 0) preserves focus (WCAG 2.4.7, #979).
    highBtn?.click();
    expect(switched).toEqual([]);

    lowBtn?.focus();
    lowBtn?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, detail: 1 }));
    expect(document.activeElement).not.toBe(lowBtn);
    expect(switched).toEqual(['low']);
    expect(el.querySelector('[data-role="quality-res"]')).toBe(badge);
    expect(badge?.textContent).toBe('1440×810 · low');
    expect(lowBtn?.getAttribute('aria-pressed')).toBe('true');
    expect(highBtn?.getAttribute('aria-pressed')).toBe('false');
    expect(root.querySelector('.aw-toast')?.textContent).toBe('Render quality · Low');

    // Keyboard activation (detail === 0) on High preserves focus.
    highBtn?.focus();
    highBtn?.click();
    expect(document.activeElement).toBe(highBtn);
    expect(switched).toEqual(['low', 'high']);

    // Switch back to Low before testing external resize.
    lowBtn?.click();
    expect(switched).toEqual(['low', 'high', 'low']);

    // External resize updates the same badge node without allocating a new element.
    current = { quality: 'low', width: 1200, height: 675, dpr: 1.5 };
    for (const fn of listeners) fn(current);
    expect(el.querySelector('[data-role="quality-res"]')).toBe(badge);
    expect(badge?.textContent).toBe('1200×675 · low');
    expect(listeners.size).toBe(1);

    ui.destroy();
    expect(listeners.size).toBe(0);
    // Late obs batch after destroy must not throw or re-open telemetry bars (#697).
    ui.sink.write([hist('render', gpuPassMetric('sky'), 2.1)]);
    ui.flush();
  });

  it('shows green OK for frame interval at locked 60 Hz (16.7-17.8 ms) and WARN/OVER on real drops (#1155)', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);

    // Locked 60 Hz display vsync (17.4 ms p95 against 16.6 ms total) must show OK, not red OVER.
    ui.sink.write([hist('render', FRAME_INTERVAL_METRIC, 17.4)]);
    ui.flush();
    const el = panel('perf-hud');
    const row = el.querySelector<HTMLElement>('[data-metric="frame interval"]') as HTMLElement;
    const bar = row.querySelector<HTMLElement>('.aw-bar') as HTMLElement;
    const badge = row.querySelector<HTMLElement>('.aw-badge') as HTMLElement;
    expect(badge.dataset.status).toBe('ok');
    expect(badge.textContent).toContain('OK');
    expect(bar.classList.contains('aw-over')).toBe(false);
    expect(bar.classList.contains('aw-near')).toBe(false);
    expect(bar.getAttribute('aria-valuetext')).toContain('within budget');

    // Moderate hitch (20.5 ms, between 1.1x and 1.5x) transitions to WARN.
    ui.sink.write([hist('render', FRAME_INTERVAL_METRIC, 20.5)]);
    ui.flush();
    expect(badge.dataset.status).toBe('warn');
    expect(badge.textContent).toContain('WARN');
    expect(bar.classList.contains('aw-near')).toBe(true);
    expect(bar.classList.contains('aw-over')).toBe(false);

    // Severe drop (26.0 ms, > 1.5x) transitions to OVER.
    ui.sink.write([hist('render', FRAME_INTERVAL_METRIC, 26.0)]);
    ui.flush();
    expect(badge.dataset.status).toBe('over');
    expect(badge.textContent).toContain('OVER');
    expect(bar.classList.contains('aw-over')).toBe(true);
  });
});
