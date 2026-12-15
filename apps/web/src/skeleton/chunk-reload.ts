// Guarded once-per-60s reload recovery for stale Vite chunk errors after atomic deploys (#5516).
// Emits `app.stale_chunk_reload` via `@arcward/obs`, stores a bounded `sessionStorage` cooldown
// timestamp (`arcward:chunk-reload-ts`), and installs early `main.ts` chunk recovery safely.
import { obs } from '@arcward/obs';
import type { StaleChunkRecoveryHandle } from './stale-chunk.ts';

export const CHUNK_RELOAD_STORAGE_KEY = 'arcward:chunk-reload-ts';
export const CHUNK_RELOAD_COOLDOWN_MS = 60_000;

type ChunkReloadOutcome = 'reloaded' | 'cooldown' | 'offline';

export interface ChunkReloadStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface GuardedChunkReloadOptions {
  readonly source?: string;
  readonly chunk?: string;
  readonly isOnline?: () => boolean;
  readonly storage?: ChunkReloadStorage | null;
  readonly now?: () => number;
  readonly cooldownMs?: number;
  readonly onReload?: () => void;
}

function defaultOnlineCheck(): boolean {
  try {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return false;
  } catch {
    // Treat inaccessible navigator as online.
  }
  return true;
}

function defaultSessionStorage(): ChunkReloadStorage | null {
  try {
    if (typeof window !== 'undefined' && window.sessionStorage) {
      return window.sessionStorage;
    }
  } catch {
    // Restricted contexts throw on sessionStorage access.
  }
  return null;
}

function defaultReload(): void {
  try {
    if (typeof window !== 'undefined' && typeof window.location?.reload === 'function') {
      window.location.reload();
    }
  } catch {
    // Ignore reload failures in restricted hosts/tests.
  }
}

/**
 * Performs at most one automatic reload per cooldown window (`60 s`) when online and a stale
 * dynamic import chunk fails after an atomic deploy. Fails closed (`'cooldown'`) if `sessionStorage`
 * is inaccessible so broken deploys or restricted iframes can never infinite-reload.
 */
export function tryGuardedStaleChunkReload(
  opts: GuardedChunkReloadOptions = {},
): ChunkReloadOutcome {
  const isOnline = opts.isOnline ?? defaultOnlineCheck;
  if (!isOnline()) return 'offline';

  const storage = opts.storage !== undefined ? opts.storage : defaultSessionStorage();
  if (!storage) return 'cooldown';

  const nowFn = opts.now ?? Date.now;
  const nowMs = nowFn();
  const cooldownMs = Math.max(1, opts.cooldownMs ?? CHUNK_RELOAD_COOLDOWN_MS);

  try {
    const raw = storage.getItem(CHUNK_RELOAD_STORAGE_KEY);
    if (raw !== null) {
      const lastTs = Number(raw);
      if (Number.isFinite(lastTs) && nowMs >= lastTs && nowMs - lastTs < cooldownMs) {
        return 'cooldown';
      }
    }
    storage.setItem(CHUNK_RELOAD_STORAGE_KEY, String(nowMs));
  } catch {
    // Fail closed so inaccessible storage can never cause a reload loop.
    return 'cooldown';
  }

  const source = opts.source ?? 'dynamic-import';
  try {
    obs.event('app.stale_chunk_reload', opts.chunk ? { source, chunk: opts.chunk } : { source });
  } catch {
    // Isolate telemetry failures from reload recovery.
  }

  const reload = opts.onReload ?? defaultReload;
  reload();
  return 'reloaded';
}

export type ActiveStaleChunkReporter = (
  err: unknown,
  source?: string,
  fromPreloadEvent?: boolean,
) => boolean;

let activeReporter: ActiveStaleChunkReporter | null = null;
let bootHandle: StaleChunkRecoveryHandle | null = null;

const BOOT_DYNAMIC_IMPORT_RE =
  /failed to fetch dynamically imported module|error loading dynamically imported module|importing a module script failed|unable to preload css for|failed to load module script/i;
const BOOT_CHUNK_FILE_RE = /\/assets\/([A-Za-z0-9._-]+\.(?:m?js|css))\b/i;

/** Registers or clears the active `stale-chunk.ts` error reporter without eager bundling. */
export function registerActiveStaleChunkReporter(reporter: ActiveStaleChunkReporter | null): void {
  activeReporter = reporter;
}

