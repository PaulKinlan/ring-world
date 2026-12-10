// Runtime controller for `?flags=biome-scanner` (#2330): drives live `@arcward/worldgen`
// terrain, climate, biome, and species readouts via `Shift+J` (collision-free with `KeyJ`
// field-journal and `Alt+Shift+J` boost-router) and tears down cleanly in `stop()`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  type BiomeScannerSession,
  createBiomeScannerSession,
  sampleBiomeScanner,
} from './model.ts';
import { type BiomeScannerUiHandle, createBiomeScannerUi } from './ui.ts';

export const BIOME_SCANNER_HOTKEY_CODE = 'KeyJ';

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

function isEditableContext(ev: KeyboardEvent, doc: Document | null | undefined): boolean {
  if (typeof ev.composedPath === 'function') {
    try {
      const path = ev.composedPath();
      if (Array.isArray(path)) {
        for (const node of path) {
          if (isEditableKeyTarget(node)) return true;
        }
      }
    } catch {
      // Fall through to target / activeElement check.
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
 * Shared #5106 hotkey guard for `Shift+J`.
 * Strictly requires `shiftKey && !altKey && !ctrlKey && !metaKey` so it never collides
 * with `KeyJ` (`field-journal`) or `Alt+Shift+J` (`boost-router`), and guards IME `229`,
 * modals, editable targets, and Clean View.
 */
export function shouldIgnoreBiomeScannerHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.shiftKey || ev.altKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== BIOME_SCANNER_HOTKEY_CODE) return true;
  if (isEditableContext(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
}

export interface AttachBiomeScannerOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly ui?: BiomeScannerUiHandle;
}

export interface BiomeScannerController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  stop(): void;
}

export function attachBiomeScanner(
  app: App,
  options: AttachBiomeScannerOptions = {},
): BiomeScannerController {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);

  let stopped = false;
  let currentSpec = app.spec;
  let session: BiomeScannerSession | null = createBiomeScannerSession(currentSpec);
  let rafId = 0;
  let lastCoordKey = '';
  let lastBiomeName = '';

  const ui =
    safeOpts.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createBiomeScannerUi({
          doc,
          onToggle(open) {
            try {
              obs.event('hud.biome_scanner.toggle', { open });
            } catch {
              // Telemetry failure must never break UI.
            }
          },
        })
      : null);

  let openState = ui ? ui.isOpen() : true;

  const syncOnce = (force = false): void => {
    if (stopped || !currentSpec) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos ?? null;
    const coordKey = `${session ? '1' : '0'}|${pos ? `${pos.ts0}:${Math.round(pos.s * 2)}:${Math.round(pos.u * 2)}` : 'none'}`;
    if (!force && coordKey === lastCoordKey) return;
    lastCoordKey = coordKey;

    const snap = sampleBiomeScanner(session, pos);
    ui?.update(snap);
    if (snap.valid && lastBiomeName !== snap.biomeName) {
      lastBiomeName = snap.biomeName;
      try {
        obs.event('hud.biome_scanner.biome', {
          biomeName: snap.biomeName,
          terrainClass: snap.terrainClass,
          provinceId: snap.provinceId,
          tempC: snap.tempC,
          wetnessPct: snap.wetnessPct,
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
      obs.event('hud.biome_scanner.toggle', { open: openState });
    } catch {
      // Ignore telemetry errors.
    }
    if (openState) syncOnce(true);
  };

  const toggleOpen = (): void => {
    setOpen(!(ui ? ui.isOpen() : openState));
  };

  const onKeydown = (ev: KeyboardEvent): void => {
    if (stopped) return;
    if (
      ev.code === 'Escape' &&
      !ev.defaultPrevented &&
      !ev.repeat &&
      !ev.isComposing &&
      ev.keyCode !== 229 &&
      !isEditableContext(ev, doc) &&
      !hasCleanModeActive(doc) &&
      !isModalBlocked(doc)
    ) {
      if (ui ? ui.isOpen() : openState) {
        ev.preventDefault();
        setOpen(false);
      }
      return;
    }
    if (shouldIgnoreBiomeScannerHotkey(ev, doc)) return;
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
      if (ui ? ui.isOpen() : openState) syncOnce();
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
    syncOnce(true);
    if (!rafId) scheduleTick();
  };
  doc?.addEventListener?.('visibilitychange', onVisibilityChange);

  const unsubRing =
    app.onRingChange?.((next) => {
      if (stopped) return;
      currentSpec = next.spec;
      session = createBiomeScannerSession(currentSpec);
      lastBiomeName = '';
      syncOnce(true);
    }) ?? null;

  syncOnce(true);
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
