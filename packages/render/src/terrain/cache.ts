// Fixed-capacity LRU tile layer pool and WebGPU texture-array cache (`r32float` heights,
// `rg16float` dimensionless slopes, `rgba8unorm-srgb` pre-baked material albedo+roughness),
// bounded by quality and uploadBytesPerFrame.
//
// TileLayerPool and UploadBudget are pure (tested in Node without WebGPU); GpuTileCache wraps
// them with the actual WebGPU 2d-array textures.
import {
  memMetric,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  TILE_QUADS,
  type TileData,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { bakeTerrainLayer, syncSoftenedLayerSlopes } from './cache-bake.ts';
import { TileLayerPool, type TileSlot } from './cache-pool.ts';
import {
  computeTileLayerMetaFlags,
  HEIGHT_TILE_BYTES,
  LAYER_HEIGHT_FLOATS,
  MATERIAL_TILE_BYTES,
  qualityTerrainConfig,
  SLOPE_TILE_BYTES,
  type TerrainQualityConfig,
  TILE_LAYER_FLAG_CANOPY,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
  TILE_LAYER_FLAG_WET,
  TILE_UPLOAD_BYTES,
  UploadBudget,
  WATER_LEVEL_M,
} from './cache-shared.ts';
import { resolveSoftenedLayerHeights } from './height-soften.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  MAX_TERRAIN_MATERIALS,
  packTerrainMaterials,
  packTerrainMaterialsRgba8Srgb,
  resolveCoastalFallbackMaterial,
  resolveWaterMaterial,
  type TerrainMaterialColor,
} from './materials.ts';

