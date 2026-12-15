import { flushObs, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  type ChunkReloadStorage,
  dispatchRegisteredStaleChunk,
  installBootChunkReloadHandler,
  registerActiveStaleChunkReporter,
  tryGuardedStaleChunkReload,
} from './chunk-reload.ts';

function makeMemoryStorage(): ChunkReloadStorage & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe('guarded stale-chunk reload (#5516)', () => {
  afterEach(() => {
    stopObs();
  });

  it('reloads once when online, emits app.stale_chunk_reload, and suppresses repeat reloads within 60 s', () => {
    const records: Array<{ k: string; n?: string; d?: Record<string, unknown> }> = [];
    initObs({
      thread: 'main',
      dev: true,
      port: {
        postMessage(batch: {
          records?: Array<{ k: string; n?: string; d?: Record<string, unknown> }>;
        }) {
          for (const r of batch?.records ?? []) records.push(r);
        },
      } as unknown as MessagePort,
    });

    const storage = makeMemoryStorage();
    const onReload = vi.fn();
    let nowMs = 1_700_000_000_000;

    expect(
      tryGuardedStaleChunkReload({
        source: 'vite-preload',
        chunk: 'offer-C92aB123.js',
        isOnline: () => true,
        storage,
        now: () => nowMs,
        onReload,
      }),
    ).toBe('reloaded');
    expect(onReload).toHaveBeenCalledTimes(1);
    expect(storage.map.get(CHUNK_RELOAD_STORAGE_KEY)).toBe(String(nowMs));

    // Repeated stale chunk inside 60 s cooldown must NOT loop.
    nowMs += CHUNK_RELOAD_COOLDOWN_MS - 1;
    expect(
      tryGuardedStaleChunkReload({
        source: 'lazy-flag',
        chunk: 'stings-AbCdEf12.js',
        isOnline: () => true,
        storage,
        now: () => nowMs,
        onReload,
      }),
    ).toBe('cooldown');
    expect(onReload).toHaveBeenCalledTimes(1);

    // Once the 60 s window elapses, another deploy mismatch can reload once again.
    nowMs += 1;
    expect(
      tryGuardedStaleChunkReload({
        source: 'unhandledrejection',
        chunk: 'boot-1234abcd.js',
        isOnline: () => true,
        storage,
        now: () => nowMs,
        onReload,
      }),
    ).toBe('reloaded');
    expect(onReload).toHaveBeenCalledTimes(2);

    flushObs();
    const events = records.filter((r) => r.k === 'event' && r.n === 'app.stale_chunk_reload');
    expect(events).toHaveLength(2);
    expect(events[0]?.d).toEqual({ source: 'vite-preload', chunk: 'offer-C92aB123.js' });
    expect(events[1]?.d).toEqual({ source: 'unhandledrejection', chunk: 'boot-1234abcd.js' });
  });

  it('never reloads when offline and never touches sessionStorage', () => {
    const storage = makeMemoryStorage();
    const onReload = vi.fn();
    expect(
      tryGuardedStaleChunkReload({
        source: 'vite-preload',
        chunk: 'boot-off1ine0.js',
        isOnline: () => false,
        storage,
        onReload,
      }),
    ).toBe('offline');
    expect(onReload).not.toHaveBeenCalled();
    expect(storage.map.size).toBe(0);
  });

  it('fails closed without reload loops when sessionStorage throws or is unavailable', () => {
    const onReload = vi.fn();
    const brokenStorage: ChunkReloadStorage = {
      getItem: () => {
        throw new Error('SecurityError');
      },
      setItem: () => {
        throw new Error('SecurityError');
      },
    };
    expect(
      tryGuardedStaleChunkReload({
        isOnline: () => true,
        storage: brokenStorage,
        onReload,
      }),
    ).toBe('cooldown');
    expect(
      tryGuardedStaleChunkReload({
        isOnline: () => true,
        storage: null,
        onReload,
      }),
    ).toBe('cooldown');
    expect(onReload).not.toHaveBeenCalled();
  });

  it('installBootChunkReloadHandler safely no-ops in non-window Node contexts', () => {
    expect(installBootChunkReloadHandler()).toBeNull();
  });

  it('dispatches active reporter hooks and handles tick-0 window preload/import failures (#6403)', () => {
    const forwarded: Array<{ err: unknown; source?: string; fromPreload?: boolean }> = [];
    registerActiveStaleChunkReporter((err, source, fromPreload) => {
      forwarded.push({ err, source, fromPreload });
      return true;
    });
    try {
      expect(dispatchRegisteredStaleChunk(new Error('chunk missing'), 'lazy-flag', false)).toBe(
        true,
      );
      expect(forwarded).toHaveLength(1);
    } finally {
      registerActiveStaleChunkReporter(null);
    }
    expect(dispatchRegisteredStaleChunk(new Error('chunk missing'), 'lazy-flag')).toBe(false);

    const listeners = new Map<string, Set<(ev: Event) => void>>();
    const storage = new Map<string, string>();
    const reloadSpy = vi.fn();
    vi.stubGlobal('window', {
      sessionStorage: {
        getItem: (k: string) => storage.get(k) ?? null,
        setItem: (k: string, v: string) => {
          storage.set(k, v);
        },
      },
      location: { reload: reloadSpy },
      addEventListener: (type: string, fn: (ev: Event) => void) => {
        const set = listeners.get(type) ?? new Set();
        set.add(fn);
        listeners.set(type, set);
      },
      removeEventListener: (type: string, fn: (ev: Event) => void) => {
        listeners.get(type)?.delete(fn);
      },
    });
    try {
      const handle = installBootChunkReloadHandler();
      expect(handle).not.toBeNull();
      const err = new TypeError(
        'Failed to fetch dynamically imported module: https://arcward.app/assets/boot-features-abc123.js',
      );
      for (const fn of listeners.get('vite:preloadError') ?? []) {
        fn({ type: 'vite:preloadError', payload: err } as unknown as Event);
      }
      expect(reloadSpy).toHaveBeenCalledTimes(1);
      expect(handle?.interceptedCount).toBe(1);
      handle?.stop();
      expect(listeners.get('vite:preloadError')?.size ?? 0).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
