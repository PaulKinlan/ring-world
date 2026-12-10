// Wires the mobile quality tier into the real page (task mobile-quality-tier): the start
// quality, the resolution governor and the unsupported screen. Used by the flag file
// src/flags/mobile-quality-tier.ts; switched on for coarse-pointer devices, or anywhere with
// `?flags=mobile-quality-tier`. Desktop pages without the flag never reach this code.
import { FRAME_INTERVAL_METRIC, type MainToRender, type ObsRecord } from '@arcward/core';
import { obs, type Sink } from '@arcward/obs';
import type { App, AppOptions, WorkerFactory } from '../../app.ts';
import { defaultWorkers } from '../../app.ts';
import {
  effectiveDpr,
  normaliseDpr,
  parseTierHeavyRecord,
  shouldEngageLowTierGovernor,
  startQuality,
} from '../../quality.ts';
import { createResolutionGovernor, type ResolutionGovernor } from './governor.ts';
import {
  browserInfo,
  classifyFatal,
  showUnsupported,
  type UnsupportedReason,
} from './unsupported.ts';

/** How often the render worker summarises `render.interval` (obs HIST_FLUSH_MS), ms. */
export const INTERVAL_WINDOW_MS = 5000;
/** Windows with fewer frames than this are a pause (hidden tab, stalled loop), not a measure. */
export const MIN_WINDOW_FRAMES = 10;
/** Frames timed on the main thread to learn the display's refresh interval. */
export const REFRESH_PROBE_FRAMES = 30;

export interface TierEnv {
  /** `matchMedia('(pointer: coarse)')`. */
  readonly coarsePointer: boolean;
  /** `?flags=mobile-quality-tier` in the link: on for any device. */
  readonly forced: boolean;
  /** `?scale=fixed`: the governor stays off (benchmarks). */
  readonly fixedScale: boolean;
  readonly hasWebGPU: boolean;
  readonly search: string;
  /** The link that was opened, shown on the unsupported screen. */
  readonly href: string;
  readonly userAgent: string;
  readonly doc: Document;
  /** The real `devicePixelRatio`. */
  dpr(): number;
  now(): number;
  /** Runs `fn` after the current task (default queueMicrotask): obs is live by then. */
  later?(fn: () => void): void;
}

export interface TierState {
  readonly env: TierEnv;
  /** The options object startApp was given; `dpr` on it is the governor's lever. */
  readonly boot: AppOptions;
  unsupported?: UnsupportedReason;
  /** Tears down worker listeners, cancels pending no-WebGPU reporting, and removes any unsupported overlay. */
  dispose(): void;
}

function ownProp<T = unknown>(obj: unknown, key: string): T | undefined {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return undefined;
  return Object.hasOwn(obj, key) ? ((obj as Record<string, unknown>)[key] as T) : undefined;
}

function safeObsEvent(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry failures.
  }
}

/** Reads the environment from the browser. */
export function browserTierEnv(
  search: string,
  flags: ReadonlySet<string>,
  opts: AppOptions,
): TierEnv {
  const safeSearch = typeof search === 'string' ? search : '';
  const safeOpts: Partial<AppOptions> =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const scale = new URLSearchParams(safeSearch).get('scale');
  const nav = globalThis.navigator as Navigator | undefined;
  let coarsePointer = false;
  try {
    coarsePointer = globalThis.matchMedia?.('(pointer: coarse)')?.matches === true;
  } catch {
    coarsePointer = false;
  }
  return {
    coarsePointer,
    forced: flags instanceof Set ? flags.has('mobile-quality-tier') : false,
    fixedScale: scale === 'fixed',
    hasWebGPU: safeOpts.hasWebGPU ?? (nav !== undefined && 'gpu' in nav),
    search: safeSearch,
    href: globalThis.location?.href ?? '',
    userAgent: nav?.userAgent ?? '',
    doc: document,
    dpr: () => normaliseDpr(globalThis.devicePixelRatio),
    now: () => performance.now(),
  };
}

