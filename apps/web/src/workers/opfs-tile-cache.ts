// Bounded worker-side binary tile cache backed by OPFS `FileSystemSyncAccessHandle`
// (docs/design/38-chrome-capabilities.md, Refs #4797 Slice 2).
//
// Design:
// - Strictly worker-only and feature-detected (`navigator.storage.getDirectory` +
//   `FileSystemFileHandle.createSyncAccessHandle`). Degrades silently to a zero-throw no-op
//   handle on main thread, Safari/Firefox private browsing, Node, quota errors, or lock
//   contention (`NoModificationAllowedError`).
// - Single bounded fixed-slot binary packfile (`arcward-tile-cache-<shard>.bin`) with a 64 B
//   file header + N fixed-size slots (default 64 KiB/slot, 32 MiB cap = 512 tiles). Holding
//   one open `FileSystemSyncAccessHandle` makes hot-path `get()` / `put()` 100% synchronous
//   with a single reusable scratch buffer, CRC32 integrity verification, exact key matching,
//   persistent monotonic LRU eviction, and automatic version-mismatch eviction.
// - Zero workspace package imports and zero main-thread cold-boot cost.

const FILE_MAGIC = 0x41575443; // 'AWTC'
const FORMAT_VERSION = 1;
const FILE_HEADER_BYTES = 64;

const SLOT_MAGIC = 0x534c4f54; // 'SLOT'
const SLOT_HEADER_BYTES = 160;
const MAX_KEY_UTF8_BYTES = 128; // stored in slot header bytes [32..159]
const SLOT_KEY_OFFSET = 32;

const MIN_SLOT_BYTES = 512;
const MAX_SLOT_BYTES = 1024 * 1024; // 1 MiB per slot ceiling
const DEFAULT_SLOT_BYTES = 64 * 1024; // 64 KiB covers dry (~22 KiB) & wet (~52 KiB) 67x67 tiles
const DEFAULT_MAX_BYTES = 32 * 1024 * 1024; // 32 MiB total cap (512 x 64 KiB slots)
const DEFAULT_DIR_NAME = 'arcward-tile-cache';
const DEFAULT_FILE_PREFIX = 'tiles-s';
const MAX_DIR_NAME_CHARS = 64;

const SAFE_TOKEN_RE = /^[A-Za-z0-9._-]{1,48}$/;

/** Minimal OPFS `FileSystemSyncAccessHandle` surface used by the worker binary cache. */
export interface SyncAccessHandleLike {
  getSize(): number;
  read(buffer: ArrayBufferView, options?: { at?: number }): number;
  write(buffer: ArrayBufferView, options?: { at?: number }): number;
  truncate(newSize: number): void;
  flush(): void;
  close(): void;
}

/** Minimal OPFS `FileSystemFileHandle` surface supporting `createSyncAccessHandle`. */
export interface OpfsFileHandleLike {
  createSyncAccessHandle?(): Promise<SyncAccessHandleLike>;
}

/** Minimal OPFS `FileSystemDirectoryHandle` surface. */
export interface OpfsDirectoryHandleLike {
  getDirectoryHandle(
    name: string,
    options?: { create?: boolean },
  ): Promise<OpfsDirectoryHandleLike>;
  getFileHandle(name: string, options?: { create?: boolean }): Promise<OpfsFileHandleLike>;
  removeEntry?(name: string, options?: { recursive?: boolean }): Promise<void>;
}

/** Deterministic binary tile cache key (`generatorId`, `ringHash`, `version`, `lod`, `tx`, `tz`). */
export interface TileCacheKey {
  readonly generatorId: string;
  readonly ringHash: string;
  readonly version: number;
  readonly lod: number;
  readonly tx: number;
  readonly tz: number;
}

