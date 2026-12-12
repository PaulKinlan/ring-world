// Mounts the hull walk in the running page (task web-hull-walk, design 60, idea G10):
// the hatch cycle, the tether indicator, and the comfort grid / horizon.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  hullCameraRollRad,
  readReducedMotionPreference,
  resolveHullWalkComfort,
  sameComfort,
} from './comfort.ts';
import { createHullComfortOverlay, type HullComfortOverlay } from './comfort-overlay.ts';
import {
  beginHatchCycleIn,
  beginHatchCycleOut,
  createHatchCycle,
  type HatchCyclePhase,
  resetHatchCycle,
  stepHatchCycle,
} from './hatch-cycle.ts';
import { createHullWalkIndicator, type HullWalkIndicator } from './indicator.ts';
import { createWorkerHullWalkSource } from './live-source.ts';
import { acquireHullWalkStyle } from './style.ts';
import type {
  HullWalkComfortSettings,
  HullWalkEventLike,
  HullWalkSource,
  HullWalkViewState,
} from './types.ts';

export interface HullWalkController {
  /** Starts cycling out through the hatch (seconds on the page clock). */
  cycleOut(nowS?: number): boolean;
  /** Starts cycling back in (only while standing at the hatch). */
  cycleIn(nowS?: number): boolean;
  recall(): boolean;
  /** Advances the cycle and redraws; called every frame by the scheduler. */
  tick(nowS?: number): void;
  comfort(): HullWalkComfortSettings;
  setComfort(patch: Partial<HullWalkComfortSettings>): HullWalkComfortSettings;
  cyclePhase(): HatchCyclePhase;
  cameraRollRad(): number;
  stop(): void;
}

type FrameScheduler = (fn: () => void) => () => void;

export interface AttachHullWalkOptions {
  readonly doc?: Document;
  /** Where the hull walk is read from. Defaults to an unwired source (nothing shown). */
  readonly source?: HullWalkSource;
  readonly now?: () => number;
  /** Frame scheduler; `null` disables the loop (tests drive `tick`). */
  readonly schedule?: FrameScheduler | null;
}

/** A source that reports nothing until the sim worker wiring is connected. */
export function createUnwiredHullWalkSource(): HullWalkSource {
  return {
    read: () => null,
    subscribe: () => () => {},
    enter: () => false,
    exit: () => false,
    recall: () => false,
    setComfort: () => {},
  };
}

function defaultScheduler(): FrameScheduler | null {
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  if (typeof raf !== 'function') return null;
  return (fn) => {
    let id = 0;
    let live = true;
    const loop = (): void => {
      if (!live) return;
      fn();
      id = raf(loop);
    };
    id = raf(loop);
    return () => {
      live = false;
      if (typeof caf === 'function') caf(id);
    };
  };
}

export function attachHullWalk(app: App, opts: AttachHullWalkOptions = {}): HullWalkController {
  const doc = opts.doc ?? (globalThis.document as Document | undefined);
  const source =
    opts.source ?? (app.sim ? createWorkerHullWalkSource(app) : createUnwiredHullWalkSource());
  const now = opts.now ?? (() => globalThis.performance.now() / 1000);
  const cycle = createHatchCycle();
  let stored: Partial<HullWalkComfortSettings> = {};
  let comfort = resolveHullWalkComfort(readReducedMotionPreference(doc));
  source.setComfort(comfort);

  let indicator: HullWalkIndicator | null = null;
  let overlay: HullComfortOverlay | null = null;
  let releaseStyle: (() => void) | null = null;
  if (doc?.body) {
    releaseStyle = acquireHullWalkStyle(doc);
    indicator = createHullWalkIndicator(doc);
    overlay = createHullComfortOverlay(doc);
    doc.body.append(overlay.canvas, indicator.root);
  }

  let view: HullWalkViewState | null = null;
  let roll = 0;
  let stopped = false;

  const refreshComfort = (): void => {
    const next = resolveHullWalkComfort({ ...readReducedMotionPreference(doc), stored });
    if (!sameComfort(next, comfort)) {
      comfort = next;
      source.setComfort(comfort);
    }
  };

  const unsubscribe = source.subscribe((e: HullWalkEventLike) => {
    if (e.type === 'released') {
      obs.event('hull-walk.web.released', { reason: e.reason });
    } else {
      obs.event('hull-walk.web.tether', { stage: e.stage, reducedMotion: e.reducedMotion });
    }
  });

  const ctrl: HullWalkController = {
    cycleOut(nowS = now()) {
      if (stopped || !app.flags.includes('hull-walk')) return false;
      return beginHatchCycleOut(cycle, nowS, comfort);
    },
    cycleIn(nowS = now()) {
      if (stopped || !view || view.phase !== 'walking' || !view.canExitAtHatch) return false;
      return beginHatchCycleIn(cycle, nowS, comfort);
    },
    recall() {
      return !stopped && source.recall();
    },
    tick(nowS = now()) {
      if (stopped) return;
      refreshComfort();
      const transition = stepHatchCycle(cycle, nowS);
      if (transition === 'entered-hull' && !source.enter()) {
        // No hatch reachable: abandon the cycle and stay inside.
        resetHatchCycle(cycle);
      } else if (transition === 'returned-inside') {
        source.exit();
      }
      view = source.read();
      if (!view && cycle.phase === 'outside') resetHatchCycle(cycle);
      roll = hullCameraRollRad(view, comfort);
      source.syncRender?.(view, comfort, roll);
      indicator?.update(view, comfort);
      overlay?.draw(Boolean(view?.active), comfort, roll);
    },
    comfort: () => comfort,
    setComfort(patch) {
      stored = { ...stored, ...patch };
      refreshComfort();
      return comfort;
    },
    cyclePhase: () => cycle.phase,
    cameraRollRad: () => roll,
    stop() {
      if (stopped) return;
      stopped = true;
      cancelLoop?.();
      unsubscribe();
      indicator?.destroy();
      overlay?.destroy();
      releaseStyle?.();
      source.dispose?.();
      indicator = null;
      overlay = null;
    },
  };

  indicator?.onCycleIn(() => {
    ctrl.cycleIn();
  });
  indicator?.onRecall(() => {
    ctrl.recall();
  });

  const schedule = opts.schedule === undefined ? defaultScheduler() : opts.schedule;
  const cancelLoop = schedule ? schedule(() => ctrl.tick()) : null;
  return ctrl;
}
