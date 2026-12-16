// GPU resource allocation, pipeline fallback compilation, override buffer uploads, and cleanup for FaunaPass.
import type { FrameContext, RingKey } from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import { ShadowResources } from '../shadows/resources.ts';
import type { FaunaPackScratch } from './batch.ts';
import { buildAllFaunaMeshes } from './meshes.ts';
import {
  type createFaunaDrawContext,
  type createModularFaunaDrawScratch,
  encodeLegacyFaunaDraws,
  encodeModularFaunaDraws,
} from './modular/draw.ts';
import type { ModularFaunaAtlas } from './modular-atlas.ts';
import {
  FAUNA_PARAMS_BYTES,
  FAUNA_SHADER_F16_WGSL,
  FAUNA_SHADER_WGSL,
  type FaunaPlanOverrideMesh,
  gpuBufferUsageBits,
  gpuShaderStageBits,
  safeDispose,
  syncFaunaFrameBuffers,
  type UploadedPlanOverride,
} from './pass-shared.ts';
import { compileFaunaPipelines } from './pipelines.ts';
import {
  createFaunaSkinLibrary,
  type FaunaSkinLibrary,
  type FaunaSkinUploadInput,
} from './skins.ts';
import {
  FAUNA_INSTANCE_BYTES,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
  MAX_VISIBLE_FAUNA,
} from './types.ts';

type FaunaDrawContext = ReturnType<typeof createFaunaDrawContext>;
type ModularDrawScratch = ReturnType<typeof createModularFaunaDrawScratch>;

interface FaunaGpuBuffers {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly instanceBuffer: GPUBuffer;
  readonly paramsBuffer: GPUBuffer;
  readonly meshRanges: readonly FaunaMeshRange[];
  readonly lodRanges: readonly (readonly FaunaMeshRange[])[];
}

