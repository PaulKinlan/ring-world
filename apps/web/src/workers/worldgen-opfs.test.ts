// Unit tests for worker OPFS tile cache wiring (`worldgen-opfs.ts` & `worldgen-boot.ts`, #5377 Phase A.5).
import {
  type GenJob,
  type GenResult,
  type MainToGen,
  PROTOCOL_VERSION,
  type TileData,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { JobPool, listen, type PortLike, serveJobs } from '@arcward/transport';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpfsDirectoryHandleLike, SyncAccessHandleLike } from './opfs-tile-cache.ts';
import {
  buildWorldgenTileCacheKey,
  computeGeneratorCacheVersion,
  decodeTileDataBinary,
  encodeTileDataBinary,
  toSafeOpfsToken,
  withWorldgenOpfsScope,
} from './worldgen-opfs.ts';

function makeFakeOpfs() {
  const dirs = new Map<string, Map<string, Uint8Array>>();
  const locked = new Set<string>();
  const getDirectory = async (): Promise<OpfsDirectoryHandleLike> => ({
    async getDirectoryHandle(name: string) {
      let bucket = dirs.get(name);
      if (!bucket) {
        bucket = new Map();
        dirs.set(name, bucket);
      }
      return {
        async getDirectoryHandle() {
          throw new Error('nested dirs unused');
        },
        async getFileHandle(fileName: string) {
          const lockKey = `${name}/${fileName}`;
          let fileBytes = bucket.get(fileName) ?? new Uint8Array(0);
          return {
            async createSyncAccessHandle(): Promise<SyncAccessHandleLike> {
              if (locked.has(lockKey)) {
                throw new DOMException('locked', 'NoModificationAllowedError');
              }
              locked.add(lockKey);
              let closed = false;
              return {
                getSize: () => fileBytes.byteLength,
                read(buf, opts) {
                  const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
                  const at = opts?.at ?? 0;
                  const len = Math.max(0, Math.min(view.byteLength, fileBytes.byteLength - at));
                  view.set(fileBytes.subarray(at, at + len));
                  return len;
                },
                write(buf, opts) {
                  if (closed) throw new Error('closed');
                  const view = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
                  const at = opts?.at ?? 0;
                  const need = at + view.byteLength;
                  if (need > fileBytes.byteLength) {
                    const grown = new Uint8Array(need);
                    grown.set(fileBytes);
                    fileBytes = grown;
                    bucket.set(fileName, fileBytes);
                  }
                  fileBytes.set(view, at);
                  return view.byteLength;
                },
                truncate(newSize) {
                  const next = new Uint8Array(newSize);
                  next.set(fileBytes.subarray(0, Math.min(newSize, fileBytes.byteLength)));
                  fileBytes = next;
                  bucket.set(fileName, fileBytes);
                },
                flush() {},
                close() {
                  if (!closed) {
                    closed = true;
                    locked.delete(lockKey);
                  }
                },
              };
            },
          };
        },
      };
    },
    async getFileHandle() {
      throw new Error('root files unused');
    },
  });
  return { getDirectory };
}

function makeFakeScope() {
  const listeners = new Map<string, Set<(ev: MessageEvent) => void>>();
  const scope = {
    postMessage() {},
    addEventListener(type: string, fn: (ev: MessageEvent) => void) {
      const set = listeners.get(type) ?? new Set();
      set.add(fn);
      listeners.set(type, set);
    },
    removeEventListener(type: string, fn: (ev: MessageEvent) => void) {
      listeners.get(type)?.delete(fn);
    },
    dispatchMessage(data: unknown) {
      const ev = { data } as MessageEvent;
      for (const fn of [...(listeners.get('message') ?? [])]) fn(ev);
    },
  };
  return scope as unknown as WorkerScope & { dispatchMessage(data: unknown): void };
}

