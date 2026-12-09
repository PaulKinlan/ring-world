// Lazy runtime for `?flags=crash-replay` (task sim-crash-replay, #181).
// Split out of `apps/web/src/flags/crash-replay.ts` so the cold-boot `wire` bundle stays lean.
import { obs } from '@arcward/obs';
import type { App } from '../app.ts';
import { hasOpenModalDialog, isEditableKeyTarget } from '../keyboard-guards.ts';

/** How often (ms) dev/preview sessions refresh the cached replay snapshot for instant error capture. */
export const CRASH_REPLAY_REFRESH_MS = 5000;
const EXPORT_TIMEOUT_MS = 3000;

/** True only on local dev or Cloudflare `*.workers.dev` preview hosts (never `arcward.app` prod). */
export function isDevOrPreviewHost(hostname: string | undefined, dev: boolean): boolean {
  if (dev) return true;
  if (!hostname) return false;
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname.endsWith('.workers.dev');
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
    refreshMs?: number;
    copyText?: (text: string) => Promise<void>;
  } = {},
): CrashReplayController {
  const sim = app.sim;
  const host = opts.hostname ?? globalThis.location?.hostname;
  const allowCollectorAttach = isDevOrPreviewHost(host, app.dev) && app.hub.telemetry;
  const target = opts.target ?? globalThis;
  const refreshMs =
    opts.refreshMs !== undefined && Number.isFinite(opts.refreshMs) && opts.refreshMs >= 250
      ? opts.refreshMs
      : CRASH_REPLAY_REFRESH_MS;

  let stopped = false;
  let nextId = 1;
  let latest = '';
  const pending = new Map<
    number,
    { resolve: (encoded: string) => void; timer: ReturnType<typeof setTimeout> }
  >();

  const offSim = sim?.on('crashReplay', (msg) => {
    if (stopped) return;
    if (typeof msg.encoded === 'string' && msg.encoded.length > 0) {
      latest = msg.encoded;
    }
    const waiter = pending.get(msg.id);
    if (waiter) {
      clearTimeout(waiter.timer);
      pending.delete(msg.id);
      waiter.resolve(msg.encoded);
    }
  });

  function requestSnapshot(): Promise<string> {
    if (stopped || !sim) return Promise.resolve(latest);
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
    app.hub.setCrashReplayProvider(() => (latest.length > 0 ? latest : undefined));
  }

  let refreshTimer: ReturnType<typeof setInterval> | undefined;
  if (allowCollectorAttach && sim) {
    refreshTimer = setInterval(() => {
      if (!stopped) void requestSnapshot();
    }, refreshMs);
  }

  const copyText =
    opts.copyText ??
    (async (text: string) => {
      await globalThis.navigator?.clipboard?.writeText(text);
    });

  const onKeyDown = (ev: Event) => {
    if (stopped) return;
    const ke = ev as KeyboardEvent;
    if (
      ke.defaultPrevented ||
      ke.repeat ||
      !ke.shiftKey ||
      !ke.altKey ||
      ke.ctrlKey ||
      ke.metaKey
    ) {
      return;
    }
    if (hasOpenModalDialog() || isEditableKeyTarget(ke.target)) return;
    if (ke.code !== 'KeyR' && ke.key.toLowerCase() !== 'r') return;
    ke.preventDefault?.();
    void requestSnapshot().then(async (encoded) => {
      if (stopped || !encoded) return;
      try {
        await copyText(encoded);
        obs.event('crash-replay.copied', { bytes: encoded.length });
      } catch {
        // Clipboard permission denied; trace remains available via __arcwardExportCrashReplay.
      }
    });
  };
  target.addEventListener('keydown', onKeyDown);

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
      target.removeEventListener('keydown', onKeyDown);
      offSim?.();
      for (const [, waiter] of pending) {
        clearTimeout(waiter.timer);
        waiter.resolve(latest);
      }
      pending.clear();
      if (allowCollectorAttach) {
        app.hub.setCrashReplayProvider(null);
      }
      if (g.__arcwardExportCrashReplay === requestSnapshot) {
        if (prevGlobal === undefined) delete g.__arcwardExportCrashReplay;
        else g.__arcwardExportCrashReplay = prevGlobal;
      }
    },
  };
}
