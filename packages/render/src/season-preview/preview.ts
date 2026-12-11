// `SeasonPreview` (#4949): the current view as it would be on another day of the year.
//
//   prepare(day)        ask for a keyframe; the work is done a little each frame by pump()
//   ready(day)          is that keyframe finished
//   show(dayA, dayB, m) draw the fade between two finished keyframes
//   leave()             back to the normal frame
//
// It is a view, not time travel: no clock moves, and it costs no GPU time of its own. It
// changes only what the season channels feed the passes that already draw.
import {
  SEASON_MAX_KEYFRAMES,
  SEASON_SLICE_BUDGET_MS,
  type SeasonChannel,
  type SeasonPreviewOptions,
  type SeasonPreviewStats,
  type SeasonSlot,
} from './types.ts';
import { wrapSeasonDay } from './year.ts';

/** Days closer than this are the same keyframe. */
const DAY_KEY_SCALE = 1000;

interface Keyframe {
  readonly key: number;
  readonly day: number;
  readonly slots: SeasonSlot<unknown>[];
  /** Next channel to work on; equals the channel count when the keyframe is finished. */
  next: number;
  spentMs: number;
  done: boolean;
}

export class SeasonPreview {
  readonly #channels: readonly SeasonChannel<unknown>[];
  readonly #daysPerYear: number;
  readonly #sliceBudgetMs: number;
  readonly #maxKeyframes: number;
  readonly #now: () => number;
  /** Finished keyframes, oldest first. */
  readonly #held = new Map<number, Keyframe>();
  readonly #queue: Keyframe[] = [];
  readonly #stats: SeasonPreviewStats = {
    prepared: 0,
    lastPrepareMs: 0,
    maxPrepareMs: 0,
    maxSliceMs: 0,
    held: 0,
    pending: 0,
  };
  #active = false;
  #reducedMotion = false;
  #destroyed = false;
  #shownA = -1;
  #shownB = -1;
  #shownMix = -1;

  constructor(opts: SeasonPreviewOptions) {
    this.#channels = opts.channels.slice();
    this.#daysPerYear =
      Number.isFinite(opts.daysPerYear) && opts.daysPerYear > 0 ? opts.daysPerYear : 1;
    const slice = opts.sliceBudgetMs;
    this.#sliceBudgetMs =
      slice !== undefined && Number.isFinite(slice) && slice > 0 ? slice : SEASON_SLICE_BUDGET_MS;
    const max = opts.maxKeyframes;
    this.#maxKeyframes =
      max !== undefined && Number.isFinite(max)
        ? Math.max(2, Math.floor(max))
        : SEASON_MAX_KEYFRAMES;
    this.#now = opts.now ?? (() => performance.now());
  }

  get daysPerYear(): number {
    return this.#daysPerYear;
  }

  /** True between a successful `show` and `leave`. */
  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get stats(): Readonly<SeasonPreviewStats> {
    this.#stats.held = this.#held.size;
    this.#stats.pending = this.#queue.length;
    return this.#stats;
  }

  #key(dayOfYear: number): number {
    const day = wrapSeasonDay(dayOfYear, this.#daysPerYear);
    const key = Math.round(day * DAY_KEY_SCALE);
    return key >= Math.round(this.#daysPerYear * DAY_KEY_SCALE) ? 0 : key;
  }

  /** Asks for the keyframe of `dayOfYear`. Asking again while it is held or queued does nothing. */
  prepare(dayOfYear: number): void {
    if (this.#destroyed) return;
    const key = this.#key(dayOfYear);
    if (this.#held.has(key)) return;
    for (let i = 0; i < this.#queue.length; i++) {
      if (this.#queue[i]?.key === key) return;
    }
    const slots: SeasonSlot<unknown>[] = [];
    for (let i = 0; i < this.#channels.length; i++) slots.push({ state: null });
    this.#queue.push({
      key,
      day: key / DAY_KEY_SCALE,
      slots,
      next: 0,
      spentMs: 0,
      done: false,
    });
  }

  /** True when the keyframe of `dayOfYear` is finished and can be shown. */
  ready(dayOfYear: number): boolean {
    return this.#held.has(this.#key(dayOfYear));
  }

  /**
   * Does a slice of keyframe work, at most `budgetMs` (one channel step is always allowed, so
   * work cannot stall). Call once a frame. Returns true while keyframes are still pending.
   */
  pump(budgetMs: number = this.#sliceBudgetMs): boolean {
    if (this.#destroyed || this.#queue.length === 0) return false;
    const start = this.#now();
    const deadline = start + (Number.isFinite(budgetMs) && budgetMs > 0 ? budgetMs : 0);
    let sliceStart = start;
    let now = start;
    while (this.#queue.length > 0) {
      const job = this.#queue[0] as Keyframe;
      let stalled = false;
      while (job.next < this.#channels.length) {
        const channel = this.#channels[job.next] as SeasonChannel<unknown>;
        const slot = job.slots[job.next] as SeasonSlot<unknown>;
        const finished = channel.prepare(job.day, slot, deadline);
        now = this.#now();
        if (!finished) {
          stalled = true;
          break;
        }
        slot.work = undefined;
        job.next++;
        if (now >= deadline) break;
      }
      job.spentMs += now - sliceStart;
      sliceStart = now;
      if (job.next >= this.#channels.length) {
        job.done = true;
        this.#queue.shift();
        this.#hold(job);
      }
      if (stalled || now >= deadline) break;
    }
    const sliceMs = now - start;
    if (sliceMs > this.#stats.maxSliceMs) this.#stats.maxSliceMs = sliceMs;
    return this.#queue.length > 0;
  }

  #hold(job: Keyframe): void {
    this.#held.set(job.key, job);
    this.#stats.prepared++;
    this.#stats.lastPrepareMs = job.spentMs;
    if (job.spentMs > this.#stats.maxPrepareMs) this.#stats.maxPrepareMs = job.spentMs;
    if (this.#held.size <= this.#maxKeyframes) return;
    // Drop the oldest keyframe that is not on screen and not the one just made.
    for (const key of this.#held.keys()) {
      if (key === job.key) continue;
      if (this.#active && (key === this.#shownA || key === this.#shownB)) continue;
      this.#held.delete(key);
      if (this.#held.size <= this.#maxKeyframes) break;
    }
  }

  /**
   * Draws the fade between two finished keyframes: `mix` 0 is `dayA`, 1 is `dayB`. Returns
   * false, changing nothing, if either keyframe is not ready. `show(d, d, 0)` with today's
   * date is the normal frame. With reduced motion there is no fade: the nearer keyframe shows.
   */
  show(dayA: number, dayB: number, mix: number): boolean {
    if (this.#destroyed) return false;
    const keyA = this.#key(dayA);
    const keyB = this.#key(dayB);
    const a = this.#held.get(keyA);
    const b = this.#held.get(keyB);
    if (!a || !b) return false;
    let m = Number.isFinite(mix) ? Math.max(0, Math.min(1, mix)) : 0;
    if (this.#reducedMotion) m = m < 0.5 ? 0 : 1;
    if (this.#active && keyA === this.#shownA && keyB === this.#shownB && m === this.#shownMix) {
      return true;
    }
    for (let i = 0; i < this.#channels.length; i++) {
      (this.#channels[i] as SeasonChannel<unknown>).show(
        (a.slots[i] as SeasonSlot<unknown>).state,
        (b.slots[i] as SeasonSlot<unknown>).state,
        m,
      );
    }
    this.#active = true;
    this.#shownA = keyA;
    this.#shownB = keyB;
    this.#shownMix = m;
    return true;
  }

  /** Ends the preview: every channel gives its pass the normal state back. */
  leave(): void {
    if (!this.#active) return;
    this.#active = false;
    this.#shownA = -1;
    this.#shownB = -1;
    this.#shownMix = -1;
    for (let i = 0; i < this.#channels.length; i++) {
      (this.#channels[i] as SeasonChannel<unknown>).restore();
    }
  }

  /** With reduced motion `show` steps between keyframes instead of fading. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /**
   * Forgets every keyframe, finished or pending. Call when what they were made for changed:
   * the place, the time of day, the ring. A fade on screen stays as it is until the next
   * `show` or `leave`.
   */
  invalidate(): void {
    this.#held.clear();
    this.#queue.length = 0;
  }

  /** Leaves the preview and lets go of the passes. */
  destroy(): void {
    if (this.#destroyed) return;
    this.leave();
    this.invalidate();
    this.#destroyed = true;
    for (let i = 0; i < this.#channels.length; i++) {
      (this.#channels[i] as SeasonChannel<unknown>).dispose?.();
    }
  }
}
