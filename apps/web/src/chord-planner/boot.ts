import type { CraftTelemetry, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type ChordPresetId,
  computeChordPlan,
  loadChordPlannerPrefs,
  saveChordPlannerPrefs,
} from './planner.ts';
import { type ChordPlannerUiHandle, createChordPlannerUi } from './ui.ts';

export const CHORD_PLANNER_FLAG = 'chord-planner';

function hasCleanModeActive(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
    } catch {
      // Fall through cleanly if querySelector throws.
    }
  }
  return false;
}

function isModalBlocked(doc: Document | null | undefined): boolean {
  if (!doc) return false;
  if (hasOpenModalDialog(doc)) return true;
  if (typeof doc.querySelector === 'function') {
    try {
      return doc.querySelector('[aria-modal="true"]:not([hidden])') != null;
    } catch {
      return false;
    }
  }
  return false;
}

/**
 * Collision-free hotkey guard for `Alt+Shift+P` (`KeyP` is Postcard; `Shift+P` is Photo Mode).
 * Protects IME, Shadow DOM targets, editable inputs, open modals, and `.aw-clean`.
 */
export function shouldIgnoreChordPlannerHotkey(
  e: Pick<
    KeyboardEvent,
    | 'defaultPrevented'
    | 'repeat'
    | 'isComposing'
    | 'keyCode'
    | 'altKey'
    | 'shiftKey'
    | 'ctrlKey'
    | 'metaKey'
    | 'code'
    | 'target'
  > & { composedPath?: () => readonly EventTarget[] },
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (e.defaultPrevented || e.repeat) return true;
  if (e.isComposing || e.keyCode === 229) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyP') return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;

  let pathTarget: EventTarget | null | undefined;
  if (typeof e.composedPath === 'function') {
    try {
      pathTarget = e.composedPath()[0];
    } catch {
      pathTarget = undefined;
    }
  }
  if (isEditableKeyTarget(pathTarget ?? e.target)) return true;
  if (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement)) {
    return true;
  }
  return false;
}

export interface AttachChordPlannerOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface ChordPlannerHandle {
  readonly ui: ChordPlannerUiHandle;
  toggle(visible?: boolean): void;
  setPreset(presetId: ChordPresetId): void;
  setArcDeg(arcDeg: number): void;
  refresh(): void;
  stop(): void;
}

function isBenchShotSearch(win: Pick<Window, 'location'> | undefined): boolean {
  try {
    return new URLSearchParams(win?.location?.search ?? '').get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachChordPlanner(
  app: App,
  opts: AttachChordPlannerOptions = {},
): ChordPlannerHandle {
  const doc = opts.doc ?? globalThis.document;
  const win = opts.win ?? globalThis.window;
  const rafFn =
    opts.raf ??
    (typeof win?.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : undefined);
  const cancelRafFn =
    opts.cancelRaf ??
    (typeof win?.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : undefined);

  let stopped = false;
  let activeSpec: RingSpec | undefined = app.spec;
  let latestCraft: CraftTelemetry | null = null;
  let latestView: AppViewSnapshot = app.readCurrentView?.() ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    timeS: 0,
    mode: 'fly',
  };

  const initialPrefs = loadChordPlannerPrefs(opts.storage);
  let presetId: ChordPresetId = initialPrefs.presetId;
  let arcDeg: number = initialPrefs.arcDeg;
  let rafId: number | undefined;

  const ui = createChordPlannerUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onChangeArcDeg(nextArc) {
      setArcDeg(nextArc);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(): void {
    if (stopped) return;
    const live = app.readLiveView?.();
    if (live) {
      latestView = {
        pos: live.pos,
        look: live.look,
        timeS: latestView.timeS,
        mode: latestView.mode,
      };
    } else {
      const cur = app.readCurrentView?.();
      if (cur) latestView = cur;
    }

    const plan = computeChordPlan({
      spec: activeSpec,
      pos: latestView.pos,
      presetId,
      arcDeg,
      craftSpeedMps: latestCraft?.speedMps,
    });
    ui.update(plan);
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || !rafFn || rafId !== undefined) return;
    const step = () => {
      rafId = undefined;
      if (stopped || !ui.isVisible()) return;
      refresh();
      scheduleLoop();
    };
    rafId = rafFn(step);
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      cancelRafFn(rafId);
    }
    rafId = undefined;
  }

  function setPreset(nextPreset: ChordPresetId): void {
    if (stopped) return;
    presetId = nextPreset;
    saveChordPlannerPrefs({ presetId, arcDeg }, opts.storage);
    obs.event('chord_planner.preset', { presetId });
    refresh();
  }

  function setArcDeg(nextArc: number): void {
    if (stopped) return;
    arcDeg = nextArc;
    saveChordPlannerPrefs({ presetId, arcDeg }, opts.storage);
    refresh();
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('chord_planner.toggle', { visible: next });
    if (next) {
      refresh();
      scheduleLoop();
      ui.setStatus(`Chord Planner open (${presetId}, ${arcDeg.toFixed(0)} deg).`);
    } else {
      cancelLoop();
    }
  }

  const unsubs: Array<() => void> = [];
  if (app.sim) {
    unsubs.push(
      app.sim.on('view', (msg) => {
        if (stopped) return;
        latestView = { pos: msg.pos, look: msg.look, timeS: msg.timeS, mode: msg.mode };
        if (ui.isVisible() && rafId === undefined) refresh();
      }),
    );
    unsubs.push(
      app.sim.on('craft', (msg) => {
        if (stopped) return;
        latestCraft = msg;
        if (ui.isVisible() && rafId === undefined) refresh();
      }),
    );
  }

  if (typeof app.onRingChange === 'function') {
    unsubs.push(
      app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        activeSpec = next.spec;
        if (ui.isVisible()) refresh();
      }),
    );
  }

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (e.code === 'Escape' && ui.isVisible()) {
      if (hasCleanModeActive(doc) || isModalBlocked(doc)) return;
      toggle(false);
      return;
    }
    if (shouldIgnoreChordPlannerHotkey(e, doc)) return;
    e.preventDefault();
    toggle();
  };

  if (win && typeof win.addEventListener === 'function') {
    win.addEventListener('keydown', onWindowKeyDown);
    unsubs.push(() => win.removeEventListener('keydown', onWindowKeyDown));
  }

  const startOpen = opts.initialVisible ?? !isBenchShotSearch(win);
  if (startOpen) {
    ui.setVisible(true);
    refresh();
    scheduleLoop();
  }

  function stop(): void {
    if (stopped) return;
    stopped = true;
    cancelLoop();
    while (unsubs.length > 0) {
      unsubs.pop()?.();
    }
    ui.destroy();
  }

  return {
    ui,
    toggle,
    setPreset,
    setArcDeg,
    refresh,
    stop,
  };
}
