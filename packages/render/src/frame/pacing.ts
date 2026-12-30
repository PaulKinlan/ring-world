// 120 Hz display refresh learning & steady cadence pacing controller (issue #4574).
// Learns display refresh from 30 rAF deltas and tracks sustained cadence changes,
// holds a steady 60 fps half-rate (every 2nd rAF) on
// >= 120 Hz screens when GPU+CPU time exceeds 85% of the refresh interval, promotes
// back to full rate only after sustained headroom hysteresis with failed-probe backoff,
// tightens dynamic resolution's GPU budget to 6.5 ms while running full 120 Hz, and
// emits `render.pacing` rate-change payloads so `render.interval` can be read against it.
//
// Zero allocations after construction.
import { FRAME_BUDGET_MS } from '@arcward/core';

/** Obs event name emitted whenever frame pacing picks or switches cadence. */
export const PACING_METRIC_EVENT = 'render.pacing';

/** Default thresholds and hysteresis timings for 120 Hz frame pacing (#4574). */
export const PACING_DEFAULTS = {
  /** Number of valid rAF deltas collected to learn the display refresh interval. */
  refreshProbeFrames: 30,
  /** Shortest valid rAF delta considered for refresh detection, ms. */
  minRefreshDeltaMs: 2,
  /** Longest valid rAF delta before treating the gap as a background pause, ms. */
  maxRefreshDeltaMs: 100,
  /** Refresh interval strictly below this triggers high-refresh pacing (< 12 ms -> > 83 Hz). */
  highRefreshThresholdMs: 12,
  /** Step down to half-rate when median GPU+CPU frame time exceeds this fraction of refresh. */
  downBudgetRatio: 0.85,
  /** Step back up to full-rate only when p75 GPU+CPU frame time stays at/below this fraction. */
  upBudgetRatio: 0.7,
  /** Drawn frame-time sliding window size. */
  sampleWindow: 16,
  /** Minimum drawn frame-time samples required before a cadence change. */
  minSamples: 8,
  /** Initial drawn frames discarded after a mode switch or refresh learn. */
  settleFrames: 4,
  /** Continuous headroom required before upgrading from half-rate back to full-rate, ms. */
  upHoldMs: 3000,
  /** Initial probe cooldown when an upgrade back to full-rate fails promptly, ms. */
  failedProbeHoldMs: 15_000,
  /** Maximum exponential backoff cooldown after repeated failed probes, ms. */
  maxProbeHoldMs: 120_000,
  /** Time full-rate must stay under budget to clear prior failed-probe backoff, ms. */
  probeStabilityMs: 5000,
  /** DynamicResolution GPU budget while running full-rate on >= 120 Hz displays, ms. */
  highRefreshGpuBudgetMs: 6.5,
} as const;

export type FramePacingMode = 'full' | 'half';
export type FramePacingReason =
  | 'learned-refresh'
  | 'low-refresh'
  | 'over-budget'
  | 'headroom-recovered'
  | 'reset';

/** Rate-change payload suitable for `obs.event(PACING_METRIC_EVENT, change)`. */
export interface FramePacingChange {
  readonly event: typeof PACING_METRIC_EVENT;
  readonly mode: FramePacingMode;
  readonly divider: 1 | 2;
  readonly refreshMs: number;
  readonly targetFps: number;
  readonly gpuBudgetMs: number;
  readonly frameTimeMs: number;
  readonly reason: FramePacingReason;
}

/** Per-rAF scheduling decision returned by `FramePacingController.beginRaf(t)`. */
export interface FramePacingRafStep {
  readonly draw: boolean;
  readonly divider: 1 | 2;
  readonly refreshMs: number | undefined;
  readonly gpuBudgetMs: number;
  readonly change: FramePacingChange | null;
}

