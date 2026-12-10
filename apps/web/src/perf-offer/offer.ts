// Wires the lighter-graphics offer into the page (task lighter-graphics-offer, issue #4569).
//
// Why it exists. A laptop with a mouse or trackpad starts on `high` whatever its GPU is
// (quality.ts `startQuality`), dynamic resolution cannot go below the hero tier's floor,
// and the resolution governor only runs on phones. So on a machine the hero tier is too
// heavy for (an M1 MacBook Air at its default 2880x1800 is one), the game stayed slow and
// nothing said that Options has a Low setting. This watches the frame rate and says so.
//
// Before boot (`configureOffer`): a player who took lighter graphics on an earlier visit
// starts at `low`, unless the link carries `?q=`.
// After boot (`applyOffer`): the render worker's `render.interval` windows feed the
// detector (detector.ts). When it triggers on `high`, the card (card.ts) is shown once.
// "Use lighter graphics" calls `app.setQuality('low')` and is remembered; "Keep current"
// is remembered for 30 days. Picking Low or High in Options is remembered the same way, so
// a quality chosen there also holds on the next visit (it used to last only as long as the
// `?q=` in the address bar).
//
// Never offered: with `?q=` in the link (an explicit choice), `?scale=fixed` or `?bench=`
// (measurements), or when the page is already on `low`.
import { FRAME_INTERVAL_METRIC, type ObsRecord } from '@arcward/core';
import { obs, type Sink } from '@arcward/obs';
import type { App, AppOptions } from '../app.ts';
import { refreshFromIntervals } from '../mobile/quality/tier.ts';
import { parseTierHeavyRecord, type TierHeavySignal } from '../quality.ts';
import { showOfferCard } from './card.ts';
import { createSlowFrameDetector, type SlowFrameDetector } from './detector.ts';
import {
  loadOfferMemory,
  type OfferChoice,
  type OfferMemory,
  rememberedStartQuality,
  saveOfferMemory,
} from './memory.ts';

/** Frames timed on the main thread to learn the display's refresh interval. */
const REFRESH_PROBE_FRAMES = 30;

export interface OfferEnv {
  readonly search: string;
  readonly doc: Document;
  readonly storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
  /** Epoch ms. */
  now(): number;
  /** Runs `fn` after the current task (default queueMicrotask): obs is live by then. */
  later?(fn: () => void): void;
  /** requestAnimationFrame, for the refresh probe; leave out to assume 60 Hz. */
  readonly raf?: (cb: (t: number) => void) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface OfferState {
  readonly env: OfferEnv;
  memory: OfferMemory | undefined;
  /** False when the link rules the offer out (`?q=`, `?scale=fixed`, `?bench=`). */
  readonly mayOffer: boolean;
  /** True when this visit started at `low` because of a remembered answer. */
  readonly startedLow: boolean;
}

function event(name: string, fields: Record<string, unknown>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Telemetry must never break the page.
  }
}

/** Reads the environment from the browser. */
export function browserOfferEnv(search: string): OfferEnv {
  let storage: Storage | null = null;
  try {
    storage = globalThis.localStorage ?? null;
  } catch {
    storage = null;
  }
  const raf = globalThis.requestAnimationFrame;
  const cancelRaf = globalThis.cancelAnimationFrame;
  return {
    search: typeof search === 'string' ? search : '',
    doc: document,
    storage,
    now: () => Date.now(),
    ...(typeof raf === 'function' ? { raf: (cb) => raf(cb) } : {}),
    ...(typeof cancelRaf === 'function' ? { cancelRaf: (id) => cancelRaf(id) } : {}),
  };
}

/** Before boot: applies a remembered "use lighter graphics" to the start quality. */
export function configureOffer(boot: AppOptions, env: OfferEnv): OfferState {
  const params = new URLSearchParams(env.search);
  const mayOffer = !params.has('q') && params.get('scale') !== 'fixed' && !params.has('bench');
  const memory = loadOfferMemory(env.storage, env.now());
  let startedLow = false;
  if (boot.quality === undefined && rememberedStartQuality(memory, env.search) === 'low') {
    boot.quality = 'low';
    startedLow = true;
    (env.later ?? queueMicrotask)(() => event('quality.offer', { action: 'remembered' }));
  }
  return { env, memory, mayOffer, startedLow };
}

function ownNumber(r: object, key: string): number | undefined {
  const v = Object.hasOwn(r, key) ? (r as Record<string, unknown>)[key] : undefined;
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined;
}

