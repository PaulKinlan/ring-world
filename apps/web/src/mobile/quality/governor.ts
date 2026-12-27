// The resolution governor (task mobile-quality-tier): watches the time between presented
// frames (`render.interval`, FRAME_INTERVAL_METRIC) and steps the canvas scale so a phone
// holds its frame rate without the player touching a setting.
//
// Pure logic with an injected clock. It is fed windows of frame intervals (the p95 over a
// span of time) because that is what the main thread sees: the render worker summarises its
// `render.interval` histogram every HIST_FLUSH_MS (5 s) and the obs hub hands the summary to
// a sink. A finer feed (1 s windows) works the same way.

/** Defaults from docs/tasks/mobile-quality-tier.md. */
export const GOVERNOR_DEFAULTS = {
  /** Never fewer than half a backing pixel per CSS pixel. */
  minScale: 0.5,
  /** Upward step size and minimum downward step size. */
  step: 0.1,
  /** Step down when the p95 interval over `downWindowMs` is above this (ms): under 50 fps. */
  downAboveMs: 20,
  downWindowMs: 2000,
  /** Step up when every p95 over `upHoldMs` is under this (ms): comfortably over 60 fps. */
  upBelowMs: 14,
  upHoldMs: 5000,
  /** Never more than one step in this long (ms). */
  minStepGapMs: 1000,
  /**
   * A step up whose next step is back down failed: no step up is tried again for this long
   * (ms), doubling with each failure up to `maxProbeHoldMs`, so a device on the edge (or
   * one getting hotter) settles instead of hunting.
   */
  failedProbeHoldMs: 30_000,
  maxProbeHoldMs: 60_000,
} as const;

export interface ScaleChange {
  readonly from: number;
  readonly to: number;
  /** `slow`: stepped down; `fast`: stepped up; `max`: the ceiling changed (quality or DPR). */
  readonly reason: 'slow' | 'fast' | 'max';
  /** The p95 frame interval that made the decision, ms (0 for `max`). */
  readonly p95: number;
}

export interface GovernorOptions {
  /** The highest scale: the capped DPR for the current quality (`effectiveDpr`). */
  maxScale: number;
  /** Starting scale. Default `maxScale`. */
  initialScale?: number;
  minScale?: number;
  step?: number;
  downAboveMs?: number;
  downWindowMs?: number;
  upBelowMs?: number;
  upHoldMs?: number;
  /**
   * The display's refresh interval (ms), when known. On a 60 Hz screen frames can never
   * come faster than 16.7 ms, so "under 14 ms" would never hold and the scale could never
   * climb back after a dip: the step-up threshold becomes the larger of `upBelowMs` and
   * 1.1 refresh intervals (every frame on time). Failed probes are held back as usual.
   */
  refreshMs?: number;
  minStepGapMs?: number;
  failedProbeHoldMs?: number;
  maxProbeHoldMs?: number;
  /** Milliseconds, monotonic. */
  now: () => number;
  /** Called once per step, after `scale` has changed. */
  onScale?: (change: ScaleChange) => void;
}

export interface ResolutionGovernor {
  /** The current scale: backing pixels per CSS pixel. */
  readonly scale: number;
  readonly minScale: number;
  readonly maxScale: number;
  /**
   * One window of frame intervals: their p95 (ms) and how long the window lasted (ms).
   * Omit gpuBudgetFraction for interval-only control. Null means GPU timing is
   * required but unavailable this window: allow downshifts, not upward probes.
   * Returns the new scale when this window caused a step, otherwise undefined.
   */
  observe(p95Ms: number, spanMs: number, gpuBudgetFraction?: number | null): number | undefined;
  /** Updates the minimum scale floor and lifts the active scale cleanly if below it. */
  setMinScale(minScale: number): void;
  /** A new ceiling (quality or DPR changed). Clamps the scale down at once if needed. */
  setMaxScale(maxScale: number): void;
  /** Effective frame interval (ms). Pacing changes must not clear failed-probe holds. */
  setRefreshMs(refreshMs: number | undefined, source?: 'display' | 'pacing'): void;
  /** Forget what has been measured (after a pause, such as a hidden tab). */
  reset(): void;
}

const round1 = (x: number): number => {
  const r = Math.round(x * 10) / 10;
  return r === 0 ? 0 : r;
};
const MAX_RECENT_WINDOWS = 512;

const finitePos = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v > 0 ? v : fallback;

const finiteNonNeg = (v: number | undefined, fallback: number): number =>
  v !== undefined && Number.isFinite(v) && v >= 0 ? v : fallback;

