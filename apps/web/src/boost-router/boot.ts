import type { CraftTelemetry } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  adjustPip,
  BOOST_PROFILES,
  type BoostCraftClass,
  type BoostProfileId,
  evaluateBoostRouter,
  isValidBoostCraftClass,
  isValidBoostProfileId,
  loadBoostRouterPrefs,
  type PipAllocation,
  type PipChannel,
  saveBoostRouterPrefs,
} from './model.ts';
import { type BoostRouterUiHandle, createBoostRouterUi } from './ui.ts';

export const BOOST_ROUTER_FLAG = 'boost-router';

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
 * Collision-free hotkey guard for `Alt+Shift+J` (`KeyJ` belongs to field-journal).
 * Protects IME, Shadow DOM targets, editable inputs, open modals, and `.aw-clean`.
 */
export function shouldIgnoreBoostRouterHotkey(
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
  if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || e.code !== 'KeyJ') return true;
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

export interface AttachBoostRouterOptions {
  readonly doc?: Document;
  readonly win?: Window & typeof globalThis;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
  readonly initialVisible?: boolean;
  readonly raf?: (cb: FrameRequestCallback) => number;
  readonly cancelRaf?: (id: number) => void;
}

export interface BoostRouterHandle {
  readonly ui: BoostRouterUiHandle;
  toggle(visible?: boolean): void;
  setCraftClass(craftClass: BoostCraftClass): void;
  setProfile(profileId: Exclude<BoostProfileId, 'custom'>): void;
  adjustChannel(channel: PipChannel, delta: 1 | -1): void;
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

export function attachBoostRouter(
  app: App,
  opts: AttachBoostRouterOptions = {},
): BoostRouterHandle {
  const safeOpts: AttachBoostRouterOptions =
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
  let latestCraft: CraftTelemetry | null = null;
  const initialPrefs = loadBoostRouterPrefs(safeOpts.storage);
  let craftClass: BoostCraftClass = initialPrefs.craftClass;
  let pips: PipAllocation = initialPrefs.pips;
  let rafId: number | undefined;

  const isDocHidden = (): boolean => {
    try {
      return Boolean(doc?.hidden);
    } catch {
      return false;
    }
  };

  const ui = createBoostRouterUi({
    doc,
    onSelectCraftClass(next) {
      setCraftClass(next);
    },
    onSelectProfile(next) {
      setProfile(next);
    },
    onAdjustPip(ch, delta) {
      adjustChannel(ch, delta);
    },
    onRequestClose() {
      toggle(false);
    },
  });

  function refresh(): void {
    if (stopped) return;
    const sample = evaluateBoostRouter({
      craftClass,
      pips,
      craft: latestCraft,
    });
    ui.update(sample);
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

  function persistAndRefresh(): void {
    saveBoostRouterPrefs({ craftClass, pips }, safeOpts.storage);
    refresh();
  }

  function setCraftClass(next: BoostCraftClass): void {
    if (stopped || !isValidBoostCraftClass(next)) return;
    craftClass = next;
    try {
      obs.event('boost_router.craft', { craftClass });
    } catch {
      // Isolate telemetry failures.
    }
    persistAndRefresh();
  }

  function setProfile(profileId: Exclude<BoostProfileId, 'custom'>): void {
    if (stopped || !isValidBoostProfileId(profileId)) return;
    pips = { ...BOOST_PROFILES[profileId] };
    try {
      obs.event('boost_router.profile', { profileId });
    } catch {
      // Isolate telemetry failures.
    }
    persistAndRefresh();
  }

  function adjustChannel(channel: PipChannel, delta: 1 | -1): void {
    if (stopped) return;
    pips = adjustPip(pips, channel, delta);
    persistAndRefresh();
  }

  function toggle(visible?: boolean): void {
    if (stopped) return;
    const next = visible ?? !ui.isVisible();
    ui.setVisible(next);
    try {
      obs.event('boost_router.toggle', { visible: next });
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
        app.sim.on('craft', (msg) => {
          if (stopped || !msg || typeof msg !== 'object' || Array.isArray(msg)) return;
          latestCraft = msg;
          if (msg.tier === 'ship' && craftClass === 'flycycle') {
            craftClass = 'shuttle';
          }
          if (ui.isVisible() && !isDocHidden() && rafId === undefined) refresh();
        }),
      );
    } catch {
      // Isolate sim subscription failures.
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
    if (shouldIgnoreBoostRouterHotkey(e, doc)) return;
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
    setCraftClass,
    setProfile,
    adjustChannel,
    refresh,
    stop,
  };
}
