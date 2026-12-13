// Guarded once-per-60s reload recovery for stale Vite chunk errors after atomic deploys (#5516).
// Emits `app.stale_chunk_reload` via `@arcward/obs`, stores a bounded `sessionStorage` cooldown
// timestamp (`arcward:chunk-reload-ts`), and installs early `main.ts` chunk recovery safely.
import { obs } from '@arcward/obs';
import { installStaleChunkRecovery, type StaleChunkRecoveryHandle } from './stale-chunk.ts';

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

let bootHandle: StaleChunkRecoveryHandle | null = null;

/**
 * Installs early `vite:preloadError`, `unhandledrejection`, and `error` (`ErrorEvent`) chunk
 * recovery at entry (`main.ts`) with once-per-60s guarded auto-reload enabled. Safe to call
 * repeatedly or alongside `wire.ts`.
 */
export function installBootChunkReloadHandler(): StaleChunkRecoveryHandle | null {
  if (typeof window === 'undefined') return null;
  if (bootHandle) return bootHandle;
  bootHandle = installStaleChunkRecovery({
    autoReload: true,
    isBootFallback: true,
  });
  return bootHandle;
}
