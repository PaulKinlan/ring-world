// Per-frame water tile culling, LOD selection, bind-group refresh, uniform upload, and instance packing.
import { floorMod, QUALITY_LEVEL_OF, TILE_BASE_M, TILE_QUADS, tileEdgeM } from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import { deltaAlong, ringFraction } from '../frame/view.ts';
import { isWaterSpanStrictlyInOneillWindow, packWaterLook } from './math.ts';
import { WATER_ALT_FADE_END_M } from './ocean-surface.ts';
import { ensureWaterMainBindGroup } from './pass-draw.ts';
import { isWaterTileOccludedByTerrain } from './pass-occlusion.ts';
import {
  INSTANCE_BYTES,
  INSTANCE_FLOATS,
  MAX_WATER_DRAW_TILES,
  PREPASS_WATER_MAX_DIST_M,
  resetWaterBatchCounts,
  WATER_GROUND_FLY_THRESHOLD_M,
  WATER_MICRO_DETAIL_CLEAR_DIST_M,
  WATER_PARAMS_BYTES,
  WATER_PARAMS_FLOATS,
  type WaterBatchCounts,
  type WaterFrameContext,
  type WaterGpuResources,
  type WaterPassConfig,
  type WaterPrepareScratch,
  waterOneillBandPairCount,
} from './pass-shared.ts';
import {
  appendWaterInstanceSlice,
  COARSE_WATER_GRID_STEP,
  classifyWaterTileLod,
  FAR_COARSE_WATER_GRID_STEP,
  findReflectionsPass,
  findTerrainTileSource,
  PREPASS_MID_WATER_GRID_STEP,
  WaterTileLod,
} from './shaders.ts';
import {
  type GpuWaterTileCache,
  type ResidentWaterTile,
  WATER_SAMPLE_COUNT,
  waterCacheCapacity,
} from './tiles.ts';

/** Refreshes main bind group views and optionally syncs sceneCopy/reflection availability flags. */
export function refreshWaterBindings(
  device: GPUDevice,
  ctx: WaterFrameContext,
  res: WaterGpuResources,
  scratch: WaterPrepareScratch,
  cache: GpuWaterTileCache,
  explicitProbeView: GPUTextureView | null,
  syncHasSceneCopy: boolean,
): boolean {
  const reflPass = findReflectionsPass(ctx.passes);
  const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views?.sceneCopy;
  const realReflection =
    ctx.reflectionView ?? reflPass?.reflectionView ?? ctx.targets?.views?.reflection;
  const probeView =
    ctx.reflectionProbeView ?? explicitProbeView ?? reflPass?.probeView ?? res.fallbackProbeView;
  const sceneCopyView = realSceneCopy ?? res.dummyBlackView;
  const reflView = realReflection ?? res.dummyBlackView;
  if (!sceneCopyView || !reflView || !probeView) return false;

  ensureWaterMainBindGroup(
    device,
    res,
    ctx.frameUniforms,
    cache,
    sceneCopyView,
    reflView,
    probeView,
  );

  if (syncHasSceneCopy && res.paramsBuffer) {
    const nextHasSceneCopy = realSceneCopy ? 1 : 0;
    const nextHasReflection = realReflection ? 1 : 0;
    if (
      scratch.paramsData[19] !== nextHasSceneCopy ||
      scratch.paramsData[23] !== nextHasReflection
    ) {
      scratch.paramsData[19] = nextHasSceneCopy;
      scratch.paramsData[23] = nextHasReflection;
      device.queue.writeBuffer(res.paramsBuffer, 0, scratch.paramsData);
      scratch.lastUploadedParams.set(scratch.paramsData);
      scratch.paramsUploaded = true;
      scratch.lastUploadedBytes = WATER_PARAMS_BYTES;
    }
  }
  return true;
}