export interface FramePacingOptions {
  /** Base tier GPU budget for 60 fps (`FRAME_BUDGET_MS.gpu` or `.gpuHero`). Default `8`. */
  tierGpuBudgetMs?: number;
  /** Valid rAF deltas in the display refresh window. Default `30`. */
  refreshProbeFrames?: number;
  minRefreshDeltaMs?: number;
  maxRefreshDeltaMs?: number;
  highRefreshThresholdMs?: number;
  downBudgetRatio?: number;
  upBudgetRatio?: number;
  minSamples?: number;
  settleFrames?: number;
  upHoldMs?: number;
  failedProbeHoldMs?: number;
  maxProbeHoldMs?: number;
  probeStabilityMs?: number;
  highRefreshGpuBudgetMs?: number;
  /** Optional sink invoked synchronously whenever pacing changes rate or learns refresh. */
  onRateChange?: (change: FramePacingChange) => void;
}

function posFinite(v: number | undefined, fallback: number, name: string): number {
  if (v === undefined) return fallback;
  if (!Number.isFinite(v) || !(v > 0)) {
    throw new RangeError(`pacing: ${name} must be finite and positive`);
  }
  return v;
}

function nonNegFinite(v: number | undefined, fallback: number, name: string): number {
  if (v === undefined) return fallback;
  if (!Number.isFinite(v) || v < 0) {
    throw new RangeError(`pacing: ${name} must be finite and >= 0`);
  }
  return v;
}

function insertionSort(dst: Float64Array, src: Float64Array, count: number): void {
  for (let i = 0; i < count; i++) {
    dst[i] = src[i] as number;
  }
  for (let i = 1; i < count; i++) {
    const x = dst[i] as number;
    let j = i - 1;
    while (j >= 0 && (dst[j] as number) > x) {
      dst[j + 1] = dst[j] as number;
      j--;
    }
    dst[j + 1] = x;
  }
}

function medianSorted(sorted: Float64Array, count: number, start = 0): number {
  const mid = start + (count >>> 1);
  if ((count & 1) === 1) return sorted[mid] as number;
  return ((sorted[mid - 1] as number) + (sorted[mid] as number)) * 0.5;
}

// Missed vsyncs lengthen gaps. Prefer the fastest repeatable interval, not
// an isolated short callback or the most common multiple of the interval.
function fastestCluster(sorted: Float64Array, count: number, limit = Infinity): number | undefined {
  for (let start = 0; start + 4 <= count; start++) {
    const upper = (sorted[start] as number) * 1.1;
    let end = start;
    while (end < count && (sorted[end] as number) <= upper && (sorted[end] as number) < limit)
      end++;
    if (end - start >= 4) return medianSorted(sorted, end - start, start);
  }
  return undefined;
}

function percentileSorted(sorted: Float64Array, count: number, p: number): number {
  if (count <= 0) return 0;
  const idx = Math.min(count - 1, Math.max(0, Math.floor(count * p)));
  return sorted[idx] as number;
}

/**
 * Pure, zero-allocation controller for 120 Hz display refresh learning, steady
 * 60 fps fallback pacing, hysteresis + failed-probe backoff, and dynamic GPU budgets.
 */
export class FramePacingController {
  readonly #probeTarget: number;
  readonly #minDeltaMs: number;
  readonly #maxDeltaMs: number;
  readonly #highRefreshMs: number;
  readonly #downRatio: number;
  readonly #upRatio: number;
  readonly #minSamples: number;
  readonly #settleFrames: number;
  readonly #upHoldMs: number;
  readonly #failedProbeHoldMs: number;
  readonly #maxProbeHoldMs: number;
  readonly #probeStabilityMs: number;
  readonly #highRefreshGpuBudgetMs: number;
  readonly #onRateChange?: (change: FramePacingChange) => void;

  readonly #probeBuf: Float64Array;
  readonly #probeSorted: Float64Array;
  readonly #samples = new Float64Array(PACING_DEFAULTS.sampleWindow);
  readonly #samplesSorted = new Float64Array(PACING_DEFAULTS.sampleWindow);

  #tierGpuBudgetMs: number;
  #probeCount = 0;
  #probeNext = 0;
  #driftCount = 0;
  #driftFirst = 0;
  #prevRafMs = Number.NaN;
  #refreshMs: number | undefined = undefined;
  #isHighRefresh = false;

