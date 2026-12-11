// Unit tests for OPFS FileSystemSyncAccessHandle worker binary tile cache (Refs #4797 Slice 2).
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatTileCacheKey,
  isOpfsSyncAccessSupported,
  type OpfsDirectoryHandleLike,
  openOpfsTileCache,
  type SyncAccessHandleLike,
  type TileCacheKey,
} from './opfs-tile-cache.ts';

class MemorySyncFile {
  bytes = new Uint8Array(0);
  locked = false;
  flushes = 0;
  throwOnWrite = false;

  openHandle(): SyncAccessHandleLike {
    if (this.locked) {
      throw new DOMException('File is locked by another handle', 'NoModificationAllowedError');
    }
    this.locked = true;
    let closed = false;
    const file = this;
    const ensureOpen = () => {
      if (closed) throw new DOMException('Handle closed', 'InvalidStateError');
    };
    return {
      getSize(): number {
        ensureOpen();
        return file.bytes.byteLength;
      },
      read(buffer: ArrayBufferView, options?: { at?: number }): number {
        ensureOpen();
        const at = options?.at ?? 0;
        if (at >= file.bytes.byteLength) return 0;
        const dst = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const len = Math.min(dst.byteLength, file.bytes.byteLength - at);
        dst.set(file.bytes.subarray(at, at + len));
        return len;
      },
      write(buffer: ArrayBufferView, options?: { at?: number }): number {
        ensureOpen();
        if (file.throwOnWrite) {
          throw new DOMException('Quota exceeded', 'QuotaExceededError');
        }
        const at = options?.at ?? 0;
        const src = new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
        const end = at + src.byteLength;
        if (end > file.bytes.byteLength) {
          const grown = new Uint8Array(end);
          grown.set(file.bytes);
          file.bytes = grown;
        }
        file.bytes.set(src, at);
        return src.byteLength;
      },
      truncate(newSize: number): void {
        ensureOpen();
        const next = new Uint8Array(newSize);
        next.set(file.bytes.subarray(0, Math.min(newSize, file.bytes.byteLength)));
        file.bytes = next;
      },
      flush(): void {
        ensureOpen();
        file.flushes++;
      },
      close(): void {
        if (closed) return;
        closed = true;
        file.locked = false;
      },
    };
  }
}

function makeFakeOpfs(opts?: { omitSyncAccess?: boolean; rejectDirectory?: Error }) {
  const dirs = new Map<string, Map<string, MemorySyncFile>>();
  const getDirectory = async (): Promise<OpfsDirectoryHandleLike> => {
    if (opts?.rejectDirectory) throw opts.rejectDirectory;
    return {
      async getDirectoryHandle(name: string) {
        let bucket = dirs.get(name);
        if (!bucket) {
          bucket = new Map();
          dirs.set(name, bucket);
        }
        const b = bucket;
        return {
          async getDirectoryHandle() {
            throw new Error('nested dirs unused');
          },
          async getFileHandle(fileName: string) {
            let mem = b.get(fileName);
            if (!mem) {
              mem = new MemorySyncFile();
              b.set(fileName, mem);
            }
            const target = mem;
            if (opts?.omitSyncAccess) {
              return {};
            }
            return {
              async createSyncAccessHandle() {
                return target.openHandle();
              },
            };
          },
        };
      },
      async getFileHandle() {
        throw new Error('root file unused');
      },
    };
  };
  return { getDirectory, dirs };
}

function tileKey(overrides: Partial<TileCacheKey> = {}): TileCacheKey {
  return {
    generatorId: 'ring-v1',
    ringHash: 'a9f03c12e4b8',
    version: 7,
    lod: 4,
    tx: 12,
    tz: -3,
    ...overrides,
  };
}

