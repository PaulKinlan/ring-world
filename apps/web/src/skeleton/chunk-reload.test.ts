import { flushObs, initObs, stopObs } from '@arcward/obs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_STORAGE_KEY,
  type ChunkReloadStorage,
  installBootChunkReloadHandler,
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
});