export interface OpfsTileCacheOptions {
  /** Monotonic generator / binary schema version; mismatches evict stale cache data automatically. */
  readonly version: number;
  /** Maximum total packfile payload capacity in bytes (default `32 MiB`). */
  readonly maxBytes?: number;
  /** Fixed byte stride per tile slot including header (default `64 KiB`). */
  readonly slotBytes?: number;
  /** Optional hard cap on total resident entries (bounded by `floor(maxBytes / slotBytes)`). */
  readonly maxEntries?: number;
  /** Worker shard index (`0..15`, default `0`) so parallel workers never contend on one lock. */
  readonly shardId?: number;
  /** OPFS subdirectory name (default `'arcward-tile-cache'`). */
  readonly directoryName?: string;
  /** Injectable OPFS root resolver (defaults to `navigator.storage.getDirectory`). */
  readonly getDirectory?: () => Promise<OpfsDirectoryHandleLike>;
}

export interface OpfsTileCacheStats {
  readonly available: boolean;
  readonly backend: 'opfs-sync' | 'none';
  readonly version: number;
  readonly slotBytes: number;
  readonly maxEntries: number;
  readonly maxPayloadBytes: number;
  readonly entries: number;
  readonly usedBytes: number;
  readonly hits: number;
  readonly misses: number;
  readonly puts: number;
  readonly evictions: number;
  readonly versionEvictions: number;
  readonly corruptions: number;
  readonly writeErrors: number;
}

export interface OpfsTileCache {
  readonly available: boolean;
  readonly backend: 'opfs-sync' | 'none';
  readonly version: number;
  readonly maxEntries: number;
  readonly maxPayloadBytes: number;
  /** Synchronous hot-path tile lookup. Returns a fresh copy or `null` on miss / corruption. */
  get(key: TileCacheKey): Uint8Array | null;
  /** Synchronous hot-path tile store with automatic LRU eviction. Returns `true` if persisted. */
  put(key: TileCacheKey, payload: Uint8Array): boolean;
  /** Synchronous lookup without modifying LRU order. */
  has(key: TileCacheKey): boolean;
  /** Deletes one cached tile entry if present. Returns `true` if removed. */
  delete(key: TileCacheKey): boolean;
  /** Evicts all cached entries immediately and resets the packfile to an empty header. */
  clear(): void;
  /** Flushes pending writes to storage (no-op when unavailable or closed). */
  flush(): void;
  /** Returns a snapshot of cache counters and footprint. */
  stats(): OpfsTileCacheStats;
  /** Flushes and releases the underlying `FileSystemSyncAccessHandle`. Idempotent. */
  close(): void;
}

interface SlotMeta {
  readonly slotIndex: number;
  readonly key: string;
  readonly payloadLen: number;
  lruSeq: number;
}

// Standard IEEE 802.3 CRC32 lookup table (polynomial 0xedb88320).
const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let b = 0; b < 8; b++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(bytes: Uint8Array, start = 0, length = bytes.length - start): number {
  let crc = 0xffffffff;
  const end = start + length;
  for (let i = start; i < end; i++) {
    crc = (CRC32_TABLE[(crc ^ (bytes[i] ?? 0)) & 0xff] as number) ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function normalizeZero(n: number): number {
  return n === 0 ? 0 : n;
}

function isSafeInt(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v);
}

function sanitizeVersion(v: number): number {
  if (!Number.isFinite(v) || v < 0) return 0;
  return Math.min(0xffffffff, Math.floor(v)) >>> 0;
}

function sanitizeDirName(name: string | undefined): string {
  if (typeof name !== 'string') return DEFAULT_DIR_NAME;
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_DIR_NAME_CHARS || !SAFE_TOKEN_RE.test(trimmed)) {
    return DEFAULT_DIR_NAME;
  }
  return trimmed;
}

function sanitizeShardId(shardId: number | undefined): number {
  if (typeof shardId !== 'number' || !Number.isFinite(shardId)) return 0;
  return Math.max(0, Math.min(15, Math.floor(shardId)));
}

