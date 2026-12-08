// The time between presented frames (issue #267): what "60 frames per second" means.
// `render.frame` is the render worker's CPU time inside one frame and the `gpu.*` passes are
// GPU time; neither shows a frame that waited for, or missed, the display's refresh. The
// interval between requestAnimationFrame callbacks does: at 60 Hz it sits at 16.7 ms, and
// every missed refresh adds another 16.7 ms to it.

/** The obs histogram of the interval between render-worker frames (hist, ms). */
// Local mirror of the shared name until `packages/core` `metric-names.ts` carries it (a
// separate contract change); switch to the core constant then.
export const FRAME_INTERVAL_METRIC = 'render.interval';

/**
 * Gaps longer than this are not frames but pauses (a hidden tab or a stopped loop), so they
 * are dropped instead of recorded. Stalls shorter than it are kept, so long frames still show.
 */
export const FRAME_INTERVAL_MAX_MS = 1000;

/** Where the samples go: an obs `Hist` in the worker, an array in tests. */
export interface IntervalSink {
  add(ms: number): void;
}

/**
 * Feeds the interval between successive frame timestamps into `sink`. Call `frame(t)` once
 * per frame with the requestAnimationFrame time; call `reset()` when the loop pauses, so
 * the gap across the pause is not recorded. Allocation-free.
 */
export class FrameIntervalMeter {
  readonly #sink: IntervalSink;
  #last = Number.NaN;

  constructor(sink: IntervalSink) {
    this.#sink = sink;
  }

  frame(t: number): void {
    const last = this.#last;
    this.#last = t;
    if (Number.isNaN(last)) return;
    const dt = t - last;
    if (dt > 0 && dt <= FRAME_INTERVAL_MAX_MS) this.#sink.add(dt);
  }

  reset(): void {
    this.#last = Number.NaN;
  }
}