/** After boot: watches the frame rate and shows the card. Returns a function that stops it. */
export function applyOffer(app: App, state: OfferState): () => void {
  const { env } = state;
  let stopped = false;
  let dismissed = false;
  let removeCard: (() => void) | undefined;
  let lastT: number | undefined;
  let lastP50 = 0;
  let lastP95 = 0;
  const detector: SlowFrameDetector = createSlowFrameDetector();

  const remember = (choice: OfferChoice): void => {
    const at = env.now();
    state.memory = { choice, at };
    saveOfferMemory(env.storage, choice, at);
  };
  const answered = (): boolean => state.memory !== undefined;

  const offer = (heavy?: TierHeavySignal): void => {
    if (stopped || removeCard || answered() || dismissed || app.quality !== 'high') return;
    const estFps =
      detector.lastFps > 0 ? detector.lastFps : heavy && heavy.statMs > 0 ? 1000 / heavy.statMs : 0;
    const shown = {
      fps: Math.round(estFps * 10) / 10,
      p50: Math.round(lastP50 * 10) / 10,
      p95: Math.round(lastP95 * 10) / 10,
      w: app.backingSize?.width ?? 0,
      h: app.backingSize?.height ?? 0,
      cores: globalThis.navigator?.hardwareConcurrency ?? 0,
      ...(heavy
        ? {
            reason: 'tier-heavy',
            gpuMs: Math.round(heavy.gpuMs * 10) / 10,
            scale: heavy.scale,
          }
        : {}),
    };
    event('quality.offer', { action: 'shown', ...shown });
    removeCard = showOfferCard(env.doc, {
      onAccept() {
        removeCard = undefined;
        remember('low');
        event('quality.offer', { action: 'accepted', ...shown });
        try {
          app.setQuality('low');
        } catch {
          // The page is stopping: the answer is saved and applies on the next visit.
        }
      },
      onKeep() {
        removeCard = undefined;
        remember('keep');
        event('quality.offer', { action: 'kept', ...shown });
      },
      onDismiss() {
        removeCard = undefined;
        dismissed = true;
        event('quality.offer', { action: 'dismissed', ...shown });
      },
    });
  };

  const sink: Sink = {
    name: 'lighter-graphics-offer',
    write(records: readonly ObsRecord[]) {
      if (stopped || !state.mayOffer || answered() || dismissed || !Array.isArray(records)) return;
      for (const r of records) {
        const heavy = parseTierHeavyRecord(r);
        if (heavy && app.quality === 'high' && heavy.tier === 'hero') {
          offer(heavy);
          return;
        }
        if (
          !r ||
          typeof r !== 'object' ||
          r.k !== 'hist' ||
          r.n !== FRAME_INTERVAL_METRIC ||
          r.th !== 'render'
        ) {
          continue;
        }
        const t = ownNumber(r, 't');
        if (t === undefined) continue;
        if (lastT === undefined) {
          lastT = t;
          continue;
        }
        // Use the full inter-flush span so a delayed flush under load never under-divides `count`.
        const spanMs = t - lastT;
        lastT = t;
        if (!Number.isFinite(spanMs) || spanMs <= 0) {
          detector.reset();
          continue;
        }
        // Only `high` can be offered something lighter; anything else starts the run again.
        if (app.quality !== 'high') {
          detector.reset();
          continue;
        }
        lastP50 = ownNumber(r, 'p50') ?? 0;
        lastP95 = ownNumber(r, 'p95') ?? 0;
        const verdict = detector.observe({
          count: ownNumber(r, 'count') ?? 0,
          p95: lastP95,
          spanMs,
        });
        if (verdict === 'triggered') offer();
      }
    },
  };
  try {
    app.hub.addSink(sink);
  } catch {
    // No hub, no measurements: the offer simply never shows.
  }

  // A hidden tab stops the frame loop: what was measured before it says nothing about after.
  const onVisibility = (): void => {
    if (env.doc.visibilityState === 'hidden') {
      detector.reset();
      lastT = undefined;
    }
  };
  env.doc.addEventListener('visibilitychange', onVisibility);

  // The quality changed (this card, Options, the perf HUD). Every change by the player is
  // an answer: `low` is remembered so later visits start there, and going back to `high`
  // is "keep", so later visits start on `high` again and the card stays away. Resizes
  // report through the same listener with the quality unchanged and are ignored.
  let lastQuality = app.quality;
  const offQuality = app.onQualityChange((info) => {
    if (stopped || info.quality === lastQuality) return;
    lastQuality = info.quality;
    if (info.quality === 'low') {
      removeCard?.();
      removeCard = undefined;
      if (state.memory?.choice !== 'low') remember('low');
    } else {
      remember('keep');
    }
    detector.reset();
  });

  // The display's refresh interval, so a 30 Hz screen is not called slow.
  let rafId: number | undefined;
  if (env.raf) {
    const raf = env.raf;
    const times: number[] = [];
    const tick = (t: number): void => {
      rafId = undefined;
      if (stopped) return;
      if (Number.isFinite(t)) times.push(t);
      if (times.length <= REFRESH_PROBE_FRAMES) {
        rafId = raf(tick);
        return;
      }
      const intervals = times.slice(1).map((x, i) => x - (times[i] as number));
      detector.setRefreshMs(refreshFromIntervals(intervals));
    };
    rafId = raf(tick);
  }

  return () => {
    if (stopped) return;
    stopped = true;
    if (rafId !== undefined) env.cancelRaf?.(rafId);
    removeCard?.();
    removeCard = undefined;
    try {
      app.hub.removeSink(sink);
    } catch {
      // Already gone with the hub.
    }
    env.doc.removeEventListener('visibilitychange', onVisibility);
    try {
      offQuality();
    } catch {
      // Already gone with the app.
    }
  };
}