/**
 * Formats a deterministic, collision-free canonical key string for `(generatorId, ringHash,
 * version, lod, tx, tz)`, or returns `null` when any field is invalid or exceeds key bounds.
 */
export function formatTileCacheKey(key: TileCacheKey | null | undefined): string | null {
  if (!key || typeof key !== 'object') return null;
  if (typeof key.generatorId !== 'string' || !SAFE_TOKEN_RE.test(key.generatorId)) return null;
  if (typeof key.ringHash !== 'string' || !SAFE_TOKEN_RE.test(key.ringHash)) return null;
  if (!isSafeInt(key.version) || key.version < 0 || key.version > 0xffffffff) return null;
  if (!isSafeInt(key.lod) || key.lod < 0 || key.lod > 64) return null;
  if (!isSafeInt(key.tx) || !isSafeInt(key.tz)) return null;
  const canonical = `${key.generatorId}|${key.ringHash}|v${normalizeZero(key.version)}|L${normalizeZero(key.lod)}|${normalizeZero(key.tx)}|${normalizeZero(key.tz)}`;
  const encoded = textEncoder.encode(canonical);
  if (encoded.byteLength > MAX_KEY_UTF8_BYTES) return null;
  return canonical;
}

/**
 * Feature-detects whether the current runtime appears to support OPFS
 * `FileSystemSyncAccessHandle` (available in Dedicated Web Workers in Chromium, Firefox,
 * and Safari; absent on the main thread and in Node).
 */
export function isOpfsSyncAccessSupported(): boolean {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as { storage?: { getDirectory?: unknown } })
      : undefined;
  if (typeof nav?.storage?.getDirectory !== 'function') return false;
  const handleCtor = (
    globalThis as {
      FileSystemFileHandle?: { prototype?: { createSyncAccessHandle?: unknown } };
    }
  ).FileSystemFileHandle;
  return typeof handleCtor?.prototype?.createSyncAccessHandle === 'function';
}

function createNoopTileCache(
  version: number,
  slotBytes: number,
  maxEntries: number,
): OpfsTileCache {
  const maxPayloadBytes = Math.max(0, slotBytes - SLOT_HEADER_BYTES);
  let misses = 0;
  return {
    available: false,
    backend: 'none',
    version,
    maxEntries,
    maxPayloadBytes,
    get() {
      misses++;
      return null;
    },
    put() {
      return false;
    },
    has() {
      return false;
    },
    delete() {
      return false;
    },
    clear() {},
    flush() {},
    stats() {
      return {
        available: false,
        backend: 'none',
        version,
        slotBytes,
        maxEntries,
        maxPayloadBytes,
        entries: 0,
        usedBytes: 0,
        hits: 0,
        misses,
        puts: 0,
        evictions: 0,
        versionEvictions: 0,
        corruptions: 0,
        writeErrors: 0,
      };
    },
    close() {},
  };
}

function encodeFileHeader(
  buf: Uint8Array,
  version: number,
  slotBytes: number,
  slotCount: number,
  nextLruSeq: number,
): void {
  buf.fill(0, 0, FILE_HEADER_BYTES);
  const view = new DataView(buf.buffer, buf.byteOffset, FILE_HEADER_BYTES);
  view.setUint32(0, FILE_MAGIC, true);
  view.setUint32(4, FORMAT_VERSION, true);
  view.setUint32(8, version >>> 0, true);
  view.setUint32(12, slotBytes >>> 0, true);
  view.setUint32(16, slotCount >>> 0, true);
  view.setFloat64(20, nextLruSeq, true);
  view.setUint32(28, crc32(buf, 0, 28), true);
}

interface ParsedFileHeader {
  readonly version: number;
  readonly slotBytes: number;
  readonly slotCount: number;
  readonly nextLruSeq: number;
}