function payloadOf(seed: number, length: number): Uint8Array {
  const out = new Uint8Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = (seed * 31 + i * 17) & 0xff;
  }
  return out;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OPFS FileSystemSyncAccessHandle worker binary tile cache (#4797)', () => {
  it('formats deterministic canonical keys and rejects invalid or oversized fields', () => {
    expect(formatTileCacheKey(tileKey())).toBe('ring-v1|a9f03c12e4b8|v7|L4|12|-3');
    expect(formatTileCacheKey(tileKey({ tx: -0, tz: -0 }))).toBe('ring-v1|a9f03c12e4b8|v7|L4|0|0');
    expect(formatTileCacheKey(tileKey({ generatorId: '../escape' }))).toBeNull();
    expect(formatTileCacheKey(tileKey({ ringHash: 'bad/hash' }))).toBeNull();
    expect(formatTileCacheKey(tileKey({ lod: -1 }))).toBeNull();
    expect(formatTileCacheKey(tileKey({ lod: 1.5 }))).toBeNull();
    expect(formatTileCacheKey(tileKey({ tx: Number.NaN }))).toBeNull();
    expect(formatTileCacheKey(tileKey({ version: -1 }))).toBeNull();
  });

  it('persists binary tiles across worker restarts, preserves exact bytes, and isolates copies', async () => {
    const fake = makeFakeOpfs();
    const cache1 = await openOpfsTileCache({
      version: 7,
      slotBytes: 4096,
      maxBytes: 4096 * 4,
      getDirectory: fake.getDirectory,
    });
    expect(cache1.available).toBe(true);
    expect(cache1.backend).toBe('opfs-sync');
    expect(cache1.maxEntries).toBe(4);
    expect(cache1.maxPayloadBytes).toBe(4096 - 160);

    const k1 = tileKey({ tx: 1, tz: 2 });
    const k2 = tileKey({ tx: 3, tz: -4, lod: 8 });
    const p1 = payloadOf(1, 1024);
    const p2 = payloadOf(2, 2048);

    expect(cache1.get(k1)).toBeNull();
    expect(cache1.put(k1, p1)).toBe(true);
    expect(cache1.put(k2, p2)).toBe(true);
    expect(cache1.has(k1)).toBe(true);

    // Mutating returned bytes must not corrupt stored bytes.
    const read1 = cache1.get(k1);
    expect(read1).toEqual(p1);
    if (read1) read1[0] = (read1[0] ?? 0) ^ 0xff;
    expect(cache1.get(k1)).toEqual(p1);

    // Reject oversized payloads without corrupting existing entries.
    expect(cache1.put(tileKey({ tx: 99 }), new Uint8Array(cache1.maxPayloadBytes + 1))).toBe(false);
    expect(cache1.stats().entries).toBe(2);

    // Overwriting an existing key updates bytes & usedBytes in place without growing entry count.
    const p1Updated = payloadOf(77, 512);
    expect(cache1.put(k1, p1Updated)).toBe(true);
    expect(cache1.stats().entries).toBe(2);
    expect(cache1.stats().usedBytes).toBe(512 + 2048);
    expect(cache1.get(k1)).toEqual(p1Updated);
    expect(cache1.put(k1, p1)).toBe(true);
    cache1.flush();

    cache1.close();

    // Reopen fresh worker handle against the same OPFS file -> exact persisted hit.
    const cache2 = await openOpfsTileCache({
      version: 7,
      slotBytes: 4096,
      maxBytes: 4096 * 4,
      getDirectory: fake.getDirectory,
    });
    expect(cache2.available).toBe(true);
    expect(cache2.stats().entries).toBe(2);
    expect(cache2.get(k1)).toEqual(p1);
    expect(cache2.get(k2)).toEqual(p2);
    expect(cache2.delete(k1)).toBe(true);
    expect(cache2.get(k1)).toBeNull();
    expect(cache2.stats().entries).toBe(1);
    cache2.clear();
    expect(cache2.stats().entries).toBe(0);
    expect(cache2.stats().usedBytes).toBe(0);
    expect(cache2.get(k2)).toBeNull();
    cache2.close();
  });

  it('enforces bounded LRU eviction including recency updates persisted across restarts', async () => {
    const fake = makeFakeOpfs();
    const cache1 = await openOpfsTileCache({
      version: 3,
      slotBytes: 1024,
      maxBytes: 1024 * 3,
      getDirectory: fake.getDirectory,
    });

    const kA = tileKey({ version: 3, tx: 1 });
    const kB = tileKey({ version: 3, tx: 2 });
    const kC = tileKey({ version: 3, tx: 3 });
    const kD = tileKey({ version: 3, tx: 4 });

    expect(cache1.put(kA, payloadOf(10, 200))).toBe(true);
    expect(cache1.put(kB, payloadOf(20, 200))).toBe(true);
    expect(cache1.put(kC, payloadOf(30, 200))).toBe(true);
    // Touch kA so kB becomes the least-recently-used entry.
    expect(cache1.get(kA)).toEqual(payloadOf(10, 200));
    cache1.close();

    // Reopen and insert kD -> must evict kB (not kA!).
    const cache2 = await openOpfsTileCache({
      version: 3,
      slotBytes: 1024,
      maxBytes: 1024 * 3,
      getDirectory: fake.getDirectory,
    });
    expect(cache2.put(kD, payloadOf(40, 200))).toBe(true);
    expect(cache2.stats().entries).toBe(3);
    expect(cache2.stats().evictions).toBe(1);
    expect(cache2.has(kB)).toBe(false);
    expect(cache2.get(kA)).toEqual(payloadOf(10, 200));
    expect(cache2.get(kC)).toEqual(payloadOf(30, 200));
    expect(cache2.get(kD)).toEqual(payloadOf(40, 200));
    cache2.close();
  });

  it('evicts stale data automatically on version mismatch and detects payload corruption via CRC32', async () => {
    const fake = makeFakeOpfs();
    const v1 = await openOpfsTileCache({
      version: 1,
      slotBytes: 1024,
      maxBytes: 1024 * 4,
      getDirectory: fake.getDirectory,
    });
    const kV1 = tileKey({ version: 1, tx: 5 });
    expect(v1.put(kV1, payloadOf(5, 256))).toBe(true);
    // Mismatched key.version is ignored on get/put.
    expect(v1.get(tileKey({ version: 2, tx: 5 }))).toBeNull();
    expect(v1.put(tileKey({ version: 2, tx: 5 }), payloadOf(6, 256))).toBe(false);
    v1.close();

    // Opening with version: 2 automatically wipes stale v1 data.
    const v2 = await openOpfsTileCache({
      version: 2,
      slotBytes: 1024,
      maxBytes: 1024 * 4,
      getDirectory: fake.getDirectory,
    });
    expect(v2.stats().entries).toBe(0);
    expect(v2.stats().versionEvictions).toBe(1);
    const kV2 = tileKey({ version: 2, tx: 5 });
    const good = payloadOf(9, 256);
    expect(v2.put(kV2, good)).toBe(true);

    // Flip one payload byte directly in the backing file -> CRC32 must catch & evict it.
    const file = fake.dirs.get('arcward-tile-cache')?.get('tiles-s0.bin');
    expect(file).toBeDefined();
    if (file) {
      const idx = 64 + 160 + 10;
      file.bytes[idx] = (file.bytes[idx] ?? 0) ^ 0x80;
    }
    expect(v2.get(kV2)).toBeNull();
    expect(v2.stats().corruptions).toBe(1);
    expect(v2.stats().entries).toBe(0);
    v2.close();
  });

  it('degrades gracefully to a zero-throw no-op handle when OPFS, SyncAccessHandle, locks, or quota fail', async () => {
    expect(isOpfsSyncAccessSupported()).toBe(false);
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => ({}) } });
    vi.stubGlobal('FileSystemFileHandle', {
      prototype: { createSyncAccessHandle: async () => ({}) },
    });
    expect(isOpfsSyncAccessSupported()).toBe(true);
    vi.unstubAllGlobals();

    // 1. Node / missing navigator.storage.getDirectory
    const noStorage = await openOpfsTileCache({ version: 1 });
    expect(noStorage.available).toBe(false);
    expect(noStorage.backend).toBe('none');
    expect(noStorage.get(tileKey({ version: 1 }))).toBeNull();
    expect(noStorage.put(tileKey({ version: 1 }), payloadOf(1, 32))).toBe(false);
    noStorage.flush();
    noStorage.clear();
    noStorage.close();

    // 2. Main thread / browser without createSyncAccessHandle
    const noSync = makeFakeOpfs({ omitSyncAccess: true });
    const mainThread = await openOpfsTileCache({ version: 1, getDirectory: noSync.getDirectory });
    expect(mainThread.available).toBe(false);
    expect(mainThread.backend).toBe('none');

    // 3. Private browsing SecurityError
    const secErr = makeFakeOpfs({
      rejectDirectory: new DOMException('OPFS disabled in private mode', 'SecurityError'),
    });
    const privateMode = await openOpfsTileCache({ version: 1, getDirectory: secErr.getDirectory });
    expect(privateMode.available).toBe(false);
    expect(privateMode.backend).toBe('none');

    // 4. Exclusive lock contention (`NoModificationAllowedError`) falls back cleanly; separate shard succeeds
    const shared = makeFakeOpfs();
    const w0 = await openOpfsTileCache({
      version: 1,
      shardId: 0,
      slotBytes: 1024,
      maxBytes: 2048,
      getDirectory: shared.getDirectory,
    });
    const w0Contended = await openOpfsTileCache({
      version: 1,
      shardId: 0,
      slotBytes: 1024,
      maxBytes: 2048,
      getDirectory: shared.getDirectory,
    });
    const w1 = await openOpfsTileCache({
      version: 1,
      shardId: 1,
      slotBytes: 1024,
      maxBytes: 2048,
      getDirectory: shared.getDirectory,
    });
    expect(w0.available).toBe(true);
    expect(w0Contended.available).toBe(false);
    expect(w1.available).toBe(true);

    // 5. QuotaExceededError during write fails softly without throwing
    const shard0File = shared.dirs.get('arcward-tile-cache')?.get('tiles-s0.bin');
    if (shard0File) shard0File.throwOnWrite = true;
    expect(w0.put(tileKey({ version: 1 }), payloadOf(3, 64))).toBe(false);
    expect(w0.stats().writeErrors).toBeGreaterThanOrEqual(1);
    if (shard0File) shard0File.throwOnWrite = false;

    w0.close();
    w1.close();
  });

  it('adds zero cold-boot main-thread cost (never imported by main, app, skeleton, or flags)', () => {
    const coldBootSources = import.meta.glob<string>(
      ['../main.ts', '../app.ts', '../skeleton/*.ts', '../flags/*.ts', '!**/*.test.ts'],
      { query: '?raw', import: 'default', eager: true },
    );
    const paths = Object.keys(coldBootSources);
    expect(paths.length).toBeGreaterThan(10);
    for (const filePath of paths) {
      const src = coldBootSources[filePath] ?? '';
      expect(src).not.toMatch(/opfs-tile-cache/);
    }
  });
});
