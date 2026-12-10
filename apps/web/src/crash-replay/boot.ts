// Lazy runtime for `?flags=crash-replay` (task sim-crash-replay, #181).
// Split out of `apps/web/src/flags/crash-replay.ts` so the cold-boot `wire` bundle stays lean.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** How often (ms) dev/preview sessions refresh the cached replay snapshot for instant error capture. */
export const CRASH_REPLAY_REFRESH_MS = 5000;
/** Maximum accepted encoded crash-replay trace length (256 KiB). */
export const MAX_CRASH_REPLAY_BYTES = 262_144;
/** Maximum concurrent in-flight export requests held in the pending waiter map. */
export const MAX_PENDING_EXPORTS = 16;
const MAX_CRASH_REPLAY_REFRESH_MS = 3_600_000;
const EXPORT_TIMEOUT_MS = 3000;

function safeCall(fn: (() => void) | undefined | null): void {
  if (typeof fn !== 'function') return;
  try {
    fn();
  } catch {
    // Isolate telemetry, listener, and teardown errors.
  }
}

function isCleanViewActive(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (doc.documentElement?.classList?.contains?.('aw-clean')) return true;
    if (doc.body?.classList?.contains?.('aw-clean')) return true;
    if (typeof doc.querySelector === 'function') {
      if (doc.querySelector('.aw-ui.aw-clean') != null) return true;
      if (doc.querySelector('.aw-clean') != null) return true;
    }
  } catch {
    // Ignore partial/synthetic DOM query errors.
  }
  return false;
}

function hasModalOrAriaDialogOpen(doc: Document | undefined): boolean {
  if (!doc) return false;
  try {
    if (hasOpenModalDialog(doc)) return true;
  } catch {
    // Ignore partial/synthetic DOM modal checks.
  }
  if (typeof doc.querySelector === 'function') {
    try {
      if (doc.querySelector('[aria-modal="true"]:not([hidden])') != null) return true;
    } catch {
      // Ignore querySelector failures on stub docs.
    }
  }
  return false;
}

/** True only on local dev or Cloudflare `*.workers.dev` preview hosts (never `arcward.app` prod). */
export function isDevOrPreviewHost(hostname: string | undefined, dev: boolean): boolean {
  if (dev) return true;
  if (typeof hostname !== 'string') return false;
  const clean = hostname.trim().toLowerCase();
  if (!clean) return false;
  if (clean === 'localhost' || clean === '127.0.0.1' || clean === '::1' || clean === '[::1]') {
    return true;
  }
  return (
    clean.length > '.workers.dev'.length &&
    clean.endsWith('.workers.dev') &&
    !clean.startsWith('.') &&
    !clean.includes('..')
  );
}

export interface CrashReplayController {
  /** Latest cached encoded base64url trace (empty string until sim responds). */
  readonly latest: string;
  /** Requests a fresh encoded crash replay snapshot from the sim worker. */
  exportNow(): Promise<string>;
  stop(): void;
}

