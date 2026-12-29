// Bounded, versioned OPFS persistent cache for deterministic worldgen arch overviews and
// coarse terrain tiles, keyed strictly on `(genVersion, ringKey, kind, key)`.
// Runs inside the Render Worker (or any context with `navigator.storage.getDirectory`) and
// gracefully no-ops when OPFS is unavailable (private browsing, quota errors, or Node tests).
import {
  GEN_VERSION,
  type OverviewData,
  type RingKey,
  type TileData,
  type TileKey,
} from '@arcward/core';

export const OPFS_WORLDGEN_CACHE_DIR = 'arcward-worldgen-cache-v1';
export const OPFS_WORLDGEN_INDEX_FILE = '_index.json';
export const DEFAULT_OPFS_CACHE_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB
export const DEFAULT_OPFS_CACHE_MAX_ENTRIES = 64;
const MAX_INDEX_JSON_BYTES = 262_144;

const OVERVIEW_MAGIC = 0x564f5741; // 'AWOV'
const OVERVIEW_HEADER_BYTES = 32;
const TILE_MAGIC = 0x49545741; // 'AWTI'
const TILE_HEADER_BYTES = 48;
const FORMAT_VERSION = 1;

const TILE_FLAG_WATER_SURFACE = 1 << 0;
const TILE_FLAG_WATER_FLOW = 1 << 1;
const TILE_FLAG_WATER_KIND = 1 << 2;

export interface OpfsWritableLike {
  write(data: Uint8Array | ArrayBuffer | string): Promise<void>;
  close(): Promise<void>;
}

export interface OpfsFileHandleLike {
  getFile(): Promise<{ arrayBuffer(): Promise<ArrayBuffer>; text(): Promise<string> }>;
  createWritable(): Promise<OpfsWritableLike>;
}

export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry(name: string): Promise<void>;
}

export interface OpfsWorldgenCacheOptions {
  /** Worldgen schema version baked into every cache key & index (default `GEN_VERSION`). */
  readonly genVersion?: string;
  /** Directory name under OPFS root (default `'arcward-worldgen-cache-v1'`). */
  readonly dirName?: string;
  /** Strict byte cap across cached files (default `32 MiB`). */
  readonly maxBytes?: number;
  /** Strict entry count cap across cached files (default `64`). */
  readonly maxEntries?: number;
  /** Injectable OPFS root resolver (`null` disables OPFS cleanly). */
  readonly getRoot?: (() => Promise<OpfsDirectoryHandleLike>) | null;
  /** Wall-clock ms provider for deterministic LRU tests. */
  readonly nowMs?: () => number;
}

export interface OpfsWorldgenCacheStats {
  readonly available: boolean;
  readonly hits: number;
  readonly misses: number;
  readonly writes: number;
  readonly evictions: number;
  readonly totalBytes: number;
  readonly entryCount: number;
}

export interface OpfsWorldgenCache {
  readInland(key: RingKey, width: number, height: number): Promise<ArrayBuffer | null>;
  writeInland(key: RingKey, width: number, height: number, bytes: Uint8Array): Promise<boolean>;
  readOverviewBand(
    ringKey: RingKey,
    width: number,
    height: number,
    rows: readonly [number, number],
  ): Promise<OverviewData | null>;
  writeOverviewBand(ringKey: RingKey, band: OverviewData): Promise<boolean>;
  readTerrainTile(ringKey: RingKey, key: TileKey): Promise<TileData | null>;
  writeTerrainTile(ringKey: RingKey, tile: TileData): Promise<boolean>;
  clear(): Promise<void>;
  getStats(): OpfsWorldgenCacheStats;
}

interface IndexEntry {
  readonly file: string;
  readonly bytes: number;
  lastAccessMs: number;
}

interface PersistedIndex {
  readonly version: number;
  readonly genVersion: string;
  readonly entries: IndexEntry[];
}

