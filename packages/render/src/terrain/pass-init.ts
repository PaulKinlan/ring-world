// GPU device initialization, buffer/layout/pipeline-module setup, bind groups, clipmap, and teardown.
import { type FrameContext, type Quality, type RingSpec, TILE_QUADS } from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { AmbientResources } from '../ambient/resources.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { TerrainClipmapAdapter } from '../terrain-clipmap/index.ts';
import {
  createFallbackOceanProbe,
  findLiveOceanProbe,
  terrainOceanAltFloorLift,
  terrainOceanAltUnifiedWeight,
} from '../water/ocean-surface.ts';
import { GpuTileCache } from './cache.ts';
import { createSurfaceLibrary, type SurfaceLibraryOptions } from './materials/index.ts';
import { DEFAULT_TERRAIN_MATERIALS } from './materials.ts';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_BYTES,
} from './mesh.ts';
import { initTerrainDigCutoutBuffer, type TerrainDigCutoutState } from './pass-cutouts.ts';
import { ensureTerrainSurfaceBaselines } from './pass-pipelines.ts';
import { resolveTerrainCacheConfig } from './pass-sampling.ts';
import {
  clearTerrainPreparedBuckets,
  flushTerrainParams,
  MAX_DRAW_TILES,
  TERRAIN_COLOR_TARGETS,
  TERRAIN_DEPTH_GREATER,
  TERRAIN_PARAMS_BYTES,
  TERRAIN_PRIMITIVE_STATE,
  type TerrainBucketState,
  type TerrainGpuState,
  type TerrainParamsState,
  type TerrainPassOptions,
  TILE_INSTANCE_BYTES,
  terrainBandPairCount,
  WATER_LEVEL_M,
} from './pass-shared.ts';
import { maxTerrainLevelForCircumference } from './select.ts';
import { TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL } from './shader-compose.ts';