function parseFileHeader(buf: Uint8Array): ParsedFileHeader | null {
  if (buf.byteLength < FILE_HEADER_BYTES) return null;
  const view = new DataView(buf.buffer, buf.byteOffset, FILE_HEADER_BYTES);
  if (view.getUint32(0, true) !== FILE_MAGIC) return null;
  if (view.getUint32(4, true) !== FORMAT_VERSION) return null;
  const expectedCrc = view.getUint32(28, true);
  if (crc32(buf, 0, 28) !== expectedCrc) return null;
  const version = view.getUint32(8, true);
  const slotBytes = view.getUint32(12, true);
  const slotCount = view.getUint32(16, true);
  const nextLruSeq = view.getFloat64(20, true);
  if (!Number.isFinite(nextLruSeq) || nextLruSeq < 0) return null;
  return { version, slotBytes, slotCount, nextLruSeq };
}

class SyncOpfsTileCache implements OpfsTileCache {
  readonly available = true;
  readonly backend = 'opfs-sync' as const;
  readonly version: number;
  readonly maxEntries: number;
  readonly maxPayloadBytes: number;

  readonly #slotBytes: number;
  readonly #handle: SyncAccessHandleLike;
  readonly #index = new Map<string, SlotMeta>();
  readonly #freeSlots: number[] = [];
  readonly #headerBuf = new Uint8Array(FILE_HEADER_BYTES);
  readonly #slotHeaderBuf = new Uint8Array(SLOT_HEADER_BYTES);
  readonly #slotScratch: Uint8Array;
  readonly #lruScratch = new Uint8Array(8);
  readonly #lruView: DataView;

  #nextLruSeq = 1;
  #usedBytes = 0;
  #hits = 0;
  #misses = 0;
  #puts = 0;
  #evictions = 0;
  #versionEvictions = 0;
  #corruptions = 0;
  #writeErrors = 0;
  #closed = false;

  constructor(
    handle: SyncAccessHandleLike,
    version: number,
    slotBytes: number,
    maxEntries: number,
  ) {
    this.#handle = handle;
    this.version = version;
    this.#slotBytes = slotBytes;
    this.maxEntries = maxEntries;
    this.maxPayloadBytes = slotBytes - SLOT_HEADER_BYTES;
    this.#slotScratch = new Uint8Array(slotBytes);
    this.#lruView = new DataView(this.#lruScratch.buffer);

    this.#initOrRecover();
  }

