// Fixed-capacity O(1) LRU slot pool with same-frame pin protection for level-2 plant tiles.
import { type RingKey, type TileKey, tileKeyString } from '@arcward/core';

export interface PlantTileSlot {
  readonly slot: number;
  occupied: boolean;
  keyStr: string;
  ringKey: RingKey;
  ts: number;
  tu: number;
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
  lastUsedFrame: number;
  /** Timestamp (ms) when newly streamed into this slot (`0` = already settled or preloaded). */
  uploadedAtMs: number;
  prev: number;
  next: number;
}

/**
 * Fixed-capacity O(1) LRU pool of plant tile storage slots with same-frame pin protection so
 * incoming uploads never overwrite a tile already active during the current frame.
 */
export class PlantTilePool {
  readonly capacity: number;
  readonly #slots: PlantTileSlot[];
  readonly #byKey = new Map<string, number>();
  readonly #free: number[];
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
        slot: i,
        occupied: false,
        keyStr: '',
        ringKey: '',
        ts: 0,
        tu: 0,
        count: 0,
        minH: 0,
        maxH: 0,
        variantMaskLo: 0,
        variantMaskHi: 0,
        lastUsedFrame: -1,
        uploadedAtMs: 0,
        prev: -1,
        next: -1,
      };
      this.#free[i] = cap - 1 - i;
    }
  }

  get size(): number {
    return this.#size;
  }

  get evictions(): number {
    return this.#evictions;
  }

  /** Fixed-capacity slot array for zero-allocation iteration over occupied tiles. */
  get slots(): readonly PlantTileSlot[] {
    return this.#slots;
  }

  get(key: TileKey, ringKey: RingKey): PlantTileSlot | null {
    return this.getByString(tileKeyString(key), ringKey);
  }

  getByString(keyStr: string, ringKey: RingKey): PlantTileSlot | null {
    const idx = this.#byKey.get(keyStr);
    if (idx === undefined) return null;
    const s = this.#slots[idx] as PlantTileSlot;
    return s.occupied && s.ringKey === ringKey ? s : null;
  }

  touch(key: TileKey, ringKey: RingKey, frame: number): PlantTileSlot | null {
    return this.touchByString(tileKeyString(key), ringKey, frame);
  }

  touchByString(keyStr: string, ringKey: RingKey, frame: number): PlantTileSlot | null {
    const s = this.getByString(keyStr, ringKey);
    if (!s) return null;
    s.lastUsedFrame = frame;
    this.#moveToHead(s.slot);
    return s;
  }

  allocate(
    key: TileKey,
    ringKey: RingKey,
    count: number,
    minH: number,
    maxH: number,
    variantMaskLo: number,
    variantMaskHi: number,
    frame: number,
    keyStr: string = tileKeyString(key),
  ): PlantTileSlot | null {
    const existing = this.#byKey.get(keyStr);
    let slot: PlantTileSlot;
    if (existing !== undefined) {
      slot = this.#slots[existing] as PlantTileSlot;
      this.#moveToHead(slot.slot);
    } else if (this.#free.length > 0) {
      const idx = this.#free.pop() as number;
      slot = this.#slots[idx] as PlantTileSlot;
      this.#size++;
      this.#insertHead(idx);
    } else {
      let victim = this.#tail;
      while (victim !== -1) {
        const cand = this.#slots[victim] as PlantTileSlot;
        if (cand.lastUsedFrame < frame) break;
        victim = cand.prev;
      }
      if (victim === -1) return null;
      slot = this.#slots[victim] as PlantTileSlot;
      this.#byKey.delete(slot.keyStr);
      this.#evictions++;
      this.#moveToHead(victim);
    }

    slot.occupied = true;
    slot.keyStr = keyStr;
    slot.ringKey = ringKey;
    slot.ts = key.ts;
    slot.tu = key.tu;
    slot.count = count;
    slot.minH = minH;
    slot.maxH = maxH;
    slot.variantMaskLo = variantMaskLo >>> 0;
    slot.variantMaskHi = variantMaskHi >>> 0;
    slot.lastUsedFrame = frame;
    if (existing === undefined) slot.uploadedAtMs = 0;
    this.#byKey.set(keyStr, slot.slot);
    return slot;
  }

  clear(): void {
    this.#byKey.clear();
    this.#free.length = 0;
    this.#head = -1;
    this.#tail = -1;
    this.#size = 0;
    for (let i = 0; i < this.capacity; i++) {
      const s = this.#slots[i] as PlantTileSlot;
      s.occupied = false;
      s.keyStr = '';
      s.ringKey = '';
      s.count = 0;
      s.variantMaskLo = 0;
      s.variantMaskHi = 0;
      s.lastUsedFrame = -1;
      s.uploadedAtMs = 0;
      s.prev = -1;
      s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #insertHead(idx: number): void {
    const s = this.#slots[idx] as PlantTileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as PlantTileSlot).prev = idx;
    else this.#tail = idx;
    this.#head = idx;
  }

  #moveToHead(idx: number): void {
    if (idx === this.#head) return;
    const s = this.#slots[idx] as PlantTileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as PlantTileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as PlantTileSlot).prev = s.prev;
    if (idx === this.#tail) this.#tail = s.prev;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as PlantTileSlot).prev = idx;
    else this.#tail = idx;
    this.#head = idx;
  }
}
