// Frame draw preparation, tile selection/streaming, bucket classification, and TileInstance packing.
import {
  type FrameContext,
  floorMod,
  type Quality,
  type RingPos,
  type RingSpec,
  type SeasonLook,
  TILE_BASE_M,
  type TileData,
  tileEdgeM,
} from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import {
  type GpuTileCache,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
} from './cache.ts';
import { computeTerrainSnowAltitudeThresholdM, hasSeasonLyingSnow } from './materials/index.ts';
import { type TerrainDigCutoutState, uploadTerrainDigCutouts } from './pass-cutouts.ts';
import {
  ensureTerrainBindGroup,
  ensureTerrainRimEdge,
  packTerrainOceanParams,
} from './pass-init.ts';
import { type TerrainLookaheadState, updateTerrainLookAhead } from './pass-lookahead.ts';
import {
  resolveTerrainCacheConfig,
  sampleTerrainReferenceHeight,
  type TerrainSampleState,
} from './pass-sampling.ts';
import {
  BUCKET_COUNT,
  BUCKET_CUTOUT_OFFSET,
  BUCKET_FAR_FLAT,
  BUCKET_FAR_STEEP,
  BUCKET_MID_FLAT,
  BUCKET_MID_STEEP,
  BUCKET_PRE_NEAR_FLAT,
  BUCKET_PRE_NEAR_STEEP,
  BUCKET_RING_NEAR_FLAT,
  BUCKET_RING_NEAR_STEEP,
  COARSE_MESH_MIN_LEVEL_HIGH,
  COARSE_MESH_MIN_LEVEL_LOW,
  classifyOptionBWindowTile,
  clearTerrainPreparedBuckets,
  detailLevelFor,
  FAR_COARSE_MESH_MIN_LEVEL_HIGH,
  FAR_COARSE_MESH_MIN_LEVEL_LOW,
  flushTerrainParams,
  MAX_DRAW_TILES,
  PREPASS_NEAR_RADIUS_SQ,
  SURFACES_FAR_MIN_RADIUS_SQ,
  SURFACES_FINE_MAX_RADIUS_SQ,
  type TerrainBucketState,
  type TerrainGpuState,
  type TerrainParamsState,
  type TerrainPassOptions,
  TILE_BAND_FLAG_RIM_EDGE,
  TILE_BAND_FLAG_SNOW,
  TILE_BAND_FLAG_WINDOW_CUTOUT,
  TILE_INSTANCE_BYTES,
  TILE_INSTANCE_FLOATS,
  TOTAL_BUCKET_COUNT,
  terrainBandPairCount,
  WATER_LEVEL_M,
} from './pass-shared.ts';
import { maxTerrainLevelForCircumference, type SelectParams, selectTilesInto } from './select.ts';
import { type ResolvedDrawTile, TileStreamer } from './stream.ts';

export interface TerrainPrepareState {
  readonly camPos: RingPos;
  readonly preloadedTiles: Map<string, TileData>;
  readonly streamer: TileStreamer;
  readonly selectParams: SelectParams;
  readonly uploadLayer: (layer: number, data: TileData) => void;
  ring: RingSpec | null;
  cache: GpuTileCache | null;
  quality: Quality;
  detailEnabled: boolean;
  frame: number;
  lastSelected: number;
  lastDrawn: number;
}

/** Allocates long-lived CPU streaming, selection, and per-frame bookkeeping state. */
export function createTerrainPrepareState(
  opts: TerrainPassOptions,
  gpu: TerrainGpuState,
  camPos: RingPos,
  lookupBounds: (level: number, ts: number, tu: number) => readonly [number, number] | null,
  lookupCurvature: (level: number, ts: number, tu: number) => number | null,
): TerrainPrepareState {
  const quality: Quality = opts.initialQuality ?? 'low';
  const detailEnabled = opts.detail ?? true;
  const state: TerrainPrepareState = {
    camPos,
    preloadedTiles: new Map<string, TileData>(),
    streamer: new TileStreamer(opts.pool ?? null, { store: opts.store }),
    selectParams: {
      ring: undefined as unknown as RingSpec,
      cam: camPos,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality,
      refH: 0,
      frustumCull: opts.frustumCull ?? true,
      tileHeightBounds: lookupBounds,
      tileCurvature: lookupCurvature,
    },
    uploadLayer: (layer: number, data: TileData): void => {
      state.cache?.uploadLayer(layer, data);
      gpu.clipmap?.invalidateForTile(data);
    },
    ring: null,
    cache: null,
    quality,
    detailEnabled,
    frame: 0,
    lastSelected: 0,
    lastDrawn: 0,
  };
  return state;
}

