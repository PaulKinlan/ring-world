// Lazy, strictly feature-detected Document Picture-in-Picture Telemetry / Compass / Ring
// Coordinates mini-HUD controller (`docs/design/38-chrome-capabilities.md` §5, Refs #4800).
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import {
  type SharedRafHandle,
  type SharedRafWindowLike,
  subscribeSharedRaf,
} from '../shared/raf-loop.ts';
import {
  createPipHudView,
  injectPipStyles,
  injectPipTriggerStyles,
  type PipHudView,
} from './render.ts';
import { isDocumentPipSupported, resolveDocumentPipApi, samplePipTelemetry } from './telemetry.ts';
import type {
  DocumentPictureInPictureRequestOptions,
  PipHudHandle,
  PipHudOptions,
  PipHudRestoreReason,
  PipHudState,
  PipHudTelemetrySnapshot,
  PipHudTriggerHandle,
  PipHudTriggerOptions,
  PipOpenerWindowLike,
  PipPoseHistory,
  PipWindowLike,
} from './types.ts';

export const DEFAULT_PIP_WIDTH = 340;
export const MIN_PIP_WIDTH = 260;
export const MAX_PIP_WIDTH = 640;

export const DEFAULT_PIP_HEIGHT = 260;
export const MIN_PIP_HEIGHT = 200;
export const MAX_PIP_HEIGHT = 520;

export const DEFAULT_PIP_INTERVAL_MS = 250;
const MAX_PIP_INTERVAL_MS = 60_000;

function clampInt(raw: number | undefined, fallback: number, min: number, max: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return fallback;
  return Math.min(max, Math.max(min, Math.round(raw)));
}

function normalizeIntervalMs(raw: number | undefined): number {
  if (raw === undefined) return DEFAULT_PIP_INTERVAL_MS;
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.min(MAX_PIP_INTERVAL_MS, Math.round(raw));
}

function safeObsEvent(name: string, fields?: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, fields);
  } catch {
    // Isolate telemetry errors in headless / unit-test runtimes without `initObs`.
  }
}

function resolveOpenerWindow(opts: PipHudOptions): PipOpenerWindowLike | null {
  if (opts.win !== undefined) return opts.win;
  return typeof window !== 'undefined' ? (window as unknown as PipOpenerWindowLike) : null;
}

function resolveOpenerDocument(
  opts: PipHudOptions,
  openerWin: PipOpenerWindowLike | null,
): Document | null {
  if (opts.doc !== undefined) return opts.doc;
  if (openerWin?.document) return openerWin.document;
  return typeof document !== 'undefined' ? document : null;
}

/**
 * Creates a lazy Document Picture-in-Picture controller for the live Telemetry / Compass /
 * Ring Coordinates mini-HUD.
 *
 * - Strictly feature-detected via `'documentPictureInPicture' in window`: zero DOM, zero
 *   timers, and zero side effects when unsupported or while closed.
 * - Invokes `documentPictureInPicture.requestWindow()` synchronously inside `open()` before
 *   any `await` so Chrome's transient user activation is preserved.
 * - Drives live refreshes from `pipWin.requestAnimationFrame` (via `subscribeSharedRaf`) so
 *   updates continue smoothly even while the opener tab is backgrounded, and tears down all
 *   listeners, subscriptions, and polling immediately on close, `pagehide`, or `dispose()`.
 */
