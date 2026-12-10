// Packing and fixed-pool LRU GPU texture-array storage for wet terrain tiles (`TileData` from
// @arcward/core). Completely dry tiles are skipped (returning `null` from `packWaterTileData`)
// so zero VRAM and zero draw calls are spent on dry ground.
//
// Each resident wet tile stores two 65x65 (`TILE_MATERIAL_SAMPLES^2`) layers:
// - `surfaceBed` (`rgba32float`, unfilterable): `(surfaceM, bedM, flowS, flowU)` at full float32
//   precision so high-altitude mountain lakes and subtle river slopes never quantize or stair-step.
// - `meta` (`rgba8unorm`, linear filterable): `(coverage, kindId / 255, slopeNorm, rapidsBoost)`.
import {
  dequantiseWaterFlow,
  floorMod,
  type Quality,
  TILE_BASE_M,
  TILE_HEIGHT_SAMPLES,
  TILE_MATERIAL_SAMPLES,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
  WATER_KIND_IDS,
  wrapTs,
} from '@arcward/core';
import { bakeWaterRippleMipsWithWasm, packWaterTileDataWithWasm } from './wasm.ts';

const GPU_TEX_COPY_DST = typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

export const WATER_SAMPLES = TILE_MATERIAL_SAMPLES; // 65
export const WATER_SAMPLE_COUNT = WATER_SAMPLES * WATER_SAMPLES;
/** Maximum surface gradient (m/m) mapped to `slopeNorm = 1.0` for rapids/drop whitewater foam. */
export const MAX_FOAM_SLOPE = 0.35;
/** Sentinel signed depth written to dry vertices with no adjacent wet neighbor (collapsed in VS). */
const DRY_COLLAPSE_OFFSET_M = 20;

export interface PackedWaterTile {
  readonly key: TileKey;
  readonly keyStr: string;
  readonly surfaceBed: Float32Array;
  readonly meta: Uint8Array;
  readonly wetCount: number;
  readonly minSurfaceM: number;
  readonly maxSurfaceM: number;
  readonly wetS0Frac: number;
  readonly wetS1Frac: number;
  readonly wetU0Frac: number;
  readonly wetU1Frac: number;
  readonly flatSurface: boolean;
  readonly dominantKind: number;
  readonly edgeM: number;
  readonly allPositiveDepth?: boolean;
}

const NEIGHBOR_DX = [-1, 0, 1, -1, 1, -1, 0, 1] as const;
const NEIGHBOR_DY = [-1, -1, -1, 0, 0, 1, 1, 1] as const;

export interface PackWaterTileOptions {
  /** Optional world-space `(s, u)` rapids/plunge-pool foam boost callback in `[0, 1]` (#325). */
  readonly rapidsBoostAt?: (s: number, u: number) => number;
}

/**
 * Packs a `TileData`'s optional water arrays into GPU-ready 65x65 buffers, or returns `null` if
 * the tile has no wet samples. Wet border samples are copied verbatim (never smoothed across
 * interior neighbors) so adjacent tiles match bit-for-bit along every shared seam. Dry 1-ring
 * vertices touching at least one wet neighbor inherit the average wet surface and flow with
 * `coverage = 0` so shoreline triangles tuck smoothly beneath rising banks with zero gap.
 */