/** Dispatches a lazy-import error to the active `stale-chunk.ts` reporter when mounted. */
export function dispatchRegisteredStaleChunk(
  err: unknown,
  source?: string,
  fromPreloadEvent = false,
): boolean {
  return activeReporter ? activeReporter(err, source, fromPreloadEvent) : false;
}

/** True when an active `stale-chunk.ts` reporter is currently installed. */
export function hasActiveStaleChunkReporter(): boolean {
  return activeReporter !== null;
}

function bootErrorText(err: unknown): string {
  if (typeof err === 'string') return err;
  if (!err || typeof err !== 'object') return '';
  const r = err as { error?: { message?: unknown }; message?: unknown; filename?: unknown };
  return (
    (typeof r.message === 'string' && r.message) ||
    (typeof r.error?.message === 'string' && r.error.message) ||
    (typeof r.filename === 'string' ? r.filename : '')
  );
}

/**
 * Installs early `vite:preloadError`, `unhandledrejection`, and `error` (`ErrorEvent`) chunk
 * recovery at entry (`main.ts`) with once-per-60s guarded auto-reload enabled while keeping
 * `stale-chunk.ts` DOM/UI recovery off the tick-0 bundle (`#6403`).
 */
export function installBootChunkReloadHandler(): StaleChunkRecoveryHandle | null {
  if (typeof window === 'undefined') return null;
  if (bootHandle) return bootHandle;

  let stopped = false;
  let interceptedCount = 0;
  let hydrated: StaleChunkRecoveryHandle | null = null;
  let hydrateP: Promise<StaleChunkRecoveryHandle | null> | null = null;

  const hydrate = (): Promise<StaleChunkRecoveryHandle | null> => {
    if (!hydrateP) {
      hydrateP = import('./boot-deferred.ts').then(
        (m) => {
          if (stopped) return null;
          if (!hydrated) {
            hydrated = m.installStaleChunkRecovery({ autoReload: true, isBootFallback: true });
          }
          return hydrated;
        },
        () => null,
      );
    }
    return hydrateP;
  };

  const handleError = (err: unknown, source = 'dynamic-import', fromPreload = false): boolean => {
    if (stopped) return false;
    if (hydrated) return hydrated.handleError(err, source, fromPreload);
    if (activeReporter) return activeReporter(err, source, fromPreload);
    if (!defaultOnlineCheck()) return false;
    const msg = bootErrorText(err);
    if (!fromPreload && !BOOT_DYNAMIC_IMPORT_RE.test(msg)) return false;

    interceptedCount++;
    const chunk = BOOT_CHUNK_FILE_RE.exec(msg)?.[1];
    if (tryGuardedStaleChunkReload({ source, ...(chunk ? { chunk } : {}) }) === 'reloaded')
      return true;
    void hydrate().then((h) => h?.handleError(err, source, fromPreload));
    return true;
  };

  const onPreload = (ev: Event): void => {
    if (activeReporter) return;
    const e = ev as Event & { payload?: unknown; detail?: unknown };
    handleError(
      'payload' in e ? e.payload : 'detail' in e ? e.detail : undefined,
      'vite-preload',
      true,
    );
  };
  const onRej = (ev: Event): void => {
    if (
      !activeReporter &&
      handleError((ev as PromiseRejectionEvent).reason, 'unhandledrejection', false)
    ) {
      ev.preventDefault();
    }
  };
  const onErr = (ev: Event): void => {
    if (activeReporter) return;
    const e = ev as Event & { error?: unknown; message?: unknown };
    if (
      (e.error !== undefined || (typeof e.message === 'string' && e.message.length > 0)) &&
      handleError(e, 'window-error', false)
    ) {
      ev.preventDefault?.();
    }
  };

  const listeners: readonly [string, (ev: Event) => void][] = [
    ['vite:preloadError', onPreload],
    ['unhandledrejection', onRej],
    ['error', onErr],
  ];
  for (const [ev, fn] of listeners) window.addEventListener?.(ev, fn);

  bootHandle = {
    handleError,
    get interceptedCount() {
      return hydrated ? hydrated.interceptedCount : interceptedCount;
    },
    get reported() {
      return hydrated ? hydrated.reported : false;
    },
    stop() {
      if (stopped) return;
      stopped = true;
      for (const [ev, fn] of listeners) {
        try {
          window.removeEventListener?.(ev, fn);
        } catch {
          // Ignore teardown errors.
        }
      }
      hydrated?.stop();
      hydrated = null;
      if (bootHandle === this) bootHandle = null;
    },
  };
  return bootHandle;
}
