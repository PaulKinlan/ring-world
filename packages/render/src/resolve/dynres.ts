// Dynamic resolution: moves the internal scale between the quality tier's limits so the
// GPU stays inside its frame budget and the game holds 60 frames per second (34, "Image
// stability and the camera"; docs/tasks/render-taa.md).
//
// How it decides. GPU times arrive as samples (the frame loop's timestamp queries time
// one frame in four and report a frame or two late). At most once per `intervalFrames`
// (30) it looks at the samples gathered at the current scale:
//   - p40 over budget: step down, predicting the affordable pixel count above 1.5x;
//   - nearly all of them far enough under it that one step up is *predicted* to still be
//     under (the 75th percentile, scaled by the pixel count, is below `upAt`): one step up.
// Two things keep it from oscillating.
//   - The prediction. GPU time grows at most with the number of pixels, so after a step
//     up from s to s' the time is at most `time * (s'/s)^2`. A step up needs that to be
//     below `upAt * budget` (0.8), and a step down needs the measured time above
//     `downAt * budget` (1.0). For the same load both cannot hold unless the samples are
//     off by more than the gap between the two, 20%.
//   - The percentiles. A few very long frames among the samples (a spike is not a load)
//     cannot cause a step down, because that takes most of the samples; and they hold a
//     step up back, because that takes nearly all of them.
//
// Where there is no `timestamp-query` no GPU time ever arrives. Then it falls back to
// frame intervals: a missed frame steps down immediately, while sustained clean intervals
// comfortably under `missedFrameMs` recover cautiously with exponential backoff if a probe
// misses (`#6297`), preventing permanent mobile floor lock.
//
// Near budget, compare settled GPU windows across real pixel cuts. If time barely
// changes and frames are on pace, undo the cuts and delay the next probe.

/** Payload delivered to `DynResOptions.onStep` whenever internal scale steps up or down (#4573). */
export interface DynResStepInfo {
  readonly tier: string;
  readonly from: number;
  readonly to: number;
  /** Settled frame interval p95, or zero without interval samples. */
  readonly intervalP95Ms: number;
  /** Measured 40th-percentile GPU time (ms), or `0` in frame-interval fallback mode. */
  readonly gpuMs: number;
  /** Decision statistic (40th-percentile GPU ms or frame interval ms). */
  readonly statMs: number;
  readonly budgetMs: number;
  readonly usesGpuTime: boolean;
}

/**
 * Floor overload after consecutive slow decisions or a severe cut with little GPU relief.
 */
export interface DynResFloorInfo {
  readonly tier: string;
  readonly scale: number;
  /** Measured 40th-percentile GPU time (ms), or `0` in frame-interval fallback mode. */
  readonly gpuMs: number;
  /** Decision statistic (40th-percentile GPU ms or frame interval ms). */
  readonly statMs: number;
  readonly budgetMs: number;
  readonly usesGpuTime: boolean;
  readonly streak: number;
}

/** Consecutive over-budget decisions at the floor before reporting tier heaviness (~1 s at 60 fps). */
export const DEFAULT_FLOOR_STREAK_TO_NOTIFY = 2;

export interface DynResOptions {
  /** Lowest internal scale (core `QualityTierSettings.internalScaleMin`). */
  min: number;
  /** Highest internal scale (`internalScaleMax`). */
  max: number;
  /** GPU time a frame may spend, ms (core `FRAME_BUDGET_MS.gpu` or `.gpuHero`). */
  budgetMs: number;
  /** Optional quality tier label reported on step and floor-over-budget callbacks. */
  tier?: string;
  /** Size of one step of the scale. Default 0.05. */
  step?: number;
  /** Fewest frames between two steps. Default 30. */
  intervalFrames?: number;
  /** Step down when the measured time is above this fraction of the budget. Default 1. */
  downAt?: number;
  /** Step up when the time predicted after the step is below this fraction of the budget. Default 0.8. */
  upAt?: number;
  /** Frames after a step whose samples are thrown away: they were measured at the old scale. Default 6. */
  settleFrames?: number;
  /** Fewest samples at the current scale before a decision. Default 6. */
  minSamples?: number;
  /** Scale to start at. Default `max`. */
  initial?: number;
  /** Frame interval that counts as a missed frame, ms, for the fallback. Default 16.67 * 1.25. */
  missedFrameMs?: number;
  /** Consecutive over-budget floor decisions before `onFloorOverBudget` fires. Default 2. */
  floorStreakToNotify?: number;
  /** Optional callback fired once per internal-scale step. */
  onStep?: (step: DynResStepInfo) => void;
  /** Optional callback fired once per floor overload episode. */
  onFloorOverBudget?: (info: DynResFloorInfo) => void;
}

