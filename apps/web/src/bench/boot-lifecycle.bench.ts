// Production JS fetch/parse/eval, worker cold-boot waterfall, OPFS/SW cache & live WASM
// residency lifecycle benchmark for @arcward/web (#5643, #5607).
// Runs 100% in Node (`pnpm --filter @arcward/web run bench:lifecycle`, zero Chromium required).
import { formatAddress, parseAddress } from '@arcward/address';
import { afterAll, describe, test } from 'vitest';
import { effectiveFlags, type FlagDefaults } from '../flag-hub/effective.ts';
import { isDetmathSeedMessage, seedWorkerDetmath } from '../integration/detmath-seed.ts';
import { classifySwPathname, classifySwRequest, isShellNavigationPathname } from '../sw.ts';
import {
  formatTileCacheKey,
  type OpfsDirectoryHandleLike,
  openOpfsTileCache,
  type SyncAccessHandleLike,
  type TileCacheKey,
} from '../workers/opfs-tile-cache.ts';
import {
  captureWebBootLifecycleSnapshot,
  parseEsmModuleCold,
  readBuiltDistChunks,
  WEB_BOOT_GRAPH_IDS,
  type WebBootGraphId,
  type WebBootLifecycleSnapshot,
} from './wasm-residency-snapshot.ts';

let sink = 0;

function createMemoryOpfsDir(): OpfsDirectoryHandleLike {
  let backing = new Uint8Array(0);
  const handle: SyncAccessHandleLike = {
    getSize: () => backing.byteLength,
    read(target, opts) {
      const at = opts?.at ?? 0;
      const dst = new Uint8Array(target.buffer, target.byteOffset, target.byteLength);
      const count = Math.max(0, Math.min(dst.byteLength, backing.byteLength - at));
      dst.set(backing.subarray(at, at + count));
      return count;
    },
    write(source, opts) {
      const at = opts?.at ?? 0;
      const src = new Uint8Array(source.buffer, source.byteOffset, source.byteLength);
      const needed = at + src.byteLength;
      if (needed > backing.byteLength) {
        const next = new Uint8Array(needed);
        next.set(backing);
        backing = next;
      }
      backing.set(src, at);
      return src.byteLength;
    },
    truncate(size) {
      const next = new Uint8Array(size);
      next.set(backing.subarray(0, Math.min(size, backing.byteLength)));
      backing = next;
    },
    flush() {},
    close() {},
  };

  const dir: OpfsDirectoryHandleLike = {
    async getDirectoryHandle() {
      return dir;
    },
    async getFileHandle() {
      return { createSyncAccessHandle: async () => handle };
    },
  };
  return dir;
}

const OPFS_TILE_PAYLOAD = new Uint8Array(22 * 1024);
for (let i = 0; i < OPFS_TILE_PAYLOAD.length; i++) {
  OPFS_TILE_PAYLOAD[i] = (i * 31 + 7) & 0xff;
}

const OPFS_KEYS: readonly TileCacheKey[] = Array.from({ length: 24 }, (_, i) => ({
  generatorId: 'terrestrial',
  ringHash: 'amber-arc-v1',
  version: 1,
  lod: i % 3,
  tx: i,
  tz: (i % 5) - 2,
}));

const opfsCache = await openOpfsTileCache({
  version: 1,
  slotBytes: 32 * 1024,
  maxBytes: 512 * 1024,
  getDirectory: async () => createMemoryOpfsDir(),
});
for (let i = 0; i < 12; i++) {
  opfsCache.put(OPFS_KEYS[i] as TileCacheKey, OPFS_TILE_PAYLOAD);
}

const SW_ORIGIN = 'https://arcward.app';
const SW_PATHS = [
  '/assets/main-abc12345.js',
  '/assets/models/plinth-1.a1b2c3d4.glb',
  '/assets/surfaces/1k/basalt_albedo.ktx2',
  '/assets/models/manifest.json',
  '/r/amber-arc',
  '/api/health',
  '/_/events',
] as const;

const SW_REQUESTS = [
  {
    method: 'GET',
    url: 'https://arcward.app/assets/main-abc12345.js',
    mode: 'cors',
    destination: 'script',
    headers: new Headers(),
  },
  {
    method: 'GET',
    url: 'https://arcward.app/r/amber-arc?flags=caves-lighting',
    mode: 'navigate',
    destination: 'document',
    headers: new Headers(),
  },
  {
    method: 'GET',
    url: 'https://arcward.app/api/health',
    mode: 'cors',
    destination: '' as RequestDestination,
    headers: new Headers(),
  },
] as const;

