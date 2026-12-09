import type { CraftTelemetry, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  loadSpinHorizonPrefs,
  type SpinHorizonPresetId,
  sampleSpinHorizon,
  saveSpinHorizonPrefs,
} from './telemetry.ts';
import { createSpinHorizonUi, type SpinHorizonUiHandle } from './ui.ts';

export const SPIN_HORIZON_FLAG = 'spin-horizon';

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
 * Collision-free hotkey guard for `Alt+Shift+H` (plain `KeyH` toggles Clean View / chord drive;
 * `Shift+H` toggles craft-boost-gates). Protects IME, Shadow DOM, editable inputs, modals, `.aw-clean`.
 */
export function shouldIgnoreSpinHorizonHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyH') return true;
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

export interface AttachSpinHorizonOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface SpinHorizonHandle {
  readonly ui: SpinHorizonUiHandle;
  toggle(visible?: boolean): void;
  setPreset(presetId: SpinHorizonPresetId): void;
  refresh(dtS?: number): void;
  stop(): void;
}

function isBenchShotSearch(win: Pick<Window, 'location'> | undefined): boolean {
  try {
    return new URLSearchParams(win?.location?.search ?? '').get('benchShot') === '1';
  } catch {
    return false;
  }
}

export function attachSpinHorizon(
  app: App,
  opts: AttachSpinHorizonOptions = {},
): SpinHorizonHandle {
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

  const initialPrefs = loadSpinHorizonPrefs(opts.storage);
  let presetId: SpinHorizonPresetId = initialPrefs.presetId;
  let prevPitchDeg: number | undefined;
  let rafId: number | undefined;
  let lastFrameMs: number | undefined;

  const ui = createSpinHorizonUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(dtS = 0): void {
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

    const sample = sampleSpinHorizon({
      spec: activeSpec,
      craft: latestCraft,
      look: latestView.look,
      presetId,
      dtS,
      prevPitchDeg,
    });
    prevPitchDeg = sample.pitchDeg;
    ui.update(sample);
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || !rafFn || rafId !== undefined) return;
    const step = (nowMs: number) => {
      rafId = undefined;
      if (stopped || !ui.isVisible()) return;
      const dtS =
        lastFrameMs !== undefined && Number.isFinite(nowMs) && nowMs > lastFrameMs
          ? Math.min(0.25, (nowMs - lastFrameMs) / 1000)
          : 0;
      lastFrameMs = nowMs;
      refresh(dtS);
      scheduleLoop();
    };
    rafId = rafFn(step);
  }

  function cancelLoop(): void {
    if (rafId !== undefined && cancelRafFn) {
      cancelRafFn(rafId);
    }
    rafId = undefined;
    lastFrameMs = undefined;
  }

  function setPreset(nextPreset: SpinHorizonPresetId): void {
    if (stopped) return;
    presetId = nextPreset;
    saveSpinHorizonPrefs({ presetId }, opts.storage);
    obs.event('spin_horizon.preset', { presetId });
    refresh(0);
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    obs.event('spin_horizon.toggle', { visible: next });
    if (next) {
      refresh(0);
      scheduleLoop();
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
        if (ui.isVisible() && rafId === undefined) refresh(0);
      }),
    );
    unsubs.push(
      app.sim.on('craft', (msg) => {
        if (stopped) return;
        latestCraft = msg;
        if (ui.isVisible() && rafId === undefined) refresh(0);
      }),
    );
  }

  if (typeof app.onRingChange === 'function') {
    unsubs.push(
      app.onRingChange((next: AppRingUpdate) => {
        if (stopped) return;
        activeSpec = next.spec;
        if (ui.isVisible()) refresh(0);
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
    if (shouldIgnoreSpinHorizonHotkey(e, doc)) return;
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
    refresh(0);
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
    refresh,
    stop,
  };
}