/** Deterministic 64-bit FNV-1a hex digest producing safe OPFS filenames (`[0-9a-f]{16}`). */
export function hashCacheKey64(input: string): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    lo ^= code & 0xff;
    hi ^= (code >>> 8) & 0xff;
    // Multiply (hi, lo) by 0x00000100_000001b3 mod 2^64 using 32-bit math.
    const lo0 = lo & 0xffff;
    const lo1 = lo >>> 16;
    const p0 = lo0 * 0x01b3;
    const p1 = lo1 * 0x01b3 + (p0 >>> 16);
    const nextLo = ((p1 & 0xffff) << 16) | (p0 & 0xffff);
    const carry = p1 >>> 16;
    const nextHi = (Math.imul(hi, 0x01b3) + Math.imul(lo, 0x0100) + carry) >>> 0;
    lo = nextLo >>> 0;
    hi = nextHi >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

export function buildOverviewCacheFileName(
  genVersion: string,
  ringKey: RingKey,
  width: number,
  height: number,
  rows: readonly [number, number],
): string {
  const key = `overview|${genVersion}|${ringKey}|${width}x${height}|${rows[0]}..${rows[1]}`;
  return `ov_${hashCacheKey64(key)}.bin`;
}

export function buildTileCacheFileName(
  genVersion: string,
  ringKey: RingKey,
  tileKey: TileKey,
): string {
  const key = `tile|${genVersion}|${ringKey}|${tileKey.level}/${tileKey.ts}/${tileKey.tu}`;
  return `tl_${hashCacheKey64(key)}.bin`;
}

/** Encodes an `OverviewData` band into a compact validated binary buffer. */
export function encodeOverviewBand(band: OverviewData): Uint8Array {
  const albedoBytes = band.albedo.byteLength;
  const heightsBytes = band.heights.byteLength;
  const total = OVERVIEW_HEADER_BYTES + albedoBytes + heightsBytes;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, OVERVIEW_MAGIC, true);
  dv.setUint32(4, FORMAT_VERSION, true);
  dv.setUint32(8, band.width >>> 0, true);
  dv.setUint32(12, band.height >>> 0, true);
  dv.setUint32(16, band.rows[0] >>> 0, true);
  dv.setUint32(20, band.rows[1] >>> 0, true);
  dv.setUint32(24, albedoBytes >>> 0, true);
  dv.setUint32(28, heightsBytes >>> 0, true);
  out.set(
    new Uint8Array(band.albedo.buffer, band.albedo.byteOffset, albedoBytes),
    OVERVIEW_HEADER_BYTES,
  );
  out.set(
    new Uint8Array(band.heights.buffer, band.heights.byteOffset, heightsBytes),
    OVERVIEW_HEADER_BYTES + albedoBytes,
  );
  return out;
}

/** Decodes & validates a binary overview band buffer, returning `null` if corrupt or mismatched. */
export function decodeOverviewBand(
  ringKey: RingKey,
  expectedWidth: number,
  expectedHeight: number,
  expectedRows: readonly [number, number],
  buf: ArrayBuffer,
): OverviewData | null {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < OVERVIEW_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== OVERVIEW_MAGIC) return null;
  if (dv.getUint32(4, true) !== FORMAT_VERSION) return null;
  const width = dv.getUint32(8, true);
  const height = dv.getUint32(12, true);
  const r0 = dv.getUint32(16, true);
  const r1 = dv.getUint32(20, true);
  const albedoBytes = dv.getUint32(24, true);
  const heightsBytes = dv.getUint32(28, true);
  if (
    width !== expectedWidth ||
    height !== expectedHeight ||
    r0 !== expectedRows[0] ||
    r1 !== expectedRows[1] ||
    r1 <= r0
  ) {
    return null;
  }
  const texels = width * (r1 - r0);
  if (albedoBytes !== texels * 4 || heightsBytes !== texels * 4) return null;
  if (buf.byteLength !== OVERVIEW_HEADER_BYTES + albedoBytes + heightsBytes) return null;

  const albedo = new Uint8Array(
    buf.slice(OVERVIEW_HEADER_BYTES, OVERVIEW_HEADER_BYTES + albedoBytes),
  );
  const heights = new Float32Array(
    buf.slice(
      OVERVIEW_HEADER_BYTES + albedoBytes,
      OVERVIEW_HEADER_BYTES + albedoBytes + heightsBytes,
    ),
  );
  return { ringKey, width, height, rows: [r0, r1], albedo, heights };
}

