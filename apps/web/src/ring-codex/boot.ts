// Runtime controller for `?flags=ring-codex` (#2330): drives offline ring-class encyclopedia,
// physical scale calculations, landmark discovery persistence, collision-free `Alt+Shift+[`
// (`BracketLeft`), and clean teardown in `stop()`.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';
import {
  buildCodexCatalog,
  CODEX_DISCOVERY_RADIUS_M,
  type CodexDiscoveryRecord,
  evaluateRingCodex,
  loadCodexDiscoveries,
  type RingCodexSnapshot,
  saveCodexDiscoveries,
} from './model.ts';
import { createRingCodexUi, type RingCodexUiHandle } from './ui.ts';

export const RING_CODEX_HOTKEY_CODE = 'BracketLeft';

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
      // Fall through to target / activeElement checks.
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
 * Shared #5106 hotkey guard for collision-free `Alt+Shift+[` (`BracketLeft`).
 * Avoids `Alt+Shift+K` (`contextual-hud`) and `Shift+K` (`fauna-guide`), and blocks
 * IME `229`, repeats, editable targets, modals, and Clean View.
 */
export function shouldIgnoreRingCodexHotkey(
  ev: KeyboardEvent | null | undefined,
  doc: Document | null | undefined = typeof document !== 'undefined' ? document : undefined,
): boolean {
  if (!ev || ev.defaultPrevented || ev.repeat) return true;
  if (ev.isComposing || ev.keyCode === 229) return true;
  if (!ev.altKey || !ev.shiftKey || ev.ctrlKey || ev.metaKey) return true;
  if (ev.code !== RING_CODEX_HOTKEY_CODE) return true;
  if (isEditableContext(ev, doc)) return true;
  if (hasCleanModeActive(doc) || isModalBlocked(doc)) return true;
  return false;
}

export interface AttachRingCodexOptions {
  readonly doc?: Document;
  readonly win?: Window;
  readonly ui?: RingCodexUiHandle;
  readonly storage?: Pick<Storage, 'getItem' | 'setItem'> | null;
}

export interface RingCodexController {
  readonly open: boolean;
  setOpen(next: boolean): void;
  toggleOpen(): void;
  logNearestSighting(): void;
  stop(): void;
}

export function attachRingCodex(
  app: App,
  options: AttachRingCodexOptions = {},
): RingCodexController {
  const safeOpts = options && typeof options === 'object' ? options : {};
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const win = safeOpts.win ?? (typeof window !== 'undefined' ? window : undefined);
  const storage =
    safeOpts.storage !== undefined
      ? safeOpts.storage
      : (() => {
          try {
            return win?.localStorage ?? null;
          } catch {
            return null;
          }
        })();

  const catalog = buildCodexCatalog();
  let stopped = false;
  let currentSpec = app.spec;
  let rafId = 0;
  let lastCoordKey = '';
  let lastSnapshot: RingCodexSnapshot | null = null;
  let discoveries: Record<string, CodexDiscoveryRecord> = {};
  let loadedRingKey = '';

  const ensureDiscoveriesLoaded = (rKey: string): void => {
    if (rKey === loadedRingKey) return;
    loadedRingKey = rKey;
    discoveries = rKey ? loadCodexDiscoveries(storage, rKey) : {};
  };

  let ui: RingCodexUiHandle | null = null;

  const logDiscovery = (id: string, worldS: number): void => {
    if (stopped || !lastSnapshot?.ringKey || Object.hasOwn(discoveries, id)) return;
    discoveries = {
      ...discoveries,
      [id]: { id, worldS: Number.isFinite(worldS) ? worldS : 0 },
    };
    saveCodexDiscoveries(storage, lastSnapshot.ringKey, discoveries);
    try {
      obs.event('hud.ring_codex.discover', {
        landmarkId: id,
        discoveredCount: Object.keys(discoveries).length,
      });
    } catch {
      // Ignore telemetry failures.
    }
  };

  const syncOnce = (force = false): void => {
    if (stopped || !currentSpec) return;
    const currentView = app.readCurrentView?.();
    const liveView = currentView ? null : app.readLiveView?.();
    const pos = currentView?.pos ?? liveView?.pos ?? null;
    const timeS = currentView?.timeS ?? 0;
    const coordKey = `${currentSpec.name}|${pos ? `${pos.ts0}:${Math.round(pos.s)}:${Math.round(pos.u)}` : 'none'}`;
    if (!force && coordKey === lastCoordKey) return;
    lastCoordKey = coordKey;

    const preview = evaluateRingCodex(currentSpec, pos, catalog, discoveries);
    ensureDiscoveriesLoaded(preview.ringKey);
    let snap = evaluateRingCodex(currentSpec, pos, catalog, discoveries);
    lastSnapshot = snap;

    let discoveredNew = false;
    for (const lm of snap.landmarks) {
      if (!lm.discovered && lm.distanceM <= CODEX_DISCOVERY_RADIUS_M) {
        logDiscovery(lm.id, timeS);
        discoveredNew = true;
      }
    }
    if (discoveredNew) {
      snap = evaluateRingCodex(currentSpec, pos, catalog, discoveries);
      lastSnapshot = snap;
    }
    ui?.update(snap);
  };

  ui =
    safeOpts.ui ??
    (doc && typeof doc.createElement === 'function'
      ? createRingCodexUi({
          doc,
          onToggle(open) {
            try {
              obs.event('hud.ring_codex.toggle', { open });
            } catch {
              // Ignore telemetry errors.
            }
          },
          onLogSighting() {
            const id = lastSnapshot?.nearestUndiscoveredId;
            if (!id) return;
            const currentView = app.readCurrentView?.();
            logDiscovery(id, currentView?.timeS ?? 0);
            syncOnce(true);
          },
        })
      : null);

  let openState = ui ? ui.isOpen() : true;

  const setOpen = (next: boolean): void => {
    if (stopped) return;
    const clean = Boolean(next);
    if (openState === clean) return;
    openState = clean;
    ui?.setOpen(openState);
    try {
      obs.event('hud.ring_codex.toggle', { open: openState });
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
    if (shouldIgnoreRingCodexHotkey(ev, doc)) return;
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
      lastCoordKey = '';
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
    logNearestSighting() {
      const id = lastSnapshot?.nearestUndiscoveredId;
      if (!id || stopped) return;
      const currentView = app.readCurrentView?.();
      logDiscovery(id, currentView?.timeS ?? 0);
      syncOnce(true);
    },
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