export function packWaterTileData(
  tile: TileData,
  opts?: PackWaterTileOptions,
): PackedWaterTile | null {
  const wasmPacked = packWaterTileDataWithWasm(tile, opts);
  if (wasmPacked !== undefined) {
    return wasmPacked;
  }

  const wSurf = tile.waterSurface;
  const wKind = tile.waterKind;
  if (!wSurf || !wKind || wSurf.length < WATER_SAMPLE_COUNT || wKind.length < WATER_SAMPLE_COUNT) {
    return null;
  }
  const wFlow = tile.waterFlow;
  const heights = tile.heights;
  const n = WATER_SAMPLES;

  let wetCount = 0;
  let minSurfaceM = Number.POSITIVE_INFINITY;
  let maxSurfaceM = Number.NEGATIVE_INFINITY;
  let minWetX = n - 1;
  let maxWetX = 0;
  let minWetY = n - 1;
  let maxWetY = 0;
  const kindCounts = new Uint16Array(8);

  for (let y = 0; y < n; y++) {
    const row = y * n;
    for (let x = 0; x < n; x++) {
      const i = row + x;
      const k = wKind[i] ?? 0;
      const s = wSurf[i] ?? Number.NaN;
      if (k !== WATER_KIND_IDS.none && Number.isFinite(s)) {
        wetCount++;
        if (s < minSurfaceM) minSurfaceM = s;
        if (s > maxSurfaceM) maxSurfaceM = s;
        if (x < minWetX) minWetX = x;
        if (x > maxWetX) maxWetX = x;
        if (y < minWetY) minWetY = y;
        if (y > maxWetY) maxWetY = y;
        const bucket = k < kindCounts.length ? k : 0;
        kindCounts[bucket] = (kindCounts[bucket] ?? 0) + 1;
      }
    }
  }
  if (wetCount === 0) return null;
  const wetS0Frac = Math.max(0, minWetX - 1) / (n - 1);
  const wetS1Frac = Math.min(n - 1, maxWetX + 1) / (n - 1);
  const wetU0Frac = Math.max(0, minWetY - 1) / (n - 1);
  const wetU1Frac = Math.min(n - 1, maxWetY + 1) / (n - 1);
  const flatSurface = maxSurfaceM - minSurfaceM <= 0.05;

  let dominantKind = WATER_KIND_IDS.sea as number;
  let bestCount = 0;
  for (let k = 1; k < kindCounts.length; k++) {
    const c = kindCounts[k] ?? 0;
    if (c > bestCount) {
      bestCount = c;
      dominantKind = k;
    }
  }

  const surfaceBed = new Float32Array(WATER_SAMPLE_COUNT * 4);
  const meta = new Uint8Array(WATER_SAMPLE_COUNT * 4);
  const edgeM = tileEdgeM(tile.key.level);
  const stepM = edgeM / (n - 1);

  for (let y = 0; y < n; y++) {
    const row = y * n;
    const hRow = (y + 1) * TILE_HEIGHT_SAMPLES + 1;
    for (let x = 0; x < n; x++) {
      const m = row + x;
      const kind = wKind[m] ?? 0;
      const surf = wSurf[m] ?? Number.NaN;
      const rawBed = heights[hRow + x] ?? 0;
      const bed = Number.isFinite(rawBed) ? rawBed : 0;
      const sbOff = m * 4;
      const metaOff = m * 4;

      if (kind !== WATER_KIND_IDS.none && Number.isFinite(surf)) {
        const fs = wFlow ? dequantiseWaterFlow(wFlow[m * 2] ?? 0) : 0;
        const fu = wFlow ? dequantiseWaterFlow(wFlow[m * 2 + 1] ?? 0) : 0;
        surfaceBed[sbOff] = surf;
        surfaceBed[sbOff + 1] = bed;
        surfaceBed[sbOff + 2] = fs;
        surfaceBed[sbOff + 3] = fu;

        // Estimate surface drop slope from wet cardinal neighbors (symmetric where both exist).
        let dsSlope = 0;
        const hasW = x > 0 && isWet(wKind, wSurf, m - 1);
        const hasE = x + 1 < n && isWet(wKind, wSurf, m + 1);
        if (hasW && hasE) {
          dsSlope = ((wSurf[m + 1] as number) - (wSurf[m - 1] as number)) / (2 * stepM);
        } else if (hasE) {
          dsSlope = ((wSurf[m + 1] as number) - surf) / stepM;
        } else if (hasW) {
          dsSlope = (surf - (wSurf[m - 1] as number)) / stepM;
        }

        let duSlope = 0;
        const hasS = y > 0 && isWet(wKind, wSurf, m - n);
        const hasN = y + 1 < n && isWet(wKind, wSurf, m + n);
        if (hasS && hasN) {
          duSlope = ((wSurf[m + n] as number) - (wSurf[m - n] as number)) / (2 * stepM);
        } else if (hasN) {
          duSlope = ((wSurf[m + n] as number) - surf) / stepM;
        } else if (hasS) {
          duSlope = (surf - (wSurf[m - n] as number)) / stepM;
        }

        const slopeMag = Math.hypot(dsSlope, duSlope);
        const slopeNorm = Math.min(255, Math.round(Math.min(1, slopeMag / MAX_FOAM_SLOPE) * 255));
        let rapidsByte = 0;
        if (opts?.rapidsBoostAt) {
          const raw = opts.rapidsBoostAt(
            tile.key.ts * edgeM + x * stepM,
            tile.key.tu * edgeM + y * stepM,
          );
          if (Number.isFinite(raw) && raw > 0) {
            rapidsByte = Math.min(255, Math.round(Math.min(1, raw) * 255));
          }
        }

        meta[metaOff] = 255;
        meta[metaOff + 1] = kind;
        meta[metaOff + 2] = slopeNorm;
        meta[metaOff + 3] = rapidsByte;
      } else {
        // Extrapolate 1-ring bank apron from wet 8-connected neighbors so shoreline quads never NaN-drop.
        let sumSurf = 0;
        let sumFs = 0;
        let sumFu = 0;
        let count = 0;
        let neighborKind = 0;
        for (let d = 0; d < 8; d++) {
          const nx = x + (NEIGHBOR_DX[d] as number);
          const ny = y + (NEIGHBOR_DY[d] as number);
          if (nx < 0 || ny < 0 || nx >= n || ny >= n) continue;
          const nm = ny * n + nx;
          if (!isWet(wKind, wSurf, nm)) continue;
          sumSurf += wSurf[nm] as number;
          if (wFlow) {
            sumFs += dequantiseWaterFlow(wFlow[nm * 2] ?? 0);
            sumFu += dequantiseWaterFlow(wFlow[nm * 2 + 1] ?? 0);
          }
          if (neighborKind === 0) neighborKind = wKind[nm] ?? 0;
          count++;
        }
        if (count > 0) {
          surfaceBed[sbOff] = sumSurf / count;
          surfaceBed[sbOff + 1] = bed;
          surfaceBed[sbOff + 2] = sumFs / count;
          surfaceBed[sbOff + 3] = sumFu / count;
          meta[metaOff] = 0;
          meta[metaOff + 1] = neighborKind;
          meta[metaOff + 2] = 0;
          meta[metaOff + 3] = 0;
        } else {
          surfaceBed[sbOff] = bed - DRY_COLLAPSE_OFFSET_M;
          surfaceBed[sbOff + 1] = bed;
          surfaceBed[sbOff + 2] = 0;
          surfaceBed[sbOff + 3] = 0;
          meta[metaOff] = 0;
          meta[metaOff + 1] = 0;
          meta[metaOff + 2] = 0;
          meta[metaOff + 3] = 0;
        }
      }
    }
  }

  return {
    key: { level: tile.key.level, ts: tile.key.ts, tu: tile.key.tu },
    keyStr: tileKeyString(tile.key),
    surfaceBed,
    meta,
    wetCount,
    minSurfaceM,
    maxSurfaceM,
    wetS0Frac,
    wetS1Frac,
    wetU0Frac,
    wetU1Frac,
    flatSurface,
    dominantKind,
    edgeM,
    allPositiveDepth: computeAllPositiveDepth(wetCount, surfaceBed),
  };
}

