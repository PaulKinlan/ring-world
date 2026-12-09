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
  readonly dominantKind: number;
  readonly edgeM: number;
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
  const kindCounts = new Uint16Array(8);

  for (let i = 0; i < WATER_SAMPLE_COUNT; i++) {
    const k = wKind[i] ?? 0;
    const s = wSurf[i] ?? Number.NaN;
    if (k !== WATER_KIND_IDS.none && Number.isFinite(s)) {
      wetCount++;
      if (s < minSurfaceM) minSurfaceM = s;
      if (s > maxSurfaceM) maxSurfaceM = s;
      const bucket = k < kindCounts.length ? k : 0;
      kindCounts[bucket] = (kindCounts[bucket] ?? 0) + 1;
    }
  }
  if (wetCount === 0) return null;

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
    dominantKind,
    edgeM,
  };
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
  dominantKind: number;
  lastTouched: number;
  /** True when all four direct `(level - 1)` child quadrants are resident wet or known dry. */
  coveredByChildren: boolean;
  surfaceBedCpu: Float32Array;
  metaCpu: Uint8Array;
}

const MAX_DRY_WATER_KEYS = 1024;

export function waterCacheCapacity(quality: Quality, maxArrayLayers: number): number {
  const desired = quality === 'high' ? 192 : 96;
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
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      metaTex = device.createTexture({
        label: 'water.meta',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: this.#capacity },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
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
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
      });
      nextMetaTex = this.#device.createTexture({
        label: 'water.meta',
        size: { width: WATER_SAMPLES, height: WATER_SAMPLES, depthOrArrayLayers: nextCap },
        format: 'rgba8unorm',
        usage: GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST,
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
    oldSurfaceBedTex.destroy();
    oldMetaTex.destroy();
    return true;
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
        dominantKind: packed.dominantKind,
        lastTouched: stamp,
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
      slot.dominantKind = packed.dominantKind;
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
    this.#surfaceBedTex.destroy();
    this.#metaTex.destroy();
  }
}
