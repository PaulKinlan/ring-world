// Runtime resolution governor wiring for `mobile-quality-tier` (loaded lazily from
// `flags/mobile-quality-tier.ts` after workers start so `governor.ts` stays off cold boot, Refs #4765).
import {
  FRAME_BUDGET_MS,
  FRAME_INTERVAL_METRIC,
  GPU_FRAME_METRIC,
  type ObsRecord,
} from '@arcward/core';
import type { Sink } from '@arcward/obs';
import type { App, AppOptions } from '../../app.ts';
import {
  parseTierHeavyRecord,
  RENDER_DYNRES_EVENT,
  setGovernedOutput,
  shouldEngageLowTierGovernor,
  updateLearnedDpr,
} from '../../four-tier-quality/runtime.ts';
import { effectiveDpr, loadSavedQualityPreset, parseQualityPresetParam } from '../../quality.ts';
import {
  refreshFromIntervals,
  safeTierObsEvent,
  type TierEnv,
  type TierState,
  tierOwnProp,
} from './configure.ts';
import {
  createResolutionGovernor,
  GOVERNOR_DEFAULTS,
  type ResolutionGovernor,
} from './governor.ts';

/** How often the render worker summarises `render.interval` (obs HIST_FLUSH_MS), ms. */
export const INTERVAL_WINDOW_MS = 5000;
/** Windows with fewer frames than this are a pause (hidden tab, stalled loop), not a measure. */
export const MIN_WINDOW_FRAMES = 10;
/** Windows without any GPU time after which a session counts as having no GPU timing. */
const UNTIMED_WINDOWS = 3;
/** Bound the wait for stage 1b when the renderer skips it or the sink joined late. */
const STARTUP_LIMIT_MS = 20_000;
/** Frames timed on the main thread to learn the display's refresh interval. */
export const REFRESH_PROBE_FRAMES = 30;
/** Severe mobile frame interval (ms) that triggers DPR downshift even before dynres reaches its floor. */
const SEVERE_MOBILE_FRAME_MS = 26;
/**
 * Minimum backing DPR when `DynamicResolution` already scales internal targets down to 0.60
 * (`0.8 * 0.60 = 0.48x` CSS instead of collapsing to `0.5 * 0.60 = 0.30x`, #5374).
 */
export const DYNRES_BACKING_MIN_SCALE = 0.8;
/** Interval (ms) between periodic display refresh re-probes so 120 -> 60 Hz shifts recalibrate cleanly. */
export const REFRESH_REPROBE_MS = 15_000;

// Render histograms share a flush timestamp, but registration order isn't guaranteed.
// Never pair an interval with GPU work from another window or the previous tier.
function gpuLoadForWindow(
  records: readonly ObsRecord[],
  t: number,
  budgetMs: number,
): number | null | undefined {
  if (!(budgetMs > 0)) return undefined;
  for (const r of records) {
    if (
      tierOwnProp(r, 'k') !== 'hist' ||
      tierOwnProp(r, 'th') !== 'render' ||
      tierOwnProp(r, 'n') !== GPU_FRAME_METRIC ||
      tierOwnProp(r, 't') !== t
    ) {
      continue;
    }
    const count = tierOwnProp<number>(r, 'count');
    const median = tierOwnProp<number>(r, 'p50');
    if (
      typeof count === 'number' &&
      Number.isFinite(count) &&
      count >= MIN_WINDOW_FRAMES &&
      typeof median === 'number' &&
      Number.isFinite(median) &&
      median >= 0
    ) {
      return median / budgetMs;
    }
  }
  return null;
}

// Match the render worker's baseGpuBudgetForQuality. Preset changes update
// this budget without emitting another render.pacing event.
function mobileTierBudgetMs(app: Pick<App, 'quality' | 'qualityPreset'>): number {
  const preset = app.qualityPreset ?? app.quality;
  if (preset === 'medium') return (FRAME_BUDGET_MS.gpu + FRAME_BUDGET_MS.gpuHero) / 2;
  return preset === 'low' ? FRAME_BUDGET_MS.gpu : FRAME_BUDGET_MS.gpuHero;
}

function hasDynresActive(app: Pick<App, 'flags'>, seenDynres: boolean): boolean {
  if (seenDynres) return true;
  const flags = app.flags;
  if (!Array.isArray(flags)) return false;
  if (flags.includes('no-render-hifi')) return false;
  return flags.includes('render-hifi') || flags.includes('taa');
}