  #divider: 1 | 2 = 1;
  #rafPhase = 0;
  #lastGpuMs = 0;

  #sampleCount = 0;
  #sampleNext = 0;
  #sinceChange = 0;

  #lastEvalMs: number | null = null;
  #upHoldElapsedMs = 0;
  #probeActive = false;
  #probeActiveElapsedMs = 0;
  #probeFailures = 0;
  #probeBlockedMs = 0;
  #lastChange: FramePacingChange | null = null;

  constructor(opts: FramePacingOptions = {}) {
    const d = PACING_DEFAULTS;
    this.#tierGpuBudgetMs = posFinite(opts.tierGpuBudgetMs, FRAME_BUDGET_MS.gpu, 'tierGpuBudgetMs');
    this.#probeTarget = Math.max(
      5,
      Math.round(posFinite(opts.refreshProbeFrames, d.refreshProbeFrames, 'refreshProbeFrames')),
    );
    this.#minDeltaMs = posFinite(opts.minRefreshDeltaMs, d.minRefreshDeltaMs, 'minRefreshDeltaMs');
    this.#maxDeltaMs = posFinite(opts.maxRefreshDeltaMs, d.maxRefreshDeltaMs, 'maxRefreshDeltaMs');
    if (this.#minDeltaMs >= this.#maxDeltaMs) {
      throw new RangeError('pacing: need minRefreshDeltaMs < maxRefreshDeltaMs');
    }
    this.#highRefreshMs = posFinite(
      opts.highRefreshThresholdMs,
      d.highRefreshThresholdMs,
      'highRefreshThresholdMs',
    );
    this.#downRatio = posFinite(opts.downBudgetRatio, d.downBudgetRatio, 'downBudgetRatio');
    this.#upRatio = posFinite(opts.upBudgetRatio, d.upBudgetRatio, 'upBudgetRatio');
    if (!(this.#upRatio < this.#downRatio) || this.#downRatio > 1.5) {
      throw new RangeError('pacing: need 0 < upBudgetRatio < downBudgetRatio <= 1.5');
    }
    this.#minSamples = Math.min(
      d.sampleWindow,
      Math.max(1, Math.round(posFinite(opts.minSamples, d.minSamples, 'minSamples'))),
    );
    this.#settleFrames = Math.round(
      nonNegFinite(opts.settleFrames, d.settleFrames, 'settleFrames'),
    );
    this.#upHoldMs = nonNegFinite(opts.upHoldMs, d.upHoldMs, 'upHoldMs');
    this.#failedProbeHoldMs = nonNegFinite(
      opts.failedProbeHoldMs,
      d.failedProbeHoldMs,
      'failedProbeHoldMs',
    );
    this.#maxProbeHoldMs = Math.max(
      this.#failedProbeHoldMs,
      nonNegFinite(opts.maxProbeHoldMs, d.maxProbeHoldMs, 'maxProbeHoldMs'),
    );
    this.#probeStabilityMs = nonNegFinite(
      opts.probeStabilityMs,
      d.probeStabilityMs,
      'probeStabilityMs',
    );
    this.#highRefreshGpuBudgetMs = posFinite(
      opts.highRefreshGpuBudgetMs,
      d.highRefreshGpuBudgetMs,
      'highRefreshGpuBudgetMs',
    );
    this.#onRateChange = opts.onRateChange;
    this.#probeBuf = new Float64Array(this.#probeTarget);
    this.#probeSorted = new Float64Array(this.#probeTarget);
  }

  /** Active cadence divider: `1` = every rAF (full), `2` = every 2nd rAF (half-rate). */
  get divider(): 1 | 2 {
    return this.#divider;
  }

  get mode(): FramePacingMode {
    return this.#divider === 2 ? 'half' : 'full';
  }

  /** Learned display refresh interval in milliseconds, or `undefined` while probing. */
  get refreshMs(): number | undefined {
    return this.#refreshMs;
  }

  /** Number of valid rAF deltas collected toward learning display refresh. */
  get refreshSampleCount(): number {
    return this.#refreshMs === undefined ? this.#probeCount : this.#probeTarget;
  }

  /** True once a display refresh interval strictly below `highRefreshThresholdMs` (12 ms) is learned. */
  get isHighRefresh(): boolean {
    return this.#isHighRefresh;
  }

  get tierGpuBudgetMs(): number {
    return this.#tierGpuBudgetMs;
  }

  /** Most recent rate-change or refresh-learned payload emitted by this controller. */
  get lastChange(): FramePacingChange | null {
    return this.#lastChange;
  }

  /** Consecutive failed attempts to restore full rate (used for exponential probe backoff). */
  get probeFailureCount(): number {
    return this.#probeFailures;
  }

  /** Remaining active render time (ms) before another full-rate probe is permitted. */
  get probeBlockedMs(): number {
    return this.#probeBlockedMs;
  }

  /** Target presented FPS implied by learned refresh and current cadence divider. */
  targetFps(): number {
    if (this.#refreshMs === undefined) return 60;
    return Math.max(1, Math.round(1000 / (this.#refreshMs * this.#divider)));
  }

  /**
   * Effective GPU budget for `DynamicResolution`: tightens to `highRefreshGpuBudgetMs` (6.5 ms)
   * when running full-rate on a >= 120 Hz screen, and restores the 60 Hz tier budget otherwise.
   */
  gpuBudgetMs(baseTierBudgetMs: number = this.#tierGpuBudgetMs): number {
    const base =
      Number.isFinite(baseTierBudgetMs) && baseTierBudgetMs > 0
        ? baseTierBudgetMs
        : this.#tierGpuBudgetMs;
    if (this.#isHighRefresh && this.#divider === 1) {
      return Math.min(base, this.#highRefreshGpuBudgetMs);
    }
    return base;
  }

  /** Updates the tier's 60 Hz GPU budget (e.g. quality switch) and clears stale timing history. */
  setTierGpuBudgetMs(ms: number): void {
    if (!Number.isFinite(ms) || !(ms > 0)) return;
    this.#tierGpuBudgetMs = ms;
    this.#clearSamples();
    this.#upHoldElapsedMs = 0;
    this.#probeFailures = 0;
    this.#probeBlockedMs = 0;
  }

  /**
   * Call once at the start of every `requestAnimationFrame` callback (`t` in ms).
   * Collects the first 30 valid rAF deltas to learn refresh and returns whether to draw.
   */
  beginRaf(t: number): FramePacingRafStep {
    let change: FramePacingChange | null = null;
    if (Number.isFinite(t)) {
      const prev = this.#prevRafMs;
      if (!Number.isNaN(prev)) {
        const dt = t - prev;
        if (dt >= this.#maxDeltaMs) {
          // Pause (hidden tab / stall): reset half-rate beat so resume draws immediately.
          this.#prevRafMs = t;
          this.#driftCount = 0;
          this.#rafPhase = 0;
        } else if (dt > this.#minDeltaMs) {
          this.#prevRafMs = t;
          change = this.#observeRefresh(dt);
        }
      } else {
        this.#prevRafMs = t;
      }
    }

    let draw: boolean;
    if (this.#divider === 1) {
      draw = true;
      this.#rafPhase = 0;
    } else {
      draw = this.#rafPhase === 0;
      this.#rafPhase ^= 1;
    }

    return {
      draw,
      divider: this.#divider,
      refreshMs: this.#refreshMs,
      gpuBudgetMs: this.gpuBudgetMs(),
      change,
    };
  }

  #observeRefresh(dt: number): FramePacingChange | null {
    const refresh = this.#refreshMs;
    this.#probeBuf[this.#probeNext] = dt;
    this.#probeNext = (this.#probeNext + 1) % this.#probeTarget;
    if (this.#probeCount < this.#probeTarget) this.#probeCount++;

    if (refresh === undefined) {
      if (this.#probeCount < this.#probeTarget) return null;
      insertionSort(this.#probeSorted, this.#probeBuf, this.#probeCount);
      this.#refreshMs =
        fastestCluster(this.#probeSorted, this.#probeCount) ??
        medianSorted(this.#probeSorted, this.#probeCount);
    } else if (dt < refresh * 0.8) {
      // Faster ticks can be scattered among missed frames in the rolling window.
      this.#driftCount = 0;
      insertionSort(this.#probeSorted, this.#probeBuf, this.#probeCount);
      const faster = fastestCluster(this.#probeSorted, this.#probeCount, refresh * 0.8);
      if (faster === undefined) return null;
      this.#refreshMs = faster;
    } else {
      // Only a full, consistent run distinguishes a slower clock from missed frames.
      if (dt <= refresh * 1.2) {
        this.#driftCount = 0;
        return null;
      }
      if (!this.#driftCount || Math.abs(dt - this.#driftFirst) > this.#driftFirst * 0.1) {
        this.#driftFirst = dt;
        this.#driftCount = 0;
      }
      if (++this.#driftCount < this.#probeTarget) return null;
      insertionSort(this.#probeSorted, this.#probeBuf, this.#probeCount);
      this.#refreshMs = medianSorted(this.#probeSorted, this.#probeCount);
    }
    this.#probeCount = 0;
    this.#probeNext = 0;
    this.#driftCount = 0;
    this.#isHighRefresh = this.#refreshMs < this.#highRefreshMs;
    if (!this.#isHighRefresh) {
      this.#divider = 1;
      this.#rafPhase = 0;
      this.#probeActive = false;
      this.#probeFailures = 0;
      this.#probeBlockedMs = 0;
    }
    this.#clearSamples();
    this.#upHoldElapsedMs = 0;
    return this.#emit(this.#isHighRefresh ? 'learned-refresh' : 'low-refresh', this.#refreshMs);
  }

  /** Records the latest resolved GPU pass duration sample, ms (may arrive 1-2 frames late). */
  recordGpuSample(gpuMs: number): void {
    if (Number.isFinite(gpuMs) && gpuMs >= 0) {
      this.#lastGpuMs = gpuMs;
    }
  }

  /** Records synchronous render CPU work for a drawn frame using the latest GPU sample. */
  recordCpuSample(cpuMs: number, timestampMs?: number): FramePacingChange | null {
    if (!Number.isFinite(cpuMs) || cpuMs < 0) return null;
    return this.recordFrameTime(this.#lastGpuMs + cpuMs, timestampMs);
  }

  /**
   * Records total frame work (`gpuMs + cpuMs`, ms) for a drawn frame and evaluates cadence
   * transitions with hysteresis and failed-probe backoff.
   */
  recordFrameTime(frameTimeMs: number, timestampMs?: number): FramePacingChange | null {
    if (!Number.isFinite(frameTimeMs) || frameTimeMs < 0) return null;

    if (this.#sinceChange < this.#settleFrames) {
      this.#sinceChange++;
      if (timestampMs !== undefined && Number.isFinite(timestampMs)) {
        this.#lastEvalMs = timestampMs;
      } else if (!Number.isNaN(this.#prevRafMs)) {
        this.#lastEvalMs = this.#prevRafMs;
      }
      return null;
    }

    this.#pushSample(frameTimeMs);

    const refresh = this.#refreshMs;
    if (refresh === undefined || !this.#isHighRefresh) {
      return null;
    }

    const nowMs =
      timestampMs !== undefined && Number.isFinite(timestampMs)
        ? timestampMs
        : !Number.isNaN(this.#prevRafMs)
          ? this.#prevRafMs
          : null;
    let dtActive: number;
    if (nowMs !== null) {
      if (this.#lastEvalMs !== null && nowMs > this.#lastEvalMs) {
        dtActive = Math.min(nowMs - this.#lastEvalMs, this.#maxDeltaMs);
      } else {
        dtActive = refresh * this.#divider;
      }
      this.#lastEvalMs = nowMs;
    } else {
      dtActive = refresh * this.#divider;
    }

    if (this.#probeActive) {
      this.#probeActiveElapsedMs += dtActive;
      if (this.#probeActiveElapsedMs >= this.#probeStabilityMs) {
        this.#probeActive = false;
        this.#probeActiveElapsedMs = 0;
        this.#probeFailures = 0;
      }
    }

    if (this.#sampleCount < this.#minSamples) {
      return null;
    }

    insertionSort(this.#samplesSorted, this.#samples, this.#sampleCount);
    const typicalMs = medianSorted(this.#samplesSorted, this.#sampleCount);
    const highMs = percentileSorted(this.#samplesSorted, this.#sampleCount, 0.75);
    const downLimitMs = refresh * this.#downRatio;
    const upLimitMs = refresh * this.#upRatio;

    if (this.#divider === 1) {
      if (typicalMs > downLimitMs) {
        if (this.#probeActive && this.#probeActiveElapsedMs < this.#probeStabilityMs) {
          this.#probeFailures++;
          const shift = Math.min(10, this.#probeFailures - 1);
          const backoff = this.#failedProbeHoldMs * (1 << shift);
          this.#probeBlockedMs = Math.min(this.#maxProbeHoldMs, backoff);
        }
        this.#probeActive = false;
        this.#probeActiveElapsedMs = 0;
        this.#upHoldElapsedMs = 0;
        this.#divider = 2;
        this.#rafPhase = 0;
        this.#clearSamples();
        return this.#emit('over-budget', typicalMs);
      }
      return null;
    }

    if (this.#probeBlockedMs > 0) {
      this.#probeBlockedMs = Math.max(0, this.#probeBlockedMs - dtActive);
    }

    if (this.#probeBlockedMs === 0 && highMs <= upLimitMs) {
      this.#upHoldElapsedMs += dtActive;
      if (this.#upHoldElapsedMs >= this.#upHoldMs) {
        this.#divider = 1;
        this.#rafPhase = 0;
        this.#upHoldElapsedMs = 0;
        this.#probeActive = true;
        this.#probeActiveElapsedMs = 0;
        this.#clearSamples();
        return this.#emit('headroom-recovered', highMs);
      }
    } else {
      this.#upHoldElapsedMs = 0;
    }

    return null;
  }

  /** Size and DPR change frame cost, not the display clock or failed-probe backoff. */
  onResize(): void {
    this.#clearSamples();
    this.#lastGpuMs = 0;
    this.#lastEvalMs = null;
    this.#upHoldElapsedMs = 0;
  }

  /** Forget the display and pacing state for an explicit refresh reset. */
  resetRefresh(): FramePacingChange | null {
    const wasHalved = this.#divider === 2;
    this.#probeCount = 0;
    this.#probeNext = 0;
    this.#driftCount = 0;
    this.#prevRafMs = Number.NaN;
    this.#refreshMs = undefined;
    this.#isHighRefresh = false;
    this.#divider = 1;
    this.#rafPhase = 0;
    this.#clearSamples();
    this.#lastEvalMs = null;
    this.#upHoldElapsedMs = 0;
    this.#probeActive = false;
    this.#probeActiveElapsedMs = 0;
    this.#probeFailures = 0;
    this.#probeBlockedMs = 0;
    if (wasHalved) {
      return this.#emit('reset', 0);
    }
    return null;
  }

  #clearSamples(): void {
    this.#sampleCount = 0;
    this.#sampleNext = 0;
    this.#sinceChange = 0;
  }

  #pushSample(ms: number): void {
    this.#samples[this.#sampleNext] = ms;
    this.#sampleNext = (this.#sampleNext + 1) % PACING_DEFAULTS.sampleWindow;
    if (this.#sampleCount < PACING_DEFAULTS.sampleWindow) this.#sampleCount++;
  }

  #emit(reason: FramePacingReason, frameTimeMs: number): FramePacingChange {
    const change: FramePacingChange = {
      event: PACING_METRIC_EVENT,
      mode: this.mode,
      divider: this.#divider,
      refreshMs: this.#refreshMs ?? 0,
      targetFps: this.targetFps(),
      gpuBudgetMs: this.gpuBudgetMs(),
      frameTimeMs,
      reason,
    };
    this.#lastChange = change;
    this.#onRateChange?.(change);
    return change;
  }
}
