// Read-only seam to consume terrain height/slope/material texture arrays and tile lookup
// (tracked in #309 for TerrainPass wiring), plus a compact local level-0/fallback tile
// provider used whenever no external GroundCoverTerrainSource is attached.
import {
  floorMod,
  type Quality,
  type RingKey,
  type RingSpec,
  TILE_LEVELS,
  type TileData,
  type TileKey,
  wrapTs,
} from '@arcward/core';
import { GpuTileCache, type TerrainQualityConfig, type TileSlot } from '../terrain/cache.ts';
import { DEFAULT_TERRAIN_MATERIALS, type TerrainMaterialColor } from '../terrain/materials.ts';
import type { SelectedTile } from '../terrain/select.ts';
import { type TileJobClient, TileStreamer } from '../terrain/stream.ts';
import { TILE_WINDOW_COUNT, TILE_WINDOW_HALF, TILE_WINDOW_SIDE } from './cell.ts';

export interface GroundCoverTerrainSource {
  readonly ringKey: RingKey;
  readonly heightView: GPUTextureView;
  readonly slopeView: GPUTextureView;
  readonly materialView: GPUTextureView;
  readonly generation: number;
  lookupSlot(key: TileKey, ringKey: RingKey): TileSlot | null;
}

const FALLBACK_CACHE_CONFIG: TerrainQualityConfig = {
  capacity: 36,
  uploadBytesPerFrame: 768 * 1024,
};

/**
 * Compact 5x5 near-camera tile provider used when TerrainPass's cache isn't injected yet.
 * Allocates at most 36 GPU layers (~1.8 MB) and requests only the level-0 + ancestor tiles
 * covering the 30 m / 90 m neighborhood around the player.
 */
export class FallbackTerrainSource implements GroundCoverTerrainSource {
  readonly #cache: GpuTileCache;
  readonly #streamer: TileStreamer;
  readonly #probeKey: TileKey = { level: 0, ts: 0, tu: 0 };
  readonly #wanted: SelectedTile[] = [];
  #ringKey: RingKey = '';
  #frame = 0;

  constructor(
    device: GPUDevice,
    ringKey: RingKey,
    pool: TileJobClient | null,
    materials: readonly TerrainMaterialColor[] = DEFAULT_TERRAIN_MATERIALS,
    capacity = FALLBACK_CACHE_CONFIG.capacity,
  ) {
    this.#ringKey = ringKey;
    const cfg: TerrainQualityConfig = {
      capacity: Math.min(capacity, device.limits.maxTextureArrayLayers),
      uploadBytesPerFrame: FALLBACK_CACHE_CONFIG.uploadBytesPerFrame,
    };
    this.#cache = new GpuTileCache(device, cfg, materials);
    this.#streamer = new TileStreamer(pool, { maxOutstanding: 28 });

    // Pre-allocate reusable SelectedTile descriptors (5x5 near level-0 + 1 level-1 fallback).
    for (let i = 0; i < TILE_WINDOW_COUNT + 1; i++) {
      this.#wanted.push({
        key: { level: 0, ts: 0, tu: 0 },
        morph: 0,
        morphStart: 0,
        morphEnd: 1,
        distanceM: 0,
        screenPx: 512,
      });
    }
  }

  get ringKey(): RingKey {
    return this.#ringKey;
  }

  get heightView(): GPUTextureView {
    return this.#cache.heightView;
  }

  get slopeView(): GPUTextureView {
    return this.#cache.slopeView;
  }

  get materialView(): GPUTextureView {
    return this.#cache.materialView;
  }

  get generation(): number {
    return this.#cache.generation;
  }

  setRingKey(next: RingKey): void {
    if (next === this.#ringKey) return;
    this.#ringKey = next;
    this.#streamer.reset();
    this.#cache.clear();
  }

  setPool(pool: TileJobClient | null): void {
    this.#streamer.setPool(pool);
  }

  preloadTile(data: TileData): boolean {
    const slot = this.#cache.pool.allocate(data, this.#frame);
    if (!slot) return false;
    this.#cache.uploadLayer(slot.layer, data);
    return true;
  }

  lookupSlot(key: TileKey, ringKey: RingKey): TileSlot | null {
    return this.#cache.pool.get(key, ringKey);
  }

  updateForWindow(
    ring: RingSpec,
    tableTileTs0: number,
    tableTileTu: number,
    quality: Quality,
    nowMs: number,
  ): void {
    this.#frame++;
    const circumferenceM = ring.circumferenceM;
    const maxTilesU = Math.ceil((ring.widthM * 0.5) / 64);
    let idx = 0;
    const minOff = quality === 'high' ? 0 : Math.max(0, TILE_WINDOW_HALF - 1);
    const maxOff =
      quality === 'high'
        ? TILE_WINDOW_SIDE - 1
        : Math.min(TILE_WINDOW_SIDE - 1, TILE_WINDOW_HALF + 1);
    for (let dy = minOff; dy <= maxOff; dy++) {
      const tu = tableTileTu + dy;
      if (tu < -maxTilesU || tu >= maxTilesU) continue;
      for (let dx = minOff; dx <= maxOff; dx++) {
        const ts = wrapTs(tableTileTs0 + dx, 0, circumferenceM);
        const entry = this.#wanted[idx++] as SelectedTile;
        entry.key.level = 0;
        entry.key.ts = ts;
        entry.key.tu = tu;
        const ringCheb = Math.max(Math.abs(dx - TILE_WINDOW_HALF), Math.abs(dy - TILE_WINDOW_HALF));
        entry.distanceM = Math.hypot(dx - TILE_WINDOW_HALF, dy - TILE_WINDOW_HALF) * 64;
        entry.screenPx =
          ringCheb === 0 ? 1024 : ringCheb === 1 ? (quality === 'high' ? 512 : 384) : 256;
      }
    }
    // Always keep one enclosing level-1 parent prioritized for zero missing patches during motion.
    if (idx < this.#wanted.length) {
      const centerTs0 = wrapTs(tableTileTs0 + TILE_WINDOW_HALF, 0, circumferenceM);
      const centerTu = tableTileTu + TILE_WINDOW_HALF;
      const entry = this.#wanted[idx++] as SelectedTile;
      entry.key.level = 1;
      entry.key.ts = Math.floor(centerTs0 / 2);
      entry.key.tu = Math.floor(centerTu / 2);
      entry.distanceM = 1;
      entry.screenPx = 512;
    }

    this.#cache.budget.beginFrame();
    this.#streamer.update(
      this.#wanted,
      this.#cache.pool,
      ring,
      this.#ringKey,
      this.#frame,
      nowMs,
      this.#cache.budget.limitBytes,
      (layer, data) => this.#cache.uploadLayer(layer, data),
      idx,
    );
  }

  destroy(): void {
    this.#streamer.reset();
    this.#cache.destroy();
  }

  get stats(): { resident: number; capacity: number; inFlight: number } {
    return {
      resident: this.#cache.pool.size,
      capacity: this.#cache.capacity,
      inFlight: this.#streamer.stats.inFlight,
    };
  }

  get probeKeyScratch(): TileKey {
    return this.#probeKey;
  }
}