/**
 * After the workers started: the resolution governor, fed by the render worker's
 * `render.interval` summaries. Returns a function that switches it off.
 */
export function applyTier(app: App, state: TierState): (() => void) | undefined {
  return runResolutionGovernor(app, state, false);
}

/**
 * Engages the backing DPR resolution governor on fine-pointer desktops/laptops once running on
 * `low` quality *and* `render.tier-heavy` confirms `DynamicResolution` has hit its `low`/`laptop`
 * floor (#4573). Returns `undefined` under `?scale=fixed` or when the session is unsupported.
 */
export function applyLowTierDesktopGovernor(
  app: App,
  boot: AppOptions,
  env: TierEnv,
): (() => void) | undefined {
  return runResolutionGovernor(app, { env, boot }, true);
}

function runResolutionGovernor(
  app: App,
  state: Pick<TierState, 'env' | 'boot' | 'unsupported'>,
  waitForLowFloor: boolean,
): (() => void) | undefined {
  const { env, boot } = state;
  if (env.fixedScale || state.unsupported) return undefined;
  const ceiling = (): number => effectiveDpr(env.dpr(), app.quality);
  const hasInitialBootDpr = Object.hasOwn(boot, 'dpr');
  const initialBootDpr = boot.dpr;
  let lastT: number | undefined;
  let lastRefreshMs: number | undefined;
  let pacedIntervalMs: number | undefined;
  let pacingCapMs = Infinity;
  const startedAt = safeEnvNow();
  let startupComplete = waitForLowFloor || !Number.isFinite(startedAt);
  let stopped = false;
  let restored = waitForLowFloor && app.qualityPreset === 'low' ? app.learnedDpr : undefined;
  let engaged = !waitForLowFloor || restored !== undefined;
  let seenDynres = restored !== undefined;
  let dynresAtFloor = false;
  let desktopGpuBudgetMs = restored === undefined ? 0 : FRAME_BUDGET_MS.gpu;
  let gpuTimed = false;
  let untimedWindows = 0;
  const canLearn =
    waitForLowFloor &&
    boot.enableSmartQualityDefault === true &&
    (boot.quality === undefined || boot.rememberedLow !== undefined) &&
    boot.preset === undefined &&
    initialBootDpr === undefined &&
    !parseQualityPresetParam(env.search) &&
    !new URLSearchParams(env.search).has('bench');

  const sendCanvasResize = (dpr: number): void => {
    try {
      const rect = boot.canvas?.getBoundingClientRect?.();
      if (
        rect &&
        Number.isFinite(rect.width) &&
        Number.isFinite(rect.height) &&
        rect.width > 0 &&
        rect.height > 0
      ) {
        app.resizeBacking?.(rect.width, rect.height, dpr);
      }
    } catch {
      // Isolate transient canvas/render-worker send errors during scale updates.
    }
  };

  const restoreDesktopBootDpr = (emitResize: boolean): void => {
    if (!waitForLowFloor) return;
    const wasChanged =
      boot.dpr !== initialBootDpr || Object.hasOwn(boot, 'dpr') !== hasInitialBootDpr;
    if (hasInitialBootDpr) {
      boot.dpr = initialBootDpr;
    } else {
      delete (boot as { dpr?: number }).dpr;
    }
    if (emitResize && wasChanged) {
      sendCanvasResize(effectiveDpr(initialBootDpr ?? env.dpr(), app.quality));
    }
  };

  const minScaleFloor = (): number =>
    hasDynresActive(app, seenDynres)
      ? Math.min(ceiling(), DYNRES_BACKING_MIN_SCALE)
      : GOVERNOR_DEFAULTS.minScale;

  const makeGovernor = (): ResolutionGovernor => {
    const gov = createResolutionGovernor({
      maxScale: ceiling(),
      ...(restored !== undefined ? { initialScale: restored } : {}),
      minScale: minScaleFloor(),
      now: env.now,
      onScale: (c) => {
        // startApp reads `dpr` from its options on every resize, so later resizes (rotation,
        // quality change) keep the governor's scale; this one is sent at once.
        boot.dpr = c.to;
        sendCanvasResize(c.to);
        if (
          canLearn &&
          c.reason !== 'max' &&
          c.to >= DYNRES_BACKING_MIN_SCALE &&
          (boot.rememberedLow === 'choice' || !loadSavedQualityPreset())
        ) {
          setGovernedOutput(app, { dpr: c.to, restore: restoreLowOutput });
          updateLearnedDpr(c.to, undefined, boot.rememberedLow === 'choice');
        }
        safeTierObsEvent('quality.scale', {
          from: c.from,
          to: c.to,
          reason: c.reason,
          p95: Math.round(c.p95 * 10) / 10,
        });
      },
    });
    if (lastRefreshMs !== undefined) gov.setRefreshMs(lastRefreshMs);
    return gov;
  };

  let governor: ResolutionGovernor | undefined;

  const ensureGovernor = (): ResolutionGovernor => {
    if (!governor) governor = makeGovernor();
    return governor;
  };
  if (engaged) ensureGovernor();

  // Medium and Low share the legacy Low ceiling. Seed the governor with today's
  // bounds before the app reads boot.dpr for the first resize back to Low.
  function restoreLowOutput(dpr: number): void {
    if (stopped) return;
    restored = dpr;
    engaged = true;
    desktopGpuBudgetMs = FRAME_BUDGET_MS.gpu;
    gpuTimed = false;
    untimedWindows = 0;
    boot.dpr = ensureGovernor().scale;
  }

  const leaveLowTierDesktop = (emitResize: boolean): void => {
    engaged = false;
    restored = undefined;
    setGovernedOutput(app, undefined);
    desktopGpuBudgetMs = 0;
    lastT = undefined;
    governor = undefined;
    restoreDesktopBootDpr(emitResize);
  };

  let offQuality: (() => void) | undefined;
  if (waitForLowFloor && typeof app.onQualityChange === 'function') {
    try {
      offQuality = app.onQualityChange((info) => {
        if (stopped) return;
        if (info.quality !== 'low' || (info.preset !== undefined && info.preset !== 'low')) {
          leaveLowTierDesktop(true);
        }
      });
    } catch {
      offQuality = undefined;
    }
  }

  const sink: Sink = {
    name: waitForLowFloor ? 'desktop-low-tier-governor' : 'mobile-quality-tier',
    write(records: readonly ObsRecord[]) {
      if (stopped || state.unsupported || !Array.isArray(records)) return;
      for (const r of records) {
        if (!r || typeof r !== 'object' || Array.isArray(r)) continue;
        if (tierOwnProp(r, 'k') === 'event' && tierOwnProp(r, 'th') === 'render') {
          const name = tierOwnProp(r, 'n');
          const d = tierOwnProp(r, 'd');
          if (!waitForLowFloor && name === 'render.stage1_init') {
            const stage = tierOwnProp(d, 'stage');
            if (stage === 'stage1b' || stage === 'stage1') startupComplete = true;
            continue;
          }
          if (!waitForLowFloor && name === 'render.pacing') {
            const divider = tierOwnProp(d, 'divider');
            const refresh = tierOwnProp<number>(d, 'refreshMs');
            const budget = tierOwnProp<number>(d, 'gpuBudgetMs');
            if (divider === 1 && tierOwnProp(d, 'reason') === 'reset') {
              pacedIntervalMs = undefined;
              pacingCapMs = Infinity;
              governor?.setRefreshMs(lastRefreshMs, 'pacing');
            } else if (
              (divider === 1 || divider === 2) &&
              typeof refresh === 'number' &&
              Number.isFinite(refresh) &&
              refresh > 0
            ) {
              pacedIntervalMs = divider === 2 ? refresh * divider : undefined;
              governor?.setRefreshMs(pacedIntervalMs ?? refresh, 'pacing');
              // Only full-rate high refresh tightens the budget below every tier.
              pacingCapMs =
                divider === 1 &&
                typeof budget === 'number' &&
                budget > 0 &&
                budget < FRAME_BUDGET_MS.gpu
                  ? budget
                  : Infinity;
            }
            continue;
          }
          if (name === RENDER_DYNRES_EVENT) {
            seenDynres = true;
            governor?.setMinScale(minScaleFloor());
            const from = tierOwnProp<number>(d, 'from');
            const to = tierOwnProp<number>(d, 'to');
            if (typeof from === 'number' && typeof to === 'number' && to > from) {
              dynresAtFloor = false;
              desktopGpuBudgetMs = 0;
            }
            continue;
          }
        }
        const heavy = parseTierHeavyRecord(r);
        if (heavy && shouldEngageLowTierGovernor(app.quality, heavy)) {
          seenDynres = true;
          dynresAtFloor = true;
          governor?.setMinScale(minScaleFloor());
        }
        if (waitForLowFloor) {
          // Medium also maps to the legacy 'low' quality. Don't carry a Low floor
          // report or its GPU budget into a higher preset.
          if (
            app.quality !== 'low' ||
            (app.qualityPreset !== undefined && app.qualityPreset !== 'low')
          ) {
            if (engaged || governor) {
              leaveLowTierDesktop(true);
            } else {
              engaged = false;
              lastT = undefined;
            }
            continue;
          }
          if (heavy && shouldEngageLowTierGovernor(app.quality, heavy)) {
            desktopGpuBudgetMs = heavy.usesGpuTime ? heavy.budgetMs : 0;
            gpuTimed ||= heavy.usesGpuTime;
            if (engaged && restored === undefined) continue;
            engaged = true;
            lastT = undefined;
            const active = ensureGovernor();
            restored = undefined;
            // The settled GPU floor report already confirms severe overload. Use
            // zero for unavailable interval p95; only GPU load drives this cut.
            if (heavy.usesGpuTime && heavy.gpuMs > 2 * heavy.budgetMs) {
              active.observe(0, GOVERNOR_DEFAULTS.downWindowMs, heavy.gpuMs / heavy.budgetMs);
            }
          }
          if (!engaged) continue;
        }
        const activeGovernor = ensureGovernor();
        if (
          tierOwnProp(r, 'k') !== 'hist' ||
          tierOwnProp(r, 'n') !== FRAME_INTERVAL_METRIC ||
          tierOwnProp(r, 'th') !== 'render'
        ) {
          continue;
        }
        // The ceiling follows quality and devicePixelRatio (zoom, moving to another screen).
        const max = ceiling();
        const targetMin = minScaleFloor();
        if (max < activeGovernor.maxScale) {
          if (targetMin !== activeGovernor.minScale) activeGovernor.setMinScale(targetMin);
          if (max !== activeGovernor.maxScale) activeGovernor.setMaxScale(max);
        } else {
          if (max !== activeGovernor.maxScale) activeGovernor.setMaxScale(max);
          if (targetMin !== activeGovernor.minScale) activeGovernor.setMinScale(targetMin);
        }
        const probeNow = safeEnvNow();
        if (rafId === undefined && Number.isFinite(probeNow)) {
          if (probeNow < lastProbeStartedAt) {
            lastProbeStartedAt = probeNow;
          } else if (probeNow - lastProbeStartedAt >= REFRESH_REPROBE_MS) {
            startRefreshProbe();
          }
        }
        const t = tierOwnProp<number>(r, 't');
        const count = tierOwnProp<number>(r, 'count');
        const p95 = tierOwnProp<number>(r, 'p95');
        if (typeof t !== 'number' || !Number.isFinite(t)) continue;
        if (!startupComplete) {
          if (probeNow - startedAt < STARTUP_LIMIT_MS) continue;
          startupComplete = true;
        }
        // The first flush after startup or a pause may straddle compilation or a
        // visibility change. Start the clock without judging that window.
        if (lastT === undefined) {
          lastT = t;
          continue;
        }
        const span = t - lastT;
        lastT = t;
        if (
          !Number.isFinite(span) ||
          span <= 0 ||
          typeof count !== 'number' ||
          !Number.isFinite(count) ||
          count < MIN_WINDOW_FRAMES ||
          typeof p95 !== 'number'
        ) {
          activeGovernor.reset();
          continue;
        }
        const deferMildDownshift =
          !waitForLowFloor &&
          seenDynres &&
          !dynresAtFloor &&
          p95 > GOVERNOR_DEFAULTS.downAboveMs &&
          p95 <= SEVERE_MOBILE_FRAME_MS;
        const effectiveP95 = deferMildDownshift ? GOVERNOR_DEFAULTS.downAboveMs : p95;
        const windowMs = Math.min(span, 2 * INTERVAL_WINDOW_MS);
        if (!waitForLowFloor) {
          // Mobile dynres handles GPU overload. Use timed windows only to veto
          // growth, not to cut backing resolution ahead of the dynres floor.
          const budget = Math.min(mobileTierBudgetMs(app), pacingCapMs);
          const load = gpuLoadForWindow(records, t, budget);
          if (typeof load === 'number') gpuTimed = true;
          const headroom =
            typeof load === 'number' ? Math.min(1, load) : gpuTimed ? null : undefined;
          activeGovernor.observe(effectiveP95, windowMs, headroom);
          continue;
        }
        const gpuLoad = gpuLoadForWindow(records, t, desktopGpuBudgetMs);
        if (typeof gpuLoad === 'number') gpuTimed = true;
        // A remembered start assumes GPU timing. Where none arrives, frame intervals decide,
        // as on a first visit; otherwise the output could never grow back.
        else if (!gpuTimed && gpuLoad === null && ++untimedWindows >= UNTIMED_WINDOWS) {
          desktopGpuBudgetMs = 0;
        }
        activeGovernor.observe(effectiveP95, windowMs, gpuLoad);
      }
    },
  };
  try {
    app.hub.addSink(sink);
  } catch {
    // Isolate sink registration errors.
  }

  function safeEnvNow(): number {
    try {
      const v = env.now();
      return Number.isFinite(v) ? v : Number.NaN;
    } catch {
      return Number.NaN;
    }
  }

  // The display's refresh interval, from main-thread frames: on a 60 Hz screen 16.7 ms is
  // as fast as frames come, so the governor needs it to tell "on time" from "slow".
  // Re-probed on visibility resume and periodically so 120 -> 60 Hz cadence shifts recalibrate.
  const raf = globalThis.requestAnimationFrame;
  let rafId: number | undefined;
  let probeGeneration = 0;
  let lastProbeStartedAt = Number.NEGATIVE_INFINITY;

  const cancelRefreshProbe = (): void => {
    probeGeneration++;
    if (rafId !== undefined) {
      const id = rafId;
      rafId = undefined;
      try {
        globalThis.cancelAnimationFrame?.(id);
      } catch {
        // Isolate rAF cancel failures on teardown.
      }
    }
  };

  const startRefreshProbe = (): void => {
    if (stopped || state.unsupported || typeof raf !== 'function') return;
    if (env.doc?.visibilityState === 'hidden') return;
    cancelRefreshProbe();
    const gen = probeGeneration;
    const nowMs = safeEnvNow();
    if (Number.isFinite(nowMs)) lastProbeStartedAt = nowMs;
    const times: number[] = [];
    const tick = (t: number): void => {
      rafId = undefined;
      if (stopped || state.unsupported || gen !== probeGeneration) return;
      if (env.doc?.visibilityState === 'hidden') return;
      if (Number.isFinite(t)) times.push(t);
      if (times.length <= REFRESH_PROBE_FRAMES) {
        rafId = raf(tick);
        return;
      }
      const intervals = times.slice(1).map((x, i) => x - (times[i] as number));
      const refreshMs = refreshFromIntervals(intervals);
      if (refreshMs === undefined) return;
      const changed = lastRefreshMs === undefined || Math.abs(refreshMs - lastRefreshMs) >= 0.5;
      lastRefreshMs = refreshMs;
      governor?.setRefreshMs(pacedIntervalMs ?? refreshMs);
      if (changed) {
        safeTierObsEvent('quality.refresh', {
          ms: Math.round(refreshMs * 100) / 100,
        });
      }
    };
    rafId = raf(tick);
  };

  const onVisibility = (): void => {
    if (env.doc.visibilityState === 'hidden') {
      cancelRefreshProbe();
      governor?.reset();
      lastT = undefined;
    } else if (env.doc.visibilityState === 'visible') {
      startRefreshProbe();
    }
  };
  try {
    env.doc?.addEventListener?.('visibilitychange', onVisibility);
  } catch {
    // Isolate non-standard document mocks.
  }

  startRefreshProbe();

  return () => {
    if (stopped) return;
    stopped = true;
    if (waitForLowFloor) setGovernedOutput(app, undefined);
    restoreDesktopBootDpr(false);
    cancelRefreshProbe();
    try {
      app.hub.removeSink(sink);
    } catch {
      // Isolate hub sink removal failures on teardown.
    }
    try {
      offQuality?.();
    } catch {
      // Isolate quality listener cleanup errors on teardown.
    }
    try {
      env.doc.removeEventListener('visibilitychange', onVisibility);
    } catch {
      // Isolate listener removal failures on teardown.
    }
  };
}