function computeAllPositiveDepth(wetCount: number, surfaceBed: Float32Array): boolean {
  if (wetCount < WATER_SAMPLE_COUNT) return false;
  for (let i = 0; i < surfaceBed.length; i += 4) {
    if (!((surfaceBed[i] as number) > (surfaceBed[i + 1] as number))) {
      return false;
    }
  }
  return true;
}

function isWet(wKind: Uint8Array, wSurf: Float32Array, idx: number): boolean {
  return (wKind[idx] ?? 0) !== WATER_KIND_IDS.none && Number.isFinite(wSurf[idx] ?? Number.NaN);
}

export interface ResidentWaterTile {
  readonly layer: number;
  key: TileKey;
  keyStr: string;
  edgeM: number;
  wetCount: number;
  minSurfaceM: number;
  maxSurfaceM: number;
  wetS0Frac: number;
  wetS1Frac: number;
  wetU0Frac: number;
  wetU1Frac: number;
  flatSurface: boolean;
  dominantKind: number;
  lastTouched: number;
  /** True when every 65x65 texel is wet with positive depth (`surfaceM > bedM`), enabling Early-Z prepass. */
  allPositiveDepth: boolean;
  /** True when all four direct `(level - 1)` child quadrants are resident wet or known dry. */
  coveredByChildren: boolean;
  surfaceBedCpu: Float32Array;
  metaCpu: Uint8Array;
}

const MAX_DRY_WATER_KEYS = 1024;

/** Wet-tile slots on every quality tier (see `waterCacheCapacity`). */
export const WATER_CACHE_SLOTS = 256;