export function createPipHudController(
  app: App | null | undefined,
  opts: PipHudOptions = {},
): PipHudHandle {
  const safeOpts: PipHudOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const openerWin = resolveOpenerWindow(safeOpts);
  const openerDoc = resolveOpenerDocument(safeOpts, openerWin);
  const pipApi = resolveDocumentPipApi(openerWin);
  const supported = pipApi !== null;

  const width = clampInt(safeOpts.width, DEFAULT_PIP_WIDTH, MIN_PIP_WIDTH, MAX_PIP_WIDTH);
  const height = clampInt(safeOpts.height, DEFAULT_PIP_HEIGHT, MIN_PIP_HEIGHT, MAX_PIP_HEIGHT);
  const intervalMs = normalizeIntervalMs(safeOpts.intervalMs);
  const readNowMs =
    typeof safeOpts.nowMs === 'function'
      ? safeOpts.nowMs
      : () => (typeof performance !== 'undefined' ? performance.now() : Date.now());

  let state: PipHudState = supported ? 'closed' : 'unsupported';
  let disposed = false;
  let openGen = 0;
  let pendingOpen: Promise<boolean> | null = null;
  let activeWin: PipWindowLike | null = null;
  let activeView: PipHudView | null = null;
  let restoredView: PipHudView | null = null;
  let poseHistory: PipPoseHistory | null = null;
  let lastSpeedMps = 0;
  let rafHandle: SharedRafHandle | null = null;
  let fallbackTimer: ReturnType<typeof setInterval> | null = null;
  let simOff: (() => void) | null = null;
  let ringOff: (() => void) | null = null;

  const notifyState = (next: PipHudState): void => {
    if (state === next) return;
    state = next;
    if (typeof safeOpts.onStateChange === 'function') {
      try {
        safeOpts.onStateChange(next);
      } catch {
        // Isolate user callback errors from PiP lifecycle transitions.
      }
    }
  };

  const sampleAndRender = (
    overrides?: Partial<PipHudTelemetrySnapshot>,
  ): PipHudTelemetrySnapshot => {
    const { snapshot, nextHistory } = samplePipTelemetry(
      app,
      poseHistory,
      readNowMs(),
      lastSpeedMps,
    );
    poseHistory = nextHistory;
    lastSpeedMps = snapshot.speedMps;
    const merged: PipHudTelemetrySnapshot =
      overrides && typeof overrides === 'object' ? { ...snapshot, ...overrides } : snapshot;
    activeView?.update(merged);
    restoredView?.update(merged);
    return merged;
  };

  const stopLiveBindings = (): void => {
    rafHandle?.dispose();
    rafHandle = null;
    if (fallbackTimer !== null) {
      clearInterval(fallbackTimer);
      fallbackTimer = null;
    }
    try {
      simOff?.();
    } catch {
      // Ignore channel unsubscribe errors during teardown.
    }
    simOff = null;
    try {
      ringOff?.();
    } catch {
      // Ignore ring listener unsubscribe errors during teardown.
    }
    ringOff = null;
  };

  const onPipPageHide: EventListener = () => {
    teardownSession('user-close', false);
  };

  const onOpenerPageHide: EventListener = () => {
    teardownSession('opener-hide', true);
  };

  const teardownSession = (reason: PipHudRestoreReason, shouldCloseWindow: boolean): void => {
    const win = activeWin;
    const view = activeView;
    if (!win && !view && state !== 'open') return;

    // Detach state & listeners before calling `win.close()` so synchronous `pagehide`
    // dispatch from closing the PiP window never re-enters or double-fires `onRestore`.
    activeWin = null;
    activeView = null;
    stopLiveBindings();
    poseHistory = null;
    lastSpeedMps = 0;

    try {
      win?.removeEventListener?.('pagehide', onPipPageHide);
    } catch {
      // Ignore listener teardown errors on closed PiP windows.
    }
    try {
      openerWin?.removeEventListener?.('pagehide', onOpenerPageHide);
    } catch {
      // Ignore listener teardown errors on opener windows.
    }

    if (view) {
      const host = reason !== 'dispose' ? (safeOpts.restoreHost ?? null) : null;
      if (host) {
        view.setInPip(false);
        try {
          const targetDoc = host.ownerDocument ?? openerDoc;
          if (targetDoc && typeof targetDoc.adoptNode === 'function') {
            targetDoc.adoptNode(view.root);
          }
        } catch {
          // Allow minimal test DOMs that omit `adoptNode`.
        }
        try {
          host.appendChild(view.root);
          restoredView = view;
        } catch {
          view.destroy();
        }
      } else {
        view.destroy();
      }
    }

    if (shouldCloseWindow && win && !win.closed) {
      try {
        win.close();
      } catch {
        // Ignore close errors if the browser already closed the PiP window.
      }
    }

    if (supported) {
      notifyState('closed');
    }
    safeObsEvent('pip.hud.close', { reason });
    if (typeof safeOpts.onRestore === 'function') {
      try {
        safeOpts.onRestore(reason);
      } catch {
        // Isolate user restore callback errors.
      }
    }
  };

  const handleReturnClick = (): void => {
    try {
      openerWin?.focus?.();
    } catch {
      // Ignore focus errors when opener tab cannot be focused programmatically.
    }
    teardownSession('user-close', true);
  };

  const mountSession = (pipWin: PipWindowLike): boolean => {
    const pipDoc = pipWin.document;
    if (!pipDoc || typeof pipDoc.createElement !== 'function') {
      try {
        pipWin.close();
      } catch {
        // Ignore close errors on invalid window mocks.
      }
      notifyState('closed');
      return false;
    }

    if (restoredView) {
      restoredView.destroy();
      restoredView = null;
    }

    activeWin = pipWin;
    try {
      pipDoc.title = 'Arcward — Telemetry HUD';
    } catch {
      // Ignore read-only title mocks.
    }
    injectPipStyles(pipDoc);

    const view = createPipHudView(pipDoc, handleReturnClick);
    view.setInPip(true);
    activeView = view;

    const mountTarget = pipDoc.body ?? pipDoc.documentElement;
    mountTarget?.appendChild?.(view.root);

    notifyState('open');
    poseHistory = null;
    lastSpeedMps = 0;
    sampleAndRender();

    try {
      pipWin.addEventListener?.('pagehide', onPipPageHide);
    } catch {
      // Isolate mocks without addEventListener.
    }
    try {
      openerWin?.addEventListener?.('pagehide', onOpenerPageHide);
    } catch {
      // Isolate opener mocks without addEventListener.
    }

    try {
      simOff =
        typeof app?.sim?.on === 'function'
          ? app.sim.on('view', () => {
              if (activeWin) sampleAndRender();
            })
          : null;
    } catch {
      simOff = null;
    }

    try {
      ringOff =
        typeof app?.onRingChange === 'function'
          ? app.onRingChange(() => {
              poseHistory = null;
              lastSpeedMps = 0;
              if (activeWin) sampleAndRender();
            })
          : null;
    } catch {
      ringOff = null;
    }

    if (intervalMs > 0) {
      if (typeof pipWin.requestAnimationFrame === 'function') {
        rafHandle = subscribeSharedRaf(
          () => {
            if (!activeWin) return;
            if (activeWin.closed) {
              teardownSession('user-close', false);
              return;
            }
            sampleAndRender();
          },
          {
            win: pipWin as SharedRafWindowLike,
            doc: pipDoc,
            intervalMs,
          },
        );
      } else {
        fallbackTimer = setInterval(() => {
          if (!activeWin) return;
          if (activeWin.closed) {
            teardownSession('user-close', false);
            return;
          }
          sampleAndRender();
        }, intervalMs);
      }
    }

    safeObsEvent('pip.hud.open', { width, height });
    return true;
  };

  const open = (): Promise<boolean> => {
    if (disposed || !pipApi) return Promise.resolve(false);

    if (state === 'open') {
      if (activeWin && !activeWin.closed) {
        try {
          activeWin.focus?.();
        } catch {
          // Ignore focus failures on existing PiP windows.
        }
        sampleAndRender();
        return Promise.resolve(true);
      }
      // Window was closed externally before `pagehide` fired; clean up before reopening.
      teardownSession('user-close', false);
    }

    if (state === 'opening' && pendingOpen) {
      return pendingOpen;
    }

    openGen += 1;
    const myGen = openGen;
    notifyState('opening');

    const requestOpts: DocumentPictureInPictureRequestOptions = {
      width,
      height,
      disallowReturnToOpener: safeOpts.disallowReturnToOpener === true,
      ...(safeOpts.preferInitialWindowPlacement !== undefined
        ? { preferInitialWindowPlacement: safeOpts.preferInitialWindowPlacement }
        : {}),
    };

    // CRITICAL: invoke `requestWindow()` synchronously before any `await` so Chrome's
    // transient user activation is never consumed before the browser sees the call.
    let rawPromise: Promise<PipWindowLike>;
    try {
      rawPromise = pipApi.requestWindow(requestOpts);
    } catch (err) {
      if (!disposed && myGen === openGen) {
        notifyState('closed');
      }
      try {
        safeOpts.onError?.(err);
      } catch {
        // Isolate user error handler throws.
      }
      safeObsEvent('pip.hud.error', { phase: 'request-sync' });
      return Promise.resolve(false);
    }

    const promise = Promise.resolve(rawPromise).then(
      (pipWin) => {
        if (pendingOpen === promise) pendingOpen = null;
        if (disposed || myGen !== openGen || !pipWin || pipWin.closed) {
          if (pipWin && !pipWin.closed) {
            try {
              pipWin.close();
            } catch {
              // Ignore late-cancel close errors.
            }
          }
          if (!disposed && myGen === openGen && state === 'opening') {
            notifyState('closed');
          }
          return false;
        }
        return mountSession(pipWin);
      },
      (err: unknown) => {
        if (pendingOpen === promise) pendingOpen = null;
        if (!disposed && myGen === openGen && state === 'opening') {
          notifyState('closed');
        }
        try {
          safeOpts.onError?.(err);
        } catch {
          // Isolate user error handler throws.
        }
        safeObsEvent('pip.hud.error', { phase: 'request-reject' });
        return false;
      },
    );

    pendingOpen = promise;
    return promise;
  };

  const close = (): void => {
    if (!supported) return;
    if (state === 'opening') {
      openGen += 1;
      pendingOpen = null;
      notifyState('closed');
      return;
    }
    if (state === 'open') {
      teardownSession('programmatic', true);
    }
  };

  const toggle = (): Promise<boolean> => {
    if (!supported || disposed) return Promise.resolve(false);
    if (state === 'open') {
      close();
      return Promise.resolve(false);
    }
    return open();
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    openGen += 1;
    pendingOpen = null;
    if (state === 'open') {
      teardownSession('dispose', true);
    } else if (state === 'opening' && supported) {
      notifyState('closed');
    }
    if (restoredView) {
      restoredView.destroy();
      restoredView = null;
    }
  };

  return {
    get supported(): boolean {
      return supported;
    },
    get state(): PipHudState {
      return state;
    },
    get pipWindow(): PipWindowLike | null {
      return activeWin;
    },
    open,
    close,
    toggle,
    update: sampleAndRender,
    dispose,
  };
}