/**
 * Before boot. Returns undefined (and changes nothing) on a fine-pointer device without the
 * flag. Otherwise picks the start quality, watches the render worker for a fatal GPU failure,
 * and shows the unsupported screen when there is no WebGPU at all.
 */
export function configureTier(boot: AppOptions, env: TierEnv): TierState | undefined {
  if (!env.coarsePointer && !env.forced) return undefined;
  let disposed = false;
  let removeUnsupported: (() => void) | undefined;
  const workerOff: Array<() => void> = [];
  const origWorkers = boot.workers;
  const inner: WorkerFactory = origWorkers ?? defaultWorkers;
  const wrappedWorkers: WorkerFactory = (kind, index) => {
    const w = inner(kind, index);
    if (kind === 'render' && !disposed) {
      const onMessage = (ev: MessageEvent) => {
        const m = ev?.data;
        if (!m || typeof m !== 'object' || Array.isArray(m)) return;
        const type = ownProp(m, 'type');
        const rawReason = ownProp(m, 'reason');
        if (type !== 'fatal' || typeof rawReason !== 'string') return;
        const reason = classifyFatal(rawReason);
        if (reason) unsupported(reason, rawReason);
      };
      try {
        w.addEventListener('message', onMessage);
        workerOff.push(() => w.removeEventListener('message', onMessage));
      } catch {
        // Isolate non-standard worker mocks.
      }
    }
    return w;
  };
  const state: TierState = {
    env,
    boot,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (const off of workerOff.splice(0)) {
        try {
          off();
        } catch {
          // Isolate teardown errors so all worker listeners & overlays clean up.
        }
      }
      if (boot.workers === wrappedWorkers) {
        if (origWorkers !== undefined) boot.workers = origWorkers;
        else delete boot.workers;
      }
      const remove = removeUnsupported;
      removeUnsupported = undefined;
      if (remove) {
        try {
          remove();
        } catch {
          // Isolate overlay removal errors on teardown.
        }
      }
    },
  };
  const start = startQuality(env.search, env, boot.quality);
  if (start.reason === 'coarse-pointer') boot.quality = start.quality;

  const unsupported = (reason: UnsupportedReason, detail?: string): void => {
    if (disposed || state.unsupported) return;
    state.unsupported = reason;
    removeUnsupported = showUnsupported(env.doc, {
      reason,
      href: env.href,
      browser: browserInfo(env.userAgent),
    });
    safeObsEvent('quality.unsupported', detail ? { reason, detail } : { reason });
  };

  boot.workers = wrappedWorkers;

  // startApp runs synchronously after this and starts the obs hub first; report after it.
  (env.later ?? queueMicrotask)(() => {
    if (disposed) return;
    safeObsEvent('quality.start', {
      quality: boot.quality ?? start.quality,
      reason: start.reason,
      coarse: env.coarsePointer,
      dpr: env.dpr(),
    });
    if (!env.hasWebGPU) unsupported('no-webgpu');
  });
  return state;
}

