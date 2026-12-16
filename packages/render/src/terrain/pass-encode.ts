// Prepass draw submission and color pipeline resolution helpers for TerrainPass.
import type { FrameContext, RingPos, RingSpec, SeasonLook } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { type GpuTileCache, TILE_LAYER_FLAG_WATER } from './cache.ts';
import type { TerrainDigCutoutState } from './pass-cutouts.ts';
import { drawTerrainGeometry } from './pass-draw.ts';
import type { TerrainLookaheadState } from './pass-lookahead.ts';
import {
  ensureTerrainPrepassBaselines,
  ensureTerrainSurfaceBaselines,
  resolveTerrainM1Pipeline,
  resolveTerrainPrepassPair,
  resolveTerrainSurfaceBucketRange,
} from './pass-pipelines.ts';
import { prepareTerrainDraws, type TerrainPrepareState } from './pass-prepare.ts';
import type { TerrainSampleState } from './pass-sampling.ts';
import {
  BUCKET_COUNT,
  BUCKET_CUTOUT_OFFSET,
  TERRAIN_DEPTH_EQUAL,
  TERRAIN_DEPTH_GREATER,
  type TerrainBucketState,
  type TerrainGpuState,
  type TerrainParamsState,
  type TerrainPassOptions,
  TILE_BAND_FLAG_RIM_EDGE,
  TILE_BAND_FLAG_WINDOW_CUTOUT,
  TOTAL_BUCKET_COUNT,
} from './pass-shared.ts';

export interface TerrainColorDrawResult {
  activePipeline: GPURenderPipeline | null;
  useBucketPipes: boolean;
  useEqual: boolean;
  clipSampleBindGroup: GPUBindGroup | null;
}

/** Allocates reusable color draw state container to avoid per-frame allocations in `encode()`. */
export function createTerrainColorDrawResult(): TerrainColorDrawResult {
  return {
    activePipeline: null,
    useBucketPipes: false,
    useEqual: false,
    clipSampleBindGroup: null,
  };
}