/** Encodes a `TileData` into a compact validated binary buffer. */
export function encodeTerrainTile(tile: TileData): Uint8Array {
  let flags = 0;
  const heightsBytes = tile.heights.byteLength;
  const materialBytes = tile.material.byteLength;
  const waterSurfaceBytes = tile.waterSurface ? tile.waterSurface.byteLength : 0;
  const waterFlowBytes = tile.waterFlow ? tile.waterFlow.byteLength : 0;
  const waterKindBytes = tile.waterKind ? tile.waterKind.byteLength : 0;
  if (tile.waterSurface) flags |= TILE_FLAG_WATER_SURFACE;
  if (tile.waterFlow) flags |= TILE_FLAG_WATER_FLOW;
  if (tile.waterKind) flags |= TILE_FLAG_WATER_KIND;

  const total =
    TILE_HEADER_BYTES +
    heightsBytes +
    waterSurfaceBytes +
    materialBytes +
    waterFlowBytes +
    waterKindBytes;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, TILE_MAGIC, true);
  dv.setUint32(4, FORMAT_VERSION, true);
  dv.setInt32(8, tile.key.level, true);
  dv.setInt32(12, tile.key.ts, true);
  dv.setInt32(16, tile.key.tu, true);
  dv.setFloat32(20, tile.minH, true);
  dv.setFloat32(24, tile.maxH, true);
  dv.setUint32(28, flags >>> 0, true);
  dv.setUint32(32, heightsBytes >>> 0, true);
  dv.setUint32(36, materialBytes >>> 0, true);
  dv.setUint32(40, waterSurfaceBytes >>> 0, true);
  dv.setUint32(44, waterFlowBytes >>> 0, true);

  let off = TILE_HEADER_BYTES;
  out.set(new Uint8Array(tile.heights.buffer, tile.heights.byteOffset, heightsBytes), off);
  off += heightsBytes;
  if (tile.waterSurface) {
    out.set(
      new Uint8Array(tile.waterSurface.buffer, tile.waterSurface.byteOffset, waterSurfaceBytes),
      off,
    );
    off += waterSurfaceBytes;
  }
  out.set(new Uint8Array(tile.material.buffer, tile.material.byteOffset, materialBytes), off);
  off += materialBytes;
  if (tile.waterFlow) {
    out.set(new Uint8Array(tile.waterFlow.buffer, tile.waterFlow.byteOffset, waterFlowBytes), off);
    off += waterFlowBytes;
  }
  if (tile.waterKind) {
    out.set(new Uint8Array(tile.waterKind.buffer, tile.waterKind.byteOffset, waterKindBytes), off);
  }
  return out;
}

