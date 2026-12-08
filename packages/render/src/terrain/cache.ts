// Fixed-capacity LRU tile layer pool and WebGPU texture-array cache (r32float heights,
// r8uint materials), bounded by quality and uploadBytesPerFrame.
//
// TileLayerPool and UploadBudget are pure (tested in Node without WebGPU); GpuTileCache wraps
// them with the actual WebGPU 2d-array textures.
import {
  memMetric,
  type Quality,
  type RingKey,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileKeyString,
} from '@arcward/core';
import { obs } from '@arcward/obs';

export const HEIGHT_TILE_BYTES = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4; // 67 * 67 * 4 = 17,956
export const MATERIAL_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 65 * 65 * 1 = 4,225
export const TILE_UPLOAD_BYTES = HEIGHT_TILE_BYTES + MATERIAL_TILE_BYTES; // 22,181 bytes

export interface TerrainQualityConfig {
  /** Number of resident layers in the height & material texture arrays. */
  capacity: number;
  /** Maximum tile bytes uploaded to the GPU in a single frame. */
  uploadBytesPerFrame: number;
}

/**
 * Computes terrain cache sizing for a quality level, clamped to the device's
 * maxTextureArrayLayers limit (256 by default in WebGPU when higher limits aren't requested).
 */
export function qualityTerrainConfig(
  quality: Quality,
  maxTextureArrayLayers = 256,
): TerrainQualityConfig {
  const maxLayers = Math.max(1, Math.floor(maxTextureArrayLayers));
  if (quality === 'high') {
    return {
      capacity: Math.min(512, maxLayers),
      uploadBytesPerFrame: 512 * 1024,
    };
  }
  return {
    capacity: Math.min(256, maxLayers),
    uploadBytesPerFrame: 256 * 1024,
  };
}

/** Enforces a per-frame upload byte cap (at most uploadBytesPerFrame uploaded per frame). */
export class UploadBudget {
  #limitBytes: number;
  #usedBytes = 0;

  constructor(limitBytes: number) {
    this.#limitBytes = Math.max(0, Math.floor(limitBytes));
  }

  get limitBytes(): number {
    return this.#limitBytes;
  }

  get usedBytes(): number {
    return this.#usedBytes;
  }

  setLimit(limitBytes: number): void {
    this.#limitBytes = Math.max(0, Math.floor(limitBytes));
  }

  beginFrame(): void {
    this.#usedBytes = 0;
  }

  canConsume(bytes: number): boolean {
    return this.#usedBytes + bytes <= this.#limitBytes;
  }

  tryConsume(bytes: number): boolean {
    if (this.#usedBytes + bytes > this.#limitBytes) return false;
    this.#usedBytes += bytes;
    return true;
  }
}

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
  #head = -1;
  #tail = -1;
  #size = 0;
  #evictions = 0;

  constructor(capacity: number) {
    const cap = Math.max(1, Math.floor(capacity));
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
    slot.lastUsedFrame = frame;
    this.#moveToHead(slot.layer);
    return slot;
  }

  /**
   * Reserves (or reuses) a layer for `data` at `frame`. If full, evicts the least recently
   * used slot whose `lastUsedFrame < frame`. Returns null if every layer is pinned to `frame`.
   */
  allocate(data: TileData, frame: number): TileSlot | null {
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
    slot.minH = data.minH;
    slot.maxH = data.maxH;
    slot.centerH = data.heights[centerIdx] ?? (data.minH + data.maxH) * 0.5;
    slot.lastUsedFrame = frame;
    this.#byKey.set(keyStr, slot.layer);
    return slot;
  }

  /** Unpins a slot (e.g. a fallback-only ancestor whose dependents are now covered) so it may be evicted. */
  unpinLayer(layer: number, frame: number): void {
    const slot = this.#slots[layer];
    if (!slot?.occupied) return;
    if (slot.lastUsedFrame >= frame) {
      slot.lastUsedFrame = frame - 1;
      this.#moveToTail(layer);
    }
  }

