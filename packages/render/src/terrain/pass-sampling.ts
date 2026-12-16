// CPU height sampling, height/curvature bound lookups, reference elevation smoothing, and cache config.
import {
  floorMod,
  type Quality,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  tileEdgeM,
  wrapTs,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import {
  type GpuTileCache,
  qualityTerrainConfig,
  type TerrainQualityConfig,
  type TileSlot,
} from './cache.ts';
import {
  sanitizeSuppressFlatWaterM,
  type TerrainGpuState,
  type TerrainParamsState,
  type TerrainPassOptions,
  type TerrainTileSource,
  WATER_LEVEL_M,
} from './pass-shared.ts';
import { computeRimSlabDepthM } from './rim-edge.ts';
import { maxTerrainLevelForCircumference } from './select.ts';
import type { TileStreamer } from './stream.ts';

export interface TerrainSampleState {
  readonly probeKey: { level: number; ts: number; tu: number };
  readonly boundsScratch: [number, number];
  smoothedRefH: number | null;
  refHHadSlot: boolean;
  refHRingKey: RingKey;
  refHLastTs0: number;
  refHLastS: number;
  refHLastU: number;
  refHLastH: number;
}

/** Allocates long-lived sampling/bound scratch state owned by TerrainPass. */
export function createTerrainSampleState(): TerrainSampleState {
  return {
    probeKey: { level: 0, ts: 0, tu: 0 },
    boundsScratch: [0, 0],
    smoothedRefH: null,
    refHHadSlot: false,
    refHRingKey: '',
    refHLastTs0: 0,
    refHLastS: 0,
    refHLastU: 0,
    refHLastH: 0,
  };
}

/** Creates the live read-only `TerrainTileSource` wrapper over `cache`. */
export function createTerrainTileSource(
  cache: GpuTileCache,
  gpu: TerrainGpuState,
  getCurrentCache: () => GpuTileCache | null,
): TerrainTileSource {
  return {
    get ringKey(): RingKey {
      return gpu.ringKey;
    },
    get heightView(): GPUTextureView {
      return cache.heightView;
    },
    get slopeView(): GPUTextureView {
      return cache.slopeView;
    },
    get materialView(): GPUTextureView {
      return cache.materialView;
    },
    get generation(): number {
      return cache.generation;
    },
    get capacity(): number {
      return cache.capacity;
    },
    get residentTiles(): number {
      return getCurrentCache() === cache ? cache.pool.size : 0;
    },
    lookupSlot(key, ringKey?: RingKey): Readonly<TileSlot> | null {
      if (getCurrentCache() !== cache) return null;
      return cache.pool.get(key, ringKey ?? gpu.ringKey);
    },
  };
}

/** Resolves effective tile cache capacity and per-frame upload budget clamped to GPU limits. */
export function resolveTerrainCacheConfig(
  device: GPUDevice,
  quality: Quality,
  opts: TerrainPassOptions,
): TerrainQualityConfig {
  const maxLayers = device.limits.maxTextureArrayLayers;
  const base = qualityTerrainConfig(quality, maxLayers);
  const ov = opts.cacheConfig;
  const capacity =
    ov?.capacity !== undefined && Number.isFinite(ov.capacity) && ov.capacity >= 1
      ? Math.min(Math.floor(ov.capacity), maxLayers)
      : base.capacity;
  const uploadBytesPerFrame =
    ov?.uploadBytesPerFrame !== undefined &&
    Number.isFinite(ov.uploadBytesPerFrame) &&
    ov.uploadBytesPerFrame >= 0
      ? ov.uploadBytesPerFrame
      : base.uploadBytesPerFrame;
  return { capacity, uploadBytesPerFrame };
}

/** Samples resident CPU terrain height (m) at `(ts0, sOffsetM, uM)` with zero heap allocations. */
export function sampleTerrainResidentHeight(
  cache: GpuTileCache | null,
  ring: RingSpec | null,
  gpu: TerrainGpuState,
  sample: TerrainSampleState,
  ts0: number,
  sOffsetM: number,
  uM: number,
): number | null {
  if (
    !cache ||
    !ring ||
    !Number.isFinite(ts0) ||
    !Number.isFinite(sOffsetM) ||
    !Number.isFinite(uM)
  ) {
    return null;
  }
  const C = ring.circumferenceM;
  const W = ring.widthM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
    return null;
  }
  if (uM < -0.5 * W || uM > 0.5 * W) {
    return null;
  }
  const tilesL0 = C / TILE_BASE_M;
  if (!Number.isInteger(tilesL0) || tilesL0 <= 0) {
    return null;
  }
  const carry = Math.floor(sOffsetM / TILE_BASE_M);
  const sInTile0 = sOffsetM - carry * TILE_BASE_M;
  const wrappedTs0 = floorMod(ts0 + carry, tilesL0);
  const ringKey = gpu.ringKey;
  const pool = cache.pool;
  const probe = sample.probeKey;
  const rootLevel = gpu.rootLevel;

  for (let level = 0; level <= rootLevel; level++) {
    const edge = tileEdgeM(level);
    const scale = 1 << level;
    const ts = Math.floor(wrappedTs0 / scale);
    const tu = Math.floor(uM / edge);
    probe.level = level;
    probe.ts = wrapTs(ts, level, C);
    probe.tu = tu;
    const slot = pool.get(probe, ringKey);
    if (!slot) continue;

    const subS = wrappedTs0 - ts * scale;
    const normS = (subS * TILE_BASE_M + sInTile0) / edge;
    const normU = (uM - tu * edge) / edge;
    const h = cache.sampleLayerHeight(slot.layer, normS, normU);
    if (h !== null) {
      return h;
    }
  }
  return null;
}

