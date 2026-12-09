import type { RingPos, RingSpec } from '@arcward/core';
import type { App, AppRingUpdate } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  clearStoredSurveyPins,
  loadStoredSurveyPins,
  measureSurfaceSurvey,
  type SurfacePin,
  type SurveyMeasurement,
  sanitizeRingPos,
  saveStoredSurveyPins,
} from './measure.ts';
import { createSurfaceRulerUi, type SurfaceRulerUiHandle } from './ui.ts';

export const SURFACE_RULER_HOTKEY_CODE = 'KeyD';

export interface SurfaceRulerController {
  readonly visible: boolean;
  setVisible(visible: boolean): void;
  toggleVisible(): boolean;
  dropPinA(label?: string): SurfacePin | null;
  dropPinB(label?: string): SurfacePin | null;
  swapPins(): void;
  clearPins(): void;
  getMeasurement(): SurveyMeasurement | null;
  stop(): void;
}

export interface AttachSurfaceRulerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> | null;
}

function isBenchShotSearch(search: string | undefined): boolean {
  if (typeof search !== 'string' || !search) return false;
  try {
    return new URLSearchParams(search).get('benchShot') === '1';
  } catch {
    return false;
  }
}

function isCleanViewActive(doc: Document): boolean {
  if (doc.documentElement?.classList?.contains('aw-clean')) return true;
  if (typeof doc.querySelector !== 'function') return false;
  try {
    return doc.querySelector('.aw-ui.aw-clean') != null;
  } catch {
    return false;
  }
}

function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/** Guards `Alt+Shift+D` cleanly against plain `KeyD`, IME, Shadow DOM inputs, modals, and Clean View. */
export function shouldIgnoreSurfaceRulerKeyEvent(
  e: KeyboardEvent,
  doc: Document | null | undefined,
): boolean {
  if (!e || !doc) return true;
  if (e.isComposing || e.keyCode === 229 || e.defaultPrevented || e.repeat) return true;
  if (e.code !== SURFACE_RULER_HOTKEY_CODE) return true;
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey) return true;
  if (isCleanViewActive(doc)) return true;

  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Fall through to editable-target checks on stub documents.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Fall through cleanly.
    }
  }

  let primaryTarget: EventTarget | null = null;
  try {
    const path = typeof e.composedPath === 'function' ? e.composedPath() : undefined;
    primaryTarget = Array.isArray(path) && path.length > 0 ? (path[0] ?? null) : null;
  } catch {
    primaryTarget = null;
  }
  if (
    isEditableKeyTarget(primaryTarget) ||
    isEditableKeyTarget(e.target) ||
    isEditableKeyTarget(doc.activeElement)
  ) {
    return true;
  }
  return false;
}

export function attachSurfaceRuler(
  app: Pick<App, 'spec' | 'readLiveView' | 'readCurrentView' | 'onRingChange'> &
    Partial<Pick<App, 'sim'>>,
  opts: AttachSurfaceRulerOptions = {},
): SurfaceRulerController {
  const doc = opts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = opts.win ?? doc?.defaultView ?? (typeof window !== 'undefined' ? window : undefined);
  if (!app?.spec || !doc || isBenchShotSearch(win?.location?.search)) {
    return {
      get visible() {
        return false;
      },
      setVisible() {},
      toggleVisible() {
        return false;
      },
      dropPinA() {
        return null;
      },
      dropPinB() {
        return null;
      },
      swapPins() {},
      clearPins() {},
      getMeasurement() {
        return null;
      },
      stop() {},
    };
  }

  let activeSpec: RingSpec = app.spec;
  let stopped = false;
  let visible = true;
  let lastViewPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  const stored = loadStoredSurveyPins(activeSpec, opts.storage);
  let pinA: SurfacePin | null = stored.pinA;
  let pinB: SurfacePin | null = stored.pinB;
  let lastMeasurement: SurveyMeasurement | null = null;
  let ui: SurfaceRulerUiHandle | null = null;

  const currentObserverPos = (): RingPos => {
    const live = app.readLiveView?.();
    const cur = app.readCurrentView?.();
    const candidate = live?.pos ?? cur?.pos ?? lastViewPos;
    return sanitizeRingPos(
      isFinitePos(candidate) ? candidate : lastViewPos,
      activeSpec.circumferenceM,
    );
  };

  const refresh = (announce: boolean): void => {
    if (stopped) return;
    lastMeasurement = pinA && pinB ? measureSurfaceSurvey(pinA, pinB, activeSpec) : null;
    ui?.update(pinA, pinB, lastMeasurement, activeSpec, announce);
  };

  const dropPinA = (label = 'Pin A'): SurfacePin | null => {
    if (stopped) return null;
    pinA = { pos: currentObserverPos(), label };
    saveStoredSurveyPins(pinA, pinB, opts.storage);
    refresh(true);
    return pinA;
  };

  const dropPinB = (label = 'Pin B'): SurfacePin | null => {
    if (stopped) return null;
    pinB = { pos: currentObserverPos(), label };
    saveStoredSurveyPins(pinA, pinB, opts.storage);
    refresh(true);
    return pinB;
  };

  const swapPins = (): void => {
    if (stopped) return;
    const prevA = pinA;
    pinA = pinB;
    pinB = prevA;
    saveStoredSurveyPins(pinA, pinB, opts.storage);
    refresh(true);
  };

  const clearPins = (): void => {
    if (stopped) return;
    pinA = null;
    pinB = null;
    clearStoredSurveyPins(opts.storage);
    refresh(true);
  };

  const setVisible = (next: boolean): void => {
    if (stopped) return;
    visible = Boolean(next);
    ui?.setVisible(visible);
    if (visible && !doc.hidden) {
      refresh(true);
    }
  };

  const toggleVisible = (): boolean => {
    setVisible(!visible);
    return visible;
  };

  ui = createSurfaceRulerUi(doc, {
    onDropPinA: () => {
      dropPinA();
    },
    onDropPinB: () => {
      dropPinB();
    },
    onSwapPins: () => {
      swapPins();
    },
    onClearPins: () => {
      clearPins();
    },
    onToggleVisible: () => {
      toggleVisible();
    },
  });

  const abort = new AbortController();
  const signal = abort.signal;

  const onKeyDown = (e: KeyboardEvent): void => {
    if (stopped || shouldIgnoreSurfaceRulerKeyEvent(e, doc)) return;
    e.preventDefault();
    toggleVisible();
  };
  win?.addEventListener?.('keydown', onKeyDown as EventListener, { signal });

  const unsubView = app.sim?.on?.('view', (msg) => {
    if (stopped || doc.hidden || !isFinitePos(msg?.pos)) return;
    lastViewPos = msg.pos;
  });

  const unsubRing = app.onRingChange?.((update: AppRingUpdate) => {
    if (stopped || !update?.spec) return;
    activeSpec = update.spec;
    pinA = null;
    pinB = null;
    clearStoredSurveyPins(opts.storage);
    refresh(true);
  });

  refresh(true);

  return {
    get visible() {
      return visible;
    },
    setVisible,
    toggleVisible,
    dropPinA,
    dropPinB,
    swapPins,
    clearPins,
    getMeasurement: () => lastMeasurement,
    stop() {
      if (stopped) return;
      stopped = true;
      abort.abort();
      try {
        unsubView?.();
      } catch {
        // Ignore stub unsubscribe errors.
      }
      try {
        unsubRing?.();
      } catch {
        // Ignore stub unsubscribe errors.
      }
      ui?.destroy();
      ui = null;
    },
  };
}