/** The median of a list of frame intervals: the display's refresh interval, ms. */
export function refreshFromIntervals(intervals: readonly number[]): number | undefined {
  if (!Array.isArray(intervals)) return undefined;
  const xs = intervals
    .filter((x) => typeof x === 'number' && Number.isFinite(x) && x > 2 && x < 100)
    .sort((a, b) => a - b);
  if (xs.length < 5) return undefined;
  return xs[Math.floor(xs.length / 2)];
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
  let stopped = false;
  let engaged = !waitForLowFloor;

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
        const msg: MainToRender = {
          v: 1,
          type: 'resize',
          width: rect.width,
          height: rect.height,
          dpr,
        };
        app.render?.send(msg);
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

  const makeGovernor = (): ResolutionGovernor => {
    const gov = createResolutionGovernor({
      maxScale: ceiling(),
      now: env.now,
      onScale: (c) => {
        // startApp reads `dpr` from its options on every resize, so later resizes (rotation,
        // quality change) keep the governor's scale; this one is sent at once.
        boot.dpr = c.to;
        sendCanvasResize(c.to);
        safeObsEvent('quality.scale', {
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

  const leaveLowTierDesktop = (emitResize: boolean): void => {
    engaged = false;
    lastT = undefined;
    governor = undefined;
    restoreDesktopBootDpr(emitResize);
  };

  let offQuality: (() => void) | undefined;
  if (waitForLowFloor && typeof app.onQualityChange === 'function') {
    try {
      offQuality = app.onQualityChange((info) => {
        if (stopped) return;
        if (info.quality !== 'low') {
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
        if (waitForLowFloor) {
          if (app.quality !== 'low') {
            if (engaged || governor) {
              leaveLowTierDesktop(true);
            } else {
              engaged = false;
              lastT = undefined;
            }
            continue;
          }
          const heavy = parseTierHeavyRecord(r);
          if (heavy && shouldEngageLowTierGovernor(app.quality, heavy) && !engaged) {
            engaged = true;
            lastT = undefined;
            // Create cleanly at the current low-tier ceiling so engaging does not emit a
            // spurious high -> low `max` resize on top of `app.setQuality('low')`.
            governor = makeGovernor();
          }
          if (!engaged) continue;
        }
        const activeGovernor = ensureGovernor();
        if (
          !r ||
          typeof r !== 'object' ||
          Array.isArray(r) ||
          ownProp(r, 'k') !== 'hist' ||
          ownProp(r, 'n') !== FRAME_INTERVAL_METRIC ||
          ownProp(r, 'th') !== 'render'
        ) {
          continue;
        }
        // The ceiling follows quality and devicePixelRatio (zoom, moving to another screen).
        const max = ceiling();
        if (max !== activeGovernor.maxScale) activeGovernor.setMaxScale(max);
        const t = ownProp<number>(r, 't');
        const count = ownProp<number>(r, 'count');
        const p95 = ownProp<number>(r, 'p95');
        if (typeof t !== 'number' || !Number.isFinite(t)) continue;
        // The first window after start (or after a pause) holds shader compiles and tile
        // loads, not the steady frame rate: it only starts the clock.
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
        activeGovernor.observe(p95, Math.min(span, 2 * INTERVAL_WINDOW_MS));
      }
    },
  };
  try {
    app.hub.addSink(sink);
  } catch {
    // Isolate sink registration errors.
  }

  const onVisibility = (): void => {
    if (env.doc.visibilityState === 'hidden') {
      governor?.reset();
      lastT = undefined;
    }
  };
  try {
    env.doc?.addEventListener?.('visibilitychange', onVisibility);
  } catch {
    // Isolate non-standard document mocks.
  }

  // The display's refresh interval, from main-thread frames: on a 60 Hz screen 16.7 ms is
  // as fast as frames come, so the governor needs it to tell "on time" from "slow".
  const raf = globalThis.requestAnimationFrame;
  let rafId: number | undefined;
  if (typeof raf === 'function') {
    const times: number[] = [];
    const tick = (t: number): void => {
      rafId = undefined;
      if (stopped || state.unsupported) return;
      if (Number.isFinite(t)) times.push(t);
      if (times.length <= REFRESH_PROBE_FRAMES) {
        rafId = raf(tick);
        return;
      }
      const intervals = times.slice(1).map((x, i) => x - (times[i] as number));
      const refreshMs = refreshFromIntervals(intervals);
      lastRefreshMs = refreshMs;
      governor?.setRefreshMs(refreshMs);
      safeObsEvent('quality.refresh', {
        ms: refreshMs === undefined ? -1 : Math.round(refreshMs * 100) / 100,
      });
    };
    rafId = raf(tick);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    restoreDesktopBootDpr(false);
    if (rafId !== undefined) {
      const id = rafId;
      rafId = undefined;
      try {
        globalThis.cancelAnimationFrame?.(id);
      } catch {
        // Isolate rAF cancel failures on teardown.
      }
    }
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
