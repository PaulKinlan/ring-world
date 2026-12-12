// Runtime wiring for `?flags=pressure-governor` (#4903, Design 45).
// Watches Compute Pressure via `watchPressure` and steps quality down in automatic mode
// ahead of frame drops (`serious` 10 s -> -1, `critical` 3 s -> -2), stepping back up
// toward the session baseline only after 60 s of calm + sustained frame headroom.
import {
  FRAME_INTERVAL_METRIC,
  type ObsRecord,
  QUALITY_PRESET_BASE,
  QUALITY_PRESETS,
  type QualityPreset,
  resolveQualityPreset,
  stepDownQualityPreset,
  stepUpQualityPreset,
} from '@arcward/core';
import { obs, type Sink } from '@arcward/obs';
import type { App } from '../app.ts';
import { FOUR_TIER_QUALITY_FLAG } from '../flags/four-tier-quality.ts';
import { refreshFromIntervals } from '../mobile/quality/configure.ts';
import { GOVERNOR_DEFAULTS } from '../mobile/quality/governor.ts';
import {
  PRESSURE_SAMPLE_MS,
  type PressureEnv,
  type PressureSample,
  type PressureState,
  type WatchPressureOptions,
  watchPressure,
} from '../pressure/watch.ts';
import { type PressureHistorySample, pressureAdvice } from './advice.ts';
import { configurePressureGovernor, type PressureGovernorConfig } from './configure.ts';
import { showPressureNote } from './note.ts';

export { configurePressureGovernor, type PressureGovernorConfig };

const INTERVAL_WINDOW_MS = 5_000;
const MIN_WINDOW_FRAMES = 10;
const REFRESH_PROBE_FRAMES = 30;
const STALE_HEADROOM_MS = 20_000;
const MAX_HISTORY_SAMPLES = 256;

export interface PressureGovernorHandle {
  stop(): void;
}

export interface AttachPressureGovernorOptions {
  readonly config?: PressureGovernorConfig;
  readonly watch?: (
    cb: (sample: PressureSample) => void,
    env?: PressureEnv,
    opts?: WatchPressureOptions,
  ) => () => void;
  readonly env?: PressureEnv;
  readonly every?: (fn: () => void, ms: number) => () => void;
  readonly now?: () => number;
  readonly doc?: Document;
  readonly raf?: (cb: (t: number) => void) => number;
  readonly cancelRaf?: (id: number) => void;
}