/** Decodes & validates a binary terrain tile buffer, returning `null` if corrupt or mismatched. */
export function decodeTerrainTile(
  ringKey: RingKey,
  expectedKey: TileKey,
  buf: ArrayBuffer,
): TileData | null {
  if (!(buf instanceof ArrayBuffer) || buf.byteLength < TILE_HEADER_BYTES) return null;
  const dv = new DataView(buf);
  if (dv.getUint32(0, true) !== TILE_MAGIC) return null;
  if (dv.getUint32(4, true) !== FORMAT_VERSION) return null;
  const level = dv.getInt32(8, true);
  const ts = dv.getInt32(12, true);
  const tu = dv.getInt32(16, true);
  if (level !== expectedKey.level || ts !== expectedKey.ts || tu !== expectedKey.tu) return null;
  const minH = dv.getFloat32(20, true);
  const maxH = dv.getFloat32(24, true);
  const flags = dv.getUint32(28, true);
  const heightsBytes = dv.getUint32(32, true);
  const materialBytes = dv.getUint32(36, true);
  const waterSurfaceBytes = dv.getUint32(40, true);
  const waterFlowBytes = dv.getUint32(44, true);
  if (heightsBytes % 4 !== 0 || waterSurfaceBytes % 4 !== 0) return null;
  const waterKindBytes = (flags & TILE_FLAG_WATER_KIND) !== 0 ? materialBytes : 0;
  const expectedTotal =
    TILE_HEADER_BYTES +
    heightsBytes +
    waterSurfaceBytes +
    materialBytes +
    waterFlowBytes +
    waterKindBytes;
  if (buf.byteLength !== expectedTotal) return null;

  let off = TILE_HEADER_BYTES;
  const heights = new Float32Array(buf.slice(off, off + heightsBytes));
  off += heightsBytes;
  let waterSurface: Float32Array | undefined;
  if ((flags & TILE_FLAG_WATER_SURFACE) !== 0) {
    waterSurface = new Float32Array(buf.slice(off, off + waterSurfaceBytes));
    off += waterSurfaceBytes;
  }
  const material = new Uint8Array(buf.slice(off, off + materialBytes));
  off += materialBytes;
  let waterFlow: Int8Array | undefined;
  if ((flags & TILE_FLAG_WATER_FLOW) !== 0) {
    waterFlow = new Int8Array(buf.slice(off, off + waterFlowBytes));
    off += waterFlowBytes;
  }
  let waterKind: Uint8Array | undefined;
  if ((flags & TILE_FLAG_WATER_KIND) !== 0) {
    waterKind = new Uint8Array(buf.slice(off, off + waterKindBytes));
  }
  return {
    key: { level, ts, tu },
    ringKey,
    heights,
    material,
    minH,
    maxH,
    ...(waterSurface ? { waterSurface } : {}),
    ...(waterFlow ? { waterFlow } : {}),
    ...(waterKind ? { waterKind } : {}),
  };
}