function packPreparedInstances(
  ctx: FrameContext,
  prep: TerrainPrepareState,
  gpu: TerrainGpuState,
  sample: TerrainSampleState,
  buckets: TerrainBucketState,
  cache: GpuTileCache,
  device: GPUDevice,
  instanceBuffer: GPUBuffer,
  refH: number,
  fineCount: number,
  coarseCount: number,
  farCoarseCount: number,
  coarseMinLevel: number,
  farCoarseMinLevel: number,
): void {
  const C = ctx.ring.circumferenceM;
  const activeDrawCount = fineCount + coarseCount + farCoarseCount;
  const coarseEnd = fineCount + coarseCount;
  const origX = floorMod(ctx.origin.absS, C);
  const origTs0 = Math.floor(origX / TILE_BASE_M);
  const origS = origX - origTs0 * TILE_BASE_M;
  const origU = ctx.origin.u;
  const f32 = buckets.instanceF32;
  const u32 = buckets.instanceU32;
  const sorted = buckets.sortedDraws;
  const probe = sample.probeKey;
  const keepParentWarm = cache.pool.size < Math.max(16, cache.capacity - 24);
  const rootLevel = maxTerrainLevelForCircumference(C);

  for (let i = 0; i < activeDrawCount; i++) {
    const isFarCoarseBatch = i >= coarseEnd;
    const isCoarseBatch = !isFarCoarseBatch && i >= fineCount;
    const d = sorted[i];
    if (!d) continue;
    const sel = d.selected;
    const k = sel.key;
    const edgeM = tileEdgeM(k.level);
    const scale0 = 1 << k.level;
    const tileTs0 = k.ts * scale0;
    const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
    const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
    const dsCenter = deltaAlong(origTs0, origS, centerTs0, centerS, C);
    const tileOriginS = dsCenter - edgeM * 0.5;
    const tileOriginU = k.tu * edgeM - origU;
    const skirtDepthM = Math.max(4, edgeM * 0.04);
    const detailOriginS = floorMod(tileTs0, 64) * TILE_BASE_M;
    const detailOriginU = floorMod(k.tu * scale0, 64) * TILE_BASE_M;

    const isCoarseFlag = isFarCoarseBatch ? 0x04000000 : isCoarseBatch ? 0x40000000 : 0;
    const parentIsCoarseFlag =
      k.level + 1 >= farCoarseMinLevel
        ? 0x08000000
        : k.level + 1 >= coarseMinLevel
          ? 0x20000000
          : 0;
    const residentIsCoarseFlag =
      d.residentLevel >= farCoarseMinLevel
        ? 0x02000000
        : d.residentLevel >= coarseMinLevel
          ? 0x10000000
          : 0;
    let packedParent = (isCoarseFlag | parentIsCoarseFlag | residentIsCoarseFlag) >>> 0;
    if (
      d.residentLevel === k.level &&
      k.level < rootLevel &&
      sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
    ) {
      probe.level = k.level + 1;
      probe.ts = Math.floor(k.ts / 2);
      probe.tu = Math.floor(k.tu / 2);
      const parentSlot = keepParentWarm
        ? cache.pool.touch(probe, gpu.ringKey, prep.frame)
        : cache.pool.get(probe, gpu.ringKey);
      if (parentSlot) {
        const subS = k.ts & 1;
        const subU = k.tu & 1;
        packedParent =
          (packedParent |
            0x80000000 |
            ((parentSlot.layer & 0x007fffff) << 2) |
            (subU << 1) |
            subS) >>>
          0;
      }
    }

    const o = i * TILE_INSTANCE_FLOATS;
    f32[o] = tileOriginS;
    f32[o + 1] = tileOriginU;
    f32[o + 2] = edgeM;
    f32[o + 3] = skirtDepthM;
    f32[o + 4] = d.uvOffsetS;
    f32[o + 5] = d.uvOffsetU;
    f32[o + 6] = d.uvScale;
    f32[o + 7] = detailOriginS;
    f32[o + 8] = sel.morphStart;
    f32[o + 9] = sel.morphEnd;
    f32[o + 10] = refH;
    f32[o + 11] = detailOriginU;
    u32[o + 12] = d.residentLayer >>> 0;
    u32[o + 13] = k.level >>> 0;
    u32[o + 14] = d.residentLevel >>> 0;
    u32[o + 15] = packedParent;
  }

  device.queue.writeBuffer(
    instanceBuffer,
    0,
    buckets.instanceBufData,
    0,
    activeDrawCount * TILE_INSTANCE_BYTES,
  );
  buckets.prepassNearBucketLimit = prep.quality === 'low' ? BUCKET_RING_NEAR_FLAT : BUCKET_MID_FLAT;
  buckets.preparedFineCount = fineCount;
  buckets.preparedCoarseCount = coarseCount;
  buckets.preparedFarCoarseCount = farCoarseCount;
}

