// Fixed-capacity LRU tile layer pool and WebGPU texture-array cache (`r32float` heights,
// `rg16float` dimensionless slopes, `rgba8unorm-srgb` pre-baked material albedo+roughness),
// bounded by quality and uploadBytesPerFrame.
//
// TileLayerPool and UploadBudget are pure (tested in Node without WebGPU); GpuTileCache wraps
// them with the actual WebGPU 2d-array textures.
import {
  memMetric,
  type Quality,
  type RingKey,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import {
  DEFAULT_TERRAIN_MATERIALS,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterialsRgba8Srgb,
  type TerrainMaterialColor,
} from './materials.ts';

export const HEIGHT_TILE_BYTES = TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES * 4; // 67 * 67 * 4 = 17,956
export const MATERIAL_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES; // 65 * 65 * 1 = 4,225
export const TILE_UPLOAD_BYTES = HEIGHT_TILE_BYTES + MATERIAL_TILE_BYTES; // 22,181 bytes (input streaming budget)
const GPU_SLOPE_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rg16float
const GPU_MATERIAL_TILE_BYTES = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4; // 65 * 65 * rgba8unorm-srgb
const GPU_LAYER_BYTES = HEIGHT_TILE_BYTES + GPU_SLOPE_TILE_BYTES + GPU_MATERIAL_TILE_BYTES; // 51,756 bytes

const _f32Scratch = new Float32Array(1);
const _u32Scratch = new Uint32Array(_f32Scratch.buffer);
const IS_LITTLE_ENDIAN = new Uint8Array(new Uint32Array([1]).buffer)[0] === 1;

function floatToHalf(val: number): number {
  _f32Scratch[0] = val;
  const x = _u32Scratch[0] ?? 0;
  const sign = (x >>> 16) & 0x8000;
  let mantissa = x & 0x007fffff;
  let exp = ((x >>> 23) & 0xff) - 127 + 15;
  if (exp <= 0) {
    if (exp < -10) return sign;
    mantissa = (mantissa | 0x00800000) >> (1 - exp);
    return sign | ((mantissa + 0x00001000) >> 13);
  }
  if (exp >= 31) {
    return (x & 0x7fffffff) > 0x7f800000 ? sign | 0x7e00 : sign | 0x7bff;
  }
  const rounded = mantissa + 0x00000fff + ((mantissa >> 13) & 1);
  if (rounded >= 0x00800000) {
    exp++;
    if (exp >= 31) return sign | 0x7bff;
    return sign | (exp << 10);
  }
  return sign | (exp << 10) | (rounded >> 13);
}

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
 * GPU-backed terrain tile cache owning the `r32float` height texture array, `rg16float`
 * dimensionless slope texture array, and `rgba8unorm-srgb` baked material texture array,
 * paired with a TileLayerPool and UploadBudget.
 */
export class GpuTileCache {
  readonly #device: GPUDevice;
  #pool: TileLayerPool;
  readonly #budget: UploadBudget;
  #heightTex: GPUTexture;
  #slopeTex: GPUTexture;
  #materialTex: GPUTexture;
  #heightView: GPUTextureView;
  #slopeView: GPUTextureView;
  #materialView: GPUTextureView;
  #generation = 0;

  readonly #paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #paletteU32 = new Uint32Array(this.#paletteBytes.buffer);
  readonly #slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
  readonly #materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
  readonly #materialScratchU32 = new Uint32Array(this.#materialScratch.buffer);

  constructor(
    device: GPUDevice,
    config: TerrainQualityConfig,
    materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
  ) {
    this.#device = device;
    this.setMaterialPalette(materials);
    const maxLayers = device.limits.maxTextureArrayLayers;
    const capacity = Math.max(1, Math.min(config.capacity, maxLayers));
    this.#pool = new TileLayerPool(capacity);
    this.#budget = new UploadBudget(config.uploadBytesPerFrame);
    const created = this.#createTextures(capacity);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    obs.count(memMetric('terrain'), capacity * GPU_LAYER_BYTES);
  }

  /** Updates the pre-baked RGBA8 sRGB lookup table used when uploading tile material IDs. */
  setMaterialPalette(materials: readonly TerrainMaterialColor[]): void {
    packTerrainMaterialsRgba8Srgb(materials, this.#paletteBytes);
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

  get slopeView(): GPUTextureView {
    return this.#slopeView;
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
    this.#slopeTex.destroy();
    this.#materialTex.destroy();
    this.#pool = new TileLayerPool(cap);
    const created = this.#createTextures(cap);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    this.#generation++;
    obs.count(memMetric('terrain'), cap * GPU_LAYER_BYTES);
  }

  /** Uploads a single TileData (height, baked slopes, baked sRGB material) into `layer`. */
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

    const invTwoStep = 0.5 / (tileEdgeM(data.key.level) / TILE_QUADS);
    const heights = data.heights;
    const slopes = this.#slopeScratch;
    for (let iy = 0; iy < TILE_MATERIAL_SAMPLES; iy++) {
      const rowBase = (iy + 1) * TILE_HEIGHT_SAMPLES + 1;
      const outBase = iy * TILE_MATERIAL_SAMPLES * 2;
      for (let ix = 0; ix < TILE_MATERIAL_SAMPLES; ix++) {
        const idx = rowBase + ix;
        const dhds = ((heights[idx + 1] ?? 0) - (heights[idx - 1] ?? 0)) * invTwoStep;
        const dhdu =
          ((heights[idx + TILE_HEIGHT_SAMPLES] ?? 0) - (heights[idx - TILE_HEIGHT_SAMPLES] ?? 0)) *
          invTwoStep;
        const o = outBase + ix * 2;
        slopes[o] = floatToHalf(dhds);
        slopes[o + 1] = floatToHalf(dhdu);
      }
    }
    queue.writeTexture(
      { texture: this.#slopeTex, origin: { x: 0, y: 0, z: layer } },
      slopes.buffer,
      {
        offset: slopes.byteOffset,
        bytesPerRow: TILE_MATERIAL_SAMPLES * 4,
        rowsPerImage: TILE_MATERIAL_SAMPLES,
      },
      { width: TILE_MATERIAL_SAMPLES, height: TILE_MATERIAL_SAMPLES, depthOrArrayLayers: 1 },
    );

    const matIds = data.material;
    const texelCount = TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES;
    if (IS_LITTLE_ENDIAN) {
      const pal = this.#paletteU32;
      const dst = this.#materialScratchU32;
      for (let i = 0; i < texelCount; i++) {
        dst[i] = pal[matIds[i] ?? 0] ?? 0;
      }
    } else {
      const pal = this.#paletteBytes;
      const dst = this.#materialScratch;
      for (let i = 0; i < texelCount; i++) {
        const so = (matIds[i] ?? 0) * 4;
        const do_ = i * 4;
        dst[do_] = pal[so] ?? 0;
        dst[do_ + 1] = pal[so + 1] ?? 0;
        dst[do_ + 2] = pal[so + 2] ?? 0;
        dst[do_ + 3] = pal[so + 3] ?? 0;
      }
    }
    queue.writeTexture(
      { texture: this.#materialTex, origin: { x: 0, y: 0, z: layer } },
      this.#materialScratch.buffer,
      {
        offset: this.#materialScratch.byteOffset,
        bytesPerRow: TILE_MATERIAL_SAMPLES * 4,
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
    this.#slopeTex.destroy();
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
    const slopeTex = this.#device.createTexture({
      label: 'terrain slopes',
      size: {
        width: TILE_MATERIAL_SAMPLES,
        height: TILE_MATERIAL_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'rg16float',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const materialTex = this.#device.createTexture({
      label: 'terrain materials',
      size: {
        width: TILE_MATERIAL_SAMPLES,
        height: TILE_MATERIAL_SAMPLES,
        depthOrArrayLayers: capacity,
      },
      format: 'rgba8unorm-srgb',
      usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
    });
    const heightView = heightTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    const slopeView = slopeTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    const materialView = materialTex.createView({
      dimension: '2d-array',
      baseArrayLayer: 0,
      arrayLayerCount: capacity,
    });
    return { heightTex, slopeTex, materialTex, heightView, slopeView, materialView };
  }
}