export function waterCacheCapacity(_quality: Quality, maxArrayLayers: number): number {
  // 256 slots on every tier. A wide sea or tidal flat in view holds more than 96 wet tiles
  // (the old `low` size), so the LRU kept evicting visible tiles: whole 64-512 m squares of water
  // vanished to bare sand or fell back to a coarse parent, the blocky "staircase" shorelines
  // seen on phones (all coarse-pointer devices start on `low`). 256 matches TerrainPass's `low`
  // cache, which the wet tiles are a subset of, and still fits the 256-layer WebGPU default.
  // Cost: ~21 MB of texture memory (rgba32float + rgba8unorm, 65x65 per layer) (#1049).
  const desired = WATER_CACHE_SLOTS;
  const maxLayers = Number.isFinite(maxArrayLayers)
    ? Math.max(1, Math.floor(maxArrayLayers))
    : desired;
  return Math.max(1, Math.min(desired, maxLayers));
}

export class GpuWaterTileCache {
  #capacity: number;
  #surfaceBedTex: GPUTexture;
  #metaTex: GPUTexture;
  #surfaceBedView: GPUTextureView;
  #metaView: GPUTextureView;
  readonly #device: GPUDevice;
  readonly #slots: (ResidentWaterTile | null)[];
  readonly #byKey = new Map<string, ResidentWaterTile>();
  readonly #dryKeys = new Set<string>();
  readonly #activeList: ResidentWaterTile[] = [];
  readonly #scratchKey = { level: 0, ts: 0, tu: 0 };
  readonly #retirePrev: GPUTexture[] = [];
  readonly #retireNow: GPUTexture[] = [];
  #stamp = 0;
  #destroyed = false;

  constructor(device: GPUDevice, capacity: number) {
    this.#device = device;
    this.#capacity = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    this.#slots = new Array<ResidentWaterTile | null>(this.#capacity).fill(null);
    let surfaceBedTex: GPUTexture | null = null;
    let metaTex: GPUTexture | null = null;
    try {
      surfaceBedTex = device.createTexture({
        label: 'water.surfaceBed',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: this.#capacity },
        format: 'rgba32float',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      metaTex = device.createTexture({
        label: 'water.meta',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: this.#capacity },
        format: 'rgba8unorm',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      this.#surfaceBedTex = surfaceBedTex;
      this.#metaTex = metaTex;
      this.#surfaceBedView = surfaceBedTex.createView({ dimension: '2d-array' });
      this.#metaView = metaTex.createView({ dimension: '2d-array' });
    } catch (err) {
      surfaceBedTex?.destroy();
      metaTex?.destroy();
      throw err;
    }
  }

  get capacity(): number {
    return this.#capacity;
  }

  get surfaceBedTex(): GPUTexture {
    return this.#surfaceBedTex;
  }

  get metaTex(): GPUTexture {
    return this.#metaTex;
  }

  get surfaceBedView(): GPUTextureView {
    return this.#surfaceBedView;
  }

  get metaView(): GPUTextureView {
    return this.#metaView;
  }

  /**
   * Grows the GPU texture-array pool to `newCapacity` layers while preserving every resident
   * tile in its existing layer index (#792). Exception-safe: leaves the current textures intact
   * if allocation fails.
   */
  resize(newCapacity: number): boolean {
    if (this.#destroyed) return false;
    const nextCap = Number.isFinite(newCapacity) ? Math.max(1, Math.floor(newCapacity)) : 1;
    if (nextCap <= this.#capacity) return false;

    let nextSurfaceBedTex: GPUTexture | null = null;
    let nextMetaTex: GPUTexture | null = null;
    let nextSurfaceBedView: GPUTextureView;
    let nextMetaView: GPUTextureView;
    try {
      nextSurfaceBedTex = this.#device.createTexture({
        label: 'water.surfaceBed',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: nextCap },
        format: 'rgba32float',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      nextMetaTex = this.#device.createTexture({
        label: 'water.meta',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: nextCap },
        format: 'rgba8unorm',
        usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
      });
      nextSurfaceBedView = nextSurfaceBedTex.createView({ dimension: '2d-array' });
      nextMetaView = nextMetaTex.createView({ dimension: '2d-array' });
    } catch (err) {
      nextSurfaceBedTex?.destroy();
      nextMetaTex?.destroy();
      throw err;
    }

    for (let i = 0; i < this.#activeList.length; i++) {
      const slot = this.#activeList[i] as ResidentWaterTile;
      this.#device.queue.writeTexture(
        { texture: nextSurfaceBedTex, origin: { x: 0, y: 0, z: slot.layer } },
        slot.surfaceBedCpu.buffer,
        { offset: slot.surfaceBedCpu.byteOffset, bytesPerRow: WATER_SAMPLES * 16 },
        { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: 1 },
      );
      this.#device.queue.writeTexture(
        { texture: nextMetaTex, origin: { x: 0, y: 0, z: slot.layer } },
        slot.metaCpu.buffer,
        { offset: slot.metaCpu.byteOffset, bytesPerRow: WATER_SAMPLES * 4 },
        { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: 1 },
      );
    }

    const oldSurfaceBedTex = this.#surfaceBedTex;
    const oldMetaTex = this.#metaTex;
    this.#surfaceBedTex = nextSurfaceBedTex;
    this.#metaTex = nextMetaTex;
    this.#surfaceBedView = nextSurfaceBedView;
    this.#metaView = nextMetaView;
    for (let i = this.#capacity; i < nextCap; i++) {
      this.#slots.push(null);
    }
    this.#capacity = nextCap;
    this.#retireNow.push(oldSurfaceBedTex, oldMetaTex);
    return true;
  }