/** Selects/streams tiles, partitions distance/slope/window buckets, and uploads GPU instance data. */
export function prepareTerrainDraws(
  ctx: FrameContext,
  prep: TerrainPrepareState,
  opts: TerrainPassOptions,
  gpu: TerrainGpuState,
  params: TerrainParamsState,
  buckets: TerrainBucketState,
  sample: TerrainSampleState,
  lookahead: TerrainLookaheadState,
  digCutouts: TerrainDigCutoutState,
  seasonLook: SeasonLook,
  device: GPUDevice,
  cache: GpuTileCache,
  instanceBuffer: GPUBuffer,
  t0: number,
  onSetRing: (ring: RingSpec) => void,
): boolean {
  prep.frame++;
  cache.flushRetired(ctx.encoder);
  gpu.surfaces?.flushRetired();

  if (ctx.quality !== prep.quality) {
    prep.quality = ctx.quality;
    params.paramsData[8] = detailLevelFor(ctx.quality, prep.detailEnabled);
    gpu.surfaces?.setQuality(ctx.quality);
    const prevGen = cache.generation;
    cache.reconfigure(resolveTerrainCacheConfig(device, ctx.quality, opts));
    if (cache.generation !== prevGen && prep.preloadedTiles.size > 0) {
      for (const tile of prep.preloadedTiles.values()) {
        if (tile.ringKey && gpu.ringKey && tile.ringKey !== gpu.ringKey) continue;
        const slot = cache.pool.allocate(tile, prep.frame);
        if (slot) prep.uploadLayer(slot.layer, tile);
      }
    }
  }
  const surfaces = gpu.surfaces;
  if (
    surfaces &&
    gpu.surfacesEnabled &&
    gpu.surfaceAutoStream &&
    (surfaces.state === 'idle' || surfaces.state === 'error') &&
    gpu.surfaceStreamTier !== surfaces.tier
  ) {
    gpu.surfaceStreamTier = surfaces.tier;
    void surfaces.startStreaming();
  }

  if (prep.ring !== ctx.ring) {
    onSetRing(ctx.ring);
  }

  const hasLiveOceanProbe = ensureTerrainBindGroup(
    gpu,
    digCutouts,
    device,
    ctx.frameUniforms,
    cache,
    ctx,
  );

  const C = ctx.ring.circumferenceM;
  const v = ctx.view;
  if (
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(ctx.ring.widthM) ||
    !(ctx.ring.widthM > 0) ||
    !Number.isFinite(ctx.origin.absS) ||
    !Number.isFinite(ctx.origin.u) ||
    !Number.isFinite(v.ts0) ||
    !Number.isFinite(v.s) ||
    !Number.isFinite(v.u) ||
    !Number.isFinite(v.h) ||
    !Number.isFinite(v.yaw) ||
    !Number.isFinite(v.pitch) ||
    !Number.isFinite(v.fovRad)
  ) {
    prep.lastSelected = 0;
    prep.lastDrawn = 0;
    clearTerrainPreparedBuckets(buckets);
    return false;
  }

  const cam = prep.camPos;
  cam.ts0 = v.ts0;
  cam.s = v.s;
  cam.u = v.u;
  cam.h = v.h;

  uploadTerrainDigCutouts(digCutouts, ctx, device, cam, C);
  ensureTerrainRimEdge(gpu, device, ctx.ring.widthM, cam.u);
  gpu.rimEdge.prepare(ctx);

  const refH = sampleTerrainReferenceHeight(gpu, sample, cam, C, cache);
  const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
  const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
  const sp = prep.selectParams;
  sp.ring = ctx.ring;
  sp.yaw = v.yaw;
  sp.pitch = v.pitch;
  sp.fovRad = v.fovRad;
  sp.aspect = safeW / safeH;
  sp.viewportHeight = safeH;
  sp.quality = ctx.quality;
  sp.refH = refH;
  sp.maxTiles = cache.capacity;

  const selectedCount = selectTilesInto(sp, buckets.scratch);
  prep.lastSelected = selectedCount;
  const prefetchCount = updateTerrainLookAhead(
    lookahead,
    buckets.scratch.tiles,
    ctx,
    cam,
    cache,
    selectedCount,
  );
  const draws = prep.streamer.update(
    buckets.scratch.tiles,
    cache.pool,
    ctx.ring,
    gpu.ringKey,
    prep.frame,
    t0,
    cache.budget.limitBytes,
    prep.uploadLayer,
    selectedCount,
    lookahead.lookAheadScratch.tiles,
    prefetchCount,
    lookahead.craftLookahead.active ? lookahead.craftBiasCtx : null,
  );

  const drawCount = Math.min(draws.length, MAX_DRAW_TILES);
  prep.lastDrawn = drawCount;
  if (drawCount === 0) {
    clearTerrainPreparedBuckets(buckets);
    return false;
  }

  const bandPairs = terrainBandPairCount(ctx.ring);
  const bandPerM = bandPairs > 0 && C > 0 ? bandPairs / C : 0;
  const camNorm = bandPairs > 0 && C > 0 ? floorMod(cam.ts0 * TILE_BASE_M + cam.s, C) / C : 0;
  if (gpu.paramsBuffer) {
    const halfW = ctx.ring.widthM * 0.5;
    params.paramsData[0] = -halfW - ctx.view.u;
    params.paramsData[1] = halfW - ctx.view.u;
    params.paramsData[2] = ctx.ring.rimWallHeightM;
    params.paramsData[3] = WATER_LEVEL_M;
    params.paramsData[10] = bandPairs;
    params.paramsData[11] = bandPerM;
    packTerrainOceanParams(params.paramsData, cam.h - WATER_LEVEL_M, hasLiveOceanProbe, ctx.ring);
    flushTerrainParams(params, device, gpu.paramsBuffer);
  }

  const sorted = buckets.sortedDraws;
  const nDraws = draws.length;
  for (let i = 0; i < nDraws; i++) {
    sorted[i] = draws[i] as ResolvedDrawTile;
  }
  for (let i = 1; i < nDraws; i++) {
    const cur = sorted[i] as ResolvedDrawTile;
    const curDist = cur.selected.distanceM;
    let j = i - 1;
    while (j >= 0 && (sorted[j] as ResolvedDrawTile).selected.distanceM > curDist) {
      sorted[j + 1] = sorted[j] as ResolvedDrawTile;
      j--;
    }
    sorted[j + 1] = cur;
  }

  const isCappedCylinder = ctx.ring.ends === 'caps';
  const rootLevelPre = maxTerrainLevelForCircumference(C);
  let finestActiveLevel = drawCount > 0 ? rootLevelPre : 0;
  for (let i = 0; i < drawCount; i++) {
    const lv = (sorted[i] as ResolvedDrawTile).selected.key.level;
    if (lv < finestActiveLevel) finestActiveLevel = lv;
  }
  const baseCoarseMinLevel = isCappedCylinder
    ? 2
    : prep.quality === 'high'
      ? COARSE_MESH_MIN_LEVEL_HIGH
      : COARSE_MESH_MIN_LEVEL_LOW;
  const baseFarCoarseMinLevel = isCappedCylinder
    ? 3
    : prep.quality === 'high'
      ? FAR_COARSE_MESH_MIN_LEVEL_HIGH
      : FAR_COARSE_MESH_MIN_LEVEL_LOW;
  const altShift = finestActiveLevel >= 3 ? finestActiveLevel - 2 : 0;
  const coarseMinLevel = baseCoarseMinLevel + altShift;
  const farCoarseMinLevel = baseFarCoarseMinLevel + altShift;
  const surfacesFarMinSq =
    isCappedCylinder && prep.quality === 'low'
      ? PREPASS_NEAR_RADIUS_SQ
      : SURFACES_FAR_MIN_RADIUS_SQ;

  const fineCounts = buckets.fineBucketCounts;
  const coarseCounts = buckets.coarseBucketCounts;
  const farCoarseCounts = buckets.farCoarseBucketCounts;
  const bucketFlags = buckets.bucketMetaFlags;
  fineCounts.fill(0);
  coarseCounts.fill(0);
  farCoarseCounts.fill(0);
  bucketFlags.fill(0);

  const probePre = sample.probeKey;
  const snowLineM = gpu.surfaces?.province.snowLineM ?? 420;
  const snowAltThresholdM = computeTerrainSnowAltitudeThresholdM(snowLineM, seasonLook);
  const seasonLyingSnow = hasSeasonLyingSnow(seasonLook);
  const invTwoR = 0.5 / Math.max(1000, ctx.ring.radiusM);
  const halfWidthM = ctx.ring.widthM * 0.5;
  const southRimRel = -halfWidthM - cam.u;
  const northRimRel = halfWidthM - cam.u;
  const useSeparateCutoutBuckets = !(gpu.materialClipmapEnabled && gpu.clipmap?.ready);
  let hasCutoutTiles = false;

  for (let i = 0; i < drawCount; i++) {
    const d = sorted[i] as ResolvedDrawTile;
    const sel = d.selected;
    const k = sel.key;
    const edgeM = tileEdgeM(k.level);
    const scale0 = 1 << k.level;
    const tileTs0 = k.ts * scale0;
    const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
    const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
    const dsCam0 = deltaAlong(cam.ts0, cam.s, centerTs0, centerS, C) - edgeM * 0.5;
    const dsCam1 = dsCam0 + edgeM;
    const duCam0 = k.tu * edgeM - cam.u;
    const duCam1 = duCam0 + edgeM;
    let flags = cache.layerMetaFlags(d.residentLayer);
    if (bandPairs > 0) {
      const winClass = classifyOptionBWindowTile(dsCam0, dsCam1, bandPairs, camNorm, bandPerM);
      if (winClass === 2) continue;
      if (winClass === 1) {
        flags |= TILE_BAND_FLAG_WINDOW_CUTOUT;
        hasCutoutTiles = true;
      }
    }
    const minCamS = dsCam0 > 0 ? dsCam0 : Math.min(dsCam1, 0);
    const minCamU = duCam0 > 0 ? duCam0 : Math.min(duCam1, 0);
    const minDistSq = minCamS * minCamS + minCamU * minCamU;

    let maxH = cache.layerMaxH(d.residentLayer);
    if (
      d.residentLevel === k.level &&
      k.level < rootLevelPre &&
      sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
    ) {
      probePre.level = k.level + 1;
      probePre.ts = Math.floor(k.ts / 2);
      probePre.tu = Math.floor(k.tu / 2);
      const parentSlot = cache.pool.get(probePre, gpu.ringKey);
      if (parentSlot) {
        flags |= cache.layerMetaFlags(parentSlot.layer);
        if (parentSlot.maxH > maxH) maxH = parentSlot.maxH;
      }
    }
    if (seasonLyingSnow || (flags & TILE_LAYER_FLAG_SNOW_MAT) !== 0 || maxH > snowAltThresholdM) {
      flags |= TILE_BAND_FLAG_SNOW;
    }
    if (duCam1 >= northRimRel - 1 || duCam0 <= southRimRel + 1) {
      flags |= TILE_BAND_FLAG_RIM_EDGE;
    }

    let dz = 0;
    if (Number.isFinite(maxH)) {
      const effMaxH = (flags & TILE_LAYER_FLAG_WATER) !== 0 ? Math.max(maxH, WATER_LEVEL_M) : maxH;
      const maxAbsS = Math.max(Math.abs(dsCam0), Math.abs(dsCam1));
      const sagittaM = maxAbsS * maxAbsS * invTwoR;
      if (cam.h > effMaxH + sagittaM) {
        dz = cam.h - (effMaxH + sagittaM);
      }
    }
    const minDist3DSq = minDistSq + dz * dz;

    let bucket: number;
    if (minDist3DSq < SURFACES_FINE_MAX_RADIUS_SQ) {
      bucket =
        (flags & TILE_LAYER_FLAG_SLOPE_20) !== 0 ? BUCKET_PRE_NEAR_STEEP : BUCKET_PRE_NEAR_FLAT;
    } else if (minDist3DSq < PREPASS_NEAR_RADIUS_SQ) {
      bucket =
        (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_RING_NEAR_STEEP : BUCKET_RING_NEAR_FLAT;
    } else if (minDist3DSq < surfacesFarMinSq) {
      bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_MID_STEEP : BUCKET_MID_FLAT;
    } else {
      bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_FAR_STEEP : BUCKET_FAR_FLAT;
    }
    if ((flags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0 && useSeparateCutoutBuckets) {
      bucket += BUCKET_CUTOUT_OFFSET;
    }

    bucketFlags[bucket] = (bucketFlags[bucket] ?? 0) | flags;
    if (k.level >= farCoarseMinLevel) {
      const idx = farCoarseCounts[bucket] ?? 0;
      (buckets.farCoarseBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
      farCoarseCounts[bucket] = idx + 1;
    } else if (k.level >= coarseMinLevel) {
      const idx = coarseCounts[bucket] ?? 0;
      (buckets.coarseBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
      coarseCounts[bucket] = idx + 1;
    } else {
      const idx = fineCounts[bucket] ?? 0;
      (buckets.fineBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
      fineCounts[bucket] = idx + 1;
    }
  }

  const separateCutout = hasCutoutTiles && useSeparateCutoutBuckets;
  const totalBuckets = separateCutout ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
  buckets.hasWindowCutoutTiles = separateCutout;

  let writeIdx = 0;
  const flatten = (src: ResolvedDrawTile[][], counts: Uint16Array): number => {
    let total = 0;
    for (let b = 0; b < totalBuckets; b++) {
      const cnt = counts[b] ?? 0;
      const list = src[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      total += cnt;
    }
    return total;
  };
  const fineCount = flatten(buckets.fineBuckets, fineCounts);
  const coarseCount = flatten(buckets.coarseBuckets, coarseCounts);
  const farCoarseCount = flatten(buckets.farCoarseBuckets, farCoarseCounts);

  const activeDrawCount = fineCount + coarseCount + farCoarseCount;
  prep.lastDrawn = activeDrawCount;
  if (activeDrawCount === 0) {
    clearTerrainPreparedBuckets(buckets);
    return false;
  }

  packPreparedInstances(
    ctx,
    prep,
    gpu,
    sample,
    buckets,
    cache,
    device,
    instanceBuffer,
    refH,
    fineCount,
    coarseCount,
    farCoarseCount,
    coarseMinLevel,
    farCoarseMinLevel,
  );
  return true;
}
