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
  let latestCraft: CraftTelemetry | null = null;
  const initialPrefs = loadBoostRouterPrefs(opts.storage);
  let craftClass: BoostCraftClass = initialPrefs.craftClass;
  let pips: PipAllocation = initialPrefs.pips;
  let rafId: number | undefined;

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

  function persistAndRefresh(): void {
    saveBoostRouterPrefs({ craftClass, pips }, opts.storage);
    refresh();
  }

  function setCraftClass(next: BoostCraftClass): void {
    if (stopped) return;
    craftClass = next;
    obs.event('boost_router.craft', { craftClass });
    persistAndRefresh();
  }

  function setProfile(profileId: Exclude<BoostProfileId, 'custom'>): void {
    if (stopped) return;
    pips = { ...BOOST_PROFILES[profileId] };
    obs.event('boost_router.profile', { profileId });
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
    obs.event('boost_router.toggle', { visible: next });
    if (next) {
      refresh();
      scheduleLoop();
    } else {
      cancelLoop();
    }
  }

  const unsubs: Array<() => void> = [];
  if (app.sim) {
    unsubs.push(
      app.sim.on('craft', (msg) => {
        if (stopped) return;
        latestCraft = msg;
        if (msg.tier === 'ship' && craftClass === 'flycycle') {
          craftClass = 'shuttle';
        }
        if (ui.isVisible() && rafId === undefined) refresh();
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
    if (shouldIgnoreBoostRouterHotkey(e, doc)) return;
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
    setCraftClass,
    setProfile,
    adjustChannel,
    refresh,
    stop,
  };
}