function ownNumber(r: object, key: string): number | undefined {
  const v = Object.hasOwn(r, key) ? (r as Record<string, unknown>)[key] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

function ownStr(r: object, key: string): string | undefined {
  const v = Object.hasOwn(r, key) ? (r as Record<string, unknown>)[key] : undefined;
  return typeof v === 'string' ? v : undefined;
}

function everyInterval(fn: () => void, ms: number): () => void {
  const id = setInterval(fn, ms);
  return () => clearInterval(id);
}

function presetIndex(preset: QualityPreset): number {
  const idx = QUALITY_PRESETS.indexOf(preset);
  return idx >= 0 ? idx : QUALITY_PRESETS.indexOf('high');
}

function hasFourTierFlag(
  app: Pick<App, 'flags' | 'address' | 'qualityPreset' | 'setQualityPreset'>,
): boolean {
  if (typeof app.setQualityPreset !== 'function') return false;
  if (Array.isArray(app.flags) && app.flags.includes(FOUR_TIER_QUALITY_FLAG)) return true;
  if (Array.isArray(app.address?.flags) && app.address.flags.includes(FOUR_TIER_QUALITY_FLAG)) {
    return true;
  }
  return app.qualityPreset === 'ultra' || app.qualityPreset === 'medium';
}

function upThresholdMs(refreshMs: number | undefined): number {
  const d = GOVERNOR_DEFAULTS;
  return Math.min(
    d.downAboveMs - 0.5,
    refreshMs !== undefined && Number.isFinite(refreshMs) && refreshMs > 0
      ? Math.max(d.upBelowMs, refreshMs * 1.1)
      : d.upBelowMs,
  );
}

function stepDownTarget(
  current: QualityPreset,
  steps: 1 | 2,
  fourTier: boolean,
): QualityPreset | null {
  if (!fourTier) {
    return current === 'low' ? null : 'low';
  }
  const first = stepDownQualityPreset(current);
  if (!first) return null;
  if (steps === 1) return first;
  return stepDownQualityPreset(first) ?? first;
}

function stepUpTarget(
  current: QualityPreset,
  baseline: QualityPreset,
  fourTier: boolean,
): QualityPreset | null {
  if (presetIndex(current) >= presetIndex(baseline)) return null;
  if (!fourTier) {
    return baseline === 'high' && current === 'low' ? 'high' : null;
  }
  const next = stepUpQualityPreset(current);
  if (!next || presetIndex(next) > presetIndex(baseline)) return null;
  return next;
}

/** Attaches the pressure governor to `app` in automatic mode. */
export function attachPressureGovernor(
  app: Pick<
    App,
    | 'flags'
    | 'address'
    | 'hub'
    | 'quality'
    | 'qualityPreset'
    | 'setQuality'
    | 'setQualityPreset'
    | 'onQualityChange'
  >,
  opts: AttachPressureGovernorOptions = {},
): PressureGovernorHandle {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const config =
    safeOpts.config ??
    configurePressureGovernor({
      location: typeof globalThis.location !== 'undefined' ? globalThis.location : undefined,
    });
  if (config.disabled || config.manual) {
    return { stop() {} };
  }

  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const nowFn =
    typeof safeOpts.now === 'function'
      ? safeOpts.now
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  let lastKnownNow = 0;
  const safeNow = (): number => {
    try {
      const t = nowFn();
      if (Number.isFinite(t)) {
        lastKnownNow = t;
        return t;
      }
    } catch {
      // Fall back cleanly if an injected clock throws.
    }
    return lastKnownNow;
  };

  const fourTier = hasFourTierFlag(app);
  const baselinePreset = resolveQualityPreset(app.quality, app.qualityPreset);
  let lastQuality = app.quality;
  let lastPreset = baselinePreset;
  let stopped = false;
  let manualLocked = false;
  let adjusting = false;
  let removeNote: (() => void) | undefined;

  let history: PressureHistorySample[] = [];
  let latestState: PressureState | undefined;

  // Frame headroom tracking mirrors `apps/web/src/mobile/quality/apply-tier.ts` & `governor.ts`.
  let lastIntervalT: number | undefined;
  let refreshMs: number | undefined;
  let goodMs = 0;
  let lastGoodAt = Number.NEGATIVE_INFINITY;

  const resetHeadroom = (): void => {
    lastIntervalT = undefined;
    goodMs = 0;
    lastGoodAt = Number.NEGATIVE_INFINITY;
  };

  const hasFrameHeadroom = (now: number): boolean =>
    goodMs >= GOVERNOR_DEFAULTS.upHoldMs && now - lastGoodAt <= STALE_HEADROOM_MS;

  let stopWatch: (() => void) | undefined;
  let stopTimer: (() => void) | undefined;
  let stopVisibility: (() => void) | undefined;
  let stopQuality: (() => void) | undefined;
  let stopSink: (() => void) | undefined;
  let rafId: number | undefined;

  const stopRaf = (): void => {
    if (rafId === undefined) return;
    const id = rafId;
    rafId = undefined;
    try {
      (safeOpts.cancelRaf ?? globalThis.cancelAnimationFrame)?.(id);
    } catch {
      // Ignore cancelAnimationFrame teardown errors.
    }
  };

  const teardownAll = (): void => {
    if (stopped) return;
    stopped = true;
    stopRaf();
    try {
      stopTimer?.();
    } catch {
      // Ignore timer teardown errors.
    }
    stopTimer = undefined;
    try {
      stopWatch?.();
    } catch {
      // Ignore watcher teardown errors.
    }
    stopWatch = undefined;
    try {
      stopVisibility?.();
    } catch {
      // Ignore visibility listener teardown errors.
    }
    stopVisibility = undefined;
    try {
      stopQuality?.();
    } catch {
      // Ignore quality listener teardown errors.
    }
    stopQuality = undefined;
    try {
      stopSink?.();
    } catch {
      // Ignore obs sink teardown errors.
    }
    stopSink = undefined;
    try {
      removeNote?.();
    } catch {
      // Ignore DOM note cleanup errors.
    }
    removeNote = undefined;
  };

  const applyPreset = (next: QualityPreset, advice: -2 | -1 | 1, now: number): void => {
    const prev = resolveQualityPreset(app.quality, app.qualityPreset);
    if (next === prev) return;

    adjusting = true;
    try {
      if (typeof app.setQualityPreset === 'function') {
        app.setQualityPreset(next, { persist: false });
      } else {
        app.setQuality(QUALITY_PRESET_BASE[next]);
      }
      lastPreset = next;
      lastQuality = QUALITY_PRESET_BASE[next];
    } finally {
      adjusting = false;
    }

    // Re-anchor history so another full hold period is required before stepping again.
    history = latestState ? [{ state: latestState, at: now }] : [];
    if (advice > 0) {
      goodMs = 0;
      lastGoodAt = Number.NEGATIVE_INFINITY;
    }

    try {
      obs.event('pressure.governor', {
        action: advice < 0 ? 'down' : 'up',
        advice,
        from: prev,
        to: next,
        state: latestState ?? 'unknown',
        mode: fourTier ? 'four-tier' : 'two-tier',
      });
    } catch {
      // Telemetry failures must never break runtime quality adjustment.
    }

    if (advice < 0) {
      removeNote?.();
      removeNote = showPressureNote(doc, next);
    }
  };

  const evaluate = (): void => {
    if (stopped || manualLocked) return;
    const now = safeNow();
    const advice = pressureAdvice(history, now);
    if (advice === 0) return;

    const current = resolveQualityPreset(app.quality, app.qualityPreset);
    if (advice < 0) {
      const target = stepDownTarget(current, advice === -2 ? 2 : 1, fourTier);
      if (target) applyPreset(target, advice, now);
      return;
    }

    if (!hasFrameHeadroom(now)) return;
    const target = stepUpTarget(current, baselinePreset, fourTier);
    if (target) applyPreset(target, 1, now);
  };

  if (typeof app.onQualityChange === 'function') {
    stopQuality = app.onQualityChange((info) => {
      if (stopped) return;
      const nextPreset = resolveQualityPreset(info.quality, info.preset);
      if (info.quality === lastQuality && nextPreset === lastPreset) return;
      lastQuality = info.quality;
      lastPreset = nextPreset;
      if (!adjusting) {
        // Any explicit user/external quality switch locks automatic pressure control off.
        manualLocked = true;
        teardownAll();
      }
    });
  }

  const sink: Sink = {
    name: 'web-pressure-governor',
    write(records: readonly ObsRecord[]) {
      if (stopped || manualLocked || !Array.isArray(records)) return;
      const threshold = upThresholdMs(refreshMs);
      for (const rec of records) {
        if (!rec || typeof rec !== 'object' || Array.isArray(rec)) continue;
        if (
          ownStr(rec, 'k') !== 'hist' ||
          ownStr(rec, 'n') !== FRAME_INTERVAL_METRIC ||
          ownStr(rec, 'th') !== 'render'
        ) {
          continue;
        }
        const t = ownNumber(rec, 't');
        const count = ownNumber(rec, 'count');
        const p95 = ownNumber(rec, 'p95');
        if (t === undefined) continue;
        if (lastIntervalT === undefined) {
          lastIntervalT = t;
          continue;
        }
        const span = t - lastIntervalT;
        lastIntervalT = t;
        if (
          !Number.isFinite(span) ||
          span <= 0 ||
          count === undefined ||
          count < MIN_WINDOW_FRAMES ||
          p95 === undefined
        ) {
          goodMs = 0;
          continue;
        }
        if (p95 <= threshold) {
          goodMs += Math.min(span, 2 * INTERVAL_WINDOW_MS);
          if (goodMs >= GOVERNOR_DEFAULTS.upHoldMs) {
            lastGoodAt = safeNow();
          }
        } else {
          goodMs = 0;
        }
      }
    },
  };

  try {
    app.hub?.addSink?.(sink);
    stopSink = () => {
      app.hub?.removeSink?.(sink);
    };
  } catch {
    stopSink = undefined;
  }

  const onVisibility = (): void => {
    if (doc?.visibilityState === 'hidden') {
      history = [];
      latestState = undefined;
      resetHeadroom();
    }
  };
  try {
    doc?.addEventListener?.('visibilitychange', onVisibility);
    stopVisibility = () => doc?.removeEventListener?.('visibilitychange', onVisibility);
  } catch {
    stopVisibility = undefined;
  }

  const raf =
    safeOpts.raf ??
    (typeof globalThis.requestAnimationFrame === 'function'
      ? globalThis.requestAnimationFrame
      : undefined);
  if (raf) {
    const times: number[] = [];
    const tick = (t: number): void => {
      rafId = undefined;
      if (stopped || manualLocked) return;
      if (Number.isFinite(t)) times.push(t);
      if (times.length <= REFRESH_PROBE_FRAMES) {
        rafId = raf(tick);
        return;
      }
      const intervals = times.slice(1).map((x, i) => x - (times[i] as number));
      refreshMs = refreshFromIntervals(intervals);
    };
    rafId = raf(tick);
  }

  stopWatch = (safeOpts.watch ?? watchPressure)(
    (sample) => {
      if (stopped || manualLocked) return;
      latestState = sample.state;
      history.push({ state: sample.state, at: sample.at });
      if (history.length > MAX_HISTORY_SAMPLES) {
        history = history.slice(history.length - MAX_HISTORY_SAMPLES);
      }
      evaluate();
    },
    safeOpts.env,
    {
      onUnavailable: (reason) => {
        if (stopped) return;
        try {
          obs.event('pressure.unavailable', { reason });
        } catch {
          // Telemetry failures must never break runtime setup.
        }
      },
    },
  );

  stopTimer = (safeOpts.every ?? everyInterval)(() => {
    evaluate();
  }, PRESSURE_SAMPLE_MS);

  return {
    stop: teardownAll,
  };
}