/** Initializes GPU cache, grid/uniform/cutout buffers, resources, and baseline `fsM1` pipeline. */
export async function initTerrainGpuResources(
  device: GPUDevice,
  ring: RingSpec,
  token: number,
  gpu: TerrainGpuState,
  opts: TerrainPassOptions,
  quality: Quality,
  explicitRingKey: string | undefined,
  suppressFlatWaterBeforeM: number,
  params: TerrainParamsState,
  digCutouts: TerrainDigCutoutState,
  onCacheCreated: (cache: GpuTileCache) => void,
  onStartTimeMs: () => void,
  onInitSurfaceBaselines: () => void,
): Promise<boolean> {
  gpu.device = device;
  gpu.rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
  gpu.ringKey = explicitRingKey ?? computeRingKey(ring);
  onStartTimeMs();

  const cfg = resolveTerrainCacheConfig(device, quality, opts);
  const cache = new GpuTileCache(
    device,
    cfg,
    opts.materials ?? DEFAULT_TERRAIN_MATERIALS,
    suppressFlatWaterBeforeM > 0,
  );
  onCacheCreated(cache);

  gpu.sampler = device.createSampler({
    label: 'terrain linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });
  const fallbackProbe = createFallbackOceanProbe(device);
  gpu.fallbackOceanProbeTex = fallbackProbe.texture;
  gpu.fallbackOceanProbeView = fallbackProbe.view;
  gpu.fallbackOceanProbeSampler = fallbackProbe.sampler;

  const bufVertexCopyDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
      : 0x0020 | 0x0008;
  const bufIndexCopyDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
      : 0x0010 | 0x0008;
  const bufStorageCopyDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
      : 0x0080 | 0x0008;
  const bufUniformCopyDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      : 0x0040 | 0x0008;
  const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
  const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
  const stageVertFrag = stageVertex | stageFragment;

  const mesh = buildTerrainGridMesh(TILE_QUADS);
  gpu.indexCount = mesh.indexCount;
  gpu.vertexBuffer = device.createBuffer({
    label: 'terrain grid vertices',
    size: mesh.vertices.byteLength,
    usage: bufVertexCopyDst,
  });
  device.queue.writeBuffer(gpu.vertexBuffer, 0, mesh.vertices);

  const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
  gpu.indexBuffer = device.createBuffer({
    label: 'terrain grid indices',
    size: idxBytes,
    usage: bufIndexCopyDst,
  });
  device.queue.writeBuffer(gpu.indexBuffer, 0, mesh.indices);

  const coarseIndices = buildTerrainCoarseIndices(TILE_QUADS, 2);
  gpu.coarseIndexCount = coarseIndices.length;
  gpu.coarseIndexBuffer = device.createBuffer({
    label: 'terrain coarse grid indices',
    size: Math.ceil(coarseIndices.byteLength / 4) * 4,
    usage: bufIndexCopyDst,
  });
  device.queue.writeBuffer(gpu.coarseIndexBuffer, 0, coarseIndices);

  const farCoarseIndices = buildTerrainCoarseIndices(TILE_QUADS, 4);
  gpu.farCoarseIndexCount = farCoarseIndices.length;
  gpu.farCoarseIndexBuffer = device.createBuffer({
    label: 'terrain far coarse grid indices',
    size: Math.ceil(farCoarseIndices.byteLength / 4) * 4,
    usage: bufIndexCopyDst,
  });
  device.queue.writeBuffer(gpu.farCoarseIndexBuffer, 0, farCoarseIndices);

  gpu.instanceBuffer = device.createBuffer({
    label: 'terrain tile instances',
    size: MAX_DRAW_TILES * TILE_INSTANCE_BYTES,
    usage: bufStorageCopyDst,
  });
  gpu.paramsBuffer = device.createBuffer({
    label: 'terrain params',
    size: TERRAIN_PARAMS_BYTES,
    usage: bufUniformCopyDst,
  });
  initTerrainDigCutoutBuffer(digCutouts, device, bufUniformCopyDst);
  params.hasUploadedParams = false;
  params.lastParamsUploadedBytes = 0;
  uploadTerrainParams(params, gpu, ring);

  gpu.bindGroupLayout = device.createBindGroupLayout({
    label: 'terrain',
    entries: [
      { binding: 0, visibility: stageVertFrag, buffer: { type: 'uniform' } },
      { binding: 1, visibility: stageVertFrag, buffer: { type: 'uniform' } },
      { binding: 2, visibility: stageVertex, buffer: { type: 'read-only-storage' } },
      {
        binding: 3,
        visibility: stageVertex,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
      },
      {
        binding: 4,
        visibility: stageFragment,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 5,
        visibility: stageFragment,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 6, visibility: stageFragment, sampler: { type: 'filtering' } },
      { binding: 7, visibility: stageFragment, buffer: { type: 'uniform' } },
      { binding: 8, visibility: stageFragment, texture: { sampleType: 'float' } },
      { binding: 9, visibility: stageFragment, sampler: { type: 'filtering' } },
    ],
  });

  const prevShadows = gpu.shadows;
  const shadows = ShadowResources.acquire(device);
  gpu.shadows = shadows;
  prevShadows?.release();

  gpu.surfaces?.destroy();
  const surfaceOpts: SurfaceLibraryOptions = {
    ...opts.surfaceOptions,
    quality,
    enabled: gpu.surfacesEnabled,
    ...(gpu.surfaceProvince !== undefined ? { province: gpu.surfaceProvince } : {}),
    ...(gpu.surfaceProvinceOptions !== undefined
      ? { provinceOptions: gpu.surfaceProvinceOptions }
      : {}),
  };
  const surfaces = createSurfaceLibrary(device, surfaceOpts);
  gpu.surfaces = surfaces;
  gpu.surfaceStreamTier = null;

  const prevAmbient = gpu.ambient;
  const ambient = AmbientResources.acquire(device);
  gpu.ambient = ambient;
  prevAmbient?.release();

  const pipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [
      gpu.bindGroupLayout,
      shadows.layout,
      ambient.layout,
      surfaces.bindGroupLayout,
    ],
  });

  const compileTerrainPipelines = async (shaderF16: boolean) => {
    const mod = device.createShaderModule({
      label: 'terrain',
      code: shaderF16 ? TERRAIN_SHADER_F16_WGSL : TERRAIN_SHADER_WGSL,
    });
    const vState: GPUVertexState = {
      module: mod,
      entryPoint: 'vs',
      buffers: [
        {
          arrayStride: GRID_VERTEX_STRIDE_BYTES,
          attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
        },
      ],
    };
    const preVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepass' };
    const preFarVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassFar' };
    const preLeanVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassLean' };
    const preFarLeanVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassFarLean' };
    const pipeline = await device.createRenderPipelineAsync({
      label: 'terrain',
      layout: pipelineLayout,
      vertex: vState,
      fragment: {
        module: mod,
        entryPoint: 'fsM1',
        targets: TERRAIN_COLOR_TARGETS,
      },
      primitive: TERRAIN_PRIMITIVE_STATE,
      depthStencil: TERRAIN_DEPTH_GREATER,
    });
    return { mod, vState, preVState, preFarVState, preLeanVState, preFarLeanVState, pipeline };
  };

  const requestedF16 = Boolean(device.features?.has('shader-f16'));
  let useF16 = requestedF16;
  let compiled: Awaited<ReturnType<typeof compileTerrainPipelines>>;
  if (requestedF16) {
    try {
      compiled = await compileTerrainPipelines(true);
    } catch {
      useF16 = false;
      compiled = await compileTerrainPipelines(false);
    }
  } else {
    compiled = await compileTerrainPipelines(false);
  }
  if (token !== gpu.initToken) return false;

  gpu.useShaderF16 = useF16;
  gpu.shaderModule = compiled.mod;
  gpu.pipelineLayout = pipelineLayout;
  gpu.vertexState = compiled.vState;
  gpu.prepassVertexState = compiled.preVState;
  gpu.prepassFarVertexState = compiled.preFarVState;
  gpu.prepassLeanVertexState = compiled.preLeanVState;
  gpu.prepassFarLeanVertexState = compiled.preFarLeanVState;
  gpu.pipeline = compiled.pipeline;
  gpu.pipelineEqual = null;
  gpu.pipelineSurfaces = null;
  gpu.pipelineSurfacesEqual = null;
  gpu.pipelineSurfacesFar = null;
  gpu.pipelineSurfacesFarEqual = null;
  gpu.prepassPipeline = null;
  gpu.prepassFarPipeline = null;
  gpu.lazyBasePending.clear();
  gpu.prepassRequested = false;
  gpu.prepassSkippedSeq = -1;
  gpu.rimEdgeInitStarted = false;
  gpu.specM1.clear();
  gpu.specM1Pending.clear();
  gpu.specSurf.clear();
  gpu.specSurfPending.clear();
  gpu.specSurfFar.clear();
  gpu.specSurfFarPending.clear();
  gpu.specPrepass.clear();
  gpu.specPrepassPending.clear();
  gpu.specPrepassFar.clear();
  gpu.specPrepassFarPending.clear();
  gpu.pendingSpecPromises.clear();
  if (gpu.surfacesEnabled) onInitSurfaceBaselines();
  if (gpu.materialClipmapEnabled)
    await initTerrainClipmap(gpu, quality, opts.clipmapBlocksPerFrame, token);
  return true;
}