const HOP_URLS = [
  'https://arcward.app/r/amber-arc?flags=caves-lighting,weather&s=420&u=12&h=8',
  'https://arcward.app/r/cobalt-tide?flags=no-season-look,photo-mode&s=10240&u=-18&h=24',
  'https://arcward.app/r/ash-crown?flags=no-living-ring&q=high&s=3200&u=0&h=12',
] as const;

const MOCK_DEFAULTS: FlagDefaults = {
  resolve(requested) {
    if (requested.has('no-living-ring')) return ['surfaces', 'sky'];
    return [
      'surfaces',
      'sky',
      'fauna',
      'ecology',
      'weather',
      'weather-precip',
      'weather-coupled',
      'underground-caves',
      'caves-lighting',
      'season-look',
    ];
  },
};

const noopWorker = {
  postMessage(msg: unknown) {
    if (isDetmathSeedMessage(msg)) sink = (sink + 1) | 0;
  },
};

function measureMicrosPerOp(
  label: string,
  batchSize: number,
  rounds: number,
  fn: (i: number) => void,
): string {
  for (let w = 0; w < 64; w++) fn(w);
  const samplesUs: number[] = [];
  let iter = 0;
  for (let r = 0; r < rounds; r++) {
    const t0 = performance.now();
    for (let k = 0; k < batchSize; k++) fn(iter++);
    samplesUs.push(((performance.now() - t0) * 1000) / batchSize);
  }
  samplesUs.sort((a, b) => a - b);
  const p50 = samplesUs[Math.floor(samplesUs.length * 0.5)] ?? 0;
  const p95 = samplesUs[Math.min(samplesUs.length - 1, Math.floor(samplesUs.length * 0.95))] ?? 0;
  return `  ${label}: p50=${p50.toFixed(3)} us/op p95=${p95.toFixed(3)} us/op`;
}

function formatSnapshotReport(snap: WebBootLifecycleSnapshot): string {
  const toKiB = (b: number) => `${(b / 1024).toFixed(1)} KiB`;
  const lines = [
    '',
    `[bench:lifecycle] builtDistPresent=${snap.builtDistPresent} chunks=${snap.totalChunks} raw=${toKiB(snap.totalRawBytes)} gzip9=${toKiB(snap.totalGzipBytes)} totalColdParseMs=${snap.totalColdParseMs ?? 'n/a'} workerColdParseMsSum=${snap.workerColdParseMsSum ?? 'n/a'}`,
    `[bench:lifecycle] wasmDuplication unique=${snap.wasmDuplication.uniqueHashes} totalBlobs=${snap.wasmDuplication.totalBlobs} factor=${snap.wasmDuplication.duplicationFactor}x wastedBase64=${toKiB(snap.wasmDuplication.wastedBase64Bytes)} wastedRaw=${toKiB(snap.wasmDuplication.wastedRawBytes)} budgets=(firstView<=${snap.budgets.firstViewMs}ms, block<=${snap.budgets.mainThreadBlockMs}ms)`,
  ];
  for (const id of WEB_BOOT_GRAPH_IDS) {
    const g = snap.graphs[id];
    lines.push(
      `  graph[${id}] entry=${g.entryPath ?? 'missing'} chunks=${g.chunkCount} raw=${toKiB(g.rawBytes)} gzip9=${toKiB(g.gzipBytes)} wasm=${g.totalWasmBlobs}(${g.uniqueWasmHashes}u) coldParseMs=${g.coldParseMs ?? 'n/a'}`,
    );
  }
  return lines.join('\n');
}

const RUN_OPTS = { time: 200, warmupTime: 50, iterations: 10, warmupIterations: 2 };

