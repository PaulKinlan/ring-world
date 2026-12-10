// Tells a game that is running slowly from one that is merely busy (task
// lighter-graphics-offer, issue #4569). Pure, no clock and no DOM: it is fed the render
// worker's `render.interval` summaries, one per obs window (about 5 s), and says when the
// frame rate has been low for long enough that the player should be offered lighter
// graphics.
//
// What counts as slow. The target is 60 frames a second, or the display's own rate if it
// is slower; a 120 Hz screen is not held to 120. A window is slow when both hold:
//   - the frame rate over the window (frames / time) is under `slowRate` (0.75) of the
//     target: under 45 fps on a 60 Hz screen;
//   - at least one frame in twenty took `lateFactor` (1.5) target intervals or more (the
//     95th percentile), so the low rate comes from late frames and not from a gap in the
//     loop (a hidden tab or a breakpoint leaves few frames but no late ones).
// `windowsToTrigger` (3) slow windows in a row, about 15 s, trigger. One window that is
// not slow starts the count again, so tile loading and shader compiles while flying do not
// add up. The first `warmupWindows` (2) after the start or a pause are never counted: they
// hold shader compiles and the first tiles.

/** One obs window of `render.interval`, as the render worker summarised it. */
export interface IntervalWindow {
  /** Frames in the window. */
  readonly count: number;
  /** 95th percentile of the time between frames, ms. */
  readonly p95: number;
  /** Time the window covers, ms. */
  readonly spanMs: number;
}

export interface SlowFrameOptions {
  /** A window is slow below this fraction of the target frame rate. Default 0.75. */
  readonly slowRate?: number;
  /** ...and when its p95 interval is at least this many target intervals. Default 1.5. */
  readonly lateFactor?: number;
  /** Slow windows in a row that trigger. Default 3. */
  readonly windowsToTrigger?: number;
  /** Windows after the start or a pause that are not counted. Default 2. */
  readonly warmupWindows?: number;
  /** Windows with fewer frames than this are a pause, not a measure. Default 10. */
  readonly minFrames?: number;
}

/** What the detector made of one window. */
export type WindowVerdict = 'warmup' | 'pause' | 'ok' | 'slow' | 'triggered';

export interface SlowFrameDetector {
  /** Feeds one window. Returns 'triggered' on the window that completes the run. */
  observe(w: IntervalWindow): WindowVerdict;
  /** The display's refresh interval, ms, once measured; undefined means 60 Hz. */
  setRefreshMs(ms: number | undefined): void;
  /** Forget everything: after a pause, a quality change or an answer from the player. */
  reset(): void;
  /** The frame rate of the last window that was measured, frames a second; 0 before one. */
  readonly lastFps: number;
  /** The target frame interval in use, ms. */
  readonly targetMs: number;
}

/** 60 frames a second, ms. */
export const SIXTY_HZ_MS = 1000 / 60;

function positive(v: number | undefined, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : fallback;
}

export function createSlowFrameDetector(opts: SlowFrameOptions = {}): SlowFrameDetector {
  const slowRate = Math.min(1, positive(opts.slowRate, 0.75));
  const lateFactor = positive(opts.lateFactor, 1.5);
  const windowsToTrigger = Math.max(1, Math.round(positive(opts.windowsToTrigger, 3)));
  const warmupWindows =
    typeof opts.warmupWindows === 'number' && opts.warmupWindows >= 0
      ? Math.round(opts.warmupWindows)
      : 2;
  const minFrames = Math.max(1, Math.round(positive(opts.minFrames, 10)));

  let targetMs = SIXTY_HZ_MS;
  let warm = 0;
  let slow = 0;
  let lastFps = 0;

  return {
    observe(w) {
      if (
        !w ||
        typeof w.count !== 'number' ||
        typeof w.p95 !== 'number' ||
        typeof w.spanMs !== 'number' ||
        !Number.isFinite(w.count) ||
        !Number.isFinite(w.p95) ||
        !Number.isFinite(w.spanMs) ||
        w.spanMs <= 0 ||
        w.count < minFrames
      ) {
        // Too few frames to judge: the loop was paused. Start again, warm-up included.
        warm = 0;
        slow = 0;
        return 'pause';
      }
      if (warm < warmupWindows) {
        warm++;
        return 'warmup';
      }
      lastFps = (w.count * 1000) / w.spanMs;
      const targetFps = 1000 / targetMs;
      if (lastFps < targetFps * slowRate && w.p95 >= targetMs * lateFactor) {
        slow++;
        if (slow >= windowsToTrigger) {
          slow = 0;
          return 'triggered';
        }
        return 'slow';
      }
      slow = 0;
      return 'ok';
    },
    setRefreshMs(ms) {
      // Never faster than 60 Hz: a 120 Hz screen running at 60 is not a slow game.
      targetMs = Math.max(SIXTY_HZ_MS, positive(ms, SIXTY_HZ_MS));
    },
    reset() {
      warm = 0;
      slow = 0;
    },
    get lastFps() {
      return lastFps;
    },
    get targetMs() {
      return targetMs;
    },
  };
}