/**
 * Progressive "Pop out HUD" trigger button helper.
 *
 * Returns `null` (0 DOM, 0 styles, 0 listeners) on browsers without
 * `'documentPictureInPicture' in window`.
 */
export function createPipHudTrigger(
  app: App | null | undefined,
  opts: PipHudTriggerOptions = {},
): PipHudTriggerHandle | null {
  const safeOpts: PipHudTriggerOptions =
    opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const openerWin = resolveOpenerWindow(safeOpts);
  if (!isDocumentPipSupported(openerWin)) return null;

  const doc = resolveOpenerDocument(safeOpts, openerWin);
  if (!doc || typeof doc.createElement !== 'function') return null;

  const labelOpen =
    typeof safeOpts.labelOpen === 'string' && safeOpts.labelOpen.trim()
      ? safeOpts.labelOpen.trim()
      : 'Pop out HUD';
  const labelClose =
    typeof safeOpts.labelClose === 'string' && safeOpts.labelClose.trim()
      ? safeOpts.labelClose.trim()
      : 'Return HUD';

  injectPipTriggerStyles(doc);

  const button = doc.createElement('button');
  button.type = 'button';
  button.className = 'aw-pip-trigger';
  button.setAttribute('aria-pressed', 'false');
  button.textContent = labelOpen;
  button.title = 'Pop out live telemetry into an always-on-top Picture-in-Picture window';

  let triggerDisposed = false;
  const syncButton = (nextState: PipHudState): void => {
    if (triggerDisposed) return;
    const isOpen = nextState === 'open';
    const isOpening = nextState === 'opening';
    button.setAttribute('aria-pressed', isOpen ? 'true' : 'false');
    button.disabled = isOpening;
    button.textContent = isOpen ? labelClose : labelOpen;
    button.setAttribute(
      'aria-label',
      isOpen ? 'Return Picture-in-Picture HUD to main tab' : 'Pop out telemetry HUD',
    );
  };

  const ownsController = !safeOpts.controller;
  const controller: PipHudHandle =
    safeOpts.controller ??
    createPipHudController(app, {
      ...safeOpts,
      onStateChange(next) {
        syncButton(next);
        safeOpts.onStateChange?.(next);
      },
    });

  syncButton(controller.state);

  const onClick = (): void => {
    void controller.toggle().finally(() => {
      syncButton(controller.state);
    });
  };
  button.addEventListener('click', onClick);

  if (safeOpts.host && typeof safeOpts.host.appendChild === 'function') {
    safeOpts.host.appendChild(button);
  }

  return {
    button,
    controller,
    dispose() {
      if (triggerDisposed) return;
      triggerDisposed = true;
      try {
        button.removeEventListener('click', onClick);
      } catch {
        // Ignore teardown errors on minimal DOM mocks.
      }
      try {
        button.remove();
      } catch {
        // Ignore detached-node removal errors.
      }
      if (ownsController) {
        controller.dispose();
      }
    },
  };
}