function defaultGetRoot(): (() => Promise<OpfsDirectoryHandleLike>) | null {
  try {
    const storage = globalThis.navigator?.storage as
      | { getDirectory?: () => Promise<OpfsDirectoryHandleLike> }
      | undefined;
    const getDir = storage?.getDirectory;
    if (typeof getDir === 'function') {
      return () => getDir.call(storage);
    }
  } catch {
    // Ignore restricted storage getters.
  }
  return null;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

/**
 * Creates a bounded, versioned OPFS worldgen cache (`arcward-worldgen-cache-v1`).
 * Returns a clean no-op cache when OPFS is unavailable or throws.
 */
export function createOpfsWorldgenCache(opts: OpfsWorldgenCacheOptions = {}): OpfsWorldgenCache {
  const safeOpts: OpfsWorldgenCacheOptions = isPlainObject(opts)
    ? (opts as OpfsWorldgenCacheOptions)
    : {};
  const genVersion =
    typeof safeOpts.genVersion === 'string' && safeOpts.genVersion.length > 0
      ? safeOpts.genVersion
      : GEN_VERSION;
  const dirName =
    typeof safeOpts.dirName === 'string' && safeOpts.dirName.length > 0
      ? safeOpts.dirName
      : OPFS_WORLDGEN_CACHE_DIR;
  const maxBytes =
    typeof safeOpts.maxBytes === 'number' &&
    Number.isFinite(safeOpts.maxBytes) &&
    safeOpts.maxBytes > 0
      ? Math.floor(safeOpts.maxBytes)
      : DEFAULT_OPFS_CACHE_MAX_BYTES;
  const maxEntries =
    typeof safeOpts.maxEntries === 'number' &&
    Number.isFinite(safeOpts.maxEntries) &&
    safeOpts.maxEntries > 0
      ? Math.floor(safeOpts.maxEntries)
      : DEFAULT_OPFS_CACHE_MAX_ENTRIES;
  const getRoot = safeOpts.getRoot === undefined ? defaultGetRoot() : safeOpts.getRoot;
  const nowMs = typeof safeOpts.nowMs === 'function' ? safeOpts.nowMs : () => Date.now();

  let dirPromise: Promise<OpfsDirectoryHandleLike | null> | null = null;
  let disabled = getRoot === null;
  const entries = new Map<string, IndexEntry>();
  let totalBytes = 0;
  let hits = 0;
  let misses = 0;
  let writes = 0;
  let evictions = 0;
  let indexLoaded = false;

  const openDir = async (): Promise<OpfsDirectoryHandleLike | null> => {
    if (disabled || !getRoot) return null;
    if (!dirPromise) {
      dirPromise = (async () => {
        try {
          const root = await getRoot();
          return await root.getDirectoryHandle(dirName, { create: true });
        } catch {
          disabled = true;
          return null;
        }
      })();
    }
    const dir = await dirPromise;
    if (!dir) {
      disabled = true;
      return null;
    }
    if (!indexLoaded) {
      indexLoaded = true;
      await loadIndex(dir);
    }
    return dir;
  };

  const loadIndex = async (dir: OpfsDirectoryHandleLike): Promise<void> => {
    try {
      const fh = await dir.getFileHandle(OPFS_WORLDGEN_INDEX_FILE, { create: false });
      const file = await fh.getFile();
      const raw = await file.text();
      if (raw.length > MAX_INDEX_JSON_BYTES) return;
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainObject(parsed)) return;
      const storedGen = Object.hasOwn(parsed, 'genVersion') ? parsed.genVersion : undefined;
      const storedList = Object.hasOwn(parsed, 'entries') ? parsed.entries : undefined;
      if (!Array.isArray(storedList)) return;

      // Generator schema changed: purge stale cached files cleanly.
      if (storedGen !== genVersion) {
        for (const item of storedList) {
          if (isPlainObject(item) && typeof item.file === 'string') {
            await dir.removeEntry(item.file).catch(() => {});
          }
        }
        await saveIndex(dir);
        return;
      }

      entries.clear();
      totalBytes = 0;
      for (const item of storedList) {
        if (!isPlainObject(item)) continue;
        const fileName = Object.hasOwn(item, 'file') ? item.file : undefined;
        const bytes = Object.hasOwn(item, 'bytes') ? item.bytes : undefined;
        const lastAccessMs = Object.hasOwn(item, 'lastAccessMs') ? item.lastAccessMs : undefined;
        if (
          typeof fileName === 'string' &&
          /^(ov|tl|iw)_[0-9a-f]{16}\.bin$/.test(fileName) &&
          typeof bytes === 'number' &&
          Number.isFinite(bytes) &&
          bytes > 0 &&
          typeof lastAccessMs === 'number' &&
          Number.isFinite(lastAccessMs)
        ) {
          entries.set(fileName, { file: fileName, bytes: Math.floor(bytes), lastAccessMs });
          totalBytes += Math.floor(bytes);
        }
      }
    } catch {
      // Missing or corrupt index: start fresh cleanly.
    }
  };

  const saveIndex = async (dir: OpfsDirectoryHandleLike): Promise<void> => {
    try {
      const payload: PersistedIndex = {
        version: FORMAT_VERSION,
        genVersion,
        entries: [...entries.values()],
      };
      const fh = await dir.getFileHandle(OPFS_WORLDGEN_INDEX_FILE, { create: true });
      const writable = await fh.createWritable();
      await writable.write(JSON.stringify(payload));
      await writable.close();
    } catch {
      // Ignore index write failure (quota/private mode).
    }
  };

  const evictIfNeeded = async (
    dir: OpfsDirectoryHandleLike,
    incomingBytes: number,
  ): Promise<void> => {
    while (
      entries.size > 0 &&
      (totalBytes + incomingBytes > maxBytes || entries.size >= maxEntries)
    ) {
      let oldestKey: string | null = null;
      let oldestMs = Number.POSITIVE_INFINITY;
      for (const [k, v] of entries) {
        if (v.lastAccessMs < oldestMs) {
          oldestMs = v.lastAccessMs;
          oldestKey = k;
        }
      }
      if (!oldestKey) break;
      const victim = entries.get(oldestKey);
      entries.delete(oldestKey);
      if (victim) totalBytes = Math.max(0, totalBytes - victim.bytes);
      evictions++;
      await dir.removeEntry(oldestKey).catch(() => {});
    }
  };

  const readFileBytes = async (fileName: string): Promise<ArrayBuffer | null> => {
    const dir = await openDir();
    if (!dir) {
      misses++;
      return null;
    }
    try {
      const fh = await dir.getFileHandle(fileName, { create: false });
      const file = await fh.getFile();
      const buf = await file.arrayBuffer();
      const entry = entries.get(fileName);
      if (entry) {
        entry.lastAccessMs = nowMs();
      } else if (buf.byteLength > 0) {
        entries.set(fileName, { file: fileName, bytes: buf.byteLength, lastAccessMs: nowMs() });
        totalBytes += buf.byteLength;
      }
      return buf;
    } catch {
      misses++;
      return null;
    }
  };

  const writeFileBytes = async (fileName: string, bytes: Uint8Array): Promise<boolean> => {
    if (bytes.byteLength <= 0 || bytes.byteLength > maxBytes) return false;
    const dir = await openDir();
    if (!dir) return false;
    try {
      const existing = entries.get(fileName);
      if (existing) {
        totalBytes = Math.max(0, totalBytes - existing.bytes);
        entries.delete(fileName);
      }
      await evictIfNeeded(dir, bytes.byteLength);
      const fh = await dir.getFileHandle(fileName, { create: true });
      const writable = await fh.createWritable();
      await writable.write(bytes);
      await writable.close();
      entries.set(fileName, {
        file: fileName,
        bytes: bytes.byteLength,
        lastAccessMs: nowMs(),
      });
      totalBytes += bytes.byteLength;
      writes++;
      await saveIndex(dir);
      return true;
    } catch {
      return false;
    }
  };

  const inlandFile = (key: RingKey, width: number, height: number) =>
    `iw_${hashCacheKey64(`inland-v1|${genVersion}|${key}|${width}x${height}`)}.bin`;
  // A slow progress write must never close after the finished snapshot.
  let inlandWrite = Promise.resolve(true);
  return {
    async readInland(key, width, height) {
      await inlandWrite;
      const bytes = await readFileBytes(inlandFile(key, width, height));
      if (bytes) hits++;
      return bytes;
    },
    writeInland(key, width, height, bytes) {
      inlandWrite = inlandWrite.then(() => writeFileBytes(inlandFile(key, width, height), bytes));
      return inlandWrite;
    },
    async readOverviewBand(ringKey, width, height, rows) {
      const fileName = buildOverviewCacheFileName(genVersion, ringKey, width, height, rows);
      const buf = await readFileBytes(fileName);
      if (!buf) return null;
      const decoded = decodeOverviewBand(ringKey, width, height, rows, buf);
      if (!decoded) {
        misses++;
        const dir = await openDir();
        await dir?.removeEntry(fileName).catch(() => {});
        return null;
      }
      hits++;
      return decoded;
    },
    async writeOverviewBand(ringKey, band) {
      const fileName = buildOverviewCacheFileName(
        genVersion,
        ringKey,
        band.width,
        band.height,
        band.rows,
      );
      return writeFileBytes(fileName, encodeOverviewBand(band));
    },
    async readTerrainTile(ringKey, key) {
      const fileName = buildTileCacheFileName(genVersion, ringKey, key);
      const buf = await readFileBytes(fileName);
      if (!buf) return null;
      const decoded = decodeTerrainTile(ringKey, key, buf);
      if (!decoded) {
        misses++;
        const dir = await openDir();
        await dir?.removeEntry(fileName).catch(() => {});
        return null;
      }
      hits++;
      return decoded;
    },
    async writeTerrainTile(ringKey, tile) {
      const fileName = buildTileCacheFileName(genVersion, ringKey, tile.key);
      return writeFileBytes(fileName, encodeTerrainTile(tile));
    },
    async clear() {
      const dir = await openDir();
      if (dir) {
        for (const fileName of entries.keys()) {
          await dir.removeEntry(fileName).catch(() => {});
        }
        await dir.removeEntry(OPFS_WORLDGEN_INDEX_FILE).catch(() => {});
      }
      entries.clear();
      totalBytes = 0;
    },
    getStats() {
      return {
        available: !disabled,
        hits,
        misses,
        writes,
        evictions,
        totalBytes,
        entryCount: entries.size,
      };
    },
  };
}
