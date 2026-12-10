import { describe, expect, it } from 'vitest';
import { createSlowFrameDetector, type IntervalWindow, SIXTY_HZ_MS } from './detector.ts';

/** A 5 s window at a steady frame interval. */
function steady(intervalMs: number, spanMs = 5000): IntervalWindow {
  return { count: Math.round(spanMs / intervalMs), p95: intervalMs, spanMs };
}
/** 60 Hz with a share of frames taking two refreshes. */
function mixed(lateShare: number): IntervalWindow {
  const mean = SIXTY_HZ_MS * (1 + lateShare);
  return {
    count: Math.round(5000 / mean),
    p95: lateShare >= 0.05 ? 2 * SIXTY_HZ_MS : SIXTY_HZ_MS,
    spanMs: 5000,
  };
}
function feed(d: ReturnType<typeof createSlowFrameDetector>, ws: IntervalWindow[]): string[] {
  return ws.map((w) => d.observe(w));
}

describe('createSlowFrameDetector', () => {
  it('never triggers at a steady 60 fps', () => {
    const d = createSlowFrameDetector();
    const out = feed(
      d,
      Array.from({ length: 20 }, () => steady(SIXTY_HZ_MS)),
    );
    expect(out.slice(0, 2)).toEqual(['warmup', 'warmup']);
    expect(new Set(out.slice(2))).toEqual(new Set(['ok']));
    expect(d.lastFps).toBeCloseTo(60, 0);
  });

  it('triggers after three slow windows once the warm-up is over (30 fps)', () => {
    const d = createSlowFrameDetector();
    const out = feed(
      d,
      Array.from({ length: 5 }, () => steady(2 * SIXTY_HZ_MS)),
    );
    expect(out).toEqual(['warmup', 'warmup', 'slow', 'slow', 'triggered']);
    expect(d.lastFps).toBeCloseTo(30, 0);
  });

  it('ignores a slow boot: the warm-up windows are not counted', () => {
    const d = createSlowFrameDetector();
    const out = feed(d, [steady(200), steady(100), steady(SIXTY_HZ_MS), steady(SIXTY_HZ_MS)]);
    expect(out).toEqual(['warmup', 'warmup', 'ok', 'ok']);
  });

  it('counts a third of the frames missing a refresh (45 fps) as slow, a tenth as fine', () => {
    const slow = createSlowFrameDetector({ warmupWindows: 0 });
    expect(slow.observe(mixed(0.4))).toBe('slow');
    const fine = createSlowFrameDetector({ warmupWindows: 0 });
    expect(fine.observe(mixed(0.1))).toBe('ok');
  });

  it('starts the count again after one good window', () => {
    const d = createSlowFrameDetector({ warmupWindows: 0 });
    const s = steady(2 * SIXTY_HZ_MS);
    expect(feed(d, [s, s, steady(SIXTY_HZ_MS), s, s])).toEqual([
      'slow',
      'slow',
      'ok',
      'slow',
      'slow',
    ]);
    expect(d.observe(s)).toBe('triggered');
  });

  it('treats a window with few frames as a pause and warms up again', () => {
    const d = createSlowFrameDetector();
    const s = steady(2 * SIXTY_HZ_MS);
    feed(d, [s, s, s, s]);
    expect(d.observe({ count: 3, p95: 900, spanMs: 5000 })).toBe('pause');
    expect(feed(d, [s, s, s, s, s])).toEqual(['warmup', 'warmup', 'slow', 'slow', 'triggered']);
  });

  it('does not call a gap in the loop slow: half the frames, none of them late', () => {
    const d = createSlowFrameDetector({ warmupWindows: 0 });
    // The tab was hidden for half the window: 150 frames, all on time.
    expect(d.observe({ count: 150, p95: SIXTY_HZ_MS, spanMs: 5000 })).toBe('ok');
  });

  it('holds a 120 Hz screen to 60 fps, and a 30 Hz screen to 30', () => {
    const fast = createSlowFrameDetector({ warmupWindows: 0 });
    fast.setRefreshMs(1000 / 120);
    expect(fast.targetMs).toBeCloseTo(SIXTY_HZ_MS, 5);
    expect(fast.observe(steady(SIXTY_HZ_MS))).toBe('ok');
    const slowScreen = createSlowFrameDetector({ warmupWindows: 0 });
    slowScreen.setRefreshMs(1000 / 30);
    expect(slowScreen.observe(steady(1000 / 30))).toBe('ok');
    expect(slowScreen.observe(steady(1000 / 15))).toBe('slow');
  });

  it('reset forgets the run and falls back to 60 Hz on a bad refresh', () => {
    const d = createSlowFrameDetector({ warmupWindows: 0 });
    const s = steady(2 * SIXTY_HZ_MS);
    feed(d, [s, s]);
    d.reset();
    expect(feed(d, [s, s])).toEqual(['slow', 'slow']);
    d.setRefreshMs(Number.NaN);
    expect(d.targetMs).toBeCloseTo(SIXTY_HZ_MS, 5);
  });

  it('treats malformed windows as a pause', () => {
    const d = createSlowFrameDetector({ warmupWindows: 0 });
    expect(d.observe({ count: Number.NaN, p95: 1, spanMs: 1 })).toBe('pause');
    expect(d.observe({ count: 100, p95: 40, spanMs: 0 })).toBe('pause');
    expect(d.observe(undefined as unknown as IntervalWindow)).toBe('pause');
  });
});