/** Updates TerrainParams rim/band words for `ring` and flushes when initialized. */
export function uploadTerrainParams(
  params: TerrainParamsState,
  gpu: TerrainGpuState,
  ring: RingSpec,
): void {
  const halfW = ring.widthM * 0.5;
  const bandPairs = terrainBandPairCount(ring);
  const circ = ring.circumferenceM;
  params.paramsData[0] = -halfW;
  params.paramsData[1] = halfW;
  params.paramsData[2] = ring.rimWallHeightM;
  params.paramsData[3] = WATER_LEVEL_M;
  params.paramsData[10] = bandPairs;
  params.paramsData[11] = bandPairs > 0 && Number.isFinite(circ) && circ > 0 ? bandPairs / circ : 0;
  params.paramsData[16] = 0;
  params.paramsData[17] = 0;
  params.paramsData[18] = 0;
  params.paramsData[19] = ring.atmosphere.density > 0 ? 1 : 0;
  if (gpu.device) {
    flushTerrainParams(params, gpu.device, gpu.paramsBuffer);
  }
}

/** Ensures the group-0 bind group matches current frameUniforms, GpuTileCache, and ocean reflection probe. */
export function ensureTerrainBindGroup(
  gpu: TerrainGpuState,
  digCutouts: TerrainDigCutoutState,
  device: GPUDevice,
  frameUniforms: GPUBuffer,
  cache: GpuTileCache,
  ctx?: FrameContext,
): boolean {
  const liveProbe = findLiveOceanProbe((ctx as HifiFrameContext | undefined)?.passes);
  const probeView = liveProbe?.view ?? gpu.fallbackOceanProbeView;
  const probeSampler = liveProbe?.sampler ?? gpu.fallbackOceanProbeSampler;
  if (
    gpu.bindGroup &&
    gpu.boundUniforms === frameUniforms &&
    gpu.boundCacheGen === cache.generation &&
    gpu.boundOceanProbeView === probeView &&
    gpu.boundOceanProbeSampler === probeSampler
  ) {
    return liveProbe !== null;
  }
  if (
    !gpu.bindGroupLayout ||
    !gpu.paramsBuffer ||
    !digCutouts.buffer ||
    !gpu.instanceBuffer ||
    !gpu.sampler ||
    !probeView ||
    !probeSampler
  ) {
    return false;
  }
  gpu.bindGroup = device.createBindGroup({
    label: 'terrain',
    layout: gpu.bindGroupLayout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: gpu.paramsBuffer } },
      { binding: 2, resource: { buffer: gpu.instanceBuffer } },
      { binding: 3, resource: cache.heightView },
      { binding: 4, resource: cache.slopeView },
      { binding: 5, resource: cache.materialView },
      { binding: 6, resource: gpu.sampler },
      { binding: 7, resource: { buffer: digCutouts.buffer } },
      { binding: 8, resource: probeView },
      { binding: 9, resource: probeSampler },
    ],
  });
  gpu.boundUniforms = frameUniforms;
  gpu.boundCacheGen = cache.generation;
  gpu.boundOceanProbeView = probeView;
  gpu.boundOceanProbeSampler = probeSampler;
  return liveProbe !== null;
}

