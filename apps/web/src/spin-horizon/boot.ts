import type { CraftTelemetry, RingPos, RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  isValidSpinHorizonPresetId,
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
  try {
    if (doc.body?.classList?.contains('aw-clean')) return true;
  } catch {
    // Ignore non-standard document mocks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('.aw-ui.aw-clean, .aw-clean') != null) return true;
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

  if (typeof e.composedPath === 'function') {
    try {
      const path = e.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Ignore synthetic composedPath errors.
    }
  }
  if (isEditableKeyTarget(e.target)) return true;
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
  const safeOpts: AttachSpinHorizonOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const doc = safeOpts.doc ?? globalThis.document;
  const win = safeOpts.win ?? globalThis.window;
  const rafFn =
    safeOpts.raf ??
    (typeof win?.requestAnimationFrame === 'function'
      ? win.requestAnimationFrame.bind(win)
      : undefined);
  const cancelRafFn =
    safeOpts.cancelRaf ??
    (typeof win?.cancelAnimationFrame === 'function'
      ? win.cancelAnimationFrame.bind(win)
      : undefined);

  let stopped = false;
  let activeSpec: RingSpec | undefined = app?.spec;
  let liveSpinMps: number | undefined;
  let liveGravityG: number | undefined;
  let latestCraft: CraftTelemetry | null = null;
  let initialCur: AppViewSnapshot | null | undefined;
  try {
    initialCur = app?.readCurrentView?.();
  } catch {
    initialCur = undefined;
  }
  let latestView: AppViewSnapshot = initialCur ?? {
    pos: { ts0: 0, s: 0, u: 0, h: 12 },
    look: [0, 0],
    timeS: 0,
    mode: 'fly',
  };

  const initialPrefs = loadSpinHorizonPrefs(safeOpts.storage);
  let presetId: SpinHorizonPresetId = initialPrefs.presetId;
  let prevPos: RingPos | null = null;
  let prevPitchDeg: number | undefined;
  let rafId: number | undefined;
  let lastFrameMs: number | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const ui = createSpinHorizonUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function effectiveSpec(): RingSpec | undefined {
    if (!activeSpec) return undefined;
    if (liveSpinMps === undefined && liveGravityG === undefined) return activeSpec;
    return {
      ...activeSpec,
      spinMps: liveSpinMps ?? activeSpec.spinMps,
      gravityG: liveGravityG ?? activeSpec.gravityG,
    };
  }

  function refresh(dtS = 0): void {
    if (stopped) return;
    let live: ReturnType<NonNullable<App['readLiveView']>> | null | undefined;
    try {
      live = app?.readLiveView?.();
    } catch {
      live = undefined;
    }
    if (live) {
      latestView = {
        pos: live.pos,
        look: live.look,
        timeS: latestView.timeS,
        mode: latestView.mode,
      };
    } else {
      let cur: AppViewSnapshot | null | undefined;
      try {
        cur = app?.readCurrentView?.();
      } catch {
        cur = undefined;
      }
      if (cur) latestView = cur;
    }

    const sample = sampleSpinHorizon({
      spec: effectiveSpec(),
      pos: latestView.pos,
      prevPos,
      craft: latestCraft,
      look: latestView.look,
      presetId,
      dtS,
      prevPitchDeg,
    });
    prevPos = latestView.pos;
    prevPitchDeg = sample.pitchDeg;
    ui.update(sample);
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || isDocHidden() || !rafFn || rafId !== undefined) return;
    const step = (nowMs: number) => {
      rafId = undefined;
      if (stopped || !ui.isVisible() || isDocHidden()) return;
      const dtS =
        lastFrameMs !== undefined && Number.isFinite(nowMs) && nowMs > lastFrameMs
          ? Math.min(0.25, (nowMs - lastFrameMs) / 1000)
          : 0;
      lastFrameMs = nowMs;
      refresh(dtS);
      scheduleLoop();
    };
    try {
      rafId = rafFn(step);
    } catch {
      rafId = undefined;
    }
  }

  function cancelLoop(): void {
    const active = rafId;
    rafId = undefined;
    lastFrameMs = undefined;
    if (active !== undefined && cancelRafFn) {
      try {
        cancelRafFn(active);
      } catch {
        // Isolate cancelAnimationFrame failures.
      }
    }
  }

  function setPreset(nextPreset: SpinHorizonPresetId): void {
    if (stopped || !isValidSpinHorizonPresetId(nextPreset)) return;
    presetId = nextPreset;
    saveSpinHorizonPrefs({ presetId }, safeOpts.storage);
    try {
      obs.event('spin_horizon.preset', { presetId });
    } catch {
      // Isolate telemetry failures.
    }
    refresh(0);
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    try {
      obs.event('spin_horizon.toggle', { visible: next });
    } catch {
      // Isolate telemetry failures.
    }
    if (next) {
      refresh(0);
      scheduleLoop();
    } else {
      cancelLoop();
    }
  }

  const unsubs: Array<() => void> = [];
  if (app?.sim && typeof app.sim.on === 'function') {
    try {
      unsubs.push(
        app.sim.on('view', (msg) => {
          if (stopped || !msg || typeof msg !== 'object') return;
          latestView = { pos: msg.pos, look: msg.look, timeS: msg.timeS, mode: msg.mode };
          if (typeof msg.spinMps === 'number' && Number.isFinite(msg.spinMps) && msg.spinMps >= 0) {
            liveSpinMps = msg.spinMps;
          }
          if (
            typeof msg.gravityG === 'number' &&
            Number.isFinite(msg.gravityG) &&
            msg.gravityG >= 0
          ) {
            liveGravityG = msg.gravityG;
          }
          if (ui.isVisible() && !isDocHidden() && rafId === undefined) refresh(0);
        }),
      );
      unsubs.push(
        app.sim.on('craft', (msg) => {
          if (stopped || !msg || typeof msg !== 'object' || Array.isArray(msg)) return;
          latestCraft = msg;
          if (ui.isVisible() && !isDocHidden() && rafId === undefined) refresh(0);
        }),
      );
    } catch {
      // Isolate sim subscription failures.
    }
  }

  if (typeof app?.onRingChange === 'function') {
    try {
      unsubs.push(
        app.onRingChange((next: AppRingUpdate) => {
          if (stopped || !next || typeof next !== 'object') return;
          activeSpec = next.spec;
          liveSpinMps = undefined;
          liveGravityG = undefined;
          prevPos = null;
          if (ui.isVisible()) refresh(0);
        }),
      );
    } catch {
      // Isolate ring-change subscription failures.
    }
  }

  const onVisibilityChange = () => {
    if (stopped) return;
    if (isDocHidden()) {
      cancelLoop();
    } else if (ui.isVisible()) {
      refresh(0);
      scheduleLoop();
    }
  };

  if (doc && typeof doc.addEventListener === 'function') {
    try {
      doc.addEventListener('visibilitychange', onVisibilityChange);
      unsubs.push(() => {
        try {
          doc.removeEventListener('visibilitychange', onVisibilityChange);
        } catch {
          // Isolate teardown errors.
        }
      });
    } catch {
      // Isolate non-standard document mocks.
    }
  }

  const onWindowKeyDown = (e: KeyboardEvent) => {
    if (stopped) return;
    if (e.code === 'Escape' && ui.isVisible()) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.keyCode === 229 ||
        hasCleanModeActive(doc) ||
        isModalBlocked(doc) ||
        isEditableKeyTarget(e.target) ||
        (doc && isEditableKeyTarget((doc as { activeElement?: EventTarget | null }).activeElement))
      ) {
        return;
      }
      toggle(false);
      return;
    }
    if (shouldIgnoreSpinHorizonHotkey(e, doc)) return;
    e.preventDefault();
    toggle();
  };

  if (win && typeof win.addEventListener === 'function') {
    try {
      win.addEventListener('keydown', onWindowKeyDown);
      unsubs.push(() => {
        try {
          win.removeEventListener('keydown', onWindowKeyDown);
        } catch {
          // Isolate teardown errors.
        }
      });
    } catch {
      // Isolate listener errors.
    }
  }

  const startOpen = safeOpts.initialVisible ?? !isBenchShotSearch(win);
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
      try {
        unsubs.pop()?.();
      } catch {
        // Isolate unsubscribe errors.
      }
    }
    try {
      ui.destroy();
    } catch {
      // Isolate DOM teardown errors.
    }
  }

  return {
    ui,
    toggle,
    setPreset,
    refresh,
    stop,
  };
}