/** Derives conservative per-tile height bounds from resident tile / ancestor metadata. */
export function lookupTerrainTileHeightBounds(
  cache: GpuTileCache | null,
  ring: RingSpec | null,
  gpu: TerrainGpuState,
  sample: TerrainSampleState,
  suppressFlatWaterBeforeM: number,
  level: number,
  ts: number,
  tu: number,
): readonly [number, number] | null {
  if (!cache) return null;
  const pool = cache.pool;
  const ringKey = gpu.ringKey;
  let curLevel = level;
  let curTs = ts;
  let curTu = tu;
  const rootLevel = gpu.rootLevel;
  while (curLevel <= rootLevel) {
    if (pool.getKnownHeightBoundsByCoords(curLevel, curTs, curTu, ringKey, sample.boundsScratch)) {
      const exactMargin = Math.max(32, Math.min(500, tileEdgeM(level) * 0.05));
      const margin =
        curLevel === level ? exactMargin : Math.min(2500, tileEdgeM(curLevel) * 0.05) + 128;
      sample.boundsScratch[0] =
        suppressFlatWaterBeforeM > 0
          ? sample.boundsScratch[0] - margin
          : Math.max(WATER_LEVEL_M, sample.boundsScratch[0] - margin);
      const wM = ring?.widthM ?? 0;
      const eM = tileEdgeM(level);
      if (wM > 0 && (tu * eM <= -0.5 * wM || (tu + 1) * eM >= 0.5 * wM)) {
        sample.boundsScratch[0] = Math.min(sample.boundsScratch[0], -computeRimSlabDepthM(wM));
      }
      sample.boundsScratch[1] = Math.max(WATER_LEVEL_M, sample.boundsScratch[1] + margin);
      return sample.boundsScratch;
    }
    curLevel++;
    curTs = Math.floor(curTs / 2);
    curTu = Math.floor(curTu / 2);
  }
  return null;
}

/** Looks up cylinder chord curvature sagitta from the finest resident tile or ancestor. */
export function lookupTerrainTileCurvatureM(
  cache: GpuTileCache | null,
  gpu: TerrainGpuState,
  level: number,
  ts: number,
  tu: number,
): number | null {
  if (!cache) return null;
  const pool = cache.pool;
  const ringKey = gpu.ringKey;
  let curLevel = level;
  let curTs = ts;
  let curTu = tu;
  const rootLevel = gpu.rootLevel;
  while (curLevel <= rootLevel) {
    const c = pool.getKnownCurvatureByCoords(curLevel, curTs, curTu, ringKey);
    if (c !== null) return c;
    curLevel++;
    curTs = Math.floor(curTs / 2);
    curTu = Math.floor(curTu / 2);
  }
  return null;
}

/** Smooths ground elevation beneath `cam` for LOD screen-space metric estimation. */
export function sampleTerrainReferenceHeight(
  gpu: TerrainGpuState,
  sample: TerrainSampleState,
  cam: RingPos,
  circumferenceM: number,
  cache: GpuTileCache,
): number {
  const carry = Math.floor(cam.s / TILE_BASE_M);
  const baseTs0 = cam.ts0 + carry;
  const probe = sample.probeKey;
  const rootLevel = maxTerrainLevelForCircumference(circumferenceM);
  let rawRefH = 0;
  let foundSlot = false;
  for (let level = 0; level <= rootLevel; level++) {
    const edge = tileEdgeM(level);
    probe.level = level;
    probe.ts = wrapTs(Math.floor(baseTs0 / (1 << level)), level, circumferenceM);
    probe.tu = Math.floor(cam.u / edge);
    const slot = cache.pool.get(probe, gpu.ringKey);
    if (slot) {
      rawRefH = Math.min(cam.h, Math.max(WATER_LEVEL_M, slot.centerH));
      foundSlot = true;
      break;
    }
  }
  const jumped =
    sample.smoothedRefH === null ||
    (!sample.refHHadSlot && foundSlot) ||
    sample.refHRingKey !== gpu.ringKey ||
    Math.abs(deltaAlong(sample.refHLastTs0, sample.refHLastS, cam.ts0, cam.s, circumferenceM)) >
      500 ||
    Math.abs(cam.u - sample.refHLastU) > 500 ||
    Math.abs(cam.h - sample.refHLastH) > 500;
  sample.refHHadSlot = foundSlot;
  sample.refHRingKey = gpu.ringKey;
  sample.refHLastTs0 = cam.ts0;
  sample.refHLastS = cam.s;
  sample.refHLastU = cam.u;
  sample.refHLastH = cam.h;
  if (jumped) {
    sample.smoothedRefH = rawRefH;
  } else {
    const cur = sample.smoothedRefH as number;
    sample.smoothedRefH = Math.min(cam.h, cur + (rawRefH - cur) * 0.18);
  }
  return sample.smoothedRefH;
}

/** Updates submerged seabed clamping radius and invalidates resident GPU tiles on mode toggle. */
export function applyTerrainSuppressFlatWaterM(
  currentM: number,
  distanceM: number,
  params: TerrainParamsState,
  gpu: TerrainGpuState,
  cache: GpuTileCache | null,
  streamer: TileStreamer,
): number {
  const next = sanitizeSuppressFlatWaterM(distanceM);
  if (next === currentM) return currentM;
  params.paramsData[9] = next;
  if (gpu.device && gpu.paramsBuffer) {
    gpu.device.queue.writeBuffer(gpu.paramsBuffer, 9 * 4, params.paramsData, 9, 1);
  }
  if (cache?.setPreserveSeabed(next > 0)) {
    streamer.reset();
    cache.clear();
  }
  return next;
}