export function attachCrashReplay(
  app: App,
  opts: {
    hostname?: string;
    target?: EventTarget;
    doc?: Document;
    refreshMs?: number;
    copyText?: (text: string) => Promise<void>;
  } = {},
): CrashReplayController {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const sim = app?.sim;
  let defaultHost: string | undefined;
  try {
    defaultHost = globalThis.location?.hostname;
  } catch {
    defaultHost = undefined;
  }
  const host = safeOpts.hostname ?? defaultHost;
  const allowCollectorAttach =
    isDevOrPreviewHost(host, Boolean(app?.dev)) && Boolean(app?.hub?.telemetry);
  const target = safeOpts.target ?? globalThis;
  const doc = safeOpts.doc ?? (typeof document !== 'undefined' ? document : undefined);
  const refreshMs =
    typeof safeOpts.refreshMs === 'number' &&
    Number.isFinite(safeOpts.refreshMs) &&
    safeOpts.refreshMs >= 250
      ? Math.min(MAX_CRASH_REPLAY_REFRESH_MS, Math.floor(safeOpts.refreshMs))
      : CRASH_REPLAY_REFRESH_MS;

  let stopped = false;
  let nextId = 1;
  let latest = '';
  const pending = new Map<
    number,
    { resolve: (encoded: string) => void; timer: ReturnType<typeof setTimeout> }
  >();

  let offSim: (() => void) | undefined;
  safeCall(() => {
    offSim = sim?.on('crashReplay', (msg) => {
      if (stopped || !msg || typeof msg !== 'object') return;
      const rawEncoded = Object.hasOwn(msg, 'encoded')
        ? (msg as { encoded?: unknown }).encoded
        : undefined;
      const validEncoded =
        typeof rawEncoded === 'string' &&
        rawEncoded.length > 0 &&
        rawEncoded.length <= MAX_CRASH_REPLAY_BYTES
          ? rawEncoded
          : null;
      if (validEncoded !== null) {
        latest = validEncoded;
      }
      const msgId = Object.hasOwn(msg, 'id') ? (msg as { id?: unknown }).id : undefined;
      if (typeof msgId !== 'number') return;
      const waiter = pending.get(msgId);
      if (waiter) {
        clearTimeout(waiter.timer);
        pending.delete(msgId);
        waiter.resolve(validEncoded ?? latest);
      }
    });
  });

  function requestSnapshot(): Promise<string> {
    if (stopped || !sim) return Promise.resolve(latest);
    if (pending.size >= MAX_PENDING_EXPORTS) return Promise.resolve(latest);
    const id = nextId++;
    return new Promise<string>((resolve) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        resolve(latest);
      }, EXPORT_TIMEOUT_MS);
      pending.set(id, { resolve, timer });
      try {
        sim.send({ v: 1, type: 'exportCrashReplay', id });
      } catch {
        clearTimeout(timer);
        pending.delete(id);
        resolve(latest);
      }
    });
  }

  if (allowCollectorAttach) {
    safeCall(() =>
      app.hub?.setCrashReplayProvider?.(() => (latest.length > 0 ? latest : undefined)),
    );
  }

  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  if (allowCollectorAttach && sim) {
    refreshTimer = setInterval(() => {
      if (stopped || doc?.visibilityState === 'hidden') return;
      void requestSnapshot();
    }, refreshMs);
  }

  const copyText =
    safeOpts.copyText ??
    (async (text: string) => {
      await globalThis.navigator?.clipboard?.writeText(text);
    });

  const onKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      ke.isComposing ||
      ke.keyCode === 229 ||
      !ke.shiftKey ||
      !ke.altKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (isCleanViewActive(doc) || hasModalOrAriaDialogOpen(doc)) return;
    if (typeof ke.composedPath === 'function') {
      try {
        const path = ke.composedPath();
        if (Array.isArray(path)) {
          for (let i = 0; i < path.length; i++) {
            if (isEditableKeyTarget(path[i] ?? null)) return;
          }
        }
      } catch {
        // Ignore composedPath failures on synthetic events.
      }
    }
    if (isEditableKeyTarget(ke.target) || isEditableKeyTarget(doc?.activeElement ?? null)) return;
    const keyLower = typeof ke.key === 'string' ? ke.key.toLowerCase() : '';
    if (ke.code !== 'KeyR' && keyLower !== 'r') return;
    ke.preventDefault?.();
    void requestSnapshot().then(async (encoded) => {
      if (stopped || !encoded) return;
      try {
        await copyText(encoded);
        safeCall(() => obs.event('crash-replay.copied', { bytes: encoded.length }));
      } catch {
        // Clipboard permission denied; trace remains available via __arcwardExportCrashReplay.
      }
    });
  };
  safeCall(() => target?.addEventListener?.('keydown', onKeyDown));

  const g = globalThis as { __arcwardExportCrashReplay?: () => Promise<string> };
  const prevGlobal = g.__arcwardExportCrashReplay;
  g.__arcwardExportCrashReplay = requestSnapshot;

  return {
    get latest() {
      return latest;
    },
    exportNow: requestSnapshot,
    stop() {
      if (stopped) return;
      stopped = true;
      if (refreshTimer !== undefined) {
        clearInterval(refreshTimer);
        refreshTimer = undefined;
      }
      safeCall(() => target?.removeEventListener?.('keydown', onKeyDown));
      safeCall(offSim);
      for (const [, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.resolve(latest);
      }
      pending.clear();
      if (allowCollectorAttach) {
        safeCall(() => app.hub?.setCrashReplayProvider?.(null));
      }
      if (g.__arcwardExportCrashReplay === requestSnapshot) {
        if (prevGlobal === undefined) delete g.__arcwardExportCrashReplay;
        else g.__arcwardExportCrashReplay = prevGlobal;
      }
    },
  };
}
