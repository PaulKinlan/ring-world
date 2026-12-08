import type { ObsRecord } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import { mountFake } from '../../test-mount.ts';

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
    await new Promise((r) => setTimeout(r, 300));
    ui.flush();
    const el = panel('perf-hud');
    expect(el.textContent).toMatch(/Main thread [\d.]+ ms avg, \d+ fps/);
    const canvas = el.querySelector('canvas') as HTMLCanvasElement;
    expect(canvas.width).toBeGreaterThan(0);
  });

  it('shows per-thread and per-pass bars against their budgets, and counters', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.sink.write([
      hist('render', 'render.frame', 2),
      hist('sim', 'sim.tick', 3),
      hist('render', 'gpu.sky', 1),
      hist('render', 'render.upload', 0.5),
      { k: 'count', n: 'tiles.queue', th: 'render', t: Date.now(), v: 7 },
    ]);
    ui.flush();
    const el = panel('perf-hud');
    const names = [...el.querySelectorAll('.aw-name')].map((n) => n.textContent);
    expect(names).toEqual(['render', 'sim', 'sky', 'upload']);
    // sim at 3 ms is over its 2 ms budget; render at 2 ms is within its 3 ms.
    const bars = [...el.querySelectorAll('.aw-bar')];
    expect(bars[1]?.classList.contains('aw-over')).toBe(true);
    expect(bars[0]?.classList.contains('aw-over')).toBe(false);
    expect(el.textContent).toContain('tiles.queue (render)');
  });

  it('hides sections with no data', () => {
    const { panel, ui } = mountFake();
    ui.toggleHud(true);
    ui.flush();
    const subs = [...panel('perf-hud').querySelectorAll('.aw-sub')];
    for (const s of subs) expect((s.parentElement as HTMLElement).hidden).toBe(true);
  });
});