describe('@arcward/web boot & cache lifecycle (#5643)', () => {
  test('OPFS tile cache: key hash, hit vs miss, and LRU rotation', async ({ bench }) => {
    await bench.compare(
      bench('formatTileCacheKey (6-field key)', () => {
        const k = formatTileCacheKey(OPFS_KEYS[sink % 12] as TileCacheKey);
        if (k) sink = (sink + k.length) | 0;
      }),
      bench('OPFS get hit (22 KiB + CRC32)', () => {
        const res = opfsCache.get(OPFS_KEYS[sink % 12] as TileCacheKey);
        if (res) sink = (sink + res.byteLength) | 0;
      }),
      bench('OPFS get miss', () => {
        const res = opfsCache.get(OPFS_KEYS[16 + (sink % 8)] as TileCacheKey);
        if (res === null) sink = (sink + 1) | 0;
      }),
      bench('OPFS put + LRU rotation (22 KiB)', () => {
        const ok = opfsCache.put(OPFS_KEYS[12 + (sink % 12)] as TileCacheKey, OPFS_TILE_PAYLOAD);
        sink = (sink + (ok ? 1 : 0)) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('Service Worker route classification and SPA ring-hop navigation', async ({ bench }) => {
    await bench.compare(
      bench('SW pathname & fetch tier classification (10 checks)', () => {
        for (let i = 0; i < SW_PATHS.length; i++) {
          const p = SW_PATHS[i] as string;
          const tier = isShellNavigationPathname(p) ? 'navigation' : classifySwPathname(p);
          sink = (sink + tier.length) | 0;
        }
        for (let i = 0; i < SW_REQUESTS.length; i++) {
          const tier = classifySwRequest(SW_REQUESTS[i], SW_ORIGIN);
          sink = (sink + tier.length) | 0;
        }
      }),
      bench('SPA ring-hop address parse/format + effectiveFlags + detmath seed', () => {
        const raw = HOP_URLS[sink % HOP_URLS.length] as string;
        const addr = parseAddress(raw);
        const url = new URL(raw);
        const req = new Set((url.searchParams.get('flags') ?? '').split(',').filter(Boolean));
        const flags = effectiveFlags(req, MOCK_DEFAULTS);
        const formatted = 'error' in addr ? '' : formatAddress(addr);
        seedWorkerDetmath(noopWorker);
        sink = (sink + flags.length + formatted.length) | 0;
      }),
      RUN_OPTS,
    );
  });

  test('Built dist/ cold V8 ESM parse across index, worldgen, sim, and render graphs', async ({
    bench,
  }) => {
    const distSnap = captureWebBootLifecycleSnapshot();
    const { chunks } = readBuiltDistChunks();
    const parseGraph = (id: WebBootGraphId, runBase: number): void => {
      const paths = distSnap.graphs[id].chunkPaths;
      for (let i = 0; i < paths.length; i++) {
        const p = paths[i] as string;
        const code = chunks.get(p);
        if (code) {
          parseEsmModuleCold(p, code, runBase + i);
          sink = (sink + code.length) | 0;
        }
      }
    };
    let seq = 10_000;
    const PARSE_OPTS = { time: 200, warmupTime: 40, iterations: 4, warmupIterations: 1 };
    await bench.compare(
      bench(`index eager closure (${distSnap.graphs.index.chunkCount} chunks)`, () => {
        seq += 100;
        parseGraph('index', seq);
      }),
      bench(`worldgen-boot closure (${distSnap.graphs.worldgen.chunkCount} chunks)`, () => {
        seq += 100;
        parseGraph('worldgen', seq);
      }),
      bench(`sim-boot closure (${distSnap.graphs.sim.chunkCount} chunks)`, () => {
        seq += 100;
        parseGraph('sim', seq);
      }),
      bench(`render-boot closure (${distSnap.graphs.render.chunkCount} chunks)`, () => {
        seq += 100;
        parseGraph('render', seq);
      }),
      PARSE_OPTS,
    );
  });

  afterAll(() => {
    const snap = captureWebBootLifecycleSnapshot();
    const lines = [
      formatSnapshotReport(snap),
      '[bench:lifecycle] Runtime microbenchmarks:',
      measureMicrosPerOp('opfs.get(hit 22 KiB)', 200, 25, (i) => {
        const res = opfsCache.get(OPFS_KEYS[i % 12] as TileCacheKey);
        if (res) sink = (sink + res.byteLength) | 0;
      }),
      measureMicrosPerOp('opfs.get(miss)', 500, 25, (i) => {
        const res = opfsCache.get(OPFS_KEYS[16 + (i % 8)] as TileCacheKey);
        if (res === null) sink = (sink + 1) | 0;
      }),
      measureMicrosPerOp('sw.classify(10 paths+reqs)', 200, 25, () => {
        for (let i = 0; i < SW_PATHS.length; i++) {
          const p = SW_PATHS[i] as string;
          sink = (sink + (isShellNavigationPathname(p) ? 10 : classifySwPathname(p).length)) | 0;
        }
        for (let i = 0; i < SW_REQUESTS.length; i++) {
          sink = (sink + classifySwRequest(SW_REQUESTS[i], SW_ORIGIN).length) | 0;
        }
      }),
      measureMicrosPerOp('spa.ringHop + flags + detmathSeed', 200, 25, (i) => {
        const raw = HOP_URLS[i % HOP_URLS.length] as string;
        const addr = parseAddress(raw);
        const url = new URL(raw);
        const req = new Set((url.searchParams.get('flags') ?? '').split(',').filter(Boolean));
        const flags = effectiveFlags(req, MOCK_DEFAULTS);
        const formatted = 'error' in addr ? '' : formatAddress(addr);
        seedWorkerDetmath(noopWorker);
        sink = (sink + flags.length + formatted.length) | 0;
      }),
    ];
    console.log(lines.join('\n'));
    opfsCache.close();
  });
});