const PROBE_KEY: TileKey = { level: 0, ts: 0, tu: 0 };

/**
 * Fills the 3x3 level-0 tile table uniform slice (`9 * 4` floats: `[uvOffS, uvOffU, uvScale, layer]`)
 * directly in place, walking up to ancestor tiles if level 0 is not yet resident.
 */
export function fillTileWindowUniforms(
  source: GroundCoverTerrainSource,
  tableTileTs0: number,
  tableTileTu: number,
  circumferenceM: number,
  outF32: Float32Array,
  offsetFloats: number,
  outHeightBounds?: Float32Array,
): number {
  const ringKey = source.ringKey;
  let residentCount = 0;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;

  for (let dy = 0; dy < TILE_WINDOW_SIDE; dy++) {
    const tu0 = tableTileTu + dy;
    for (let dx = 0; dx < TILE_WINDOW_SIDE; dx++) {
      const ts0 = wrapTs(tableTileTs0 + dx, 0, circumferenceM);
      const o = offsetFloats + (dy * TILE_WINDOW_SIDE + dx) * 4;

      let foundLayer = -1;
      let uvScale = 1;
      let uvOffS = 0;
      let uvOffU = 0;

      let curTs = ts0;
      let curTu = tu0;
      for (let level = 0; level < Math.min(TILE_LEVELS, 5); level++) {
        PROBE_KEY.level = level;
        PROBE_KEY.ts = wrapTs(curTs, level, circumferenceM);
        PROBE_KEY.tu = curTu;
        const slot = source.lookupSlot(PROBE_KEY, ringKey);
        if (slot) {
          foundLayer = slot.layer;
          uvScale = 1 / (1 << level);
          uvOffS = floorMod(ts0, 1 << level) * uvScale;
          uvOffU = floorMod(tu0, 1 << level) * uvScale;
          if (slot.minH < minH) minH = slot.minH;
          if (slot.maxH > maxH) maxH = slot.maxH;
          residentCount++;
          break;
        }
        curTs = Math.floor(curTs / 2);
        curTu = Math.floor(curTu / 2);
      }

      outF32[o] = uvOffS;
      outF32[o + 1] = uvOffU;
      outF32[o + 2] = uvScale;
      outF32[o + 3] = foundLayer;
    }
  }
  if (outHeightBounds) {
    outHeightBounds[0] = minH;
    outHeightBounds[1] = maxH;
  }
  return residentCount;
}
