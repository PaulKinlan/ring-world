import type { RingSpec } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App, AppRingUpdate, AppViewSnapshot } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  DEFAULT_SCAN_RANGE_M,
  isValidRimScannerPresetId,
  loadRimScannerPrefs,
  type RimScannerPresetId,
  sampleRimProfile,
  saveRimScannerPrefs,
} from './profiler.ts';
import { createRimScannerUi, type RimScannerUiHandle } from './ui.ts';

export const RIM_SCANNER_FLAG = 'rim-scanner';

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
 * Collision-free hotkey guard for `Alt+Shift+I` (`KeyI` belongs to survey callouts).
 * Protects IME, Shadow DOM targets, editable inputs, open modals, and `.aw-clean`.
 */
export function shouldIgnoreRimScannerHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyI') return true;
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

export interface AttachRimScannerOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface RimScannerHandle {
  readonly ui: RimScannerUiHandle;
  toggle(visible?: boolean): void;
  setPreset(presetId: RimScannerPresetId): void;
  setRangeM(rangeM: number): void;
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

export function attachRimScanner(app: App, opts: AttachRimScannerOptions = {}): RimScannerHandle {
  const safeOpts: AttachRimScannerOptions =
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

  const initialPrefs = loadRimScannerPrefs(safeOpts.storage);
  let presetId: RimScannerPresetId = initialPrefs.presetId;
  let rangeM: number = initialPrefs.rangeM;
  let rafId: number | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const ui = createRimScannerUi({
    doc,
    onSelectPreset(nextPreset) {
      setPreset(nextPreset);
    },
    onSelectRangeM(nextRangeM) {
      setRangeM(nextRangeM);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(): void {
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

    const profile = sampleRimProfile({
      spec: activeSpec,
      pos: latestView.pos,
      headingRad: Array.isArray(latestView.look) ? latestView.look[0] : 0,
      presetId,
      rangeM,
    });
    ui.update(profile);
  }

  function scheduleLoop(): void {
    if (stopped || !ui.isVisible() || isDocHidden() || !rafFn || rafId !== undefined) return;
    const step = () => {
      rafId = undefined;
      if (stopped || !ui.isVisible() || isDocHidden()) return;
      refresh();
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
    if (active !== undefined && cancelRafFn) {
      try {
        cancelRafFn(active);
      } catch {
        // Isolate cancelAnimationFrame failures.
      }
    }
  }

  function setPreset(nextPreset: RimScannerPresetId): void {
    if (stopped || !isValidRimScannerPresetId(nextPreset)) return;
    presetId = nextPreset;
    saveRimScannerPrefs({ presetId, rangeM }, safeOpts.storage);
    try {
      obs.event('rim_scanner.preset', { presetId });
    } catch {
      // Isolate telemetry failures.
    }
    refresh();
  }

  function setRangeM(nextRangeM: number): void {
    if (stopped) return;
    rangeM = Number.isFinite(nextRangeM) ? nextRangeM : DEFAULT_SCAN_RANGE_M;
    saveRimScannerPrefs({ presetId, rangeM }, safeOpts.storage);
    refresh();
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    try {
      obs.event('rim_scanner.toggle', { visible: next });
    } catch {
      // Isolate telemetry failures.
    }
    if (next) {
      refresh();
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
          if (ui.isVisible() && !isDocHidden() && rafId === undefined) refresh();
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
          if (ui.isVisible()) refresh();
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
      refresh();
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
    if (shouldIgnoreRimScannerHotkey(e, doc)) return;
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
    refresh();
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
    setRangeM,
    refresh,
    stop,
  };
}