/** Packs unified ocean shading & altitude handoff words (`paramsData[16..19]`). */
export function packTerrainOceanParams(
  paramsData: Float32Array,
  camAboveWaterM: number,
  hasLiveProbe: boolean,
  ring: RingSpec,
): void {
  paramsData[16] = hasLiveProbe ? 1 : 0;
  paramsData[17] = terrainOceanAltUnifiedWeight(camAboveWaterM);
  paramsData[18] = terrainOceanAltFloorLift(camAboveWaterM);
  paramsData[19] = ring.atmosphere.density > 0 ? 1 : 0;
}

/** Starts RimEdgeRenderer GPU initialization lazily once visible near a cylinder rim edge. */
export function ensureTerrainRimEdge(
  gpu: TerrainGpuState,
  device: GPUDevice,
  widthM: number,
  camU: number,
): void {
  if (gpu.rimEdgeInitStarted || !gpu.rimEdge.isVisibleAt(widthM, camU)) return;
  gpu.rimEdgeInitStarted = true;
  const p: Promise<void> = gpu.rimEdge.init(device).then(
    () => {
      gpu.pendingSpecPromises.delete(p);
    },
    () => {
      gpu.pendingSpecPromises.delete(p);
    },
  );
  gpu.pendingSpecPromises.add(p);
}

/** Initializes or returns the cached toroidal material clipmap adapter. */
function initTerrainClipmap(
  gpu: TerrainGpuState,
  quality: Quality,
  clipmapBlocksPerFrame: number | undefined,
  token: number,
): Promise<void> {
  if (
    !gpu.device ||
    !gpu.bindGroupLayout ||
    !gpu.shadows ||
    !gpu.ambient ||
    !gpu.surfaces ||
    !gpu.vertexState
  ) {
    return Promise.resolve();
  }
  const adapter = gpu.clipmap ?? new TerrainClipmapAdapter(quality, clipmapBlocksPerFrame);
  gpu.clipmap = adapter;
  const p = adapter
    .init({
      device: gpu.device,
      quality,
      useShaderF16: gpu.useShaderF16,
      terrainBindGroupLayout: gpu.bindGroupLayout,
      shadowLayout: gpu.shadows.layout,
      ambientLayout: gpu.ambient.layout,
      surfaceUniformBuffer: gpu.surfaces.uniformBuffer,
      vertexState: gpu.vertexState,
      pendingSpecPromises: gpu.pendingSpecPromises,
      isAlive: () => token === gpu.initToken,
    })
    .finally(() => {
      gpu.pendingSpecPromises.delete(p);
    });
  gpu.pendingSpecPromises.add(p);
  return p;
}