  /** Destroys replaced texture arrays retired at least two frames ago so in-flight GPU work finishes safely. */
  flushRetired(): void {
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    if (this.#retireNow.length > 0) {
      for (let i = 0; i < this.#retireNow.length; i++) {
        this.#retirePrev.push(this.#retireNow[i] as GPUTexture);
      }
      this.#retireNow.length = 0;
    }
  }

  get size(): number {
    return this.#activeList.length;
  }

  /** Direct read-only list of resident wet tiles (reused, zero per-frame allocation). */
  get resident(): readonly ResidentWaterTile[] {
    return this.#activeList;
  }

  /** Marks an actively visible slot as recently used without allocating. */
  touchSlot(slot: ResidentWaterTile): void {
    slot.lastTouched = ++this.#stamp;
  }

  #recomputeCoverage(): void {
    const list = this.#activeList;
    const byKey = this.#byKey;
    const dryKeys = this.#dryKeys;
    for (let i = 0; i < list.length; i++) {
      const slot = list[i] as ResidentWaterTile;
      const level = slot.key.level;
      if (level <= 0) {
        slot.coveredByChildren = false;
        continue;
      }
      const cl = level - 1;
      const cTs = slot.key.ts * 2;
      const cTu = slot.key.tu * 2;
      const k00 = `${cl}/${cTs}/${cTu}`;
      const k10 = `${cl}/${cTs + 1}/${cTu}`;
      const k01 = `${cl}/${cTs}/${cTu + 1}`;
      const k11 = `${cl}/${cTs + 1}/${cTu + 1}`;
      slot.coveredByChildren =
        (byKey.has(k00) || dryKeys.has(k00)) &&
        (byKey.has(k10) || dryKeys.has(k10)) &&
        (byKey.has(k01) || dryKeys.has(k01)) &&
        (byKey.has(k11) || dryKeys.has(k11));
    }
  }

  /** Records a generated tile confirmed completely dry so coarse coastal parents can be skipped safely. */
  markDry(key: TileKey): void {
    if (this.#destroyed) return;
    const ks = tileKeyString(key);
    const slot = this.#byKey.get(ks);
    if (slot) {
      this.#byKey.delete(ks);
      this.#slots[slot.layer] = null;
      const ai = this.#activeList.indexOf(slot);
      if (ai >= 0) this.#activeList.splice(ai, 1);
    }
    this.#dryKeys.delete(ks);
    this.#dryKeys.add(ks);
    while (this.#dryKeys.size > MAX_DRY_WATER_KEYS) {
      const oldest = this.#dryKeys.values().next().value;
      if (oldest === undefined) break;
      this.#dryKeys.delete(oldest);
    }
    this.#recomputeCoverage();
  }

  upsert(packed: PackedWaterTile): number {
    if (this.#destroyed) return -1;
    const stamp = ++this.#stamp;
    this.#dryKeys.delete(packed.keyStr);
    let slot = this.#byKey.get(packed.keyStr);
    const allPositiveDepth =
      packed.allPositiveDepth ?? computeAllPositiveDepth(packed.wetCount, packed.surfaceBed);
    if (!slot) {
      let layer = this.#slots.indexOf(null);
      if (layer < 0) {
        let oldestIdx = 0;
        let oldestStamp = Number.POSITIVE_INFINITY;
        for (let i = 0; i < this.#slots.length; i++) {
          const s = this.#slots[i];
          if (s && s.lastTouched < oldestStamp) {
            oldestStamp = s.lastTouched;
            oldestIdx = i;
          }
        }
        const evicted = this.#slots[oldestIdx];
        if (evicted) {
          this.#byKey.delete(evicted.keyStr);
          const ai = this.#activeList.indexOf(evicted);
          if (ai >= 0) this.#activeList.splice(ai, 1);
        }
        layer = oldestIdx;
      }
      slot = {
        layer,
        key: packed.key,
        keyStr: packed.keyStr,
        edgeM: packed.edgeM,
        wetCount: packed.wetCount,
        minSurfaceM: packed.minSurfaceM,
        maxSurfaceM: packed.maxSurfaceM,
        wetS0Frac: packed.wetS0Frac,
        wetS1Frac: packed.wetS1Frac,
        wetU0Frac: packed.wetU0Frac,
        wetU1Frac: packed.wetU1Frac,
        flatSurface: packed.flatSurface,
        dominantKind: packed.dominantKind,
        lastTouched: stamp,
        allPositiveDepth,
        coveredByChildren: false,
        surfaceBedCpu: packed.surfaceBed,
        metaCpu: packed.meta,
      };
      this.#slots[layer] = slot;
      this.#byKey.set(packed.keyStr, slot);
      this.#activeList.push(slot);
    } else {
      slot.lastTouched = stamp;
      slot.wetCount = packed.wetCount;
      slot.minSurfaceM = packed.minSurfaceM;
      slot.maxSurfaceM = packed.maxSurfaceM;
      slot.wetS0Frac = packed.wetS0Frac;
      slot.wetS1Frac = packed.wetS1Frac;
      slot.wetU0Frac = packed.wetU0Frac;
      slot.wetU1Frac = packed.wetU1Frac;
      slot.flatSurface = packed.flatSurface;
      slot.dominantKind = packed.dominantKind;
      slot.allPositiveDepth = allPositiveDepth;
      slot.surfaceBedCpu = packed.surfaceBed;
      slot.metaCpu = packed.meta;
    }

    this.#device.queue.writeTexture(
      { texture: this.#surfaceBedTex, origin: { x: 0, y: 0, z: slot.layer } },
      packed.surfaceBed.buffer,
      { offset: packed.surfaceBed.byteOffset, bytesPerRow: WATER_SAMPLES * 16 },
      { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: 1 },
    );
    this.#device.queue.writeTexture(
      { texture: this.#metaTex, origin: { x: 0, y: 0, z: slot.layer } },
      packed.meta.buffer,
      { offset: packed.meta.byteOffset, bytesPerRow: WATER_SAMPLES * 4 },
      { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: 1 },
    );
    this.#recomputeCoverage();
    return slot.layer;
  }

  remove(key: TileKey): boolean {
    const ks = tileKeyString(key);
    const hadDry = this.#dryKeys.delete(ks);
    const slot = this.#byKey.get(ks);
    if (!slot) {
      if (hadDry) this.#recomputeCoverage();
      return false;
    }
    this.#byKey.delete(ks);
    this.#slots[slot.layer] = null;
    const ai = this.#activeList.indexOf(slot);
    if (ai >= 0) this.#activeList.splice(ai, 1);
    this.#recomputeCoverage();
    return true;
  }

  /** True when all four child quadrants at `key.level - 1` are resident in this cache. */
  hasAllChildren(key: TileKey, circumferenceM: number): boolean {
    if (key.level <= 0 || !Number.isFinite(circumferenceM) || !(circumferenceM > 0)) return false;
    const childLevel = key.level - 1;
    const baseTs = key.ts * 2;
    const baseTu = key.tu * 2;
    const sk = this.#scratchKey;
    sk.level = childLevel;
    for (let dy = 0; dy < 2; dy++) {
      sk.tu = baseTu + dy;
      for (let dx = 0; dx < 2; dx++) {
        sk.ts = wrapTs(baseTs + dx, childLevel, circumferenceM);
        if (!this.#byKey.has(tileKeyString(sk))) return false;
      }
    }
    return true;
  }

  /**
   * Returns positive underwater submersion depth `(surfaceM - camH)` if a finest resident wet tile
   * covers `(ts0, s, u)` above `camH`, otherwise `0`. Scans resident slots without allocating.
   */
  sampleSubmersionDepth(
    ts0: number,
    s: number,
    u: number,
    camH: number,
    circumferenceM: number,
  ): number {
    if (
      !Number.isFinite(ts0) ||
      !Number.isFinite(s) ||
      !Number.isFinite(u) ||
      !Number.isFinite(camH) ||
      !Number.isFinite(circumferenceM) ||
      !(circumferenceM > 0)
    ) {
      return 0;
    }
    const carry = Math.floor(s / TILE_BASE_M);
    const normTs0 = ts0 + carry;
    const normS = s - carry * TILE_BASE_M;
    let bestLevel = Number.POSITIVE_INFINITY;
    let bestDepth = 0;
    const list = this.#activeList;
    for (let i = 0; i < list.length; i++) {
      const slot = list[i] as ResidentWaterTile;
      const level = slot.key.level;
      if (level >= bestLevel) continue;
      const scale0 = 1 << level;
      const candTs = wrapTs(Math.floor(normTs0 / scale0), level, circumferenceM);
      if (candTs !== slot.key.ts) continue;
      const candTu = Math.floor(u / slot.edgeM);
      if (candTu !== slot.key.tu) continue;
      const localS = floorMod(normTs0, scale0) * TILE_BASE_M + normS;
      const localU = u - candTu * slot.edgeM;
      const gx = Math.max(0, Math.min(64, Math.round((localS / slot.edgeM) * 64)));
      const gy = Math.max(0, Math.min(64, Math.round((localU / slot.edgeM) * 64)));
      const idx = (gy * WATER_SAMPLES + gx) * 4;
      if ((slot.metaCpu[idx] ?? 0) === 0) continue;
      const surfM = slot.surfaceBedCpu[idx] ?? Number.NaN;
      if (!Number.isFinite(surfM)) continue;
      bestLevel = level;
      bestDepth = Math.max(0, surfM - camH);
    }
    return bestDepth;
  }

  clear(): void {
    this.#byKey.clear();
    this.#dryKeys.clear();
    this.#slots.fill(null);
    this.#activeList.length = 0;
  }

  destroy(): void {
    if (this.#destroyed) return;
    this.#destroyed = true;
    this.clear();
    for (let i = 0; i < this.#retirePrev.length; i++) {
      this.#retirePrev[i]?.destroy();
    }
    this.#retirePrev.length = 0;
    for (let i = 0; i < this.#retireNow.length; i++) {
      this.#retireNow[i]?.destroy();
    }
    this.#retireNow.length = 0;
    this.#surfaceBedTex.destroy();
    this.#metaTex.destroy();
  }
}

const RIPPLE_TEX_SIZE = 256;
const RIPPLE_TEX_MIPS = 9; // log2(256) + 1
const RIPPLE_PERIOD = 64;
const RIPPLE_CELL_STEP = RIPPLE_PERIOD / RIPPLE_TEX_SIZE; // 0.25 cells per texel

function rippleCornerHash(ix: number, iy: number, seed: number): number {
  let n = (Math.imul(ix, 374761393) + Math.imul(iy, 668265263) + seed) | 0;
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  n = (n ^ (n >>> 16)) >>> 0;
  return (n & 0x00ffffff) / 16777216;
}

/**
 * Generates a seamless 256x256 mipmapped periodic capillary-ripple texture (`rgba8unorm`:
 * R = value [0,1], G/B = analytical gradient mapped to [0,1], A = independent phase jitter)
 * so fragment detail uses hardware trilinear filtering instead of per-pixel hash loops.
 */
export function createWaterRippleTexture(device: GPUDevice): {
  texture: GPUTexture;
  view: GPUTextureView;
  sampler: GPUSampler;
} {
  const wasmMips = bakeWaterRippleMipsWithWasm();
  const mip0 = wasmMips ? null : new Uint8Array(RIPPLE_TEX_SIZE * RIPPLE_TEX_SIZE * 4);
  if (mip0) {
    const mask = RIPPLE_PERIOD - 1;
    for (let y = 0; y < RIPPLE_TEX_SIZE; y++) {
      const py = y * RIPPLE_CELL_STEP;
      const iy0 = Math.floor(py) & mask;
      const iy1 = (iy0 + 1) & mask;
      const fy = py - Math.floor(py);
      const fy2 = fy * fy;
      const fym1 = fy - 1;
      const uy = fy2 * fy * (fy * (fy * 6 - 15) + 10);
      const duy = 30 * fy2 * fym1 * fym1;
      for (let x = 0; x < RIPPLE_TEX_SIZE; x++) {
        const px = x * RIPPLE_CELL_STEP;
        const ix0 = Math.floor(px) & mask;
        const ix1 = (ix0 + 1) & mask;
        const fx = px - Math.floor(px);
        const fx2 = fx * fx;
        const fxm1 = fx - 1;
        const ux = fx2 * fx * (fx * (fx * 6 - 15) + 10);
        const dux = 30 * fx2 * fxm1 * fxm1;

        const h00 = rippleCornerHash(ix0, iy0, 0);
        const h10 = rippleCornerHash(ix1, iy0, 0);
        const h01 = rippleCornerHash(ix0, iy1, 0);
        const h11 = rippleCornerHash(ix1, iy1, 0);
        const k1 = h10 - h00;
        const k2 = h01 - h00;
        const k3 = h00 - h10 - h01 + h11;
        const val = h00 + k1 * ux + k2 * uy + k3 * ux * uy;
        const gx = (k1 + k3 * uy) * dux;
        const gy = (k2 + k3 * ux) * duy;

        const j00 = rippleCornerHash(ix0, iy0, 0x9e3779b9 | 0);
        const j10 = rippleCornerHash(ix1, iy0, 0x9e3779b9 | 0);
        const j01 = rippleCornerHash(ix0, iy1, 0x9e3779b9 | 0);
        const j11 = rippleCornerHash(ix1, iy1, 0x9e3779b9 | 0);
        const jit = (j00 * (1 - ux) + j10 * ux) * (1 - uy) + (j01 * (1 - ux) + j11 * ux) * uy;

        const o = (y * RIPPLE_TEX_SIZE + x) * 4;
        mip0[o] = Math.max(0, Math.min(255, Math.round(val * 255)));
        mip0[o + 1] = Math.max(0, Math.min(255, Math.round(128 + gx * 63)));
        mip0[o + 2] = Math.max(0, Math.min(255, Math.round(128 + gy * 63)));
        mip0[o + 3] = Math.max(0, Math.min(255, Math.round(jit * 255)));
      }
    }
  }

  let texture: GPUTexture | null = null;
  try {
    texture = device.createTexture({
      label: 'water.ripples',
      size: { width: RIPPLE_TEX_SIZE, height: RIPPLE_TEX_SIZE },
      mipLevelCount: RIPPLE_TEX_MIPS,
      format: 'rgba8unorm',
      usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    const sampler = device.createSampler({
      label: 'water.rippleRepeat',
      addressModeU: 'repeat',
      addressModeV: 'repeat',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    if (wasmMips) {
      let size = RIPPLE_TEX_SIZE;
      for (let mip = 0; mip < RIPPLE_TEX_MIPS; mip++) {
        const mipBytes = wasmMips[mip] as Uint8Array<ArrayBuffer>;
        device.queue.writeTexture(
          { texture, mipLevel: mip },
          mipBytes,
          { bytesPerRow: size * 4 },
          { width: size, height: size },
        );
        size >>= 1;
      }
      return { texture, view: texture.createView(), sampler };
    }
    let prev = mip0 as Uint8Array<ArrayBuffer>;
    let size = RIPPLE_TEX_SIZE;
    for (let mip = 0; mip < RIPPLE_TEX_MIPS; mip++) {
      device.queue.writeTexture(
        { texture, mipLevel: mip },
        prev,
        { bytesPerRow: size * 4 },
        { width: size, height: size },
      );
      if (mip + 1 >= RIPPLE_TEX_MIPS) break;
      const nextSize = size >> 1;
      const next = new Uint8Array(nextSize * nextSize * 4);
      for (let y = 0; y < nextSize; y++) {
        const sy0 = y * 2;
        const sy1 = sy0 + 1;
        for (let x = 0; x < nextSize; x++) {
          const sx0 = x * 2;
          const sx1 = sx0 + 1;
          const o00 = (sy0 * size + sx0) * 4;
          const o10 = (sy0 * size + sx1) * 4;
          const o01 = (sy1 * size + sx0) * 4;
          const o11 = (sy1 * size + sx1) * 4;
          const dst = (y * nextSize + x) * 4;
          for (let c = 0; c < 4; c++) {
            next[dst + c] =
              ((prev[o00 + c] ?? 0) +
                (prev[o10 + c] ?? 0) +
                (prev[o01 + c] ?? 0) +
                (prev[o11 + c] ?? 0) +
                2) >>
              2;
          }
        }
      }
      prev = next;
      size = nextSize;
    }
    return { texture, view: texture.createView(), sampler };
  } catch (err) {
    texture?.destroy();
    throw err;
  }
}
