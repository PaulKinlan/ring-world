// Lazy runtime for `?flags=flythrough-tours` (Refs #736): provides 5 curated ringworld
// sightseeing autopilot tours with smooth cubic-Hermite camera tracks, pause/play/scrub,
// speed presets (0.5x/1x/2x/4x), live chapter narration captions, and Shift+Z HUD toggle.
import { PROTOCOL_VERSION } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { timeForT } from '../world.ts';
import {
  CURATED_FLYTHROUGH_TOURS,
  clampFlythroughSpeed,
  clampTourProgress,
  FLYTHROUGH_TOGGLE_KEY,
  type FlythroughSample,
  type FlythroughTourSpec,
  sampleFlythroughTour,
  shouldIgnoreFlythroughHotkey,
} from './tours.ts';
import { createFlythroughUi, type FlythroughUi } from './ui.ts';

export const FLYTHROUGH_EVENT = 'flythrough-tours';

const MAX_DT_S = 0.1;
const TIME_SYNC_EPSILON_S = 0.5;

export interface AttachFlythroughToursOptions {
  /** Override Document for headless or isolated tests. */
  document?: Document;
  /** Override Window for headless or isolated tests. */
  window?: Window;
  /** Open the tour panel immediately on attach (default: false). */
  initialOpen?: boolean;
  /** Deterministic clock override in milliseconds (used in unit tests). */
  nowMs?: () => number;
}

export interface FlythroughSnapshot {
  readonly open: boolean;
  readonly playing: boolean;
  readonly speed: number;
  readonly tour: FlythroughTourSpec;
  readonly sample: FlythroughSample;
}

export interface FlythroughController {
  play(): void;
  pause(): void;
  togglePlay(): void;
  selectTour(id: string, autoPlay?: boolean): boolean;
  scrub(progress: number): void;
  setSpeed(speed: number): void;
  setOpen(open: boolean): void;
  step(dtS: number): void;
  snapshot(): FlythroughSnapshot;
  stop(): void;
}

function defaultNowMs(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now()
    : 0;
}

function isBenchShotSearch(search: string | undefined): boolean {
  if (!search) return false;
  try {
    return new URLSearchParams(search).get('benchShot') === '1';
  } catch {
    return false;
  }
}

function emitObsEvent(payload: Record<string, string | number | boolean>): void {
  try {
    obs.event(FLYTHROUGH_EVENT, payload);
  } catch {
    // Telemetry failures never interrupt the player or autopilot playback.
  }
}

function findTourById(id: string): FlythroughTourSpec | undefined {
  return CURATED_FLYTHROUGH_TOURS.find((t) => t.id === id);
}