/** Destroys GPU buffers, pipelines, resources, and resets pending promises on `destroy()`. */
export function releaseTerrainGpuResources(
  gpu: TerrainGpuState,
  buckets: TerrainBucketState,
  params: TerrainParamsState,
): void {
  buckets.hasWindowCutoutTiles = false;
  gpu.prepassCutoutPipeline = null;
  gpu.prepassFarCutoutPipeline = null;
  gpu.initToken++;
  gpu.clipmap?.destroy();
  gpu.clipmap = null;
  gpu.rimEdge.destroy();
  gpu.rimEdgeInitStarted = false;
  gpu.vertexBuffer?.destroy();
  gpu.vertexBuffer = null;
  gpu.indexBuffer?.destroy();
  gpu.indexBuffer = null;
  gpu.coarseIndexBuffer?.destroy();
  gpu.coarseIndexBuffer = null;
  gpu.farCoarseIndexBuffer?.destroy();
  gpu.farCoarseIndexBuffer = null;
  gpu.instanceBuffer?.destroy();
  gpu.instanceBuffer = null;
  gpu.paramsBuffer?.destroy();
  gpu.paramsBuffer = null;
  gpu.sampler = null;
  gpu.pipeline = null;
  gpu.pipelineEqual = null;
  gpu.pipelineSurfaces = null;
  gpu.pipelineSurfacesEqual = null;
  gpu.pipelineSurfacesFar = null;
  gpu.pipelineSurfacesFarEqual = null;
  gpu.prepassPipeline = null;
  gpu.prepassFarPipeline = null;
  gpu.useShaderF16 = false;
  params.hasUploadedParams = false;
  params.lastParamsUploadedBytes = 0;
  gpu.shaderModule = null;
  gpu.pipelineLayout = null;
  gpu.vertexState = null;
  gpu.prepassVertexState = null;
  gpu.prepassFarVertexState = null;
  gpu.prepassLeanVertexState = null;
  gpu.prepassFarLeanVertexState = null;
  gpu.specM1.clear();
  gpu.specM1Pending.clear();
  gpu.specSurf.clear();
  gpu.specSurfPending.clear();
  gpu.specSurfFar.clear();
  gpu.specSurfFarPending.clear();
  gpu.specPrepass.clear();
  gpu.specPrepassPending.clear();
  gpu.specPrepassFar.clear();
  gpu.specPrepassFarPending.clear();
  gpu.lazyBasePending.clear();
  gpu.prepassRequested = false;
  gpu.prepassSkippedSeq = -1;
  gpu.pendingSpecPromises.clear();
  gpu.resolveDestroyWaiter?.();
  gpu.resolveDestroyWaiter = null;
  gpu.destroyWaiter = null;
  buckets.colorBucketPipes.fill(null);
  clearTerrainPreparedBuckets(buckets);
  buckets.preparedFrameSeq = -1;
  gpu.bindGroupLayout = null;
  gpu.bindGroup = null;
  gpu.shadows?.release();
  gpu.shadows = null;
  gpu.ambient?.release();
  gpu.ambient = null;
  gpu.surfaces?.destroy();
  gpu.surfaces = null;
  gpu.surfaceStreamTier = null;
  gpu.boundUniforms = null;
  gpu.boundCacheGen = -1;
  gpu.boundOceanProbeView = null;
  gpu.boundOceanProbeSampler = null;
  gpu.fallbackOceanProbeTex?.destroy();
  gpu.fallbackOceanProbeTex = null;
  gpu.fallbackOceanProbeView = null;
  gpu.fallbackOceanProbeSampler = null;
  gpu.device = null;
}

/** Resolves once all currently queued specialized pipelines settle or generation invalidates. */
export async function waitForPendingTerrainPipelines(gpu: TerrainGpuState): Promise<void> {
  const token = gpu.initToken;
  while (gpu.pendingSpecPromises.size > 0 && token === gpu.initToken) {
    if (!gpu.destroyWaiter) {
      gpu.destroyWaiter = new Promise<void>((resolve) => {
        gpu.resolveDestroyWaiter = resolve;
      });
    }
    await Promise.race([Promise.all([...gpu.pendingSpecPromises]), gpu.destroyWaiter]);
  }
}

/** Toggles hybrid terrain surface shading and baseline pipeline warmup. */
export function setTerrainSurfacesEnabledState(gpu: TerrainGpuState, enabled: boolean): void {
  if (gpu.surfacesEnabled === enabled) return;
  gpu.surfacesEnabled = enabled;
  gpu.clipmap?.invalidateAll();
  if (enabled && gpu.pipeline) {
    ensureTerrainSurfaceBaselines(gpu, gpu.prepassRequested);
  }
  const surfaces = gpu.surfaces;
  if (!surfaces) return;
  surfaces.setEnabled(enabled);
  if (!enabled) {
    surfaces.abort();
    if (surfaces.state === 'idle') gpu.surfaceStreamTier = null;
  }
}

/** Toggles amortized material clipmap shading and lazy initialization when device ready. */
export function setTerrainMaterialClipmapState(
  gpu: TerrainGpuState,
  quality: Quality,
  clipmapBlocksPerFrame: number | undefined,
  enabled: boolean,
): void {
  if (gpu.materialClipmapEnabled === enabled) return;
  gpu.materialClipmapEnabled = enabled;
  if (enabled && gpu.device && !gpu.clipmap) {
    void initTerrainClipmap(gpu, quality, clipmapBlocksPerFrame, gpu.initToken);
  } else {
    gpu.clipmap?.invalidateAll();
  }
}