function makeSampleTile(seedVal: number, wet: boolean): TileData {
  const heights = new Float32Array(67 * 67);
  const material = new Uint8Array(65 * 65);
  for (let i = 0; i < heights.length; i++) heights[i] = seedVal + i * 0.01;
  for (let i = 0; i < material.length; i++) material[i] = (i + seedVal) & 0xff;
  const tile: TileData = {
    key: { level: 0, ts: 3, tu: -2 },
    ringKey: 'v1:amber:123456:small',
    heights,
    material,
    minH: -12.5,
    maxH: 148.25,
  };
  if (wet) {
    tile.waterSurface = new Float32Array(65 * 65).fill(1.25);
    tile.waterFlow = new Int8Array(65 * 65 * 2).fill(-17);
    tile.waterKind = new Uint8Array(65 * 65).fill(2);
  }
  return tile;
}

describe('workers/worldgen-opfs (#5377 Phase A.5)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('produces colon-free safe OPFS keys, deterministic versions, and lossless dry/wet TileData round-trips', () => {
    const k = buildWorldgenTileCacheKey(
      'v1:oneill-banded-v1:0123456789abcdef:great:extra',
      { level: 2, ts: 42, tu: -7 },
      computeGeneratorCacheVersion('1-dev'),
    );
    expect(k).not.toBeNull();
    expect(k?.generatorId).toMatch(/^[A-Za-z0-9._-]{1,48}$/);
    expect(k?.ringHash).toMatch(/^[A-Za-z0-9._-]{1,48}$/);
    expect(toSafeOpfsToken('bad:prefix', 'hello')).toMatch(/^[A-Za-z0-9._-]{1,48}$/);
    expect(computeGeneratorCacheVersion('1-dev')).not.toBe(computeGeneratorCacheVersion('2-dev'));

    for (const wet of [false, true]) {
      const src = makeSampleTile(wet ? 9 : 4, wet);
      const bin = encodeTileDataBinary(src);
      expect(bin).not.toBeNull();
      expect(bin?.byteLength).toBeLessThan(64 * 1024 - 160);
      const out = decodeTileDataBinary(bin as Uint8Array, src.ringKey, src.key);
      expect(out).not.toBeNull();
      expect(out?.heights.byteOffset).toBe(0);
      expect(out?.material.byteOffset).toBe(0);
      expect(out?.minH).toBe(src.minH);
      expect(out?.maxH).toBe(src.maxH);
      expect(out?.heights).toEqual(src.heights);
      expect(out?.material).toEqual(src.material);
      expect(out?.waterSurface).toEqual(src.waterSurface);
      expect(out?.waterFlow).toEqual(src.waterFlow);
      expect(out?.waterKind).toEqual(src.waterKind);
    }

    // Corrupt header/magic returns null cleanly.
    const sample = encodeTileDataBinary(makeSampleTile(1, false)) as Uint8Array;
    sample[0] = 0xff;
    expect(decodeTileDataBinary(sample, 'rk', { level: 0, ts: 0, tu: 0 })).toBeNull();
  });

  it('caches generated tiles in OPFS across restarts, skips recomputation on hits, and busts on genVersion change', async () => {
    const fakeOpfs = makeFakeOpfs();
    const countSpy = vi.spyOn(obs, 'count').mockImplementation(() => {});
    let computeCalls = 0;

    const launchWorker = (genVersion: string) => {
      const scope = makeFakeScope();
      const ch = new MessageChannel();
      const handle = withWorldgenOpfsScope(
        scope,
        (wrappedScope) => {
          let stopJobs: (() => void) | null = null;
          const unlisten = listen(wrappedScope as unknown as PortLike, (ev) => {
            const m = ev.data as MainToGen;
            if (m?.type === 'init') {
              stopJobs = serveJobs<GenJob, GenResult>(m.jobs as unknown as PortLike, (job) => {
                if (job.kind !== 'genTile') {
                  throw new Error(`unexpected job ${job.kind}`);
                }
                computeCalls++;
                const data = makeSampleTile(computeCalls, true);
                return {
                  result: { kind: 'tile', data },
                  transfer: [data.heights.buffer, data.material.buffer],
                };
              });
            }
          });
          return {
            stop() {
              unlisten();
              stopJobs?.();
            },
          };
        },
        { genVersion, cacheOptions: { getDirectory: fakeOpfs.getDirectory } },
      );

      scope.dispatchMessage({
        v: PROTOCOL_VERSION,
        type: 'init',
        index: 0,
        flags: [],
        jobs: ch.port2,
        obs: new MessageChannel().port2,
      });
      const pool = new JobPool<GenJob, GenResult>([ch.port1 as unknown as PortLike], {
        maxInFlightPerWorker: 2,
      });
      return {
        handle,
        pool,
        cleanup() {
          pool.close();
          handle.stop();
          ch.port1.close();
          ch.port2.close();
        },
      };
    };

    // Boot #1: cold miss generates tile once & stores into OPFS.
    const w1 = launchWorker('1-dev');
    await w1.handle.opfs.ready();
    const r1 = (await w1.pool.submit(
      { kind: 'genTile', ringKey: 'v1:amber:abc:small', key: { level: 0, ts: 5, tu: -3 } },
      1,
    ).result) as Extract<GenResult, { kind: 'tile' }>;
    expect(computeCalls).toBe(1);
    expect(r1.data.heights[0]).toBeCloseTo(1, 5);
    expect(countSpy).toHaveBeenCalledWith('worldgen.opfs_tile.miss', 1);
    w1.cleanup();

    // Boot #2 (same shard + version): revisited tile hits OPFS with 0 recomputation!
    const w2 = launchWorker('1-dev');
    await w2.handle.opfs.ready();
    const r2 = (await w2.pool.submit(
      { kind: 'genTile', ringKey: 'v1:amber:abc:small', key: { level: 0, ts: 5, tu: -3 } },
      1,
    ).result) as Extract<GenResult, { kind: 'tile' }>;
    expect(computeCalls).toBe(1);
    expect(r2.data.heights[0]).toBeCloseTo(1, 5);
    expect(r2.data.waterFlow?.[0]).toBe(-17);
    expect(countSpy).toHaveBeenCalledWith('worldgen.opfs_tile.hit', 1);
    w2.cleanup();

    // Boot #3 (bumped GEN_VERSION): automatic version eviction forces fresh recompute!
    const w3 = launchWorker('2-dev');
    await w3.handle.opfs.ready();
    const r3 = (await w3.pool.submit(
      { kind: 'genTile', ringKey: 'v1:amber:abc:small', key: { level: 0, ts: 5, tu: -3 } },
      1,
    ).result) as Extract<GenResult, { kind: 'tile' }>;
    expect(computeCalls).toBe(2);
    expect(r3.data.heights[0]).toBeCloseTo(2, 5);
    w3.cleanup();

    // Fallback when OPFS is unavailable (e.g., private browsing / main thread / Node default): zero errors.
    const scopeFallback = makeFakeScope();
    const chFb = new MessageChannel();
    const handleFb = withWorldgenOpfsScope(scopeFallback, (ws) => {
      const stopJobs = serveJobs<GenJob, GenResult>(chFb.port2 as unknown as PortLike, () => ({
        result: { kind: 'tile', data: makeSampleTile(7, false) },
        transfer: [],
      }));
      const u = listen(ws as unknown as PortLike, (ev) => {
        const m = ev.data as MainToGen;
        if (m?.type === 'init') {
          expect(m.jobs).toBeDefined();
        }
      });
      return {
        stop() {
          u();
          stopJobs();
        },
      };
    });
    scopeFallback.dispatchMessage({
      v: PROTOCOL_VERSION,
      type: 'init',
      index: 1,
      flags: [],
      jobs: chFb.port2,
      obs: new MessageChannel().port2,
    });
    await handleFb.opfs.ready();
    expect(handleFb.opfs.stats()?.available).toBe(false);
    handleFb.stop();
    chFb.port1.close();
    chFb.port2.close();
  });
});