function createFaunaBindGroupLayout(device: GPUDevice): GPUBindGroupLayout {
  const stage = gpuShaderStageBits();
  const vfStage = stage.VERTEX | stage.FRAGMENT;
  return device.createBindGroupLayout({
    label: 'fauna',
    entries: [
      { binding: 0, visibility: vfStage, buffer: { type: 'uniform' } },
      { binding: 1, visibility: vfStage, buffer: { type: 'uniform' } },
      { binding: 2, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
}

function createFaunaFrameBindGroup(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  frameUniforms: GPUBuffer,
  paramsBuffer: GPUBuffer,
  instanceBuffer: GPUBuffer,
): GPUBindGroup {
  return device.createBindGroup({
    label: 'fauna',
    layout,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: paramsBuffer } },
      { binding: 2, resource: { buffer: instanceBuffer } },
    ],
  });
}

export function uploadFaunaPlanOverrideBuffers(
  device: GPUDevice,
  planId: number,
  override: FaunaPlanOverrideMesh,
  outMap: Map<number, UploadedPlanOverride>,
): void {
  if (override.vertices.byteLength === 0 || override.indices.byteLength === 0) return;
  const bufUsage = gpuBufferUsageBits();
  const vb = device.createBuffer({
    label: `fauna-override-vb-${planId}`,
    size: override.vertices.byteLength,
    usage: bufUsage.VERTEX | bufUsage.COPY_DST,
  });
  device.queue.writeBuffer(vb, 0, override.vertices as Float32Array<ArrayBuffer>);
  const ib = device.createBuffer({
    label: `fauna-override-ib-${planId}`,
    size: override.indices.byteLength,
    usage: bufUsage.INDEX | bufUsage.COPY_DST,
  });
  device.queue.writeBuffer(ib, 0, override.indices as Uint32Array<ArrayBuffer>);
  outMap.set(planId, {
    vertexBuffer: vb,
    indexBuffer: ib,
    lodRanges: override.lodRanges,
  });
}

export function disposeFaunaOverrideBuffers(
  gpuOverrides: Map<number, UploadedPlanOverride>,
  planId?: number,
): void {
  if (planId !== undefined) {
    const prev = gpuOverrides.get(planId);
    if (prev) {
      safeDispose(() => prev.vertexBuffer.destroy());
      safeDispose(() => prev.indexBuffer.destroy());
      gpuOverrides.delete(planId);
    }
    return;
  }
  for (const ov of gpuOverrides.values()) {
    safeDispose(() => ov.vertexBuffer.destroy());
    safeDispose(() => ov.indexBuffer.destroy());
  }
  gpuOverrides.clear();
}

function allocateFaunaGpuBuffers(device: GPUDevice): FaunaGpuBuffers {
  const atlas = buildAllFaunaMeshes();
  const bufUsage = gpuBufferUsageBits();

  const vertexBuffer = device.createBuffer({
    label: 'fauna-vertices',
    size: atlas.vertices.byteLength,
    usage: bufUsage.VERTEX | bufUsage.COPY_DST,
  });
  device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

  const indexBuffer = device.createBuffer({
    label: 'fauna-indices',
    size: atlas.indices.byteLength,
    usage: bufUsage.INDEX | bufUsage.COPY_DST,
  });
  device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

  const instanceBuffer = device.createBuffer({
    label: 'fauna-instances',
    size: MAX_VISIBLE_FAUNA * FAUNA_INSTANCE_BYTES,
    usage: bufUsage.STORAGE | bufUsage.COPY_DST,
  });

  const paramsBuffer = device.createBuffer({
    label: 'fauna-params',
    size: FAUNA_PARAMS_BYTES,
    usage: bufUsage.UNIFORM | bufUsage.COPY_DST,
  });

  return {
    vertexBuffer,
    indexBuffer,
    instanceBuffer,
    paramsBuffer,
    meshRanges: atlas.ranges,
    lodRanges: atlas.lodRanges,
  };
}

async function compileFaunaPipelinesWithFallback(
  device: GPUDevice,
  pipelineLayout: GPUPipelineLayout,
  depthLayout: GPUPipelineLayout,
  isStale: () => boolean,
) {
  let hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  const compile = (useF16: boolean) =>
    compileFaunaPipelines(
      device,
      useF16 ? FAUNA_SHADER_F16_WGSL : FAUNA_SHADER_WGSL,
      pipelineLayout,
      depthLayout,
    );
  try {
    const compiled = await compile(hasF16);
    return { compiled, hasF16 };
  } catch (err) {
    if (!hasF16 || isStale()) throw err;
    hasF16 = false;
    const compiled = await compile(false);
    return { compiled, hasF16 };
  }
}

export function disposeFaunaInitResources(
  vertexBuffer: GPUBuffer | null | undefined,
  indexBuffer: GPUBuffer | null | undefined,
  instanceBuffer: GPUBuffer | null | undefined,
  paramsBuffer: GPUBuffer | null | undefined,
  shadows: ShadowResources | null | undefined,
  ambient: AmbientResources | null | undefined,
  skins: FaunaSkinLibrary | null | undefined,
  modularAtlas?: ModularFaunaAtlas | null,
): void {
  safeDispose(() => vertexBuffer?.destroy());
  safeDispose(() => indexBuffer?.destroy());
  safeDispose(() => instanceBuffer?.destroy());
  safeDispose(() => paramsBuffer?.destroy());
  safeDispose(() => shadows?.release());
  safeDispose(() => ambient?.release());
  safeDispose(() => skins?.destroy());
  safeDispose(() => modularAtlas?.destroy());
}

interface FaunaInitResult {
  readonly layout: GPUBindGroupLayout;
  readonly compiled: Awaited<ReturnType<typeof compileFaunaPipelines>>;
  readonly hasF16: boolean;
  readonly buffers: FaunaGpuBuffers;
  readonly shadows: ShadowResources;
  readonly ambient: AmbientResources;
  readonly skins: FaunaSkinLibrary;
}

export async function initializeFaunaGpuResources(
  device: GPUDevice,
  isStale: () => boolean,
): Promise<FaunaInitResult | null> {
  let vertexBuffer: GPUBuffer | null = null;
  let indexBuffer: GPUBuffer | null = null;
  let instanceBuffer: GPUBuffer | null = null;
  let paramsBuffer: GPUBuffer | null = null;
  let shadows: ShadowResources | null = null;
  let ambient: AmbientResources | null = null;
  let skins: FaunaSkinLibrary | null = null;

  try {
    const layout = createFaunaBindGroupLayout(device);
    shadows = ShadowResources.acquire(device);
    ambient = AmbientResources.acquire(device);
    skins = createFaunaSkinLibrary(device);
    const pipelineLayout = device.createPipelineLayout({
      label: 'fauna',
      bindGroupLayouts: [layout, shadows.layout, ambient.layout, skins.layout],
    });
    const depthLayout = device.createPipelineLayout({
      label: 'fauna-prepass',
      bindGroupLayouts: [layout],
    });

    const { compiled, hasF16 } = await compileFaunaPipelinesWithFallback(
      device,
      pipelineLayout,
      depthLayout,
      isStale,
    );

    if (isStale()) {
      shadows.release();
      ambient.release();
      skins.destroy();
      return null;
    }

    const buffers = allocateFaunaGpuBuffers(device);
    vertexBuffer = buffers.vertexBuffer;
    indexBuffer = buffers.indexBuffer;
    instanceBuffer = buffers.instanceBuffer;
    paramsBuffer = buffers.paramsBuffer;

    if (isStale()) {
      disposeFaunaInitResources(
        vertexBuffer,
        indexBuffer,
        instanceBuffer,
        paramsBuffer,
        shadows,
        ambient,
        skins,
      );
      return null;
    }

    return { layout, compiled, hasF16, buffers, shadows, ambient, skins };
  } catch (err) {
    disposeFaunaInitResources(
      vertexBuffer,
      indexBuffer,
      instanceBuffer,
      paramsBuffer,
      shadows,
      ambient,
      skins,
    );
    throw err;
  }
}

export function syncAndBindFaunaFrame(
  device: GPUDevice,
  layout: GPUBindGroupLayout,
  ctx: FrameContext,
  batch: FaunaRenderBatch,
  scratch: FaunaPackScratch,
  instanceU32: Uint32Array,
  uploadedInstanceU32: Uint32Array,
  uploadedInstanceCount: number,
  instanceBuffer: GPUBuffer,
  paramsData: Float32Array,
  paramsBuffer: GPUBuffer,
  drawDistanceM: number,
  reducedMotion: boolean,
  visible: number,
  currentBindGroup: GPUBindGroup | null,
  boundFrameUniforms: GPUBuffer | null,
  outSync: Int32Array,
): GPUBindGroup {
  syncFaunaFrameBuffers(
    device,
    ctx,
    batch,
    scratch,
    instanceU32,
    uploadedInstanceU32,
    uploadedInstanceCount,
    instanceBuffer,
    paramsData,
    paramsBuffer,
    drawDistanceM,
    reducedMotion,
    visible,
    outSync,
  );
  if (!currentBindGroup || boundFrameUniforms !== ctx.frameUniforms) {
    outSync[2] = 1;
    return createFaunaFrameBindGroup(
      device,
      layout,
      ctx.frameUniforms,
      paramsBuffer,
      instanceBuffer,
    );
  }
  outSync[2] = 0;
  return currentBindGroup;
}

export function applyPendingOverridesAndSkins(
  device: GPUDevice,
  pendingOverrides: Map<number, FaunaPlanOverrideMesh>,
  gpuOverrides: Map<number, UploadedPlanOverride>,
  pendingSkins: Map<number, FaunaSkinUploadInput>,
  skins: FaunaSkinLibrary,
): void {
  for (const [planId, ov] of pendingOverrides) {
    uploadFaunaPlanOverrideBuffers(device, planId, ov, gpuOverrides);
  }
  for (const [planId, sk] of pendingSkins) {
    void skins.uploadPlanSkin(planId, sk).catch(() => {});
  }
}

export interface FaunaSpeciesSyncState {
  ringKey: RingKey | null;
  speciesRef: readonly FaunaSpeciesRenderSpec[] | null;
  speciesLen: number;
}

export function syncModularFaunaAtlasState(
  atlas: ModularFaunaAtlas | null,
  modularDisabled: boolean,
  batch: FaunaRenderBatch,
  state: FaunaSpeciesSyncState,
): void {
  if (!atlas || modularDisabled) return;
  if (
    batch.ringKey === state.ringKey &&
    batch.species === state.speciesRef &&
    batch.species.length === state.speciesLen
  ) {
    return;
  }
  atlas.syncRingSpecies(batch.ringKey, batch.species);
  state.ringKey = batch.ringKey;
  state.speciesRef = batch.species;
  state.speciesLen = batch.species.length;
}

export function resetFaunaSpeciesSyncState(state: FaunaSpeciesSyncState): void {
  state.ringKey = null;
  state.speciesRef = null;
  state.speciesLen = -1;
}

export function encodeFaunaDrawCalls(
  drawCtx: FaunaDrawContext,
  pass: GPURenderPassEncoder,
  pipeline: GPURenderPipeline | null,
  farPipeline: GPURenderPipeline | null,
  shadowPipeline: GPURenderPipeline | null,
  contacts: boolean,
  forcedLod: FaunaLodLevel | null,
  baseVertexBuffer: GPUBuffer | null,
  baseIndexBuffer: GPUBuffer | null,
  meshRanges: readonly FaunaMeshRange[],
  lodRanges: readonly (readonly FaunaMeshRange[])[],
  atlas: ModularFaunaAtlas | null,
  modularScratch: ModularDrawScratch,
  scratch: FaunaPackScratch,
): number {
  drawCtx.pass = pass;
  drawCtx.pipeline = pipeline;
  drawCtx.farPipeline = farPipeline;
  drawCtx.shadowPipeline = shadowPipeline;
  drawCtx.contactShadowsEnabled = contacts;
  drawCtx.forcedLod = forcedLod;
  drawCtx.baseVertexBuffer = baseVertexBuffer;
  drawCtx.baseIndexBuffer = baseIndexBuffer;
  drawCtx.meshRanges = meshRanges;
  drawCtx.lodRanges = lodRanges;
  try {
    return atlas?.hasActiveSlots
      ? encodeModularFaunaDraws(drawCtx, atlas, modularScratch)
      : encodeLegacyFaunaDraws(drawCtx, scratch);
  } finally {
    drawCtx.pass = null;
  }
}