/** Attaches the curated flythrough tours HUD and autopilot controller to the running App. */
export function attachFlythroughTours(
  app: App,
  opts: AttachFlythroughToursOptions = {},
): FlythroughController {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.window ?? (typeof window !== 'undefined' ? window : undefined);
  const nowMs = opts.nowMs ?? defaultNowMs;

  const firstTour = CURATED_FLYTHROUGH_TOURS[0];
  if (!firstTour) {
    throw new Error('Expected at least one curated flythrough tour');
  }
  let tour: FlythroughTourSpec = firstTour;
  let open = opts.initialOpen === true;
  let playing = false;
  let speed = 1;
  let progress = 0;
  let stopped = false;
  let rafId = 0;
  let lastFrameMs: number | undefined;
  let lastTimeSyncedS: number | undefined;
  let lastChapterIndex = -1;

  const sampleFor = (t: FlythroughTourSpec, p: number): FlythroughSample => {
    const safeP = clampTourProgress(p);
    if (app.spec) {
      return sampleFlythroughTour(t, app.spec, safeP);
    }
    return {
      progress: safeP,
      pos: { ts0: 0, s: 0, u: 0, h: 40 },
      look: [0, 0],
      chapter: t.keyframes[0]?.chapter ?? t.summary,
      chapterIndex: 0,
      elapsedS: safeP * t.durationS,
    };
  };

  // Never interfere with deterministic benchmark screenshots.
  if (isBenchShotSearch(win?.location?.search)) {
    const idleSample = sampleFor(tour, 0);
    return {
      play() {},
      pause() {},
      togglePlay() {},
      selectTour() {
        return false;
      },
      scrub() {},
      setSpeed() {},
      setOpen() {},
      step() {},
      snapshot: () => ({ open: false, playing: false, speed: 1, tour, sample: idleSample }),
      stop() {
        stopped = true;
      },
    };
  }

  let ui: FlythroughUi | undefined;

  const getSample = (): FlythroughSample => sampleFor(tour, progress);

  const applySample = (): FlythroughSample => {
    const spec = app.spec;
    const sample = sampleFor(tour, progress);
    if (sample.chapterIndex !== lastChapterIndex) {
      lastChapterIndex = sample.chapterIndex;
      if (playing) {
        emitObsEvent({
          action: 'chapter',
          tourId: tour.id,
          chapterIndex: sample.chapterIndex,
        });
      }
    }
    if (spec && app.sim) {
      app.sim.send({
        v: PROTOCOL_VERSION,
        type: 'teleport',
        pos: sample.pos,
        look: [sample.look[0], sample.look[1]],
      });
      const targetTimeS = timeForT(spec, sample.pos, tour.dayFraction);
      if (
        lastTimeSyncedS === undefined ||
        Math.abs(targetTimeS - lastTimeSyncedS) > TIME_SYNC_EPSILON_S
      ) {
        lastTimeSyncedS = targetTimeS;
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'setTime',
          timeS: targetTimeS,
        });
      }
    }
    return sample;
  };

  const syncUi = (precomputedSample?: FlythroughSample): void => {
    if (!ui || stopped) return;
    ui.sync({
      open,
      playing,
      speed,
      tour,
      sample: precomputedSample ?? getSample(),
    });
  };

  const cancelLoop = (): void => {
    if (rafId !== 0 && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = 0;
    lastFrameMs = undefined;
  };

  const pauseInternal = (reason: 'user' | 'visibility' | 'complete'): void => {
    const wasPlaying = playing;
    playing = false;
    cancelLoop();
    if (wasPlaying) {
      emitObsEvent({
        action: reason === 'complete' ? 'complete' : 'pause',
        reason,
        tourId: tour.id,
        progress: Number(progress.toFixed(4)),
      });
    }
    syncUi();
  };

  const stepInternal = (dtS: number): void => {
    if (stopped || !playing) return;
    if (!Number.isFinite(dtS) || dtS < 0) return;
    const clampedDt = Math.min(dtS, MAX_DT_S);
    const nextProgress = clampTourProgress(progress + (clampedDt * speed) / tour.durationS);
    progress = nextProgress;
    const sample = applySample();
    if (progress >= 1) {
      playing = false;
      cancelLoop();
      emitObsEvent({
        action: 'complete',
        reason: 'complete',
        tourId: tour.id,
        progress: 1,
      });
    }
    syncUi(sample);
  };

  const scheduleNextFrame = (): void => {
    if (stopped || !playing || !win || typeof win.requestAnimationFrame !== 'function') {
      return;
    }
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped || !playing) return;
      const now = nowMs();
      const dtS = lastFrameMs === undefined ? 0 : Math.max(0, (now - lastFrameMs) / 1000);
      lastFrameMs = now;
      stepInternal(dtS);
      if (playing && !stopped) {
        scheduleNextFrame();
      }
    });
  };

  const startPlayback = (): void => {
    if (stopped) return;
    if (doc?.hidden) return;
    if (progress >= 1) {
      progress = 0;
    }
    const wasPlaying = playing;
    playing = true;
    lastTimeSyncedS = undefined;
    lastChapterIndex = -1;
    lastFrameMs = nowMs();
    const sample = applySample();
    if (!wasPlaying) {
      emitObsEvent({
        action: 'play',
        tourId: tour.id,
        speed,
        progress: Number(progress.toFixed(4)),
      });
    }
    syncUi(sample);
    scheduleNextFrame();
  };

  const selectTour = (id: string, autoPlay = true): boolean => {
    if (stopped) return false;
    const found = findTourById(id);
    if (!found) return false;
    tour = found;
    progress = 0;
    lastTimeSyncedS = undefined;
    lastChapterIndex = -1;
    emitObsEvent({ action: 'select', tourId: found.id });
    if (autoPlay && !doc?.hidden) {
      startPlayback();
    } else {
      const sample = applySample();
      syncUi(sample);
    }
    return true;
  };

  const scrub = (nextProgress: number): void => {
    if (stopped) return;
    progress = clampTourProgress(nextProgress);
    lastTimeSyncedS = undefined;
    const sample = applySample();
    emitObsEvent({
      action: 'scrub',
      tourId: tour.id,
      progress: Number(progress.toFixed(4)),
    });
    syncUi(sample);
  };

  const setSpeed = (nextSpeed: number): void => {
    if (stopped) return;
    const normalized = clampFlythroughSpeed(nextSpeed);
    if (normalized === speed) return;
    speed = normalized;
    emitObsEvent({ action: 'speed', tourId: tour.id, speed });
    syncUi();
  };

  const setOpen = (nextOpen: boolean): void => {
    if (stopped || open === nextOpen) return;
    open = nextOpen;
    emitObsEvent({ action: open ? 'open' : 'close', tourId: tour.id });
    syncUi();
  };

  if (doc) {
    ui = createFlythroughUi(doc, {
      onToggleOpen() {
        setOpen(!open);
      },
      onSelectTour(id) {
        selectTour(id, true);
      },
      onTogglePlay() {
        if (playing) pauseInternal('user');
        else startPlayback();
      },
      onScrub(nextProgress) {
        scrub(nextProgress);
      },
      onSetSpeed(nextSpeed) {
        setSpeed(nextSpeed);
      },
    });
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || !e.shiftKey || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.code !== FLYTHROUGH_TOGGLE_KEY) return;
    if (shouldIgnoreFlythroughHotkey(e, doc)) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    setOpen(!open);
  };

  const onVisibilityChange = (): void => {
    if (stopped || !doc?.hidden) return;
    if (playing) {
      pauseInternal('visibility');
    }
  };

  win?.addEventListener('keydown', onKeyDown as EventListener);
  doc?.addEventListener('visibilitychange', onVisibilityChange);
  const unsubscribeRing = app.onRingChange?.(() => {
    if (stopped) return;
    lastTimeSyncedS = undefined;
    if (playing || open) {
      const sample = applySample();
      syncUi(sample);
    } else {
      syncUi();
    }
  });

  syncUi();

  return {
    play: startPlayback,
    pause() {
      if (stopped) return;
      pauseInternal('user');
    },
    togglePlay() {
      if (stopped) return;
      if (playing) pauseInternal('user');
      else startPlayback();
    },
    selectTour,
    scrub,
    setSpeed,
    setOpen,
    step: stepInternal,
    snapshot() {
      return {
        open,
        playing,
        speed,
        tour,
        sample: getSample(),
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      playing = false;
      cancelLoop();
      win?.removeEventListener('keydown', onKeyDown as EventListener);
      doc?.removeEventListener('visibilitychange', onVisibilityChange);
      unsubscribeRing?.();
      ui?.dispose();
      ui = undefined;
    },
  };
}