/** Selects, culls, classifies, and uploads visible water tiles and uniforms once per frame. */
export function prepareWaterFrame(
  device: GPUDevice,
  ctx: WaterFrameContext,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  scratch: WaterPrepareScratch,
  config: WaterPassConfig,
): number {
  const cache = res.cache;
  const instanceBuf = res.instanceBuffer;
  const paramsBuf = res.paramsBuffer;
  if (!cache || !instanceBuf || !paramsBuf) return 0;

  cache.flushRetired();
  if (config.quality !== ctx.quality) {
    config.quality = ctx.quality;
    if (config.capacityOverride === undefined) {
      const maxLayers = device.limits?.maxTextureArrayLayers ?? 256;
      const desiredCap = waterCacheCapacity(ctx.quality, maxLayers);
      if (desiredCap > cache.capacity) {
        cache.resize(desiredCap);
      }
    }
  }
  const resident = cache.resident;
  if (resident.length === 0) {
    resetWaterBatchCounts(counts);
    return 0;
  }

  const C = ctx.ring.circumferenceM;
  if (
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(ctx.origin.absS) ||
    !Number.isFinite(ctx.origin.u)
  ) {
    resetWaterBatchCounts(counts);
    return 0;
  }

  const origX = floorMod(ctx.origin.absS, C);
  const origTs0 = Math.floor(origX / TILE_BASE_M);
  const origS = origX - origTs0 * TILE_BASE_M;
  const origU = ctx.origin.u;

  const view = ctx.view;
  const hasView =
    view !== undefined &&
    Number.isFinite(view.ts0) &&
    Number.isFinite(view.s) &&
    Number.isFinite(view.u) &&
    Number.isFinite(view.yaw) &&
    Number.isFinite(view.pitch) &&
    Number.isFinite(view.fovRad);
  const camTs0 = hasView ? view.ts0 : origTs0;
  const camS = hasView ? view.s : origS;
  const camU = hasView ? view.u : origU;
  const hasCamH = hasView && Number.isFinite(view.h);
  const camH = hasCamH ? view.h : 0;
  const R = Number.isFinite(ctx.ring.radiusM) && ctx.ring.radiusM > 1000 ? ctx.ring.radiusM : 1000;

  // 3D frustum wedge planes matching terrain/select.ts (+ wave/curvature safety pad).
  let wedgeActive = false;
  let cy = 1;
  let sy = 0;
  let lAx = 0;
  let lAy = 0;
  let rAx = 0;
  let rAy = 0;
  let nearLimit = 0;
  let botFwd = 1;
  let botZ = 1;
  let topFwd = 1;
  let topZ = -1;
  if (hasView) {
    cy = Math.cos(view.yaw);
    sy = Math.sin(view.yaw);
    const cp = Math.cos(view.pitch);
    const sp = Math.sin(view.pitch);
    const aspect =
      Number.isFinite(ctx.width) && Number.isFinite(ctx.height) && ctx.height > 0
        ? Math.max(0.1, ctx.width / ctx.height)
        : 16 / 9;
    const clampedFov = Math.min(Math.PI - 0.1, Math.max(0.1, view.fovRad));
    const f = 1 / Math.tan(clampedFov * 0.5);
    const denom = cp - Math.abs(sp) / f;
    if (denom > 1e-4) {
      wedgeActive = true;
      const rx = -sy;
      const ry = cy;
      // Match terrain/select.ts wedge (+0.02 angular slop + 4 m wave pad <= 300 m) instead of
      // widening distant water bounds by +0.15 * dist beyond the terrain frustum.
      const df = 1 / (aspect / (denom * f) + 0.02);
      lAx = cy + df * rx;
      lAy = sy + df * ry;
      rAx = cy - df * rx;
      rAy = sy - df * ry;
      nearLimit = denom * NEAR_M - 8;
      botFwd = cp - f * sp;
      botZ = sp + f * cp;
      topFwd = cp + f * sp;
      topZ = sp - f * cp;
    }
  }

  // Add origin-to-camera safety margin when ctx.view is absent; exact camera bounds when present.
  const farMax = config.farFadeEndM + (hasView ? 8 : 1064);
  const farMaxSq = farMax * farMax;
  const prepassMaxDistSq = PREPASS_WATER_MAX_DIST_M * PREPASS_WATER_MAX_DIST_M;
  const terrainSource =
    hasView && hasCamH && R >= 10_000 ? findTerrainTileSource(ctx.passes) : null;
  const camAbsS = camTs0 * TILE_BASE_M + camS;
  const oneillBandPairs = waterOneillBandPairCount(ctx.ring);
  const hasCoarseMesh = res.coarseIndexBuffer !== null && res.coarseIndexCount > 0;
  const hasFarCoarseMesh = res.farCoarseIndexBuffer !== null && res.farCoarseIndexCount > 0;
  const level = QUALITY_LEVEL_OF[ctx.quality];
  const isLow = level !== 'hero';
  const out = scratch.instanceData;
  const nearDiscOut = scratch.nearDiscData;
  const nearLitOut = scratch.nearLitOnlyData;
  const midOut = scratch.midInstanceData;
  const midDiscOut = scratch.midDiscData;
  const midLitOut = scratch.midLitOnlyData;
  const coarsePreOut = scratch.coarsePrepassData;
  const coarsePreDiscOut = scratch.coarsePreDiscData;
  const coarseOut = scratch.coarseInstanceData;
  const farCoarseOut = scratch.farCoarseData;
  const farStartSq = config.farFadeStartM > 0 ? config.farFadeStartM * config.farFadeStartM : 0;
  let needFarFadePrepass = config.farFadeStartM <= 0;
  let nearNoDiscCount = 0;
  let nearDiscCount = 0;
  let nearLitOnlyCount = 0;
  let midNoDiscCount = 0;
  let midDiscCount = 0;
  let midLitOnlyCount = 0;
  let coarsePreNoDiscCount = 0;
  let coarsePreDiscCount = 0;
  let coarseLitOnlyCount = 0;
  let farCoarseCount = 0;
  let minDrawnDist3DSq = Number.POSITIVE_INFINITY;
  let minDrawnSurfaceM = Number.POSITIVE_INFINITY;
  counts.preparedCanFly = true;
  counts.preparedHasMicro = true;
  counts.preparedHasOneill = oneillBandPairs > 0;

  for (
    let i = 0;
    i < resident.length &&
    nearNoDiscCount +
      nearDiscCount +
      nearLitOnlyCount +
      midNoDiscCount +
      midDiscCount +
      midLitOnlyCount +
      coarsePreNoDiscCount +
      coarsePreDiscCount +
      coarseLitOnlyCount +
      farCoarseCount <
      MAX_WATER_DRAW_TILES;
    i++
  ) {
    const slot = resident[i] as ResidentWaterTile;
    // Skip coarse parents superseded by all four finer (wet or confirmed dry) child quadrants
    // to eliminate multi-LOD alpha-blended water overdraw on both prepass and lit passes.
    if (slot.coveredByChildren) continue;
    if (
      hasView &&
      hasCamH &&
      Number.isFinite(slot.maxSurfaceM) &&
      camH - slot.maxSurfaceM >= WATER_ALT_FADE_END_M
    ) {
      continue;
    }
    const k = slot.key;
    if (k.level > 0 && cache.hasAllChildren(k, C)) continue;
    const edgeM = tileEdgeM(k.level);
    const scale0 = 1 << k.level;
    const tileTs0 = k.ts * scale0;
    const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
    const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;

    const camDsCenter = hasView
      ? deltaAlong(camTs0, camS, centerTs0, centerS, C)
      : deltaAlong(origTs0, origS, centerTs0, centerS, C);
    const halfEdge = edgeM * 0.5;
    const camDs0Tile = camDsCenter - halfEdge;
    const camDu0Tile = k.tu * edgeM - camU;
    const camDs0 = camDs0Tile + slot.wetS0Frac * edgeM;
    const camDs1 = camDs0Tile + slot.wetS1Frac * edgeM;
    const camDu0 = camDu0Tile + slot.wetU0Frac * edgeM;
    const camDu1 = camDu0Tile + slot.wetU1Frac * edgeM;
    const nearS = camDs0 > 0 ? camDs0 : Math.min(camDs1, 0);
    const nearU = camDu0 > 0 ? camDu0 : Math.min(camDu1, 0);
    const nearDistSq = nearS * nearS + nearU * nearU;
    if (nearDistSq > farMaxSq) continue;
    if (
      oneillBandPairs > 0 &&
      isWaterSpanStrictlyInOneillWindow(camAbsS, camDs0, camDs1, C, oneillBandPairs)
    ) {
      continue;
    }

    if (wedgeActive && Math.max(Math.abs(camDs0), Math.abs(camDs1)) < 0.45 * Math.PI * R) {
      const spanTheta = Math.abs(camDs1 - camDs0) / R;
      const wavePad = nearDistSq <= 300 * 300 ? 4 : 0;
      const sagitta =
        (spanTheta > 0.02 ? R * (1 - Math.cos(0.5 * Math.min(spanTheta, Math.PI))) : 0) + wavePad;
      const maxFwd = (cy >= 0 ? camDs1 : camDs0) * cy + (sy >= 0 ? camDu1 : camDu0) * sy + sagitta;
      const minFwd = (cy >= 0 ? camDs0 : camDs1) * cy + (sy >= 0 ? camDu0 : camDu1) * sy - sagitta;
      if (hasCamH) {
        const absDsMin =
          camDs0 <= 0 && camDs1 >= 0 ? 0 : Math.min(Math.abs(camDs0), Math.abs(camDs1));
        const absDsMax = Math.max(Math.abs(camDs0), Math.abs(camDs1));
        let minCurv: number;
        let maxCurv: number;
        if (absDsMax >= Math.PI * R) {
          minCurv = Math.min(0, 2 * (R - slot.maxSurfaceM));
          maxCurv = Math.max(0, 2 * (R - slot.minSurfaceM));
        } else {
          const sHalfMin = Math.sin((0.5 * absDsMin) / R);
          const sHalfMax = Math.sin((0.5 * absDsMax) / R);
          const cA = (R - slot.maxSurfaceM) * (2 * sHalfMin * sHalfMin);
          const cB = (R - slot.minSurfaceM) * (2 * sHalfMax * sHalfMax);
          minCurv = Math.min(cA, cB);
          maxCurv = Math.max(cA, cB);
        }
        const dhMin = slot.minSurfaceM - 3 - sagitta - camH + minCurv;
        const dhMax = slot.maxSurfaceM + 3 + sagitta - camH + maxCurv;
        const maxBot =
          (botFwd >= 0 ? maxFwd : minFwd) * botFwd + (botZ >= 0 ? dhMax : dhMin) * botZ;
        if (maxBot < 0) continue;
        const maxTop =
          (topFwd >= 0 ? maxFwd : minFwd) * topFwd + (topZ >= 0 ? dhMax : dhMin) * topZ;
        if (maxTop < 0) continue;
      }
      const safeR = 24;
      if (nearDistSq > safeR * safeR) {
        if (maxFwd < nearLimit) continue;
        const maxL =
          (lAx >= 0 ? camDs1 : camDs0) * lAx + (lAy >= 0 ? camDu1 : camDu0) * lAy + sagitta;
        if (maxL < 0) continue;
        const maxR =
          (rAx >= 0 ? camDs1 : camDs0) * rAx + (rAy >= 0 ? camDu1 : camDu0) * rAy + sagitta;
        if (maxR < 0) continue;
      }
    }
    if (
      terrainSource &&
      nearDistSq > 16 * 16 &&
      isWaterTileOccludedByTerrain(
        terrainSource,
        scratch.probeTerrainKey,
        C,
        R,
        camAbsS,
        camU,
        camH,
        camDs0,
        camDs1,
        camDu0,
        camDu1,
        slot.maxSurfaceM,
        wedgeActive,
        lAx,
        lAy,
        rAx,
        rAy,
      )
    ) {
      continue;
    }

    cache.touchSlot(slot);

    const dsCenter = hasView ? deltaAlong(origTs0, origS, centerTs0, centerS, C) : camDsCenter;
    const minDh =
      hasView && hasCamH && Number.isFinite(slot.minSurfaceM) && Number.isFinite(slot.maxSurfaceM)
        ? camH > slot.maxSurfaceM
          ? camH - slot.maxSurfaceM
          : camH < slot.minSurfaceM
            ? slot.minSurfaceM - camH
            : 0
        : 0;
    const nearDist3DSq = nearDistSq + minDh * minDh;
    if (nearDist3DSq < minDrawnDist3DSq) {
      minDrawnDist3DSq = nearDist3DSq;
    }
    if (Number.isFinite(slot.minSurfaceM) && slot.minSurfaceM < minDrawnSurfaceM) {
      minDrawnSurfaceM = slot.minSurfaceM;
    }
    const inPrepassRange = nearDist3DSq <= prepassMaxDistSq;
    const lod = classifyWaterTileLod(
      isLow,
      inPrepassRange,
      k.level,
      nearDistSq,
      slot.wetCount >= WATER_SAMPLE_COUNT,
      hasCoarseMesh,
      hasFarCoarseMesh,
    );
    let noDiscardTile = false;
    if (inPrepassRange) {
      const farCornerS = Math.max(Math.abs(camDs0), Math.abs(camDs1));
      const farCornerU = Math.max(Math.abs(camDu0), Math.abs(camDu1));
      const withinFarStart =
        farStartSq > 0 && farCornerS * farCornerS + farCornerU * farCornerU <= farStartSq;
      if (!withinFarStart) {
        needFarFadePrepass = true;
      }
      noDiscardTile = oneillBandPairs === 0 && withinFarStart && slot.allPositiveDepth;
    }
    let dst: Float32Array;
    let idx: number;
    if (lod === WaterTileLod.FarCoarse) {
      dst = farCoarseOut;
      idx = farCoarseCount++;
    } else if (lod === WaterTileLod.Coarse) {
      if (inPrepassRange) {
        if (noDiscardTile) {
          dst = coarsePreOut;
          idx = coarsePreNoDiscCount++;
        } else {
          dst = coarsePreDiscOut;
          idx = coarsePreDiscCount++;
        }
      } else {
        dst = coarseOut;
        idx = coarseLitOnlyCount++;
      }
    } else if (lod === WaterTileLod.Mid) {
      if (!inPrepassRange) {
        dst = midLitOut;
        idx = midLitOnlyCount++;
      } else if (noDiscardTile) {
        dst = midOut;
        idx = midNoDiscCount++;
      } else {
        dst = midDiscOut;
        idx = midDiscCount++;
      }
    } else if (!inPrepassRange) {
      dst = nearLitOut;
      idx = nearLitOnlyCount++;
    } else if (noDiscardTile) {
      dst = out;
      idx = nearNoDiscCount++;
    } else {
      dst = nearDiscOut;
      idx = nearDiscCount++;
    }
    const gridStep =
      lod === WaterTileLod.FarCoarse
        ? FAR_COARSE_WATER_GRID_STEP
        : lod === WaterTileLod.Coarse
          ? COARSE_WATER_GRID_STEP
          : lod === WaterTileLod.Mid && res.prepassMidIndexBuffer
            ? PREPASS_MID_WATER_GRID_STEP
            : 1;
    const o = idx * INSTANCE_FLOATS;
    dst[o] = dsCenter - halfEdge;
    dst[o + 1] = k.tu * edgeM - origU;
    dst[o + 2] = edgeM;
    dst[o + 3] = slot.layer;
    dst[o + 4] = floorMod(tileTs0, 64) * TILE_BASE_M;
    dst[o + 5] = floorMod(k.tu * scale0, 64) * TILE_BASE_M;
    dst[o + 6] = slot.dominantKind;
    dst[o + 7] = (edgeM * gridStep) / TILE_QUADS;
  }

  const nearFineCount = nearNoDiscCount + nearDiscCount;
  const midFineCount = midNoDiscCount + midDiscCount;
  const fineCount = nearFineCount + nearLitOnlyCount + midFineCount + midLitOnlyCount;
  const coarsePrepassCount = coarsePreNoDiscCount + coarsePreDiscCount;
  const coarseCount = coarsePrepassCount + coarseLitOnlyCount;
  const drawCount = fineCount + coarseCount + farCoarseCount;
  counts.preparedNearFineCount = nearFineCount;
  counts.preparedNearNoDiscCount = nearNoDiscCount;
  counts.preparedNearLitOnlyCount = nearLitOnlyCount;
  counts.preparedMidFineCount = midFineCount;
  counts.preparedMidNoDiscCount = midNoDiscCount;
  counts.preparedMidLitOnlyCount = midLitOnlyCount;
  counts.preparedCoarsePrepassCount = coarsePrepassCount;
  counts.preparedCoarsePreNoDiscCount = coarsePreNoDiscCount;
  counts.preparedCoarseCount = coarseCount;
  counts.preparedFarCoarseCount = farCoarseCount;
  counts.preparedHasFarFade = needFarFadePrepass;
  if (drawCount === 0) return 0;
  counts.preparedCanFly = !(
    hasView &&
    hasCamH &&
    Number.isFinite(minDrawnSurfaceM) &&
    camH - minDrawnSurfaceM <= WATER_GROUND_FLY_THRESHOLD_M
  );
  counts.preparedHasMicro = !(
    hasView &&
    hasCamH &&
    minDrawnDist3DSq >= WATER_MICRO_DETAIL_CLEAR_DIST_M * WATER_MICRO_DETAIL_CLEAR_DIST_M
  );

  if (!refreshWaterBindings(device, ctx, res, scratch, cache, config.explicitProbeView, false)) {
    resetWaterBatchCounts(counts);
    return 0;
  }
  const reflPass = findReflectionsPass(ctx.passes);
  const realSceneCopy = ctx.sceneCopyView ?? ctx.targets?.views?.sceneCopy;
  const realReflection =
    ctx.reflectionView ?? reflPass?.reflectionView ?? ctx.targets?.views?.reflection;

  const rawTimeS = config.explicitTimeS ?? ctx.waterTimeS ?? ctx.timeS;
  const safeTimeS = config.reducedMotion ? 0 : Number.isFinite(rawTimeS) ? rawTimeS : 0;
  const p = scratch.paramsData;
  const rapids = config.rapidsTuning;
  packWaterLook(config.look, p, 0);
  p[11] = config.reducedMotion ? 0 : config.windWaveGain;
  p[15] = safeTimeS;
  p[16] = config.farFadeStartM;
  p[17] = config.farFadeEndM;
  p[18] = level === 'hero' ? 1 : 0;
  p[19] = realSceneCopy ? 1 : 0;
  p[20] = config.flowCycleS;
  p[21] = config.flowStrengthM;
  p[22] = NEAR_M;
  p[23] = realReflection ? 1 : 0;
  p[24] = rapids.slopeThreshold;
  p[25] = rapids.speedThresholdMs;
  p[26] = rapids.foamGain;
  p[27] = rapids.foamBrightness;
  p[28] = oneillBandPairs;
  p[29] = oneillBandPairs > 0 ? oneillBandPairs / C : 0;
  p[30] = oneillBandPairs > 0 ? floorMod(ringFraction(camTs0, camS, C) * oneillBandPairs, 1) : 0;
  const liveProbe =
    ctx.reflectionProbeView ??
    config.explicitProbeView ??
    (reflPass?.probeView &&
    (typeof reflPass.probeRebuildCount !== 'number' || reflPass.probeRebuildCount > 0)
      ? reflPass.probeView
      : null);
  p[31] = liveProbe ? 1 : 0;
  let paramsDirty = !scratch.paramsUploaded;
  if (!paramsDirty) {
    for (let i = 0; i < WATER_PARAMS_FLOATS; i++) {
      if (p[i] !== scratch.lastUploadedParams[i]) {
        paramsDirty = true;
        break;
      }
    }
  }
  if (paramsDirty) {
    device.queue.writeBuffer(paramsBuf, 0, p);
    scratch.lastUploadedParams.set(p);
    scratch.paramsUploaded = true;
    scratch.lastUploadedBytes = WATER_PARAMS_BYTES;
  } else {
    scratch.lastUploadedBytes = 0;
  }

  let instCursor = nearNoDiscCount;
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    nearDiscOut,
    nearDiscCount,
    INSTANCE_FLOATS,
  );
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    nearLitOut,
    nearLitOnlyCount,
    INSTANCE_FLOATS,
  );
  instCursor = appendWaterInstanceSlice(out, instCursor, midOut, midNoDiscCount, INSTANCE_FLOATS);
  instCursor = appendWaterInstanceSlice(out, instCursor, midDiscOut, midDiscCount, INSTANCE_FLOATS);
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    midLitOut,
    midLitOnlyCount,
    INSTANCE_FLOATS,
  );
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    coarsePreOut,
    coarsePreNoDiscCount,
    INSTANCE_FLOATS,
  );
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    coarsePreDiscOut,
    coarsePreDiscCount,
    INSTANCE_FLOATS,
  );
  instCursor = appendWaterInstanceSlice(
    out,
    instCursor,
    coarseOut,
    coarseLitOnlyCount,
    INSTANCE_FLOATS,
  );
  appendWaterInstanceSlice(out, instCursor, farCoarseOut, farCoarseCount, INSTANCE_FLOATS);
  device.queue.writeBuffer(instanceBuf, 0, out.buffer, out.byteOffset, drawCount * INSTANCE_BYTES);
  return drawCount;
}