/** Samples kept: the most recent at the current scale. */
const WINDOW = 32;
/** A step down needs this percentile over the limit: most of the samples. */
const DOWN_PERCENTILE = 0.4;
/** A step up needs this percentile, scaled to the higher resolution, under the limit. */
const UP_PERCENTILE = 0.75;
/** A frame interval longer than this is a pause (hidden tab, breakpoint), not a slow frame. */
const PAUSE_MS = 250;
/** Sustained clean intervals required before stepping up when GPU timestamps are absent (~3 s at 60 Hz). */
const FALLBACK_UP_MIN_INTERVALS = 6;
/** Maximum exponential hold intervals after repeated failed no-timestamp upward probes (~24 s at 60 Hz). */
const FALLBACK_UP_MAX_INTERVALS = 48;
/** Fallback p75 frame interval headroom multiplier (`18.75 ms` for default `20.84 ms` missedMs, safe on 60/120 Hz). */
const FALLBACK_UP_HEADROOM = 0.9;

export class DynamicResolution {
  readonly min: number;
  readonly max: number;
  readonly step: number;
  readonly intervalFrames: number;
  readonly tier: string;
  budgetMs: number;
  /** Steps taken since construction: [down, up]. */
  readonly steps: [number, number] = [0, 0];
  readonly #downAt: number;
  readonly #upAt: number;
  readonly #settle: number;
  readonly #minSamples: number;
  readonly #missedMs: number;
  readonly #floorStreakToNotify: number;
  readonly #onStep?: (step: DynResStepInfo) => void;
  readonly #onFloorOverBudget?: (info: DynResFloorInfo) => void;
  /** Steps above `min`. The scale is `min + index * step`, capped at `max`. */
  #index: number;
  readonly #top: number;
  #sinceStep: number;
  readonly #samples = new Float64Array(WINDOW);
  readonly #sorted = new Float64Array(WINDOW);
  #count = 0;
  #next = 0;
  #gpuSeen = false;
  #lastStat = 0;
  #floorOverStreak = 0;
  #beforeJumpMs = 0;
  #pixels = 0;
  #pinnedFloor = 0;
  #beforePixels = 0;
  #beforeMs = 0;
  #runStart = -1;
  #holdFrames = 0;
  #retryIntervals = 6;
  readonly #intervals = new Float64Array(WINDOW);
  #intervalCount = 0;
  #intervalNext = 0;
  #intervalP95Ms = 0;
  #targetMs = 1000 / 60;
  #floorNotified = false;
  #fallbackCleanIntervals = 0;
  #fallbackHoldIntervals = FALLBACK_UP_MIN_INTERVALS;
  #fallbackProbing = false;