export {
  bakeTerrainLayer,
  computeTileLayerMetaFlags,
  HEIGHT_TILE_BYTES,
  MATERIAL_TILE_BYTES,
  qualityTerrainConfig,
  SLOPE_TILE_BYTES,
  syncSoftenedLayerSlopes,
  type TerrainQualityConfig,
  TILE_LAYER_FLAG_CANOPY,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
  TILE_LAYER_FLAG_WET,
  TILE_UPLOAD_BYTES,
  TileLayerPool,
  type TileSlot,
  UploadBudget,
  WATER_LEVEL_M,
};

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
  #retirePrev: GPUTexture[] = [];
  #retireNow: GPUTexture[] = [];
  #lastFlushEncoder: GPUCommandEncoder | null = null;
  #destroyed = false;

  readonly #paletteBytes = new Uint8Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #paletteU32 = new Uint32Array(this.#paletteBytes.buffer);
  readonly #linearPalette = new Float32Array(MAX_TERRAIN_MATERIALS * 4);
  readonly #heightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  readonly #smoothHeightScratch = new Float32Array(TILE_HEIGHT_SAMPLES * TILE_HEIGHT_SAMPLES);
  readonly #slopeScratch = new Uint16Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 2);
  readonly #materialScratch = new Uint8Array(TILE_MATERIAL_SAMPLES * TILE_MATERIAL_SAMPLES * 4);
  readonly #materialScratchU32 = new Uint32Array(this.#materialScratch.buffer);
  readonly #snowPaletteMask = new Uint8Array(MAX_TERRAIN_MATERIALS);
  #layerMetaFlags: Uint8Array;
  #layerMaxH: Float32Array;
  #layerHeights: Float32Array;
  #layerHasHeights: Uint8Array;
  #waterMatId = 0;
  #coastalFallbackId = 1;
  #preserveSeabed: boolean;

  constructor(
    device: GPUDevice,
    config: TerrainQualityConfig,
    materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
    preserveSeabed = false,
  ) {
    this.#device = device;
    this.#preserveSeabed = preserveSeabed;
    this.setMaterialPalette(materials);
    const maxLayers = Number.isFinite(device.limits.maxTextureArrayLayers)
      ? Math.max(1, Math.floor(device.limits.maxTextureArrayLayers))
      : 256;
    const requestedCap = Number.isFinite(config.capacity) ? Math.floor(config.capacity) : 1;
    const capacity = Math.max(1, Math.min(requestedCap, maxLayers));
    this.#pool = new TileLayerPool(capacity);
    this.#layerMetaFlags = new Uint8Array(capacity);
    this.#layerMaxH = new Float32Array(capacity);
    this.#layerHeights = new Float32Array(capacity * LAYER_HEIGHT_FLOATS);
    this.#layerHasHeights = new Uint8Array(capacity);
    this.#budget = new UploadBudget(config.uploadBytesPerFrame);
    const created = this.#createTextures(capacity);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    obs.gauge(memMetric('terrain'), capacity * TILE_UPLOAD_BYTES);
  }

  /** Updates the pre-baked RGBA8 sRGB lookup table used when uploading tile material IDs. */
  setMaterialPalette(materials: readonly TerrainMaterialColor[]): void {
    this.#waterMatId = resolveWaterMaterial(materials).id;
    this.#coastalFallbackId = resolveCoastalFallbackMaterial(materials).id;
    this.#snowPaletteMask.fill(0);
    for (const m of materials) {
      if (!Number.isInteger(m.id) || m.id < 0 || m.id >= MAX_TERRAIN_MATERIALS) continue;
      const [r, g, b] = m.baseColorRGB;
      const isSnowLike =
        m.key === 'snow' ||
        m.key === 'ice' ||
        (r >= 0.45 && g >= 0.45 && b >= 0.45 && m.roughness >= 0.35);
      if (isSnowLike) this.#snowPaletteMask[m.id] = 1;
    }
    packTerrainMaterials(materials, this.#linearPalette);
    packTerrainMaterialsRgba8Srgb(materials, this.#paletteBytes);
  }

  /** Returns conservative surface specialization flags recorded for `layer` at upload time. */
  layerMetaFlags(layer: number): number {
    return this.#layerMetaFlags[layer] ?? 0xff;
  }

  /** Returns the maximum terrain height (m) recorded for `layer` at upload time. */
  layerMaxH(layer: number): number {
    return this.#layerMaxH[layer] ?? 9999;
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

  /** Number of retired texture arrays awaiting deferred destruction across submitted frames. */
  get retiredTextureCount(): number {
    return this.#retirePrev.length + this.#retireNow.length;
  }

  /**
   * Advances the 2-slot deferred retirement queue once per command encoder so texture arrays
   * replaced by `reconfigure()` stay alive until any mid-encoder consumer (e.g. GroundCoverPass
   * binding `terrainTileSource` earlier in the same encoder) finishes submitting (#1241).
   */
  flushRetired(encoder?: GPUCommandEncoder): void {
    if (encoder !== undefined) {
      if (encoder === this.#lastFlushEncoder) return;
      this.#lastFlushEncoder = encoder;
    }
    for (let i = 0; i < this.#retirePrev.length; i++) {
      try {
        this.#retirePrev[i]?.destroy();
      } catch {}
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      const tmp = this.#retirePrev;
      this.#retirePrev = this.#retireNow;
      this.#retireNow = tmp;
    }
  }

  /** Reconfigures capacity and per-frame byte budget (e.g. on quality change). */
  reconfigure(config: TerrainQualityConfig): void {
    this.#budget.setLimit(config.uploadBytesPerFrame);
    const maxLayers = Number.isFinite(this.#device.limits.maxTextureArrayLayers)
      ? Math.max(1, Math.floor(this.#device.limits.maxTextureArrayLayers))
      : 256;
    const requestedCap = Number.isFinite(config.capacity) ? Math.floor(config.capacity) : 1;
    const cap = Math.max(1, Math.min(requestedCap, maxLayers));
    if (cap === this.#pool.capacity) return;
    const created = this.#createTextures(cap);
    // Defer destruction via the 2-slot retirement queue instead of destroying synchronously
    // mid-encoder while downstream passes may still reference the previous views (#1241).
    this.#retireNow.push(this.#heightTex, this.#slopeTex, this.#materialTex);
    this.#pool = new TileLayerPool(cap);
    this.#layerMetaFlags = new Uint8Array(cap);
    this.#layerMaxH = new Float32Array(cap);
    this.#layerHeights = new Float32Array(cap * LAYER_HEIGHT_FLOATS);
    this.#layerHasHeights = new Uint8Array(cap);
    this.#heightTex = created.heightTex;
    this.#slopeTex = created.slopeTex;
    this.#materialTex = created.materialTex;
    this.#heightView = created.heightView;
    this.#slopeView = created.slopeView;
    this.#materialView = created.materialView;
    this.#generation++;
    obs.gauge(memMetric('terrain'), cap * TILE_UPLOAD_BYTES);
  }

  /** Enables or disables uploading raw submerged seabed heights/slopes instead of M1 flat clamping. */
  setPreserveSeabed(enabled: boolean): boolean {
    if (this.#preserveSeabed === enabled) return false;
    this.#preserveSeabed = enabled;
    return true;
  }

  /** Uploads a single TileData (clamped or seabed-preserving heights, baked slopes, baked sRGB material) into `layer`. */
  uploadLayer(layer: number, data: TileData): void {
    if (!Number.isInteger(layer) || layer < 0 || layer >= this.#pool.capacity) {
      throw new RangeError(
        `GpuTileCache.uploadLayer: layer ${layer} out of [0, ${this.#pool.capacity})`,
      );
    }
    const queue = this.#device.queue;
    this.#layerMetaFlags[layer] = computeTileLayerMetaFlags(
      data,
      this.#waterMatId,
      this.#snowPaletteMask,
      WATER_LEVEL_M,
    );
    this.#layerMaxH[layer] = data.maxH;
    const bakedHeights = bakeTerrainLayer(
      data,
      this.#waterMatId,
      this.#linearPalette,
      this.#paletteBytes,
      this.#paletteU32,
      this.#heightScratch,
      this.#slopeScratch,
      this.#materialScratch,
      this.#materialScratchU32,
      WATER_LEVEL_M,
      this.#coastalFallbackId,
      this.#preserveSeabed,
    );
    const uploadHeights = resolveSoftenedLayerHeights(
      bakedHeights,
      this.#smoothHeightScratch,
      data.key.level,
      data.maxH,
      WATER_LEVEL_M,
      this.#layerHeights,
      this.#layerHasHeights,
      layer,
    );
    const hasW = ((this.#layerMetaFlags[layer] ?? 0) & TILE_LAYER_FLAG_WATER) !== 0;
    syncSoftenedLayerSlopes(
      uploadHeights,
      bakedHeights,
      data,
      this.#waterMatId,
      this.#preserveSeabed,
      hasW,
      this.#slopeScratch,
    );
    const put = (tex: GPUTexture, view: ArrayBufferView, dim: number): void =>
      queue.writeTexture(
        { texture: tex, origin: { x: 0, y: 0, z: layer } },
        view.buffer as ArrayBuffer,
        { offset: view.byteOffset, bytesPerRow: dim * 4, rowsPerImage: dim },
        { width: dim, height: dim, depthOrArrayLayers: 1 },
      );
    put(this.#heightTex, uploadHeights, TILE_HEIGHT_SAMPLES);
    put(this.#slopeTex, this.#slopeScratch, TILE_MATERIAL_SAMPLES);
    put(this.#materialTex, this.#materialScratch, TILE_MATERIAL_SAMPLES);
  }

  /**
   * Bilinearly samples cached CPU terrain elevation (metres) inside `layer` at normalized
   * tile coordinates `normS, normU in [0, 1]`, matching `terrain.wgsl`'s 67x67 texel grid.
   * Returns `null` when the layer has not been uploaded or coordinates are non-finite.
   */
  sampleLayerHeight(layer: number, normS: number, normU: number): number | null {
    if (
      !Number.isInteger(layer) ||
      layer < 0 ||
      layer >= this.#pool.capacity ||
      this.#layerHasHeights[layer] !== 1 ||
      !Number.isFinite(normS) ||
      !Number.isFinite(normU)
    ) {
      return null;
    }
    const cx = Math.max(1, Math.min(TILE_QUADS + 1, normS * TILE_QUADS + 1));
    const cy = Math.max(1, Math.min(TILE_QUADS + 1, normU * TILE_QUADS + 1));
    const ix0 = Math.min(TILE_QUADS, Math.floor(cx));
    const iy0 = Math.min(TILE_QUADS, Math.floor(cy));
    const bx = cx - ix0;
    const by = cy - iy0;
    const base = layer * LAYER_HEIGHT_FLOATS;
    const row0 = base + iy0 * TILE_HEIGHT_SAMPLES;
    const row1 = row0 + TILE_HEIGHT_SAMPLES;
    const heights = this.#layerHeights;
    const h00 = heights[row0 + ix0] as number;
    const h10 = heights[row0 + ix0 + 1] as number;
    const h01 = heights[row1 + ix0] as number;
    const h11 = heights[row1 + ix0 + 1] as number;
    if (
      !Number.isFinite(h00) ||
      !Number.isFinite(h10) ||
      !Number.isFinite(h01) ||
      !Number.isFinite(h11)
    ) {
      return null;
    }
    const h0 = h00 + (h10 - h00) * bx;
    const h1 = h01 + (h11 - h01) * bx;
    return h0 + (h1 - h0) * by;
  }

  clear(): void {
    this.#pool.clear();
    this.#layerHasHeights.fill(0);
  }

  destroy(): void {
    this.#layerHasHeights.fill(0);
    if (!this.#destroyed) {
      this.#destroyed = true;
      try {
        this.#heightTex.destroy();
      } catch {}
      try {
        this.#slopeTex.destroy();
      } catch {}
      try {
        this.#materialTex.destroy();
      } catch {}
    }
    for (let i = 0; i < this.#retirePrev.length; i++) {
      try {
        this.#retirePrev[i]?.destroy();
      } catch {}
    }
    this.#retirePrev.length = 0;
    for (let i = 0; i < this.#retireNow.length; i++) {
      try {
        this.#retireNow[i]?.destroy();
      } catch {}
    }
    this.#retireNow.length = 0;
    this.#lastFlushEncoder = null;
    this.#pool.clear();
  }

  #createTextures(capacity: number) {
    let heightTex: GPUTexture | null = null;
    let slopeTex: GPUTexture | null = null;
    let materialTex: GPUTexture | null = null;
    const texBindingCopyDst =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
        : 0x04 | 0x02;
    try {
      heightTex = this.#device.createTexture({
        label: 'terrain heights',
        size: {
          width: TILE_HEIGHT_SAMPLES,
          height: TILE_HEIGHT_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'r32float',
        usage: texBindingCopyDst,
      });
      slopeTex = this.#device.createTexture({
        label: 'terrain slopes',
        size: {
          width: TILE_MATERIAL_SAMPLES,
          height: TILE_MATERIAL_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'rg16float',
        usage: texBindingCopyDst,
      });
      materialTex = this.#device.createTexture({
        label: 'terrain materials',
        size: {
          width: TILE_MATERIAL_SAMPLES,
          height: TILE_MATERIAL_SAMPLES,
          depthOrArrayLayers: capacity,
        },
        format: 'rgba8unorm-srgb',
        usage: texBindingCopyDst,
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
    } catch (err) {
      heightTex?.destroy();
      slopeTex?.destroy();
      materialTex?.destroy();
      throw err;
    }
  }
}