  #slotOffset(slotIndex: number): number {
    return FILE_HEADER_BYTES + slotIndex * this.#slotBytes;
  }

  #writeFileHeader(): void {
    encodeFileHeader(
      this.#headerBuf,
      this.version,
      this.#slotBytes,
      this.maxEntries,
      this.#nextLruSeq,
    );
    this.#handle.write(this.#headerBuf, { at: 0 });
  }

  #resetPackfile(countVersionEviction: boolean): void {
    if (countVersionEviction) {
      this.#versionEvictions++;
    }
    this.#index.clear();
    this.#freeSlots.length = 0;
    for (let i = this.maxEntries - 1; i >= 0; i--) {
      this.#freeSlots.push(i);
    }
    this.#usedBytes = 0;
    this.#nextLruSeq = 1;
    this.#handle.truncate(FILE_HEADER_BYTES);
    this.#writeFileHeader();
    this.#handle.flush();
  }

  #initOrRecover(): void {
    const fileSize = this.#handle.getSize();
    if (fileSize < FILE_HEADER_BYTES) {
      this.#resetPackfile(false);
      return;
    }
    const readBytes = this.#handle.read(this.#headerBuf, { at: 0 });
    const header = readBytes >= FILE_HEADER_BYTES ? parseFileHeader(this.#headerBuf) : null;
    if (!header) {
      this.#corruptions++;
      this.#resetPackfile(false);
      return;
    }
    // Version or geometry mismatch: evict stale cache data cleanly.
    if (
      header.version !== this.version ||
      header.slotBytes !== this.#slotBytes ||
      header.slotCount !== this.maxEntries
    ) {
      this.#resetPackfile(header.version !== this.version);
      return;
    }

    this.#nextLruSeq = Math.max(1, header.nextLruSeq);
    const maxSlotsOnDisk = Math.min(
      this.maxEntries,
      Math.floor((fileSize - FILE_HEADER_BYTES) / this.#slotBytes),
    );

    const occupied = new Set<number>();
    for (let slotIndex = 0; slotIndex < maxSlotsOnDisk; slotIndex++) {
      const offset = this.#slotOffset(slotIndex);
      const n = this.#handle.read(this.#slotHeaderBuf, { at: offset });
      if (n < SLOT_HEADER_BYTES) continue;
      const view = new DataView(
        this.#slotHeaderBuf.buffer,
        this.#slotHeaderBuf.byteOffset,
        SLOT_HEADER_BYTES,
      );
      const magic = view.getUint32(0, true);
      if (magic === 0) continue;
      if (magic !== SLOT_MAGIC) {
        this.#corruptions++;
        continue;
      }
      const entryVersion = view.getUint32(4, true);
      const lruSeq = view.getFloat64(8, true);
      const keyLen = view.getUint32(16, true);
      const payloadLen = view.getUint32(20, true);
      if (
        entryVersion !== this.version ||
        !Number.isFinite(lruSeq) ||
        lruSeq < 0 ||
        keyLen === 0 ||
        keyLen > MAX_KEY_UTF8_BYTES ||
        payloadLen > this.maxPayloadBytes
      ) {
        if (entryVersion !== this.version) this.#versionEvictions++;
        else this.#corruptions++;
        continue;
      }
      const key = textDecoder.decode(
        this.#slotHeaderBuf.subarray(SLOT_KEY_OFFSET, SLOT_KEY_OFFSET + keyLen),
      );
      const prev = this.#index.get(key);
      if (prev) {
        // Keep whichever duplicate slot has the newer LRU sequence.
        if (lruSeq > prev.lruSeq) {
          occupied.delete(prev.slotIndex);
          this.#usedBytes -= prev.payloadLen;
        } else {
          continue;
        }
      }
      this.#index.set(key, { slotIndex, key, payloadLen, lruSeq });
      occupied.add(slotIndex);
      this.#usedBytes += payloadLen;
      if (lruSeq >= this.#nextLruSeq) {
        this.#nextLruSeq = lruSeq + 1;
      }
    }

    for (let i = this.maxEntries - 1; i >= 0; i--) {
      if (!occupied.has(i)) this.#freeSlots.push(i);
    }
  }

  #invalidateSlot(slotIndex: number): void {
    try {
      this.#slotHeaderBuf.fill(0, 0, 4);
      this.#handle.write(this.#slotHeaderBuf.subarray(0, 4), {
        at: this.#slotOffset(slotIndex),
      });
    } catch {
      this.#writeErrors++;
    }
  }

  #evictLru(): number {
    let victim: SlotMeta | null = null;
    for (const meta of this.#index.values()) {
      if (!victim || meta.lruSeq < victim.lruSeq) {
        victim = meta;
      }
    }
    if (!victim) {
      return 0;
    }
    this.#index.delete(victim.key);
    this.#usedBytes = Math.max(0, this.#usedBytes - victim.payloadLen);
    this.#evictions++;
    return victim.slotIndex;
  }

  has(key: TileCacheKey): boolean {
    if (this.#closed) return false;
    if (key.version !== this.version) return false;
    const canonical = formatTileCacheKey(key);
    return canonical !== null && this.#index.has(canonical);
  }

  get(key: TileCacheKey): Uint8Array | null {
    if (this.#closed) {
      this.#misses++;
      return null;
    }
    if (key.version !== this.version) {
      this.#misses++;
      return null;
    }
    const canonical = formatTileCacheKey(key);
    if (!canonical) {
      this.#misses++;
      return null;
    }
    const meta = this.#index.get(canonical);
    if (!meta) {
      this.#misses++;
      return null;
    }

    const totalLen = SLOT_HEADER_BYTES + meta.payloadLen;
    const offset = this.#slotOffset(meta.slotIndex);
    try {
      const readLen = this.#handle.read(this.#slotScratch.subarray(0, totalLen), { at: offset });
      if (readLen < totalLen) {
        this.#corruptions++;
        this.#index.delete(canonical);
        this.#usedBytes = Math.max(0, this.#usedBytes - meta.payloadLen);
        this.#freeSlots.push(meta.slotIndex);
        this.#invalidateSlot(meta.slotIndex);
        this.#misses++;
        return null;
      }
      const view = new DataView(
        this.#slotScratch.buffer,
        this.#slotScratch.byteOffset,
        SLOT_HEADER_BYTES,
      );
      const magic = view.getUint32(0, true);
      const entryVersion = view.getUint32(4, true);
      const keyLen = view.getUint32(16, true);
      const payloadLen = view.getUint32(20, true);
      const storedCrc = view.getUint32(24, true);

      if (
        magic !== SLOT_MAGIC ||
        entryVersion !== this.version ||
        payloadLen !== meta.payloadLen ||
        keyLen === 0 ||
        keyLen > MAX_KEY_UTF8_BYTES
      ) {
        this.#corruptions++;
        this.#index.delete(canonical);
        this.#usedBytes = Math.max(0, this.#usedBytes - meta.payloadLen);
        this.#freeSlots.push(meta.slotIndex);
        this.#invalidateSlot(meta.slotIndex);
        this.#misses++;
        return null;
      }

      const decodedKey = textDecoder.decode(
        this.#slotScratch.subarray(SLOT_KEY_OFFSET, SLOT_KEY_OFFSET + keyLen),
      );
      const computedCrc = crc32(
        this.#slotScratch,
        SLOT_KEY_OFFSET,
        MAX_KEY_UTF8_BYTES + payloadLen,
      );
      if (decodedKey !== canonical || computedCrc !== storedCrc) {
        this.#corruptions++;
        this.#index.delete(canonical);
        this.#usedBytes = Math.max(0, this.#usedBytes - meta.payloadLen);
        this.#freeSlots.push(meta.slotIndex);
        this.#invalidateSlot(meta.slotIndex);
        this.#misses++;
        return null;
      }

      const nextSeq = this.#nextLruSeq++;
      meta.lruSeq = nextSeq;
      this.#lruView.setFloat64(0, nextSeq, true);
      try {
        this.#handle.write(this.#lruScratch, { at: offset + 8 });
      } catch {
        // Non-fatal: payload already verified cleanly; best-effort LRU timestamp update.
        this.#writeErrors++;
      }

      const out = new Uint8Array(payloadLen);
      out.set(this.#slotScratch.subarray(SLOT_HEADER_BYTES, SLOT_HEADER_BYTES + payloadLen));
      this.#hits++;
      return out;
    } catch {
      this.#corruptions++;
      this.#misses++;
      return null;
    }
  }

  put(key: TileCacheKey, payload: Uint8Array): boolean {
    if (this.#closed) return false;
    if (key.version !== this.version) return false;
    if (!(payload instanceof Uint8Array)) return false;
    if (payload.byteLength > this.maxPayloadBytes) return false;
    const canonical = formatTileCacheKey(key);
    if (!canonical) return false;

    const keyBytes = textEncoder.encode(canonical);
    if (keyBytes.byteLength === 0 || keyBytes.byteLength > MAX_KEY_UTF8_BYTES) return false;

    const existing = this.#index.get(canonical);
    let slotIndex: number;
    let prevPayloadLen = 0;
    if (existing) {
      slotIndex = existing.slotIndex;
      prevPayloadLen = existing.payloadLen;
    } else if (this.#freeSlots.length > 0) {
      slotIndex = this.#freeSlots.pop() as number;
    } else {
      slotIndex = this.#evictLru();
    }

    const nextSeq = this.#nextLruSeq++;
    const totalLen = SLOT_HEADER_BYTES + payload.byteLength;
    this.#slotScratch.fill(0, 0, SLOT_HEADER_BYTES);
    this.#slotScratch.set(keyBytes, SLOT_KEY_OFFSET);
    this.#slotScratch.set(payload, SLOT_HEADER_BYTES);

    const payloadCrc = crc32(
      this.#slotScratch,
      SLOT_KEY_OFFSET,
      MAX_KEY_UTF8_BYTES + payload.byteLength,
    );
    const view = new DataView(
      this.#slotScratch.buffer,
      this.#slotScratch.byteOffset,
      SLOT_HEADER_BYTES,
    );
    view.setUint32(0, SLOT_MAGIC, true);
    view.setUint32(4, this.version >>> 0, true);
    view.setFloat64(8, nextSeq, true);
    view.setUint32(16, keyBytes.byteLength >>> 0, true);
    view.setUint32(20, payload.byteLength >>> 0, true);
    view.setUint32(24, payloadCrc >>> 0, true);
    view.setUint32(28, 0, true);

    try {
      const offset = this.#slotOffset(slotIndex);
      const written = this.#handle.write(this.#slotScratch.subarray(0, totalLen), { at: offset });
      if (written < totalLen) {
        this.#writeErrors++;
        if (!existing) this.#freeSlots.push(slotIndex);
        return false;
      }
      // Ensure file size covers the end of the slot so recovery scans the full slot cleanly.
      const requiredSize = offset + this.#slotBytes;
      if (this.#handle.getSize() < requiredSize) {
        this.#handle.truncate(requiredSize);
      }
    } catch {
      this.#writeErrors++;
      if (!existing) this.#freeSlots.push(slotIndex);
      return false;
    }

    if (existing) {
      this.#usedBytes = Math.max(0, this.#usedBytes - prevPayloadLen) + payload.byteLength;
    } else {
      this.#usedBytes += payload.byteLength;
    }
    this.#index.set(canonical, {
      slotIndex,
      key: canonical,
      payloadLen: payload.byteLength,
      lruSeq: nextSeq,
    });
    this.#puts++;
    return true;
  }

  delete(key: TileCacheKey): boolean {
    if (this.#closed) return false;
    if (key.version !== this.version) return false;
    const canonical = formatTileCacheKey(key);
    if (!canonical) return false;
    const meta = this.#index.get(canonical);
    if (!meta) return false;
    this.#index.delete(canonical);
    this.#usedBytes = Math.max(0, this.#usedBytes - meta.payloadLen);
    this.#freeSlots.push(meta.slotIndex);
    this.#invalidateSlot(meta.slotIndex);
    return true;
  }

  clear(): void {
    if (this.#closed) return;
    try {
      this.#resetPackfile(false);
    } catch {
      this.#writeErrors++;
    }
  }

  flush(): void {
    if (this.#closed) return;
    try {
      this.#writeFileHeader();
      this.#handle.flush();
    } catch {
      this.#writeErrors++;
    }
  }

  stats(): OpfsTileCacheStats {
    return {
      available: !this.#closed,
      backend: 'opfs-sync',
      version: this.version,
      slotBytes: this.#slotBytes,
      maxEntries: this.maxEntries,
      maxPayloadBytes: this.maxPayloadBytes,
      entries: this.#index.size,
      usedBytes: this.#usedBytes,
      hits: this.#hits,
      misses: this.#misses,
      puts: this.#puts,
      evictions: this.#evictions,
      versionEvictions: this.#versionEvictions,
      corruptions: this.#corruptions,
      writeErrors: this.#writeErrors,
    };
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#writeFileHeader();
      this.#handle.flush();
    } catch {
      // Best-effort flush before releasing the exclusive OPFS lock.
    }
    try {
      this.#handle.close();
    } catch {
      // Ignore secondary close errors.
    }
  }
}

/**
 * Opens (or creates) a bounded worker-side OPFS `FileSystemSyncAccessHandle` binary tile cache.
 *
 * Never throws: when OPFS or `createSyncAccessHandle` is unavailable (main thread, Safari/Firefox
 * private browsing, Node, quota exceeded, or another worker holding the shard lock), returns a
 * safe no-op cache with `available: false` and `backend: 'none'`.
 */
export async function openOpfsTileCache(opts: OpfsTileCacheOptions): Promise<OpfsTileCache> {
  const version = sanitizeVersion(opts.version);
  const rawSlotBytes =
    typeof opts.slotBytes === 'number' && Number.isFinite(opts.slotBytes)
      ? Math.floor(opts.slotBytes)
      : DEFAULT_SLOT_BYTES;
  const slotBytes = Math.max(MIN_SLOT_BYTES, Math.min(MAX_SLOT_BYTES, rawSlotBytes));

  const rawMaxBytes =
    typeof opts.maxBytes === 'number' && Number.isFinite(opts.maxBytes) && opts.maxBytes > 0
      ? Math.floor(opts.maxBytes)
      : DEFAULT_MAX_BYTES;
  const capacityByBytes = Math.max(1, Math.floor(rawMaxBytes / slotBytes));
  const rawMaxEntries =
    typeof opts.maxEntries === 'number' && Number.isFinite(opts.maxEntries) && opts.maxEntries >= 1
      ? Math.floor(opts.maxEntries)
      : capacityByBytes;
  const maxEntries = Math.max(1, Math.min(capacityByBytes, rawMaxEntries));

  const getDir =
    opts.getDirectory ??
    (typeof navigator !== 'undefined' &&
    typeof (navigator as { storage?: { getDirectory?: () => Promise<OpfsDirectoryHandleLike> } })
      .storage?.getDirectory === 'function'
      ? () =>
          (
            navigator as unknown as {
              storage: { getDirectory(): Promise<OpfsDirectoryHandleLike> };
            }
          ).storage.getDirectory()
      : null);

  if (!getDir) {
    return createNoopTileCache(version, slotBytes, maxEntries);
  }

  let syncHandle: SyncAccessHandleLike | null = null;
  try {
    const root = await getDir();
    if (!root || typeof root.getDirectoryHandle !== 'function') {
      return createNoopTileCache(version, slotBytes, maxEntries);
    }
    const dirName = sanitizeDirName(opts.directoryName);
    const dir = await root.getDirectoryHandle(dirName, { create: true });
    if (!dir || typeof dir.getFileHandle !== 'function') {
      return createNoopTileCache(version, slotBytes, maxEntries);
    }
    const shard = sanitizeShardId(opts.shardId);
    const fileHandle = await dir.getFileHandle(`${DEFAULT_FILE_PREFIX}${shard}.bin`, {
      create: true,
    });
    if (!fileHandle || typeof fileHandle.createSyncAccessHandle !== 'function') {
      return createNoopTileCache(version, slotBytes, maxEntries);
    }
    syncHandle = await fileHandle.createSyncAccessHandle();
    if (
      !syncHandle ||
      typeof syncHandle.read !== 'function' ||
      typeof syncHandle.write !== 'function' ||
      typeof syncHandle.getSize !== 'function' ||
      typeof syncHandle.truncate !== 'function' ||
      typeof syncHandle.flush !== 'function' ||
      typeof syncHandle.close !== 'function'
    ) {
      try {
        syncHandle?.close?.();
      } catch {
        // Ignore cleanup failure on malformed handle.
      }
      return createNoopTileCache(version, slotBytes, maxEntries);
    }
    return new SyncOpfsTileCache(syncHandle, version, slotBytes, maxEntries);
  } catch {
    try {
      syncHandle?.close();
    } catch {
      // Ignore cleanup failure when OPFS open/init fails (private browsing, quota, lock contention).
    }
    return createNoopTileCache(version, slotBytes, maxEntries);
  }
}
