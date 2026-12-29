import type {
  GenBroadcast,
  GenJob,
  GenResult,
  OverviewData,
  RenderInit,
  RenderPass,
  TileData,
} from '@arcward/core';
import { presets, ringKey, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it, vi } from 'vitest';
import {
  buildOverviewCacheFileName,
  buildTileCacheFileName,
  createOpfsWorldgenCache,
  decodeOverviewBand,
  decodeTerrainTile,
  encodeOverviewBand,
  encodeTerrainTile,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
} from './opfs-tile-cache.ts';
import { lazyRenderWorldgen } from './worldgen-lazy.ts';
import { encodeInland, restoreInland } from './worldgen-link/inland-checkpoint.ts';
import { type GenPool, linkWorldgen } from './worldgen-link.ts';

function makeMockOpfs() {
  const dirs = new Map<string, Map<string, Uint8Array>>();

  const makeDir = (store: Map<string, Uint8Array>): OpfsDirectoryHandleLike => ({
    async getDirectoryHandle(name: string) {
      let sub = dirs.get(name);
      if (!sub) {
        sub = new Map();
        dirs.set(name, sub);
      }
      return makeDir(sub);
    },
    async getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandleLike> {
      if (!store.has(name) && !opts?.create) {
        throw new Error(`NotFoundError: ${name}`);
      }
      return {
        async getFile() {
          const data = store.get(name) ?? new Uint8Array(0);
          return {
            async arrayBuffer() {
              return data.slice().buffer;
            },
            async text() {
              return new TextDecoder().decode(data);
            },
          };
        },
        async createWritable() {
          let buf = new Uint8Array(0);
          return {
            async write(chunk: Uint8Array | ArrayBuffer | string) {
              if (typeof chunk === 'string') {
                buf = new TextEncoder().encode(chunk);
              } else if (chunk instanceof ArrayBuffer) {
                buf = new Uint8Array(chunk.slice(0));
              } else {
                buf = new Uint8Array(chunk.slice());
              }
            },
            async close() {
              store.set(name, buf);
            },
          };
        },
      };
    },
    async removeEntry(name: string) {
      store.delete(name);
    },
  });

  const root = makeDir(new Map());
  return {
    getRoot: async () => root,
    filesFor: (dirName: string) => dirs.get(dirName) ?? new Map<string, Uint8Array>(),
  };
}

function makeBand(r0: number, r1: number, width = 8, height = 16): OverviewData {
  const texels = width * (r1 - r0);
  const albedo = new Uint8Array(texels * 4);
  const heights = new Float32Array(texels);
  for (let i = 0; i < texels; i++) {
    albedo[i * 4] = (i * 13 + r0) & 255;
    albedo[i * 4 + 1] = (i * 29) & 255;
    albedo[i * 4 + 2] = (i * 53) & 255;
    albedo[i * 4 + 3] = i % 3 === 0 ? 255 : 0;
    heights[i] = i * 1.25 - 40;
  }
  return { ringKey: 'amber-hollow#1', width, height, rows: [r0, r1], albedo, heights };
}