export function createResolutionGovernor(opts: GovernorOptions): ResolutionGovernor {
  const safeOpts: Partial<GovernorOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const d = GOVERNOR_DEFAULTS;
  let minScale = finitePos(safeOpts.minScale, d.minScale);
  const step = finitePos(safeOpts.step, d.step);
  const downAboveMs = finitePos(safeOpts.downAboveMs, d.downAboveMs);
  const downWindowMs = finitePos(safeOpts.downWindowMs, d.downWindowMs);
  const baseUpBelowMs = finiteNonNeg(safeOpts.upBelowMs, d.upBelowMs);
  const upThreshold = (refresh: number | undefined): number =>
    // Never at or above the step-down threshold: frames counted slow must not count as headroom
    // (a 30 Hz screen measures 33 ms, and would otherwise climb and fall forever).
    Math.min(
      downAboveMs - 0.5,
      refresh !== undefined && Number.isFinite(refresh) && refresh > 0
        ? Math.max(baseUpBelowMs, refresh * 1.1)
        : baseUpBelowMs,
    );
  let upBelowMs = upThreshold(safeOpts.refreshMs);
  const upHoldMs = finitePos(safeOpts.upHoldMs, d.upHoldMs);
  const minStepGapMs = finiteNonNeg(safeOpts.minStepGapMs, d.minStepGapMs);
  const failedProbeHoldMs = finiteNonNeg(safeOpts.failedProbeHoldMs, d.failedProbeHoldMs);
  const maxProbeHoldMs = Math.max(
    failedProbeHoldMs,
    finiteNonNeg(safeOpts.maxProbeHoldMs, d.maxProbeHoldMs),
  );
  const now = safeOpts.now;
  let lastKnownNow = 0;
  const safeNow = (): number => {
    try {
      const v = typeof now === 'function' ? now() : lastKnownNow;
      if (Number.isFinite(v)) {
        lastKnownNow = v;
        return v;
      }
    } catch {
      // Fall back to last finite timestamp if the injected clock throws.
    }
    return lastKnownNow;
  };

  let maxScale =
    typeof safeOpts.maxScale === 'number' &&
    Number.isFinite(safeOpts.maxScale) &&
    safeOpts.maxScale > 0
      ? Math.max(minScale, safeOpts.maxScale)
      : minScale;
  const rawInitial =
    safeOpts.initialScale !== undefined && Number.isFinite(safeOpts.initialScale)
      ? safeOpts.initialScale
      : maxScale;
  let scale = clamp(rawInitial);
  /** Recent windows, newest last; only as many as cover `downWindowMs`. */
  let recent: Array<{ p95: number; span: number }> = [];
  /** How long every window has been under `upBelowMs`, ms. */
  let goodMs = 0;
  let lastStepAt = Number.NEGATIVE_INFINITY;
  /** The last step was up: a step down next means that probe failed. */
  let probing = false;
  /** After a failed probe: no step up before `upBlockedUntil`; the hold doubles each time. */
  let upBlockedUntil = Number.NEGATIVE_INFINITY;
  let probeHoldMs = 0;

  /** Rounds to a step, then clamps, so a fractional ceiling (1.25) is never exceeded. */
  function clamp(s: number): number {
    return Math.min(maxScale, Math.max(minScale, round1(s)));
  }

  /**
   * Computes the next lower scale when `p95 > downAboveMs` (#5606).
   *
   * GPU cost scales roughly with pixel count (`scale^2`), so a non-probe downward step targets
   * `scale * sqrt(downAboveMs / p95)` — clamped to at most halving per step and at least `step`
   * (default 0.1), then rounded to 0.1 and clamped to `[minScale, maxScale]`.
   *
   * Using `downAboveMs` as the budget keeps step size continuous at the step-down threshold
   * (e.g. p95 = 22 ms still steps by `step` on 60/120 Hz screens) and works before the refresh
   * probe finishes. A failed upward probe reverts by `step` to restore the last known-good scale
   * before the probe-hold lockout; if that scale is also slow, the next window steps proportionally.
   */
  function nextDownScale(
    current: number,
    p95: number,
    revertingProbe: boolean,
    gpuLoad: number,
  ): number {
    if (revertingProbe) return clamp(current - step);
    // At the dynres floor, target the same 80% headroom it requires for recovery.
    const ratio = Math.min(downAboveMs / p95, gpuLoad > 1 ? 0.8 / gpuLoad : Infinity);
    const proportional = Number.isFinite(ratio) && ratio > 0 ? current * Math.sqrt(ratio) : 0;
    const minNext = current * 0.5;
    const maxNext = current - step;
    return clamp(Math.min(maxNext, Math.max(minNext, proportional)));
  }

  function forget(): void {
    recent = [];
    goodMs = 0;
  }

  function notifyScale(from: number, to: number, reason: ScaleChange['reason'], p95: number): void {
    try {
      safeOpts.onScale?.({ from, to, reason, p95 });
    } catch {
      // Isolate observer errors so governor state remains consistent.
    }
  }

  return {
    get scale() {
      return scale;
    },
    get minScale() {
      return minScale;
    },
    get maxScale() {
      return maxScale;
    },
    observe(p95Ms, spanMs, gpuBudgetFraction = 0) {
      const gpuLoad = finiteNonNeg(gpuBudgetFraction ?? 0, 0);
      if (!(spanMs > 0 && Number.isFinite(spanMs)) || !(p95Ms >= 0 && Number.isFinite(p95Ms))) {
        return undefined;
      }
      const t = safeNow();
      // Rebase cooldown/probe timestamps if the clock ever jumps backward so scaling cannot stall.
      if (Number.isFinite(lastStepAt) && t < lastStepAt) {
        lastStepAt = t;
      }
      if (Number.isFinite(upBlockedUntil) && probeHoldMs > 0 && upBlockedUntil - t > probeHoldMs) {
        upBlockedUntil = t + probeHoldMs;
      }
      recent.push({ p95: p95Ms, span: spanMs });
      // Keep only the newest windows that cover downWindowMs (capped against tiny-span floods).
      let covered = 0;
      let keep = 0;
      for (let i = recent.length - 1; i >= 0; i--) {
        covered += (recent[i] as { span: number }).span;
        keep++;
        if (covered >= downWindowMs || keep >= MAX_RECENT_WINDOWS) break;
      }
      if (keep < recent.length) recent = recent.slice(recent.length - keep);
      const probeRatio = Math.min(scale + step, maxScale) / scale;
      const canProbe = gpuBudgetFraction !== null && gpuLoad * probeRatio ** 2 < 0.8;
      goodMs = p95Ms < upBelowMs && canProbe ? goodMs + spanMs : 0;

      if (t - lastStepAt < minStepGapMs) return undefined;

      if (covered >= downWindowMs) {
        let weighted = 0;
        for (const w of recent) weighted += w.p95 * w.span;
        let p95 = weighted / covered;
        if (!Number.isFinite(p95)) {
          p95 = 0;
          for (const w of recent) p95 += w.p95 * (w.span / covered);
        }
        if ((p95 > downAboveMs || gpuLoad > 1) && scale > minScale) {
          const to = nextDownScale(scale, p95, probing, gpuLoad);
          if (to >= scale) return undefined;
          // A step up that did not hold: do not try again for a while.
          if (probing) {
            probeHoldMs =
              probeHoldMs === 0 ? failedProbeHoldMs : Math.min(maxProbeHoldMs, probeHoldMs * 2);
            upBlockedUntil = t + probeHoldMs;
          }
          probing = false;
          const from = scale;
          scale = to;
          lastStepAt = t;
          forget();
          notifyScale(from, scale, 'slow', p95);
          return scale;
        }
      }
      if (goodMs >= upHoldMs && scale < maxScale) {
        const to = clamp(scale + step);
        if (to <= scale || t < upBlockedUntil) return undefined;
        const from = scale;
        scale = to;
        lastStepAt = t;
        probing = true;
        forget();
        notifyScale(from, scale, 'fast', p95Ms);
        return scale;
      }
      return undefined;
    },
    setMinScale(next) {
      if (!Number.isFinite(next) || next <= 0) return;
      const clampedMin = Math.min(maxScale, Math.max(0.1, round1(next)));
      if (clampedMin === minScale && scale >= clampedMin) return;
      minScale = clampedMin;
      if (scale < minScale) {
        const from = scale;
        scale = minScale;
        lastStepAt = safeNow();
        forget();
        notifyScale(from, scale, 'max', 0);
      }
    },
    setMaxScale(next) {
      if (!Number.isFinite(next) || next <= 0) return;
      maxScale = Math.max(minScale, next);
      if (scale > maxScale) {
        const from = scale;
        scale = maxScale;
        lastStepAt = safeNow();
        forget();
        notifyScale(from, scale, 'max', 0);
      }
    },
    setRefreshMs(refreshMs, source = 'display') {
      const prevUpBelowMs = upBelowMs;
      upBelowMs = upThreshold(refreshMs);
      if (source === 'display' && upBelowMs > prevUpBelowMs) {
        // Refresh cadence slowed (e.g. 120 Hz -> 60 Hz ProMotion shift): clear stale probe hold
        // created under the tighter high-refresh threshold so recovery can resume immediately.
        upBlockedUntil = Number.NEGATIVE_INFINITY;
        probeHoldMs = 0;
        probing = false;
      }
    },
    reset: forget,
  };
}
