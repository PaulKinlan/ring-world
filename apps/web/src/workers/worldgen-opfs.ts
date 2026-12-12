// Worker-side OPFS tile cache integration for `apps/web/src/workers/worldgen-boot.ts` (#5377 Phase A.5).
// Intercepts `genTile` jobs on `init.jobs` so revisited tiles return synchronously from OPFS
// with zero terrain recomputation while degrading cleanly when OPFS is unavailable.
import {
  GEN_VERSION,
  type GenJob,
  type GenResult,
  type MainToGen,
  PROTOCOL_VERSION,
  type RingKey,
  type TileData,
  type TileKey,
  type WorkerScope,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import type { PortLike } from '@arcward/transport';
import {
  type OpfsTileCache,
  type OpfsTileCacheOptions,
  type OpfsTileCacheStats,
  openOpfsTileCache,
  type TileCacheKey,
} from './opfs-tile-cache.ts';

const TILE_BINARY_MAGIC = 0x4154494c; // 'ATIL'
const TILE_BINARY_VERSION = 1;
const TILE_BINARY_HEADER_BYTES = 40;
const FLAG_WATER_SURFACE = 1;
const FLAG_WATER_FLOW = 2;
const FLAG_WATER_KIND = 4;
const MAX_TILE_ARRAY_LEN = 65_536;

export interface WorldgenOpfsOptions {
  /** Override `openOpfsTileCache` options (used for deterministic tests). */
  readonly cacheOptions?: Partial<OpfsTileCacheOptions>;
  /** Override cache opener (used in tests). */
  readonly openCache?: (opts: OpfsTileCacheOptions) => Promise<OpfsTileCache>;
  /** Optional version override for cache-busting tests (defaults to hashed `GEN_VERSION`). */
  readonly genVersion?: string;
}

export interface WorldgenOpfsHandle {
  readonly kind: 'worldgen-opfs';
  ready(): Promise<void>;
  stats(): OpfsTileCacheStats | null;
  stop(): void;
}

function fnv1a32(str: string, seed = 0x811c9dc5): number {
  let hash = seed >>> 0;
  for (let i = 0; i < str.length; i++) {
    hash ^= str.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash >>> 0;
}

/**
 * Maps `GEN_VERSION` (a string like `'1-dev'`) to a deterministic non-zero `uint32` version
 * matching `OpfsTileCacheOptions.version`.
 */
export function computeGeneratorCacheVersion(genVersion: string = GEN_VERSION): number {
  const clean = typeof genVersion === 'string' && genVersion.length > 0 ? genVersion : GEN_VERSION;
  const hash = fnv1a32(`${clean}|worldgen-tile-v${TILE_BINARY_VERSION}`);
  return hash === 0 ? 1 : hash;
}

/**
 * Formats an arbitrary `ringKey` or generator string into a safe bounded `[A-Za-z0-9._-]{1,48}` token
 * acceptable to `formatTileCacheKey` (which forbids colons and >48 char strings).
 */
export function toSafeOpfsToken(prefix: string, raw: string): string {
  const safePrefix = prefix.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || 'tok';
  const h1 = fnv1a32(raw, 0x811c9dc5).toString(16).padStart(8, '0');
  const h2 = fnv1a32(raw, 0x9e3779b9).toString(16).padStart(8, '0');
  return `${safePrefix}-${h1}${h2}`;
}

export function buildWorldgenTileCacheKey(
  ringKey: RingKey,
  tileKey: TileKey,
  version: number,
): TileCacheKey | null {
  if (
    typeof ringKey !== 'string' ||
    ringKey.length === 0 ||
    !tileKey ||
    typeof tileKey !== 'object' ||
    !Number.isSafeInteger(tileKey.level) ||
    !Number.isSafeInteger(tileKey.ts) ||
    !Number.isSafeInteger(tileKey.tu)
  ) {
    return null;
  }
  const genPart = ringKey.split(':')[1] || 'ring';
  return {
    generatorId: toSafeOpfsToken('g', genPart),
    ringHash: toSafeOpfsToken('r', ringKey),
    version,
    lod: tileKey.level,
    tx: tileKey.ts,
    tz: tileKey.tu,
  };
}

/** Serializes `TileData` into a compact binary buffer cleanly inside a 64 KiB OPFS slot. */
export function encodeTileDataBinary(data: TileData): Uint8Array | null {
  if (
    !data ||
    !(data.heights instanceof Float32Array) ||
    !(data.material instanceof Uint8Array) ||
    !Number.isFinite(data.minH) ||
    !Number.isFinite(data.maxH)
  ) {
    return null;
  }
  const hLen = data.heights.length;
  const mLen = data.material.length;
  const wsLen = data.waterSurface instanceof Float32Array ? data.waterSurface.length : 0;
  const wfLen = data.waterFlow instanceof Int8Array ? data.waterFlow.length : 0;
  const wkLen = data.waterKind instanceof Uint8Array ? data.waterKind.length : 0;

  let flags = 0;
  if (data.waterSurface instanceof Float32Array) flags |= FLAG_WATER_SURFACE;
  if (data.waterFlow instanceof Int8Array) flags |= FLAG_WATER_FLOW;
  if (data.waterKind instanceof Uint8Array) flags |= FLAG_WATER_KIND;

  const hBytes = hLen * 4;
  const wsBytes = wsLen * 4;
  const totalBytes = TILE_BINARY_HEADER_BYTES + hBytes + mLen + wsBytes + wfLen + wkLen;
  const out = new Uint8Array(totalBytes);
  const view = new DataView(out.buffer);
  view.setUint32(0, TILE_BINARY_MAGIC, true);
  view.setUint16(4, TILE_BINARY_VERSION, true);
  view.setUint16(6, flags, true);
  view.setFloat64(8, data.minH, true);
  view.setFloat64(16, data.maxH, true);
  view.setUint32(24, hLen, true);
  view.setUint32(28, mLen, true);
  view.setUint32(32, wsLen, true);
  view.setUint16(36, wfLen, true);
  view.setUint16(38, wkLen, true);

  let off = TILE_BINARY_HEADER_BYTES;
  out.set(new Uint8Array(data.heights.buffer, data.heights.byteOffset, hBytes), off);
  off += hBytes;
  out.set(new Uint8Array(data.material.buffer, data.material.byteOffset, mLen), off);
  off += mLen;
  if (data.waterSurface instanceof Float32Array) {
    out.set(new Uint8Array(data.waterSurface.buffer, data.waterSurface.byteOffset, wsBytes), off);
    off += wsBytes;
  }
  if (data.waterFlow instanceof Int8Array) {
    out.set(new Uint8Array(data.waterFlow.buffer, data.waterFlow.byteOffset, wfLen), off);
    off += wfLen;
  }
  if (data.waterKind instanceof Uint8Array) {
    out.set(new Uint8Array(data.waterKind.buffer, data.waterKind.byteOffset, wkLen), off);
  }
  return out;
}

/** Reconstructs transferable-ready `TileData` from a serialized OPFS payload, or `null` if invalid. */
export function decodeTileDataBinary(
  bytes: Uint8Array,
  ringKey: RingKey,
  key: TileKey,
): TileData | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < TILE_BINARY_HEADER_BYTES) {
    return null;
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (
    view.getUint32(0, true) !== TILE_BINARY_MAGIC ||
    view.getUint16(4, true) !== TILE_BINARY_VERSION
  ) {
    return null;
  }
  const flags = view.getUint16(6, true);
  const minH = view.getFloat64(8, true);
  const maxH = view.getFloat64(16, true);
  if (!Number.isFinite(minH) || !Number.isFinite(maxH)) return null;

  const hLen = view.getUint32(24, true);
  const mLen = view.getUint32(28, true);
  const wsLen = view.getUint32(32, true);
  const wfLen = view.getUint16(36, true);
  const wkLen = view.getUint16(38, true);
  if (
    hLen > MAX_TILE_ARRAY_LEN ||
    mLen > MAX_TILE_ARRAY_LEN ||
    wsLen > MAX_TILE_ARRAY_LEN ||
    wfLen > MAX_TILE_ARRAY_LEN ||
    wkLen > MAX_TILE_ARRAY_LEN
  ) {
    return null;
  }

  const hBytes = hLen * 4;
  const wsBytes = wsLen * 4;
  const expectedBytes = TILE_BINARY_HEADER_BYTES + hBytes + mLen + wsBytes + wfLen + wkLen;
  if (bytes.byteLength !== expectedBytes) return null;

  let off = TILE_BINARY_HEADER_BYTES;
  const heightsBuf = bytes.slice(off, off + hBytes).buffer;
  off += hBytes;
  const materialBuf = bytes.slice(off, off + mLen).buffer;
  off += mLen;

  const tile: TileData = {
    key: { level: key.level, ts: key.ts, tu: key.tu },
    ringKey,
    heights: new Float32Array(heightsBuf),
    material: new Uint8Array(materialBuf),
    minH,
    maxH,
  };

  if ((flags & FLAG_WATER_SURFACE) !== 0) {
    tile.waterSurface = new Float32Array(bytes.slice(off, off + wsBytes).buffer);
    off += wsBytes;
  }
  if ((flags & FLAG_WATER_FLOW) !== 0) {
    tile.waterFlow = new Int8Array(bytes.slice(off, off + wfLen).buffer);
    off += wfLen;
  }
  if ((flags & FLAG_WATER_KIND) !== 0) {
    tile.waterKind = new Uint8Array(bytes.slice(off, off + wkLen).buffer);
  }
  return tile;
}

function collectTileTransfers(data: TileData): Transferable[] {
  const list: Transferable[] = [data.heights.buffer, data.material.buffer];
  if (data.waterSurface) list.push(data.waterSurface.buffer);
  if (data.waterFlow) list.push(data.waterFlow.buffer);
  if (data.waterKind) list.push(data.waterKind.buffer);
  return list;
}

function safeObsCount(name: string, n = 1): void {
  try {
    obs.count(name, n);
  } catch {
    // Isolate telemetry errors.
  }
}

function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Wraps a worldgen worker `WorkerScope` so `init.jobs` serves repeated `genTile` requests directly
 * from shard-isolated OPFS `FileSystemSyncAccessHandle` without touching `@arcward/worldgen`.
 */
export function withWorldgenOpfsScope<H extends { stop(): void }>(
  scope: WorkerScope,
  startWorker: (wrappedScope: WorkerScope) => H,
  opts: WorldgenOpfsOptions = {},
): H & { readonly opfs: WorldgenOpfsHandle } {
  const version = computeGeneratorCacheVersion(opts.genVersion);
  const openFn = opts.openCache ?? openOpfsTileCache;
  let opfsCache: OpfsTileCache | null = null;
  let readyPromise: Promise<void> = Promise.resolve();
  let stopped = false;

  const pendingTiles = new Map<number, TileCacheKey>();
  const scopeListeners = new Set<(ev: MessageEvent) => void>();
  const proxiedJobCleanups: Array<() => void> = [];

  const wrapJobsPort = (realPort: PortLike): PortLike => {
    const jobListeners = new Set<(ev: MessageEvent) => void>();
    const onRealMessage = (ev: MessageEvent): void => {
      if (stopped) return;
      const m = ev?.data;
      if (isPlainRecord(m) && m.v === PROTOCOL_VERSION) {
        if (m.type === 'cancel' && typeof m.job === 'number') {
          pendingTiles.delete(m.job);
        } else if (
          m.type === 'job' &&
          typeof m.job === 'number' &&
          isPlainRecord(m.payload) &&
          m.payload.kind === 'genTile'
        ) {
          const tileJob = m.payload as unknown as Extract<GenJob, { kind: 'genTile' }>;
          const cacheKey = buildWorldgenTileCacheKey(tileJob.ringKey, tileJob.key, version);
          if (cacheKey) {
            if (opfsCache?.available) {
              const cachedBytes = opfsCache.get(cacheKey);
              if (cachedBytes) {
                const decoded = decodeTileDataBinary(cachedBytes, tileJob.ringKey, tileJob.key);
                if (decoded) {
                  safeObsCount('worldgen.opfs_tile.hit');
                  realPort.postMessage(
                    {
                      v: PROTOCOL_VERSION,
                      type: 'jobDone',
                      job: m.job,
                      result: { kind: 'tile', data: decoded },
                    },
                    collectTileTransfers(decoded),
                  );
                  return;
                }
              }
            }
            pendingTiles.set(m.job, cacheKey);
          }
        }
      }
      for (const fn of [...jobListeners]) fn(ev);
    };

    realPort.addEventListener('message', onRealMessage);
    proxiedJobCleanups.push(() => realPort.removeEventListener?.('message', onRealMessage));

    return {
      postMessage(message: unknown, transfer?: Transferable[]) {
        if (
          !stopped &&
          opfsCache?.available &&
          isPlainRecord(message) &&
          message.v === PROTOCOL_VERSION &&
          message.type === 'jobDone' &&
          typeof message.job === 'number'
        ) {
          const cacheKey = pendingTiles.get(message.job);
          if (cacheKey) {
            pendingTiles.delete(message.job);
            const res = message.result as GenResult | undefined;
            if (res && res.kind === 'tile') {
              const encoded = encodeTileDataBinary(res.data);
              if (encoded) {
                opfsCache.put(cacheKey, encoded);
                safeObsCount('worldgen.opfs_tile.miss');
              }
            }
          }
        } else if (isPlainRecord(message) && typeof message.job === 'number') {
          pendingTiles.delete(message.job);
        }
        if (transfer?.length) realPort.postMessage(message, transfer);
        else realPort.postMessage(message);
      },
      addEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
        if (type === 'message' && typeof listener === 'function') jobListeners.add(listener);
      },
      removeEventListener(type: 'message', listener: (ev: MessageEvent) => void) {
        if (type === 'message') jobListeners.delete(listener);
      },
      start() {
        realPort.start?.();
      },
    };
  };

  const onScopeMessage = (ev: MessageEvent): void => {
    if (stopped) return;
    const raw = ev?.data;
    let forwardedEv = ev;
    if (
      isPlainRecord(raw) &&
      raw.v === PROTOCOL_VERSION &&
      raw.type === 'init' &&
      typeof raw.index === 'number' &&
      raw.jobs &&
      typeof (raw.jobs as PortLike).postMessage === 'function' &&
      typeof (raw.jobs as PortLike).addEventListener === 'function'
    ) {
      const initMsg = raw as unknown as MainToGen;
      const cacheOpts: OpfsTileCacheOptions = {
        ...opts.cacheOptions,
        version,
        shardId: opts.cacheOptions?.shardId ?? initMsg.index,
      };
      readyPromise = openFn(cacheOpts)
        .then((opened) => {
          if (stopped) {
            opened.close();
            return;
          }
          opfsCache = opened;
        })
        .catch(() => {
          opfsCache = null;
        });

      const proxiedJobs = wrapJobsPort(initMsg.jobs as unknown as PortLike);
      forwardedEv = {
        ...ev,
        data: { ...initMsg, jobs: proxiedJobs },
      } as MessageEvent;
    }
    for (const fn of [...scopeListeners]) fn(forwardedEv);
  };

  scope.addEventListener('message', onScopeMessage as EventListener);

  const wrappedScope = {
    postMessage: scope.postMessage?.bind(scope),
    start: (scope as unknown as { start?: () => void }).start?.bind(scope),
    addEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message' && typeof listener === 'function') {
        scopeListeners.add(listener as (ev: MessageEvent) => void);
        return;
      }
      (scope.addEventListener as (t: string, l: EventListenerOrEventListenerObject) => void)(
        type,
        listener,
      );
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject) {
      if (type === 'message' && typeof listener === 'function') {
        scopeListeners.delete(listener as (ev: MessageEvent) => void);
        return;
      }
      (
        scope as WorkerScope & {
          removeEventListener?: (t: string, l: EventListenerOrEventListenerObject) => void;
        }
      ).removeEventListener?.(type, listener);
    },
  } as unknown as WorkerScope;

  const baseHandle = startWorker(wrappedScope);
  const opfsHandle: WorldgenOpfsHandle = {
    kind: 'worldgen-opfs',
    ready: () => readyPromise,
    stats: () => opfsCache?.stats() ?? null,
    stop() {
      if (stopped) return;
      stopped = true;
      pendingTiles.clear();
      for (const cleanup of proxiedJobCleanups) {
        try {
          cleanup();
        } catch {
          // Ignore listener cleanup errors.
        }
      }
      proxiedJobCleanups.length = 0;
      try {
        (
          scope as WorkerScope & {
            removeEventListener?: (t: string, l: EventListenerOrEventListenerObject) => void;
          }
        ).removeEventListener?.('message', onScopeMessage as EventListener);
      } catch {
        // Ignore scope listener teardown errors.
      }
      scopeListeners.clear();
      try {
        opfsCache?.close();
      } catch {
        // Ignore OPFS teardown errors.
      }
      opfsCache = null;
    },
  };

  const origStop = baseHandle.stop.bind(baseHandle);
  return Object.assign(baseHandle, {
    opfs: opfsHandle,
    stop() {
      opfsHandle.stop();
      origStop();
    },
  });
}
