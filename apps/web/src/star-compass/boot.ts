// Runtime controller for `?flags=star-compass` (#2330): drives live Spinward/Anti-Spinward/
// Rimward/Solar & Arch heading rose updates, handles `#5106`-guarded `Alt+Shift+C`, and cleans up.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import { type ArchAlignmentLabel, evaluateStarCompass } from './model.ts';
import { createStarCompassUi, type StarCompassUiHandle } from './ui.ts';

export const STAR_COMPASS_HOTKEY_CODE = 'KeyC';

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
      // Ignore throwing querySelector stubs.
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

function isAnyEditableActive(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Fall through to ev.target / activeElement check.
    }
  }
  if (isEditableKeyTarget(ev.target)) return true;
  try {
    if (isEditableKeyTarget(doc?.activeElement)) return true;
  } catch {
    // Ignore getter errors on stubs.
  }
  return false;
}

/**
 * Shared #5106 hotkey guard for `Alt+Shift+C`.
 * Requires `altKey && shiftKey && !ctrlKey && !metaKey` so plain `KeyC` crouch and `Shift+C`
 * headlamp are never clobbered, and blocks IME `229`, modals, editable targets, and Clean View.
 */
export function shouldIgnoreStarCompassHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== STAR_COMPASS_HOTKEY_CODE) return true;
  if (isAnyEditableActive(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
}

export interface AttachStarCompassOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly ui?: StarCompassUiHandle;
}

export interface StarCompassController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  stop(): void;
}

export function attachStarCompass(
  app: App,
  options: AttachStarCompassOptions = {},
): StarCompassController {
  const doc = options.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = options.win ?? (typeof window !== 'undefined' ? window : undefined);

  let stopped = false;
  let currentSpec = app.spec;
  let rafId = 0;
  let lastArch: ArchAlignmentLabel | null = null;

  const ui =
    options.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createStarCompassUi({
          doc,
          onToggle(open) {
            try {
              obs.event('hud.star_compass.toggle', { open });
            } catch {
              // Telemetry failure must never break UI.
            }
          },
        })
      : null);

  let openState = ui ? ui.isOpen() : true;

  const syncOnce = (): void => {
    if (stopped || !currentSpec) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos ?? null;
    const look = currentView?.look ?? liveView?.look ?? null;
    const timeS = currentView?.timeS ?? 0;
    const snap = evaluateStarCompass(currentSpec, pos, look, timeS);
    ui?.update(snap);
    if (lastArch !== snap.archAlignment) {
      lastArch = snap.archAlignment;
      try {
        obs.event('hud.star_compass.arch', {
          archAlignment: snap.archAlignment,
          cardinal: snap.cardinal,
        });
      } catch {
        // Ignore telemetry errors.
      }
    }
  };

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (openState === clean) return;
    openState = clean;
    ui?.setOpen(openState);
    try {
      obs.event('hud.star_compass.toggle', { open: openState });
    } catch {
      // Ignore telemetry errors.
    }
    if (openState) syncOnce();
  };

  const toggleOpen = (): void => {
    setOpen(!(ui ? ui.isOpen() : openState));
  };

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped) return;
    if (
      ev.code === 'Escape' &&
      !ev.altKey &&
      !ev.shiftKey &&
      !ev.ctrlKey &&
      !ev.metaKey &&
      !ev.isComposing &&
      ev.keyCode !== 229 &&
      !hasCleanModeActive(doc) &&
      !isModalBlocked(doc)
    ) {
      const active = doc?.activeElement;
      if (
        ui?.isOpen() &&
        active &&
        typeof ui.root.contains === 'function' &&
        ui.root.contains(active)
      ) {
        ev.preventDefault();
        setOpen(false);
      }
      return;
    }
    if (shouldIgnoreStarCompassHotkey(ev, doc)) return;
    ev.preventDefault();
    toggleOpen();
  };
  win?.addEventListener?.('keydown', onKeydown);

  const scheduleTick = (): void => {
    if (stopped || !win || typeof win.requestAnimationFrame !== 'function') return;
    if (doc?.visibilityState === 'hidden') return;
    rafId = win.requestAnimationFrame(() => {
      rafId = 0;
      if (stopped) return;
      syncOnce();
      scheduleTick();
    });
  };

  const onVisibilityChange = (): void => {
    if (stopped) return;
    if (doc?.visibilityState === 'hidden') {
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      return;
    }
    syncOnce();
    if (!rafId) scheduleTick();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      syncOnce();
    }) ?? null;

  syncOnce();
  scheduleTick();

  return {
    get open() {
      return ui ? ui.isOpen() : openState;
    },
    setOpen,
    toggleOpen,
    stop() {
      if (stopped) return;
      stopped = true;
      openState = false;
      if (rafId && win && typeof win.cancelAnimationFrame === 'function') {
        win.cancelAnimationFrame(rafId);
        rafId = 0;
      }
      unsubRing?.();
      win?.removeEventListener?.('keydown', onKeydown);
      doc?.removeEventListener?.('visibilitychange', onVisibilityChange);
      ui?.destroy();
    },
  };
}