/** Resolves prepass near/far + cutout pipelines and submits terrain prepass geometry + rim skirt. */
function submitTerrainPrepassDraw(
  pass: GPURenderPassEncoder,
  gpu: TerrainGpuState,
  buckets: TerrainBucketState,
  suppressFlatWaterBeforeM: number,
  hasDigCutout: boolean,
  prepassPipeline: GPURenderPipeline,
  vertexBuffer: GPUBuffer,
  indexBuffer: GPUBuffer,
): void {
  const farFallback = gpu.prepassFarPipeline ?? prepassPipeline;
  const nearLimit = buckets.prepassNearBucketLimit;
  let solidFlagsAll = 0;
  for (let b = 0; b < BUCKET_COUNT; b++) {
    solidFlagsAll |= buckets.bucketMetaFlags[b] ?? 0;
  }
  const solidCutout =
    !buckets.hasWindowCutoutTiles && (solidFlagsAll & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0;
  const solidPair = resolveTerrainPrepassPair(
    gpu,
    buckets,
    suppressFlatWaterBeforeM,
    0,
    nearLimit,
    solidCutout,
    hasDigCutout,
    prepassPipeline,
    farFallback,
  );
  if (buckets.hasWindowCutoutTiles) {
    const cutoutPair = resolveTerrainPrepassPair(
      gpu,
      buckets,
      suppressFlatWaterBeforeM,
      BUCKET_CUTOUT_OFFSET,
      nearLimit,
      true,
      hasDigCutout,
      prepassPipeline,
      farFallback,
    );
    gpu.prepassCutoutPipeline = cutoutPair.near;
    gpu.prepassFarCutoutPipeline = cutoutPair.far;
  } else {
    gpu.prepassCutoutPipeline = null;
    gpu.prepassFarCutoutPipeline = null;
  }
  drawTerrainGeometry(
    pass,
    gpu,
    buckets,
    solidPair.near,
    vertexBuffer,
    indexBuffer,
    true,
    solidPair.far,
  );
  gpu.rimEdge.draw(pass, 'prepass');
}

/** Runs terrain prepass draw preparation, pipeline resolution, and geometry encoding. */
export function runTerrainPrepass(
  ctx: FrameContext,
  pass: GPURenderPassEncoder,
  prep: TerrainPrepareState,
  opts: TerrainPassOptions,
  gpu: TerrainGpuState,
  params: TerrainParamsState,
  buckets: TerrainBucketState,
  sample: TerrainSampleState,
  lookahead: TerrainLookaheadState,
  digCutouts: TerrainDigCutoutState,
  seasonLook: SeasonLook,
  suppressFlatWaterBeforeM: number,
  onSetRing: (ring: RingSpec) => void,
  onRecordCpuMs: (ms: number) => void,
): void {
  const cache = prep.cache;
  if (
    !pass ||
    !ctx?.encoder ||
    !ctx?.ring ||
    !ctx?.view ||
    !ctx?.origin ||
    !ctx?.frameUniforms ||
    !gpu.device ||
    !cache ||
    !gpu.instanceBuffer ||
    !gpu.vertexBuffer ||
    !gpu.indexBuffer
  ) {
    return;
  }
  const seq = (ctx as HifiFrameContext).frameSeq;
  const prepassPipeline = gpu.prepassPipeline;
  if (!prepassPipeline) {
    if (gpu.pipeline) {
      ensureTerrainPrepassBaselines(gpu, gpu.surfacesEnabled);
      gpu.prepassSkippedSeq = seq !== undefined ? seq : -2;
    }
    return;
  }
  gpu.prepassSkippedSeq = -1;
  const t0 = performance.now();
  const hasDraws = prepareTerrainDraws(
    ctx,
    prep,
    opts,
    gpu,
    params,
    buckets,
    sample,
    lookahead,
    digCutouts,
    seasonLook,
    gpu.device,
    cache,
    gpu.instanceBuffer,
    t0,
    onSetRing,
  );
  buckets.preparedFrameSeq = seq !== undefined ? seq : -2;
  if (hasDraws) {
    submitTerrainPrepassDraw(
      pass,
      gpu,
      buckets,
      suppressFlatWaterBeforeM,
      digCutouts.activeCount > 0,
      prepassPipeline,
      gpu.vertexBuffer,
      gpu.indexBuffer,
    );
  }
  onRecordCpuMs(performance.now() - t0);
}

/** Updates surface baselines/clipmap and resolves color pipelines for `TerrainPass.encode()`. */
function resolveTerrainColorDrawState(
  ctx: FrameContext,
  hifiCtx: HifiFrameContext,
  prep: TerrainPrepareState,
  gpu: TerrainGpuState,
  params: TerrainParamsState,
  buckets: TerrainBucketState,
  digCutouts: TerrainDigCutoutState,
  seasonLook: SeasonLook,
  cache: GpuTileCache,
  pipeline: GPURenderPipeline,
  camPos: RingPos,
  suppressFlatWaterBeforeM: number,
  prepassSkipped: boolean,
  out: TerrainColorDrawResult,
): void {
  if (hifiCtx.prepassRan && !gpu.pipelineEqual) {
    ensureTerrainPrepassBaselines(gpu, gpu.surfacesEnabled);
  }
  if (gpu.surfacesEnabled) {
    ensureTerrainSurfaceBaselines(gpu, gpu.prepassRequested || !!hifiCtx.prepassRan);
  }
  const useEqual = !!hifiCtx.prepassRan && !prepassSkipped && gpu.pipelineEqual !== null;
  const depthState = useEqual ? TERRAIN_DEPTH_EQUAL : TERRAIN_DEPTH_GREATER;
  const hasAo = (gpu.ambient?.gtaoStrength ?? 0) > 0;
  const hasSuppress = suppressFlatWaterBeforeM > 0;
  const hasCutout = (params.paramsData[10] ?? 0) > 0;
  const hasDigCutout = digCutouts.activeCount > 0;
  const prov = gpu.surfaces?.province;
  const hasStrata = prov ? prov.strataStepM > 0 && prov.strataStrength > 0 : true;
  const hasCanopy = prov ? (prov.canopyStrength ?? 0) > 0.001 : true;
  const isLowQuality = prep.quality === 'low';
  const surfLowBit = isLowQuality ? 65536 : 0;
  const farLowBit = isLowQuality ? 2048 : 0;

  let activePipeline: GPURenderPipeline;
  let useBucketPipes = false;
  const clip = gpu.materialClipmapEnabled && gpu.clipmap?.ready ? gpu.clipmap : null;
  if (clip && gpu.surfaces && gpu.sampler) {
    clip.updateAndEncode(
      ctx,
      cache,
      gpu.ringKey,
      gpu.surfaces,
      params.paramsData,
      seasonLook,
      gpu.surfacesEnabled,
      hasSuppress,
      gpu.sampler,
      camPos,
    );
    let clipFlags = 0;
    for (let b = 0; b < BUCKET_COUNT; b++) {
      buckets.clipBucketCounts[b] =
        (buckets.coarseBucketCounts[b] ?? 0) + (buckets.farCoarseBucketCounts[b] ?? 0);
      const f = buckets.bucketMetaFlags[b] ?? 0;
      clipFlags |= f;
      buckets.clipBucketMetaFlags[b] = f & 0xff;
    }
    const clipCutout = hasCutout && (clipFlags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0;
    const flagsMask =
      (gpu.surfacesEnabled ? 1 : 0) |
      (prep.detailEnabled ? 2 : 0) |
      (hasAo ? 4 : 0) |
      (hasSuppress ? 8 : 0) |
      (hasStrata ? 16 : 0) |
      (hasCanopy ? 32 : 0) |
      (clipCutout ? 64 : 0) |
      (hasDigCutout ? 128 : 0);
    const r = clip.resolveBuckets({
      useEqual,
      flagsMask,
      fineCounts: buckets.fineBucketCounts,
      coarseCounts: buckets.clipBucketCounts,
      bucketMetaFlags: buckets.clipBucketMetaFlags,
      colorBucketPipes: buckets.colorBucketPipes,
    });
    activePipeline = r.activePipeline;
    useBucketPipes = r.useBucketPipes;
  } else if (gpu.surfacesEnabled) {
    useBucketPipes = true;
    const surfFallback = useEqual
      ? (gpu.pipelineSurfacesEqual ?? (gpu.pipelineEqual as GPURenderPipeline))
      : (gpu.pipelineSurfaces ?? pipeline);
    const farFallback = useEqual
      ? (gpu.pipelineSurfacesFarEqual ?? surfFallback)
      : (gpu.pipelineSurfacesFar ?? surfFallback);
    const equalSurfBit = useEqual ? 2048 : 0;
    const equalFarBit = useEqual ? 64 : 0;
    const strataBit = hasStrata ? 4 : 0;
    const canopyBit = hasCanopy ? 8 : 0;
    const digCutoutSurfBit = hasDigCutout ? 8192 : 0;
    const farStrataBit = hasStrata ? 2 : 0;
    const farDigCutoutBit = hasDigCutout ? 256 : 0;
    activePipeline = resolveTerrainSurfaceBucketRange(
      gpu,
      buckets,
      0,
      false,
      useEqual,
      depthState,
      surfFallback,
      farFallback,
      hasAo,
      hasSuppress,
      hasCanopy,
      isLowQuality,
      surfLowBit,
      farLowBit,
      equalSurfBit,
      equalFarBit,
      strataBit,
      canopyBit,
      512,
      digCutoutSurfBit,
      farStrataBit,
      farDigCutoutBit,
    );
    if (buckets.hasWindowCutoutTiles) {
      resolveTerrainSurfaceBucketRange(
        gpu,
        buckets,
        BUCKET_CUTOUT_OFFSET,
        true,
        useEqual,
        depthState,
        surfFallback,
        farFallback,
        hasAo,
        hasSuppress,
        hasCanopy,
        isLowQuality,
        surfLowBit,
        farLowBit,
        equalSurfBit,
        equalFarBit,
        strataBit,
        canopyBit,
        512,
        digCutoutSurfBit,
        farStrataBit,
        farDigCutoutBit,
      );
    }
  } else {
    const m1Fallback = useEqual ? (gpu.pipelineEqual as GPURenderPipeline) : pipeline;
    const activeBucketCount = buckets.hasWindowCutoutTiles ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
    let allFlags = 0;
    for (let b = 0; b < activeBucketCount; b++) {
      allFlags |= buckets.bucketMetaFlags[b] ?? 0;
    }
    const m1Key =
      (hasAo ? 1 : 0) |
      (prep.detailEnabled ? 2 : 0) |
      (hasSuppress ? 4 : 0) |
      ((allFlags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0 ? 8 : 0) |
      (useEqual ? 16 : 0) |
      ((allFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 32 : 0) |
      (hasDigCutout ? 64 : 0) |
      ((allFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 128 : 0) |
      (isLowQuality ? 256 : 0);
    activePipeline = resolveTerrainM1Pipeline(gpu, m1Key, m1Fallback, useEqual, depthState);
  }

  out.activePipeline = activePipeline;
  out.useBucketPipes = useBucketPipes;
  out.useEqual = useEqual;
  out.clipSampleBindGroup = clip?.sampleBindGroup ?? null;
}

/** Runs draw prep (unless reused from prepass) and resolves the color pass pipeline state. */
export function prepareTerrainColorDraw(
  ctx: FrameContext,
  hifiCtx: HifiFrameContext,
  prep: TerrainPrepareState,
  opts: TerrainPassOptions,
  gpu: TerrainGpuState,
  params: TerrainParamsState,
  buckets: TerrainBucketState,
  sample: TerrainSampleState,
  lookahead: TerrainLookaheadState,
  digCutouts: TerrainDigCutoutState,
  seasonLook: SeasonLook,
  cache: GpuTileCache,
  device: GPUDevice,
  instanceBuffer: GPUBuffer,
  pipeline: GPURenderPipeline,
  camPos: RingPos,
  suppressFlatWaterBeforeM: number,
  reusedPrepass: boolean,
  prepassSkipped: boolean,
  t0: number,
  onSetRing: (ring: RingSpec) => void,
  out: TerrainColorDrawResult,
): boolean {
  const hasDraws = reusedPrepass
    ? buckets.preparedFineCount + buckets.preparedCoarseCount + buckets.preparedFarCoarseCount > 0
    : prepareTerrainDraws(
        ctx,
        prep,
        opts,
        gpu,
        params,
        buckets,
        sample,
        lookahead,
        digCutouts,
        seasonLook,
        device,
        cache,
        instanceBuffer,
        t0,
        onSetRing,
      );
  if (!hasDraws) return false;
  resolveTerrainColorDrawState(
    ctx,
    hifiCtx,
    prep,
    gpu,
    params,
    buckets,
    digCutouts,
    seasonLook,
    cache,
    pipeline,
    camPos,
    suppressFlatWaterBeforeM,
    prepassSkipped,
    out,
  );
  return out.activePipeline !== null;
}
