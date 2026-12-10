// Lazy runtime for `?flags=flight-trials` (Refs #736, #1844): manages Flycycle/Ship
// time-trial courses, live split timing on `app.onView`, PB persistence, and Alt+Shift+T HUD.
import { PROTOCOL_VERSION, type RingPos } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  courseForId,
  defaultCourseForRing,
  FLIGHT_TRIALS_TOGGLE_KEY,
  type FlightCourseSpec,
  type GateTelemetry,
  gateProgressAndBearing,
  type ResolvedFlightGate,
  resolveCourseGates,
} from './courses.ts';
import {
  advanceTrialTimer,
  type CoursePbRecord,
  createTrialRunState,
  loadTrialRecords,
  saveTrialRecords,
  type TrialRunState,
  type TrialStorageLike,
} from './timer.ts';
import { createFlightTrialsUi, type FlightTrialsUi } from './ui.ts';

export const FLIGHT_TRIALS_EVENT = 'flight-trials';

export interface AttachFlightTrialsOptions {
  /** Override Document for headless or unit tests. */
  document?: Document;
  /** Override Window for headless or unit tests. */
  window?: Window;
  /** Override localStorage (`null` disables persistence). */
  storage?: TrialStorageLike | null;
  /** Deterministic seconds clock for split timing (used in unit tests). */
  nowS?: () => number;
  /** Open drawer immediately on attach (default: false). */
  initialOpen?: boolean;
}

export interface FlightTrialsSnapshot {
  readonly open: boolean;
  readonly course: FlightCourseSpec;
  readonly gates: readonly ResolvedFlightGate[];
  readonly run: TrialRunState;
  readonly gateTelemetry: GateTelemetry;
  readonly pb: CoursePbRecord | undefined;
}

export interface FlightTrialsController {
  setOpen(open: boolean): void;
  toggleOpen(): void;
  selectCourse(id: string): boolean;
  startCourse(teleportToStart?: boolean): void;
  resetRun(): void;
  stepAt(nowSec: number): void;
  snapshot(): FlightTrialsSnapshot;
  stop(): void;
}

function defaultNowS(): number {
  return typeof performance !== 'undefined' && typeof performance.now === 'function'
    ? performance.now() / 1000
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
    obs.event(FLIGHT_TRIALS_EVENT, payload);
  } catch {
    // Telemetry errors never disturb gameplay or split timing.
  }
}

function isEditableTarget(target: EventTarget | null | undefined): boolean {
  if (!target || typeof target !== 'object') return false;
  const el = target as {
    tagName?: string;
    isContentEditable?: boolean;
    type?: string;
    getAttribute?: (name: string) => string | null;
  };
  if (el.isContentEditable) return true;
  if (typeof el.getAttribute === 'function') {
    try {
      const role = el.getAttribute('role')?.trim().toLowerCase();
      if (role === 'textbox' || role === 'searchbox' || role === 'combobox') return true;
    } catch {
      // Tolerate stub targets.
    }
  }
  const tag = typeof el.tagName === 'string' ? el.tagName.toUpperCase() : '';
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const type = typeof el.type === 'string' ? el.type.toLowerCase() : 'text';
    return type !== 'button' && type !== 'checkbox' && type !== 'radio' && type !== 'range';
  }
  return false;
}

function isFlightTrialsCleanOrModalActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (
      doc.documentElement?.classList?.contains('aw-clean') ||
      doc.body?.classList?.contains('aw-clean')
    ) {
      return true;
    }
  } catch {
    // Ignore stub classList errors.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (
        doc.querySelector('.aw-ui.aw-clean') != null ||
        doc.querySelector('dialog[open]') != null ||
        doc.querySelector('[aria-modal="true"]:not([hidden])') != null
      ) {
        return true;
      }
    } catch {
      // Ignore querySelector failures without bypassing earlier target checks.
    }
  }
  return false;
}

function isEditableEvent(e: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (isEditableTarget(e.target) || isEditableTarget(doc?.activeElement)) return true;
  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path) && path.length > 0 && isEditableTarget(path[0])) {
        return true;
      }
    } catch {
      // Ignore synthetic events with throwing composedPath.
    }
  }
  return false;
}

/**
 * Guards collision-free `Alt+Shift+T` against IME `isComposing`/`keyCode === 229`,
 * Shadow DOM `composedPath()[0]`, ARIA editable roles, `<dialog open>`,
 * `[aria-modal="true"]:not([hidden])`, `html.aw-clean`, `body.aw-clean`, and `.aw-ui.aw-clean`.
 */