  constructor(o: DynResOptions) {
    if (!Number.isFinite(o.min) || !Number.isFinite(o.max) || !(o.min > 0) || !(o.max >= o.min)) {
      throw new RangeError('dynres: need finite 0 < min <= max');
    }
    if (!Number.isFinite(o.budgetMs) || !(o.budgetMs > 0)) {
      throw new RangeError('dynres: budgetMs must be finite and positive');
    }
    this.min = o.min;
    this.max = o.max;
    this.step = o.step ?? 0.05;
    if (!Number.isFinite(this.step) || !(this.step > 0)) {
      throw new RangeError('dynres: step must be finite and positive');
    }
    const intervalFrames = o.intervalFrames ?? 30;
    if (!Number.isFinite(intervalFrames) || intervalFrames < 1) {
      throw new RangeError('dynres: intervalFrames must be finite and >= 1');
    }
    this.intervalFrames = Math.max(1, Math.round(intervalFrames));
    this.budgetMs = o.budgetMs;
    this.#downAt = o.downAt ?? 1;
    this.#upAt = o.upAt ?? 0.8;
    if (
      !Number.isFinite(this.#downAt) ||
      !Number.isFinite(this.#upAt) ||
      !(this.#upAt > 0) ||
      !(this.#upAt < this.#downAt)
    ) {
      throw new RangeError('dynres: need finite 0 < upAt < downAt');
    }
    const settleFrames = o.settleFrames ?? 6;
    if (!Number.isFinite(settleFrames) || settleFrames < 0) {
      throw new RangeError('dynres: settleFrames must be finite and >= 0');
    }
    this.#settle = Math.max(0, Math.round(settleFrames));
    const minSamples = o.minSamples ?? 6;
    if (!Number.isFinite(minSamples) || minSamples < 1) {
      throw new RangeError('dynres: minSamples must be finite and >= 1');
    }
    this.#minSamples = Math.min(WINDOW, Math.max(1, Math.round(minSamples)));
    const missedMs = o.missedFrameMs ?? 16.67 * 1.25;
    if (!Number.isFinite(missedMs) || !(missedMs > 0)) {
      throw new RangeError('dynres: missedFrameMs must be finite and positive');
    }
    this.#missedMs = missedMs;
    const floorStreak = o.floorStreakToNotify ?? DEFAULT_FLOOR_STREAK_TO_NOTIFY;
    if (!Number.isFinite(floorStreak) || floorStreak < 1) {
      throw new RangeError('dynres: floorStreakToNotify must be finite and >= 1');
    }
    this.#floorStreakToNotify = Math.max(1, Math.round(floorStreak));
    this.tier = typeof o.tier === 'string' && o.tier.length > 0 ? o.tier : 'unknown';
    this.#onStep = typeof o.onStep === 'function' ? o.onStep : undefined;
    this.#onFloorOverBudget =
      typeof o.onFloorOverBudget === 'function' ? o.onFloorOverBudget : undefined;
    const rawSteps = (this.max - this.min) / this.step;
    if (!Number.isFinite(rawSteps) || rawSteps > Number.MAX_SAFE_INTEGER) {
      throw new RangeError('dynres: step is too small for [min, max]');
    }
    // The small epsilon keeps 0.75 - 0.6 = 0.15000000000000002 at three steps, not four.
    this.#top = Math.ceil(rawSteps - 1e-9);
    this.#index = this.#indexOf(o.initial ?? this.max);
    // The first decision waits a full interval, like every later one.
    this.#sinceStep = 0;
  }

  /** The internal scale to draw at: a fraction of the output size, per axis. */
  get scale(): number {
    return this.#scaleAt(this.#index);
  }

  /** The 75th percentile of GPU time (or frame interval) at the last decision, ms. */
  get lastStatMs(): number {
    return this.#lastStat;
  }

  /** True once a GPU time has arrived: GPU time drives the budget comparison. */
  get usesGpuTime(): boolean {
    return this.#gpuSeen;
  }

  /** True at the tier minimum or when mobile sizing prevents further cuts. */
  get atFloor(): boolean {
    return this.#index === 0 || this.#pinnedFloor > 0;
  }

  /** Number of consecutive over-budget decisions while sitting at the floor. */
  get floorOverBudgetStreak(): number {
    return this.#floorOverStreak;
  }

  /**
   * A measured GPU time for one whole frame, ms. Call whenever one arrives; it need not
   * be every frame, and it may be a few frames late.
   */
  addGpuSample(ms: number): void {
    if (!(ms >= 0) || !Number.isFinite(ms)) return;
    if (!this.#gpuSeen) {
      // Frame intervals gathered so far are a different quantity: start again.
      this.#gpuSeen = true;
      this.#fallbackCleanIntervals = 0;
      this.#fallbackProbing = false;
      this.#clear();
    }
    if (this.#sinceStep < this.#settle) return;
    this.#push(ms);
  }

  /** Feedback after budget caps, mobile floor and target rounding. */
  recordSize(pixels: number, pinnedFloor = 0): void {
    if (this.#pixels !== pixels && this.#sinceStep > 0) this.#resetProbe();
    this.#pixels = pixels;
    this.#pinnedFloor = pinnedFloor;
  }

  /** Call once per drawn frame with the elapsed time and pacing target. */
  frame(intervalMs?: number, targetFps = 60): number {
    const targetMs = 1000 / targetFps;
    if (targetMs !== this.#targetMs) {
      this.#targetMs = targetMs;
      this.#resetProbe();
      this.#clear();
    }
    this.#sinceStep++;
    if (this.#holdFrames > 0) this.#holdFrames--;
    if (
      intervalMs !== undefined &&
      intervalMs > 0 &&
      intervalMs < PAUSE_MS &&
      this.#sinceStep > this.#settle
    ) {
      if (!this.#gpuSeen) this.#push(intervalMs);
      this.#intervalP95Ms = 0;
      this.#intervals[this.#intervalNext] = intervalMs;
      this.#intervalNext = (this.#intervalNext + 1) % WINDOW;
      if (this.#intervalCount < WINDOW) this.#intervalCount++;
    }
    if (this.#sinceStep < this.intervalFrames || this.#count < this.#minSamples) {
      return this.scale;
    }
    this.#sort();
    const typical = this.#percentile(DOWN_PERCENTILE);
    const high = this.#percentile(UP_PERCENTILE);
    this.#lastStat = high;
    if (this.#gpuSeen) {
      if (!Number.isFinite(this.budgetMs) || !(this.budgetMs > 0)) return this.scale;
      const response = this.#checkResponse(typical);
      if (response === 'restored') return this.scale;
      if (typical > this.budgetMs * this.#downAt) {
        if (
          this.#holdFrames ||
          (this.#pinnedFloor > 0 && this.#onPace() && typical <= 1.5 * this.budgetMs)
        ) {
          this.#floorOverStreak = 0;
          this.#floorNotified = false;
          this.#sinceStep = 0;
        } else {
          this.#handleOverBudget(typical, response === 'late');
        }
      } else {
        this.#runStart = -1;
        this.#beforeJumpMs = 0;
        this.#floorOverStreak = 0;
        this.#floorNotified = false;
        if (this.#index < this.#top) {
          const s = Math.max(this.scale, this.#pinnedFloor);
          const next = this.#nextUp();
          const up = this.#scaleAt(next);
          const predicted = high * ((up * up) / (s * s));
          if (predicted < this.budgetMs * this.#upAt) this.#stepTo(next, typical);
        }
      }
    } else if (typical > this.#missedMs) {
      if (this.#fallbackProbing) {
        this.#fallbackHoldIntervals = Math.min(
          FALLBACK_UP_MAX_INTERVALS,
          this.#fallbackHoldIntervals * 2,
        );
      }
      this.#fallbackProbing = false;
      this.#fallbackCleanIntervals = 0;
      this.#handleOverBudget(typical);
    } else {
      this.#floorOverStreak = 0;
      this.#floorNotified = false;
      this.#fallbackProbing = false;
      this.#sinceStep = 0;
      if (this.#nextUp() <= this.#top && high <= this.#missedMs * FALLBACK_UP_HEADROOM) {
        this.#fallbackCleanIntervals++;
        if (this.#fallbackCleanIntervals >= this.#fallbackHoldIntervals) {
          this.#fallbackCleanIntervals = 0;
          this.#fallbackProbing = true;
          this.#stepTo(this.#nextUp(), typical);
        }
      } else {
        this.#fallbackCleanIntervals = 0;
      }
      this.#clear();
    }
    return this.scale;
  }

  /** Goes to `scale` (default: the top) and starts measuring again: a quality or output size change. */
  reset(scale: number = this.max): void {
    this.#index = this.#indexOf(scale);
    this.#resetProbe();
    this.#pinnedFloor = 0;
    this.#pixels = 0;
    this.#beforeJumpMs = 0;
    this.#sinceStep = 0;
    this.#floorOverStreak = 0;
    this.#floorNotified = false;
    this.#fallbackCleanIntervals = 0;
    this.#fallbackHoldIntervals = FALLBACK_UP_MIN_INTERVALS;
    this.#fallbackProbing = false;
    this.#clear();
  }

  /**
   * Updates the target GPU frame budget (ms), e.g. tightening to 6.5 ms at full 120 Hz
   * or restoring the 60 Hz tier budget at half-rate (#4574). Ignores invalid values.
   */
  setBudgetMs(budgetMs: number): void {
    if (!Number.isFinite(budgetMs) || !(budgetMs > 0) || this.budgetMs === budgetMs) return;
    this.budgetMs = budgetMs;
    this.#resetProbe();
    this.#beforeJumpMs = 0;
    this.#floorOverStreak = 0;
    this.#floorNotified = false;
  }

  /** A severe jump or resize can put multiple scale steps below the same floor. */
  #nextUp(): number {
    if (this.#pinnedFloor >= this.max) return this.#top + 1;
    const pinned = Math.floor((this.#pinnedFloor - this.min) / this.step + 1e-9);
    return Math.max(this.#index, pinned) + 1;
  }

  #scaleAt(index: number): number {
    return Math.min(this.max, this.min + index * this.step);
  }

  #indexOf(scale: number): number {
    if (!Number.isFinite(scale)) return scale < 0 ? 0 : this.#top;
    const i = Math.round((scale - this.min) / this.step);
    return Math.min(this.#top, Math.max(0, i));
  }

  #resetProbe(): void {
    this.#runStart = -1;
    this.#beforePixels = 0;
    this.#holdFrames = 0;
    this.#retryIntervals = 6;
  }

  /** Sort the second window only for probes, pacing checks and step telemetry. */
  #measurePace(): number {
    if (!this.#intervalP95Ms && this.#intervalCount) {
      this.#sort(this.#intervals, this.#intervalCount);
      this.#intervalP95Ms = this.#percentile(0.95, this.#intervalCount);
    }
    return this.#intervalP95Ms;
  }

  #onPace(): boolean {
    return this.#intervalCount >= this.#minSamples && this.#measurePace() <= 1.1 * this.#targetMs;
  }

  #checkResponse(ms: number): 'continue' | 'late' | 'restored' {
    if (ms > 1.5 * this.budgetMs) {
      this.#resetProbe();
      return 'continue';
    }
    if (this.#holdFrames && !this.#onPace()) this.#holdFrames = 0;
    const flat =
      this.#beforePixels > 0 &&
      this.#pixels <= this.#beforePixels * 0.9 &&
      ms > this.#beforeMs * 0.97;
    this.#beforePixels = 0;
    if (flat && this.#onPace()) {
      this.#holdFrames = this.#retryIntervals * this.intervalFrames;
      this.#retryIntervals = Math.min(120, this.#retryIntervals * 2);
      this.#stepTo(this.#runStart, ms);
      this.#runStart = -1;
      return 'restored';
    }
    return flat && this.#intervalCount >= this.#minSamples ? 'late' : 'continue';
  }

  #handleOverBudget(statMs: number, lateCut = false): void {
    // Compare only adjacent, settled GPU windows. A large pixel cut saving less
    // than 10% points to output or fixed cost rather than internal shading.
    const ineffective = this.#beforeJumpMs > 0 && statMs >= 0.9 * this.#beforeJumpMs;
    this.#beforeJumpMs = 0;
    if (!this.atFloor) {
      this.#floorOverStreak = 0;
      this.#floorNotified = false;
      let target = this.#index - 1;
      if (this.#gpuSeen && statMs > this.budgetMs * 1.5) {
        const predicted = this.scale * Math.sqrt(this.budgetMs / statMs);
        target = ineffective ? 0 : Math.min(target, this.#indexOf(predicted));
        if (this.#scaleAt(target) <= 0.85 * this.scale) this.#beforeJumpMs = statMs;
      }
      if (this.#gpuSeen && statMs <= this.budgetMs * 1.5) {
        if (this.#runStart < 0) this.#runStart = this.#index;
        this.#beforePixels = this.#pixels;
        this.#beforeMs = statMs;
      }
      this.#stepTo(target, statMs);
      return;
    }
    // Wait a full `intervalFrames` before the next floor decision and clear stale slow samples
    // so subsequent clean recovery windows are not poisoned by old spike samples (#6297).
    this.#sinceStep = 0;
    if (!this.#gpuSeen) this.#clear();
    this.#floorOverStreak++;
    if (
      !this.#floorNotified &&
      (ineffective || lateCut || this.#floorOverStreak >= this.#floorStreakToNotify)
    ) {
      this.#floorNotified = true;
      const cb = this.#onFloorOverBudget;
      if (cb) {
        try {
          cb({
            tier: this.tier,
            scale: this.scale,
            gpuMs: this.#gpuSeen ? statMs : 0,
            statMs,
            budgetMs: this.budgetMs,
            usesGpuTime: this.#gpuSeen,
            streak: this.#floorOverStreak,
          });
        } catch {
          // Isolate telemetry callbacks from the render loop.
        }
      }
    }
  }

  #stepTo(index: number, statMs = 0): void {
    if (index < 0 || index > this.#top || index === this.#index) return;
    const prevScale = this.#scaleAt(this.#index);
    const nextScale = this.#scaleAt(index);
    this.steps[index < this.#index ? 0 : 1]++;
    this.#index = index;
    const intervalP95Ms = this.#onStep ? this.#measurePace() : 0;
    this.#sinceStep = 0;
    this.#clear();
    const cb = this.#onStep;
    if (cb) {
      try {
        cb({
          tier: this.tier,
          from: prevScale,
          to: nextScale,
          intervalP95Ms,
          gpuMs: this.#gpuSeen ? statMs : 0,
          statMs,
          budgetMs: this.budgetMs,
          usesGpuTime: this.#gpuSeen,
        });
      } catch {
        // Isolate telemetry callbacks from the render loop.
      }
    }
  }

  #clear(): void {
    this.#count = 0;
    this.#next = 0;
    this.#intervalCount = 0;
    this.#intervalNext = 0;
    this.#intervalP95Ms = 0;
  }

  #push(v: number): void {
    this.#samples[this.#next] = v;
    this.#next = (this.#next + 1) % WINDOW;
    if (this.#count < WINDOW) this.#count++;
  }

  /** Sorts the samples held into the scratch array (insertion sort: at most 32). */
  #sort(samples = this.#samples, n = this.#count): void {
    const s = this.#sorted;
    for (let i = 0; i < n; i++) {
      const v = samples[i] as number;
      let j = i - 1;
      while (j >= 0 && (s[j] as number) > v) {
        s[j + 1] = s[j] as number;
        j--;
      }
      s[j + 1] = v;
    }
  }

  /** A percentile (0..1) of the sorted samples. Call `#sort` first. */
  #percentile(p: number, n = this.#count): number {
    return this.#sorted[Math.min(n - 1, Math.floor(p * n))] as number;
  }
}

/**
 * Minimum target internal pixel budget (~640x480) before DynamicResolution stops shrinking
 * already DPR-reduced mobile backing canvases so `boot.dpr * internalScale` never compounds
 * into extreme sub-half-CSS blur (#6297). Applies when `ow * oh >= MOBILE_FLOOR_MIN_OUT_PX`
 * (`68_000`, above `320x180 = 57_600` software visual captures and `320x200` smoke canvases,
 * while still protecting real DPR-0.5 phones >= `180x400 = 72_000` / `195x422 = 82_290`, #6312).
 */
export const MOBILE_INTERNAL_FLOOR_PX = 640 * 480;
const MOBILE_FLOOR_MIN_OUT_PX = 68_000;

/** Clamps mobile (`'laptop'`) internal scale so backing pixels do not drop below `MOBILE_INTERNAL_FLOOR_PX`. */
export function applyMobileInternalScaleFloor(
  quality: string,
  ow: number,
  oh: number,
  scale: number,
): number {
  const outPx = ow * oh;
  if (quality !== 'laptop' || outPx < MOBILE_FLOOR_MIN_OUT_PX) return scale;
  const floorScale = Math.min(1, Math.sqrt(MOBILE_INTERNAL_FLOOR_PX / outPx));
  return Math.max(scale, floorScale);
}
