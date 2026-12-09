// The fixed-step accumulator. Real time goes in; whole ticks come out. If the worker
// falls behind, at most MAX_CATCH_UP ticks run in one go and the rest of the time is
// dropped (and counted), so a stall never turns into a spiral of catch-up work.

export const MAX_CATCH_UP = 5;

export interface LoopStep {
  /** Ticks to run now, 0 to MAX_CATCH_UP. */
  ticks: number;
  /** Milliseconds of real time thrown away this call. */
  droppedMs: number;
}

export class TickLoop {
  readonly tickMs: number;
  #lastMs: number | null = null;
  #accMs = 0;
  /** Total real time dropped since start, ms. */
  droppedMs = 0;
  /** Calls that dropped time. */
  drops = 0;

  constructor(tickHz = 60) {
    const rawTickMs = Number.isFinite(tickHz) && tickHz > 0 ? 1000 / tickHz : 1000 / 60;
    this.tickMs = Number.isFinite(rawTickMs) && rawTickMs > 0 ? rawTickMs : 1000 / 60;
  }

  /** Feeds the current time (performance.now()); returns how many ticks to run. */
  advance(nowMs: number, outStep: LoopStep = { ticks: 0, droppedMs: 0 }): LoopStep {
    const out =
      outStep !== null && typeof outStep === 'object' ? outStep : { ticks: 0, droppedMs: 0 };
    if (!Number.isFinite(nowMs)) {
      out.ticks = 0;
      out.droppedMs = 0;
      return out;
    }
    if (this.#lastMs === null) this.#lastMs = nowMs;
    const rawElapsed = nowMs - this.#lastMs;
    this.#lastMs = nowMs;
    const elapsed = Math.max(rawElapsed, 0);
    const nextAcc = this.#accMs + elapsed;
    if (!Number.isFinite(elapsed) || !Number.isFinite(nextAcc)) {
      this.#accMs = 0;
      this.drops++;
      out.ticks = MAX_CATCH_UP;
      out.droppedMs = 0;
      return out;
    }
    this.#accMs = nextAcc;
    // The epsilon stops float error in 1000/60 from turning 60 ticks into 59.
    const rawTicks = this.#accMs / this.tickMs + 1e-9;
    if (!Number.isFinite(rawTicks)) {
      this.#accMs = 0;
      this.drops++;
      out.ticks = MAX_CATCH_UP;
      out.droppedMs = 0;
      return out;
    }
    let ticks = Math.floor(rawTicks);
    let dropped = 0;
    if (ticks > MAX_CATCH_UP) {
      const rawDropped = (ticks - MAX_CATCH_UP) * this.tickMs;
      dropped = Number.isFinite(rawDropped) ? rawDropped : 0;
      ticks = MAX_CATCH_UP;
    }
    const rem = this.#accMs - ticks * this.tickMs - dropped;
    this.#accMs = Number.isFinite(rem) ? Math.max(0, Math.min(this.tickMs, rem)) : 0;
    if (dropped > 0) {
      if (Number.isFinite(this.droppedMs + dropped)) this.droppedMs += dropped;
      this.drops++;
    }
    out.ticks = ticks;
    out.droppedMs = dropped;
    return out;
  }

  /** Milliseconds until the next tick is due, measured from the last advance(). */
  msUntilNext(): number {
    return Math.max(0, this.tickMs - this.#accMs);
  }

  /** Time left over after the last whole tick, 0 to 1 of a tick (for interpolation). */
  get alpha(): number {
    return Math.max(0, this.#accMs / this.tickMs);
  }
}