export function shouldIgnoreFlightTrialHotkey(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  const keyCode = (e as { keyCode?: number }).keyCode;
  if (e.defaultPrevented || e.repeat || e.isComposing || keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (e.code !== FLIGHT_TRIALS_TOGGLE_KEY) return true;
  if (isEditableEvent(e, doc)) return true;
  return isFlightTrialsCleanOrModalActive(doc);
}

/**
 * Guards `Escape` closing the Flight Trials drawer against IME, modifiers, editable inputs,
 * Clean View, and open foreign modal dialogs.
 */
export function shouldCloseFlightTrialsOnEscape(
  e: KeyboardEvent | null | undefined,
  doc: Document | null | undefined,
): boolean {
  if (!e) return false;
  const keyCode = (e as { keyCode?: number }).keyCode;
  if (e.defaultPrevented || e.repeat || e.isComposing || keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.code !== 'Escape') return false;
  if (isEditableEvent(e, doc)) return false;
  if (isFlightTrialsCleanOrModalActive(doc)) return false;
  return true;
}

/** Attaches the Ringworld Flycycle & Ship Time-Trial Course Manager to the running App. */
export function attachFlightTrials(
  app: App,
  opts: AttachFlightTrialsOptions = {},
): FlightTrialsController {
  const doc = opts.document ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.window ?? (typeof window !== 'undefined' ? window : undefined);
  const storage = opts.storage;
  const nowS = opts.nowS ?? defaultNowS;

  let course = defaultCourseForRing(app.spec);
  let gates = resolveCourseGates(course, app.spec);
  let run = createTrialRunState(course.id);
  let open = opts.initialOpen === true;
  let stopped = false;
  const pbs = loadTrialRecords(storage);

  const readTelemetry = (): GateTelemetry => {
    let view: { pos?: RingPos } | null | undefined;
    try {
      view = app.readCurrentView?.() ?? app.readLiveView?.();
    } catch {
      view = undefined;
    }
    const targetGate = gates[run.nextGateIndex] ?? gates[0];
    if (!targetGate) {
      return {
        distanceM: Number.POSITIVE_INFINITY,
        horizontalM: Number.POSITIVE_INFINITY,
        altitudeDeltaM: 0,
        bearingDeg: 0,
        passed: false,
      };
    }
    return gateProgressAndBearing(view?.pos, targetGate, app.spec);
  };

  if (isBenchShotSearch(win?.location?.search)) {
    const idleTel = readTelemetry();
    return {
      setOpen() {},
      toggleOpen() {},
      selectCourse() {
        return false;
      },
      startCourse() {},
      resetRun() {},
      stepAt() {},
      snapshot: () => ({
        open: false,
        course,
        gates,
        run,
        gateTelemetry: idleTel,
        pb: pbs[course.id],
      }),
      stop() {
        stopped = true;
      },
    };
  }

  let ui: FlightTrialsUi | undefined;
  let rafId = 0;

  const cancelLoop = (): void => {
    if (rafId !== 0 && win && typeof win.cancelAnimationFrame === 'function') {
      win.cancelAnimationFrame(rafId);
    }
    rafId = 0;
  };

  const scheduleLoop = (): void => {
    if (
      stopped ||
      rafId !== 0 ||
      (!open && !run.active) ||
      doc?.hidden ||
      !win ||
      typeof win.requestAnimationFrame !== 'function'
    ) {
      return;
    }
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped || (!open && !run.active) || doc?.hidden) return;
      stepAt(nowS());
      scheduleLoop();
    });
  };

  const syncUi = (tel = readTelemetry()): void => {
    if (!ui || stopped) return;
    ui.sync({
      open,
      course,
      gates,
      run,
      gateTelemetry: tel,
      pb: pbs[course.id],
    });
  };

  const stepAt = (sec: number): void => {
    if (stopped) return;
    const tel = readTelemetry();
    if (run.active && !run.finished) {
      const res = advanceTrialTimer(run, sec, tel.passed, gates.length, course, pbs[course.id]);
      run = res.next;
      if (res.passedGateIndex >= 0) {
        emitObsEvent({
          action: 'gate',
          courseId: course.id,
          gateIndex: res.passedGateIndex,
          elapsedS: Number(run.elapsedS.toFixed(3)),
        });
      }
      if (res.completedNow) {
        if (run.isNewPb) {
          pbs[course.id] = {
            courseId: course.id,
            bestTimeS: run.elapsedS,
            medal: run.medal,
            splitsS: run.splitsS,
          };
          saveTrialRecords(pbs, storage);
        }
        emitObsEvent({
          action: 'finish',
          courseId: course.id,
          elapsedS: Number(run.elapsedS.toFixed(3)),
          medal: run.medal,
          isNewPb: run.isNewPb,
        });
      }
    }
    syncUi(tel);
  };

  const setOpen = (nextOpen: boolean): void => {
    if (stopped || open === nextOpen) return;
    open = nextOpen;
    emitObsEvent({ action: open ? 'open' : 'close', courseId: course.id });
    syncUi();
    if (open || run.active) scheduleLoop();
    else cancelLoop();
  };

  const selectCourse = (id: string): boolean => {
    if (stopped) return false;
    const found = courseForId(id);
    if (!found) return false;
    course = found;
    gates = resolveCourseGates(course, app.spec);
    run = createTrialRunState(course.id);
    emitObsEvent({ action: 'select', courseId: course.id });
    syncUi();
    if (!open) cancelLoop();
    return true;
  };

  const startCourse = (teleportToStart = true): void => {
    if (stopped) return;
    gates = resolveCourseGates(course, app.spec);
    const startGate = gates[0];
    if (teleportToStart && startGate && app.sim) {
      try {
        app.sim.send({
          v: PROTOCOL_VERSION,
          type: 'teleport',
          pos: startGate.pos,
          look: [0, -0.05],
        });
      } catch {
        // Isolate transport/sim errors on teleport.
      }
    }
    run = createTrialRunState(course.id, nowS());
    emitObsEvent({ action: 'start', courseId: course.id });
    syncUi();
    scheduleLoop();
  };

  const resetRun = (): void => {
    if (stopped) return;
    run = createTrialRunState(course.id);
    emitObsEvent({ action: 'reset', courseId: course.id });
    syncUi();
    if (!open) cancelLoop();
  };

  if (doc) {
    ui = createFlightTrialsUi(doc, {
      onToggleOpen() {
        setOpen(!open);
      },
      onSelectCourse(id) {
        selectCourse(id);
      },
      onStartCourse() {
        startCourse(true);
      },
      onResetRun() {
        resetRun();
      },
    });
  }

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped) return;
    if (open && shouldCloseFlightTrialsOnEscape(e, doc)) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      setOpen(false);
      return;
    }
    if (e.code !== FLIGHT_TRIALS_TOGGLE_KEY) return;
    if (shouldIgnoreFlightTrialHotkey(e, doc)) return;
    if (typeof e.preventDefault === 'function') e.preventDefault();
    setOpen(!open);
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.hidden) {
      cancelLoop();
    } else if (open || run.active) {
      scheduleLoop();
    }
  };

  win?.addEventListener('keydown', onKeyDown as EventListener);
  doc?.addEventListener?.('visibilitychange', onVisibilityChange as EventListener);
  const unsubscribeRing = app.onRingChange?.(() => {
    if (stopped) return;
    gates = resolveCourseGates(course, app.spec);
    if (run.active) {
      run = createTrialRunState(course.id);
      if (!open) cancelLoop();
    }
    syncUi();
  });

  syncUi();
  scheduleLoop();

  return {
    setOpen,
    toggleOpen() {
      setOpen(!open);
    },
    selectCourse,
    startCourse,
    resetRun,
    stepAt,
    snapshot() {
      return {
        open,
        course,
        gates,
        run,
        gateTelemetry: readTelemetry(),
        pb: pbs[course.id],
      };
    },
    stop() {
      if (stopped) return;
      stopped = true;
      try {
        cancelLoop();
      } catch {
        // Ignore teardown errors.
      }
      try {
        win?.removeEventListener('keydown', onKeyDown as EventListener);
      } catch {
        // Ignore teardown errors.
      }
      try {
        doc?.removeEventListener?.('visibilitychange', onVisibilityChange as EventListener);
      } catch {
        // Ignore teardown errors.
      }
      try {
        unsubscribeRing?.();
      } catch {
        // Ignore teardown errors.
      }
      try {
        ui?.dispose();
      } catch {
        // Ignore teardown errors.
      }
      ui = undefined;
    },
  };
}