  /** Resets all slots without allocating new arrays. */
  clear(): void {
    this.#byKey.clear();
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
      s.prev = -1;
      s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #insertHead(layer: number): void {
    const s = this.#slots[layer] as TileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) {
      (this.#slots[this.#head] as TileSlot).prev = layer;
    } else {
      this.#tail = layer;
    }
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

/**
 * GPU-backed terrain tile cache owning the `r32float` height texture array and `r8uint`
 * material texture array, paired with a TileLayerPool and UploadBudget.
 */
export class GpuTileCache {
  readonly #device: GPUDevice;
  #pool: TileLayerPool;
  readonly #budget: UploadBudget;
  #heightTex: GPUTexture;
  #materialTex: GPUTexture;
  #heightView: GPUTextureView;
  #materialView: GPUTextureView;
  #generation = 0;

  constructor(device: GPUDevice, config: TerrainQualityConfig) {
    this.#device = device;
    const maxLayers = device.limits.maxTextureArrayLayers;
    const capacity = Math.max(1, Math.min(config.capacity, maxLayers));
    this.#pool = new TileLayerPool(capacity);
    this.#budget = new UploadBudget(config.uploadBytesPerFrame);
    const created = this.#createTextures(capacity);
    this.#heightTex = created.heightTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#materialView = created.materialView;
    obs.count(memMetric('terrain'), capacity * TILE_UPLOAD_BYTES);
  }

  get pool(): TileLayerPool {
    return this.#pool;
  }

  get budget(): UploadBudget {
    return this.#budget;
  }

  get capacity(): number {
    return this.#pool.capacity;
  }

  get heightView(): GPUTextureView {
    return this.#heightView;
  }

  get materialView(): GPUTextureView {
    return this.#materialView;
  }

  /** Bumped whenever texture arrays are recreated, so bind groups refresh. */
  get generation(): number {
    return this.#generation;
  }

  /** Reconfigures capacity and per-frame byte budget (e.g. on quality change). */
  reconfigure(config: TerrainQualityConfig): void {
    this.#budget.setLimit(config.uploadBytesPerFrame);
    const cap = Math.max(1, Math.min(config.capacity, this.#device.limits.maxTextureArrayLayers));
    if (cap === this.#pool.capacity) return;
    this.#heightTex.destroy();
    this.#materialTex.destroy();
    this.#pool = new TileLayerPool(cap);
    const created = this.#createTextures(cap);
    this.#heightTex = created.heightTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#materialView = created.materialView;
    this.#generation++;
    obs.count(memMetric('terrain'), cap * TILE_UPLOAD_BYTES);
  }

  /** Uploads a single TileData into the given texture-array layer. */
  uploadLayer(layer: number, data: TileData): void {
    const queue = this.#device.queue;
    queue.writeTexture(
      { texture: this.#heightTex, origin: { x: 0, y: 0, z: layer } },
      data.heights.buffer,
      {
        offset: data.heights.byteOffset,
        bytesPerRow: TILE_HEIGHT_SAMPLES * 4,
        rowsPerImage: TILE_HEIGHT_SAMPLES,
      },
      { width: TILE_HEIGHT_SAMPLES, height: TILE_HEIGHT_SAMPLES, depthOrArrayLayers: 1 },
    );
    queue.writeTexture(
      { texture: this.#materialTex, origin: { x: 0, y: 0, z: layer } },
      data.material.buffer,
      {
        offset: data.material.byteOffset,
        bytesPerRow: TILE_MATERIAL_SAMPLES,
        rowsPerImage: TILE_MATERIAL_SAMPLES,
      },
      { width: TILE_MATERIAL_SAMPLES, height: TILE_MATERIAL_SAMPLES, depthOrArrayLayers: 1 },
    );
  }

  clear(): void {
    this.#pool.clear();
  }

  destroy(): void {
    this.#heightTex.destroy();
    this.#materialTex.destroy();
    this.#pool.clear();
  }

  #createTextures(capacity: number) {
    const heightTex = this.#device.createTexture({
      label: 'terrain heights',
      size: {
        width: TILE_HEIGHT_SAMPLES,
        height: TILE_HEIGHT_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'r32float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const materialTex = this.#device.createTexture({
      label: 'terrain materials',
      size: {
        width: TILE_MATERIAL_SAMPLES,
        height: TILE_MATERIAL_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'r8uint',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const heightView = heightTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    const materialView = materialTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    return { heightTex, materialTex, heightView, materialView };
  }
}