describe('integration/opfs-tile-cache', () => {
  it('encodes and decodes overview bands and terrain tiles losslessly and rejects corruption', () => {
    const band = makeBand(4, 8);
    const enc = encodeOverviewBand(band);
    const dec = decodeOverviewBand('amber-hollow#1', 8, 16, [4, 8], enc.slice().buffer);
    expect(dec).not.toBeNull();
    expect(dec?.rows).toEqual([4, 8]);
    expect(Array.from(dec?.albedo ?? [])).toEqual(Array.from(band.albedo));
    expect(Array.from(dec?.heights ?? [])).toEqual(Array.from(band.heights));
    // Mismatched dimensions or truncated buffer return null.
    expect(decodeOverviewBand('amber-hollow#1', 8, 16, [0, 4], enc.slice().buffer)).toBeNull();
    expect(decodeOverviewBand('amber-hollow#1', 8, 16, [4, 8], new ArrayBuffer(12))).toBeNull();

    const tile: TileData = {
      key: { level: 4, ts: 12, tu: -3 },
      ringKey: 'amber-hollow#1',
      heights: new Float32Array([1.5, -2.25, 100.5, 0]),
      material: new Uint8Array([1, 2, 3, 4]),
      minH: -2.25,
      maxH: 100.5,
      waterSurface: new Float32Array([0, Number.NaN, 0.5, Number.NaN]),
      waterFlow: new Int8Array([10, -5, 0, 0, 12, 3, 0, 0]),
      waterKind: new Uint8Array([1, 0, 2, 0]),
    };
    const encTile = encodeTerrainTile(tile);
    const decTile = decodeTerrainTile('amber-hollow#1', tile.key, encTile.slice().buffer);
    expect(decTile).not.toBeNull();
    expect(Array.from(decTile?.heights ?? [])).toEqual(Array.from(tile.heights));
    expect(Array.from(decTile?.material ?? [])).toEqual(Array.from(tile.material));
    expect(Array.from(decTile?.waterFlow ?? [])).toEqual(Array.from(tile.waterFlow ?? []));
    expect(Array.from(decTile?.waterKind ?? [])).toEqual(Array.from(tile.waterKind ?? []));
    expect(Number.isNaN(decTile?.waterSurface?.[1] ?? 0)).toBe(true);
    expect(decTile?.waterSurface?.[2]).toBe(0.5);
  });

  it('persists overview bands across instances, enforces LRU eviction, and purges on genVersion change', async () => {
    const opfs = makeMockOpfs();
    let clock = 1000;
    const b0 = makeBand(0, 8);
    const b1 = makeBand(8, 16);
    const oneBandBytes = encodeOverviewBand(b0).byteLength;

    const cache1 = createOpfsWorldgenCache({
      genVersion: 'gen-v1',
      getRoot: opfs.getRoot,
      maxBytes: oneBandBytes * 2 + 64,
      maxEntries: 2,
      nowMs: () => ++clock,
    });

    expect(await cache1.readOverviewBand('amber-hollow#1', 8, 16, [0, 8])).toBeNull();
    expect(await cache1.writeOverviewBand('amber-hollow#1', b0)).toBe(true);
    expect(await cache1.writeOverviewBand('amber-hollow#1', b1)).toBe(true);

    // New cache instance with same genVersion hits persisted OPFS files immediately.
    const cache2 = createOpfsWorldgenCache({
      genVersion: 'gen-v1',
      getRoot: opfs.getRoot,
      maxBytes: oneBandBytes * 2 + 64,
      maxEntries: 2,
      nowMs: () => ++clock,
    });
    const hit0 = await cache2.readOverviewBand('amber-hollow#1', 8, 16, [0, 8]);
    expect(hit0).not.toBeNull();
    expect(Array.from(hit0?.heights ?? [])).toEqual(Array.from(b0.heights));
    expect(cache2.getStats().hits).toBe(1);

    // Writing a 3rd entry evicts the least-recently-used band (b1, since b0 was just read).
    const b2 = makeBand(0, 8, 8, 16);
    expect(await cache2.writeOverviewBand('other-ring#2', b2)).toBe(true);
    expect(cache2.getStats().evictions).toBe(1);
    expect(await cache2.readOverviewBand('amber-hollow#1', 8, 16, [8, 16])).toBeNull();

    // Upgrading genVersion automatically purges all stale entries.
    const cacheV2 = createOpfsWorldgenCache({
      genVersion: 'gen-v2',
      getRoot: opfs.getRoot,
      nowMs: () => ++clock,
    });
    expect(await cacheV2.readOverviewBand('amber-hollow#1', 8, 16, [0, 8])).toBeNull();
    expect(buildOverviewCacheFileName('v1', 'r', 8, 16, [0, 8])).toMatch(/^ov_[0-9a-f]{16}\.bin$/);
    expect(buildTileCacheFileName('v1', 'r', { level: 4, ts: 1, tu: -2 })).toMatch(
      /^tl_[0-9a-f]{16}\.bin$/,
    );
  });

  it('gracefully no-ops when OPFS is unavailable or throws', async () => {
    const disabled = createOpfsWorldgenCache({ getRoot: null });
    expect(disabled.getStats().available).toBe(false);
    expect(await disabled.readOverviewBand('r', 8, 16, [0, 8])).toBeNull();
    expect(await disabled.writeOverviewBand('r', makeBand(0, 8))).toBe(false);

    const throwing = createOpfsWorldgenCache({
      getRoot: async () => {
        throw new Error('SecurityError: private mode');
      },
    });
    expect(await throwing.readOverviewBand('r', 8, 16, [0, 8])).toBeNull();
    expect(throwing.getStats().available).toBe(false);
  });

  it('resumes a partial arch, then restores the finished rivers without any network jobs', async () => {
    const wg = await lazyRenderWorldgen.load();
    const spec = ringSpecFromName('opfs-arch-small', presets.small).spec;
    const key = ringKey(spec);
    const width = 4096,
      height = spec.widthM / spec.radiusM >= 0.03 ? 64 : 32;
    const water = wg.createOverviewInlandWaterForSpec(spec, width, height);
    const total = wg.overviewProvinceCount(spec);
    for (let i = 1; i < total; i++) water.added.add(wg.overviewProvinceAt(spec, 0, i));
    water.coverM2[0] = water.texelS * water.texelU;
    water.levelM[0] = -90;
    const opfs = makeMockOpfs();
    const cache = createOpfsWorldgenCache({ getRoot: opfs.getRoot });
    const base = makeBand(0, height, width, height);
    base.albedo[3] = 0;
    await cache.writeOverviewBand(key, base);
    const bytes = encodeInland(water, total);
    expect(await cache.writeInland(key, width, height, bytes)).toBe(true);
    bytes[bytes.length - 1] = 42;
    expect(
      restoreInland(wg.createOverviewInlandWaterForSpec(spec, width, height), total, bytes.buffer),
    ).toBe(false);
    const visit = () => {
      const jobs: GenJob[] = [];
      const opfsCache = createOpfsWorldgenCache({ getRoot: opfs.getRoot });
      const pool: GenPool = {
        submit(job) {
          jobs.push(job);
          if (job.kind !== 'genWaterNetwork') throw new Error('unexpected overview miss');
          const data = new ArrayBuffer(64);
          const view = new DataView(data);
          view.setUint8(0, 1);
          view.setUint32(4, job.provinceId, true);
          view.setFloat32(24, 1024, true);
          return {
            id: jobs.length,
            result: Promise.resolve({
              kind: 'waterNetwork',
              ringKey: key,
              provinceId: job.provinceId,
              data,
              byteLength: data.byteLength,
            }),
          };
        },
        cancel() {},
        reprioritise() {},
        broadcast() {},
      };
      const uploads: number[] = [];
      const link = linkWorldgen({ makePool: () => pool, opfsCache });
      link.onInit?.({ worldgen: [{}] } as unknown as RenderInit);
      link.onRing?.(spec);
      link.onPasses?.(
        [
          {
            name: 'sky',
            uploadOverview: (b: OverviewData) => uploads.push(b.heights[0] as number),
          } as unknown as RenderPass,
        ],
        spec,
      );
      return { link, jobs, uploads, opfsCache };
    };
    const resumed = visit();
    await vi.waitFor(() => expect(resumed.opfsCache.getStats().writes).toBe(1));
    expect(resumed.jobs).toEqual([wg.overviewWaterJob(key, wg.overviewProvinceAt(spec, 0, 0))]);
    expect(resumed.uploads.at(-1)).toBe(-90);
    const warm = visit();
    await vi.waitFor(() => expect(warm.link.inlandWater.added).toBe(total));
    expect(warm.jobs).toEqual([]);
    expect(warm.uploads.at(-1)).toBe(-90);
    expect((await cache.readOverviewBand(key, width, height, [0, height]))?.heights[0]).toBe(-40);
  });

  it('serves overview bands from OPFS across linkWorldgen reloads with zero genOverview jobs', async () => {
    const opfs = makeMockOpfs();
    const spec = ringSpecFromName('opfs-arch-small', presets.small).spec;

    const makeTestPool = () => {
      const overviewJobs: GenJob[] = [];
      const pool: GenPool = {
        submit(job) {
          if (job.kind === 'genOverview') {
            overviewJobs.push(job);
            const rows = job.rows[1] - job.rows[0];
            const data: OverviewData = {
              ringKey: job.ringKey,
              width: job.width,
              height: job.height,
              rows: job.rows,
              albedo: new Uint8Array(job.width * rows * 4).fill(111),
              heights: new Float32Array(job.width * rows).fill(42),
            };
            return { id: overviewJobs.length, result: Promise.resolve({ kind: 'overview', data }) };
          }
          return {
            id: 999,
            result: new Promise<GenResult>(() => {}),
          };
        },
        reprioritise() {},
        cancel() {},
        broadcast(_msg: GenBroadcast) {},
      };
      return { pool, overviewJobs };
    };

    const initMsg = {
      worldgen: [{} as MessagePort, {} as MessagePort],
    } as unknown as RenderInit;

    // Cold visit: misses OPFS, submits 2 overview band jobs, and persists them into OPFS.
    const coldPool = makeTestPool();
    const coldUploads: OverviewData[] = [];
    const coldCache = createOpfsWorldgenCache({ getRoot: opfs.getRoot });
    const coldLink = linkWorldgen({ makePool: () => coldPool.pool, opfsCache: coldCache });
    coldLink.onInit?.(initMsg);
    coldLink.onRing?.(spec);
    coldLink.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (b: OverviewData) => coldUploads.push(b),
        } as unknown as RenderPass,
      ],
      spec,
    );

    await vi.waitFor(() => {
      expect(coldPool.overviewJobs).toHaveLength(2);
      expect(coldUploads).toHaveLength(2);
      expect(coldCache.getStats().writes).toBe(2);
    });

    // Warm reload: fresh linkWorldgen + fresh cache handle over same OPFS -> 0 genOverview jobs!
    const warmPool = makeTestPool();
    const warmUploads: OverviewData[] = [];
    const warmCache = createOpfsWorldgenCache({ getRoot: opfs.getRoot });
    const warmLink = linkWorldgen({ makePool: () => warmPool.pool, opfsCache: warmCache });
    warmLink.onInit?.(initMsg);
    warmLink.onRing?.(spec);
    warmLink.onPasses?.(
      [
        {
          name: 'sky',
          uploadOverview: (b: OverviewData) => warmUploads.push(b),
        } as unknown as RenderPass,
      ],
      spec,
    );

    await vi.waitFor(() => {
      expect(warmUploads).toHaveLength(2);
      expect(warmCache.getStats().hits).toBe(2);
    });
    expect(warmPool.overviewJobs).toHaveLength(0);
    expect(warmUploads[0]?.heights[0]).toBe(42);
    expect(warmUploads[0]?.albedo[0]).toBe(111);
  });
});
