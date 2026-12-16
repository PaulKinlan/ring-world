// Fixed-capacity O(1) LRU tile layer pool and bounded height/curvature history for GpuTileCache.
import {
  type RingKey,
  TILE_HEIGHT_SAMPLES,
  TILE_LEVELS,
  type TileData,
  type TileKey,
  tileKeyString,
} from '@arcward/core';
import { computeTileGeometricCurvatureM } from './curvature-cdlod.ts';

export interface TileSlot {
  readonly layer: number;
  occupied: boolean;
  keyStr: string;
  ringKey: RingKey;
  level: number;
  ts: number;
  tu: number;
  minH: number;
  maxH: number;
  centerH: number;
  lastUsedFrame: number;
  // Intrusive doubly-linked list indices (-1 = none). head = MRU, tail = LRU.
  prev: number;
  next: number;
}

const KNOWN_BOUNDS_CAPACITY = 4096;

/**
 * Fixed-size LRU pool of texture-array layer indices. O(1) lookup, touch, and eviction,
 * zero per-frame allocations after construction, and same-frame protection so an upload
 * never overwrites a layer actively drawn in the current frame.
 */
export class TileLayerPool {
  readonly capacity: number;
  readonly #slots: TileSlot[];
  readonly #byKey = new Map<string, number>();
  readonly #free: number[];
  // Lightweight bounded history of [minH, maxH] indexed by integer (level -> tu -> ts) so
  // 3D frustum culling queries run with zero string allocations and never forget a tile's
  // height bounds upon GPU eviction (preventing cull-evict-reupload thrashing on ring arches).
  readonly #boundsByLevel: Map<number, Map<number, number>>[] = Array.from(
    { length: TILE_LEVELS },
    () => new Map<number, Map<number, number>>(),
  );
  readonly #boundsLevel = new Int8Array(KNOWN_BOUNDS_CAPACITY).fill(-1);
  readonly #boundsTs = new Float64Array(KNOWN_BOUNDS_CAPACITY);
  readonly #boundsTu = new Float64Array(KNOWN_BOUNDS_CAPACITY);
  readonly #boundsMinMax = new Float32Array(KNOWN_BOUNDS_CAPACITY * 2);
  readonly #boundsCurvature = new Float32Array(KNOWN_BOUNDS_CAPACITY);
  #boundsRingKey: RingKey = '';
  #boundsCursor = 0;
  #head = -1;
  #tail = -1;
  #size = 0;
  #evictions = 0;

  constructor(capacity: number) {
    const cap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    this.capacity = cap;
    this.#slots = new Array(cap);
    this.#free = new Array(cap);
    for (let i = 0; i < cap; i++) {
      this.#slots[i] = {
        layer: i,
        occupied: false,
        keyStr: '',
        ringKey: '',
        level: 0,
        ts: 0,
        tu: 0,
        minH: 0,
        maxH: 0,
        centerH: 0,
        lastUsedFrame: -1,
        prev: -1,
        next: -1,
      };
      this.#free[i] = cap - 1 - i; // pop() returns 0, 1, 2, ...
    }
  }

  get size(): number {
    return this.#size;
  }

  get evictions(): number {
    return this.#evictions;
  }

  /** Looks up a resident tile without changing its LRU order. */
  get(key: TileKey, ringKey: RingKey): TileSlot | null {
    return this.getByString(tileKeyString(key), ringKey);
  }

  getByString(keyStr: string, ringKey: RingKey): TileSlot | null {
    const layer = this.#byKey.get(keyStr);
    if (layer === undefined) return null;
    const slot = this.#slots[layer] as TileSlot;
    return slot.occupied && slot.ringKey === ringKey ? slot : null;
  }

  /** Marks a resident tile as used in `frame` and moves it to the MRU head. */
  touch(key: TileKey, ringKey: RingKey, frame: number): TileSlot | null {
    return this.touchByString(tileKeyString(key), ringKey, frame);
  }

  touchByString(keyStr: string, ringKey: RingKey, frame: number): TileSlot | null {
    const slot = this.getByString(keyStr, ringKey);
    if (!slot) return null;
    if (Number.isFinite(frame)) {
      slot.lastUsedFrame = frame;
    }
    this.#moveToHead(slot.layer);
    return slot;
  }

  /**
   * Reserves (or reuses) a layer for `data` at `frame`. If full, evicts the least recently
   * used slot whose `lastUsedFrame < frame`. Returns null if every layer is pinned to `frame`.
   */
  allocate(data: TileData, frame: number): TileSlot | null {
    if (!Number.isFinite(frame)) return null;
    const keyStr = tileKeyString(data.key);
    const existing = this.#byKey.get(keyStr);
    let slot: TileSlot;

    if (existing !== undefined) {
      slot = this.#slots[existing] as TileSlot;
      this.#moveToHead(slot.layer);
    } else if (this.#free.length > 0) {
      const layer = this.#free.pop() as number;
      slot = this.#slots[layer] as TileSlot;
      this.#size++;
      this.#insertHead(layer);
    } else {
      // Find LRU slot not used in the current frame.
      let victim = this.#tail;
      while (victim !== -1) {
        const cand = this.#slots[victim] as TileSlot;
        if (cand.lastUsedFrame < frame) break;
        victim = cand.prev;
      }
      if (victim === -1) return null;
      slot = this.#slots[victim] as TileSlot;
      this.#byKey.delete(slot.keyStr);
      this.#evictions++;
      this.#moveToHead(victim);
    }

    const centerIdx = (TILE_HEIGHT_SAMPLES >> 1) * TILE_HEIGHT_SAMPLES + (TILE_HEIGHT_SAMPLES >> 1);
    slot.occupied = true;
    slot.keyStr = keyStr;
    slot.ringKey = data.ringKey;
    slot.level = data.key.level;
    slot.ts = data.key.ts;
    slot.tu = data.key.tu;
    const safeMinH = Number.isFinite(data.minH) ? data.minH : 0;
    const safeMaxH = Number.isFinite(data.maxH) ? Math.max(safeMinH, data.maxH) : safeMinH;
    const rawCenter = data.heights[centerIdx];
    slot.minH = safeMinH;
    slot.maxH = safeMaxH;
    slot.centerH =
      rawCenter !== undefined && Number.isFinite(rawCenter)
        ? rawCenter
        : (safeMinH + safeMaxH) * 0.5;
    slot.lastUsedFrame = frame;
    this.#byKey.set(keyStr, slot.layer);
    if (Number.isFinite(data.minH) && Number.isFinite(data.maxH)) {
      const curvM = computeTileGeometricCurvatureM(data.heights, safeMinH, safeMaxH);
      this.#rememberBounds(
        data.key.level,
        data.key.ts,
        data.key.tu,
        data.ringKey,
        safeMinH,
        safeMaxH,
        curvM,
      );
    }
    return slot;
  }

  /** Writes known `[minH, maxH]` height bounds for `(level, ts, tu)` on `ringKey` (zero allocations). */
  getKnownHeightBoundsByCoords(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
    out: [number, number],
  ): boolean {
    if (this.#boundsRingKey !== ringKey) return false;
    const idx = this.#boundsByLevel[level]?.get(tu)?.get(ts);
    if (idx === undefined) return false;
    out[0] = this.#boundsMinMax[idx * 2] as number;
    out[1] = this.#boundsMinMax[idx * 2 + 1] as number;
    return true;
  }

  /** Returns baked geometric coarse-vs-fine curvature deviation (m), or null. */
  getKnownCurvatureByCoords(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
  ): number | null {
    const idx =
      this.#boundsRingKey === ringKey ? this.#boundsByLevel[level]?.get(tu)?.get(ts) : undefined;
    return idx === undefined ? null : (this.#boundsCurvature[idx] as number);
  }

  /** Writes known `[minH, maxH]` height bounds for `key` on `ringKey`. */
  getKnownHeightBounds(key: TileKey, ringKey: RingKey, out: [number, number]): boolean {
    return this.getKnownHeightBoundsByCoords(key.level, key.ts, key.tu, ringKey, out);
  }

  /** Unpins a slot (e.g. a fallback-only ancestor whose dependents are now covered) so it may be evicted. */
  unpinLayer(layer: number, frame: number): void {
    if (!Number.isFinite(frame)) return;
    const slot = this.#slots[layer];
    if (!slot?.occupied || slot.lastUsedFrame < frame) return;
    slot.lastUsedFrame = frame - 1;
    this.#moveToTail(layer);
  }

  /** Resets all slots without allocating new arrays. */
  clear(): void {
    this.#byKey.clear();
    this.#clearBounds();
    this.#free.length = 0;
    this.#head = -1;
    this.#tail = -1;
    this.#size = 0;
    for (let i = 0; i < this.capacity; i++) {
      const s = this.#slots[i] as TileSlot;
      s.occupied = false;
      s.keyStr = '';
      s.ringKey = '';
      s.lastUsedFrame = -1;
      s.prev = s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #clearBounds(): void {
    for (let i = 0; i < this.#boundsByLevel.length; i++) this.#boundsByLevel[i]?.clear();
    this.#boundsLevel.fill(-1);
    this.#boundsCursor = 0;
    this.#boundsRingKey = '';
  }

  #rememberBounds(
    level: number,
    ts: number,
    tu: number,
    ringKey: RingKey,
    minH: number,
    maxH: number,
    curvM: number,
  ): void {
    const levelMap = this.#boundsByLevel[level];
    if (!levelMap) return;
    if (this.#boundsRingKey !== ringKey) {
      this.#clearBounds();
      this.#boundsRingKey = ringKey;
    }
    let row = levelMap.get(tu);
    if (!row) {
      row = new Map<number, number>();
      levelMap.set(tu, row);
    }
    let idx = row.get(ts);
    if (idx === undefined) {
      for (let tries = 0; tries < KNOWN_BOUNDS_CAPACITY; tries++) {
        const cand = this.#boundsCursor;
        this.#boundsCursor = (cand + 1) & (KNOWN_BOUNDS_CAPACITY - 1);
        const oldLvl = this.#boundsLevel[cand] as number;
        if (oldLvl >= 0) {
          const oldTs = this.#boundsTs[cand] as number;
          const oldTu = this.#boundsTu[cand] as number;
          if (this.#byKey.has(tileKeyString({ level: oldLvl, ts: oldTs, tu: oldTu }))) continue;
          const oldLevelMap = this.#boundsByLevel[oldLvl];
          const oldRow = oldLevelMap?.get(oldTu);
          if (oldRow) {
            oldRow.delete(oldTs);
            if (oldRow.size === 0 && oldRow !== row) oldLevelMap?.delete(oldTu);
          }
        }
        idx = cand;
        break;
      }
      if (idx === undefined) return;
      this.#boundsLevel[idx] = level;
      this.#boundsTs[idx] = ts;
      this.#boundsTu[idx] = tu;
      row.set(ts, idx);
    }
    this.#boundsMinMax[idx * 2] = minH;
    this.#boundsMinMax[idx * 2 + 1] = maxH;
    this.#boundsCurvature[idx] = curvM;
  }

  #insertHead(layer: number): void {
    const s = this.#slots[layer] as TileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as TileSlot).prev = layer;
    else this.#tail = layer;
    this.#head = layer;
  }

  #moveToHead(layer: number): void {
    if (layer === this.#head) return;
    const s = this.#slots[layer] as TileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as TileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as TileSlot).prev = s.prev;
    if (layer === this.#tail) this.#tail = s.prev;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as TileSlot).prev = layer;
    else this.#tail = layer;
    this.#head = layer;
  }

  #moveToTail(layer: number): void {
    if (layer === this.#tail) return;
    const s = this.#slots[layer] as TileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as TileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as TileSlot).prev = s.prev;
    if (layer === this.#head) this.#head = s.next;
    s.next = -1;
    s.prev = this.#tail;
    if (this.#tail !== -1) (this.#slots[this.#tail] as TileSlot).next = layer;
    else this.#head = layer;
    this.#tail = layer;
  }
}
