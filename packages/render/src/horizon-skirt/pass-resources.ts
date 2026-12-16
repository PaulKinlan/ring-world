// GPU resource initialization and per-frame uniform/bind-group preparation for OverviewSkirtPass.
import type { FrameContext, RingSpec } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  buildSkirtIndices,
  packSkirtUniforms,
  SKIRT_UNIFORM_BYTES,
  type SkirtTerrainOcclusion,
} from './geometry.ts';
import type { SkirtOverviewState } from './pass-overview.ts';
import {
  GPU_BUF_COPY_DST,
  GPU_BUF_INDEX,
  GPU_BUF_UNIFORM,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  hasHifiSkyPass,
  type MutableTerrainOcclusion,
  OVERVIEW_SKIRT_SHADER_F16_WGSL,
  OVERVIEW_SKIRT_SHADER_WGSL,
  type OverviewSkirtOptions,
  safeDestroy,
  sampleTerrainOcclusionInto,
} from './pass-shared.ts';
import { createBaseSkirtPipelines } from './pipelines.ts';

interface SkirtInitResult {
  readonly layout: GPUBindGroupLayout;
  readonly pipelineLayout: GPUPipelineLayout;
  readonly module: GPUShaderModule;
  readonly pipeline: GPURenderPipeline;
  readonly pipelineEqual: GPURenderPipeline | null;
  readonly prepassPipeline: GPURenderPipeline | null;
  readonly uniformBuffer: GPUBuffer;
  readonly sampler: GPUSampler;
  readonly indexBuffer: GPUBuffer;
  readonly usingF16: boolean;
}

export async function initSkirtGpuResources(
  device: GPUDevice,
  token: number,
  getToken: () => number,
): Promise<SkirtInitResult | null> {
  const layout = device.createBindGroupLayout({
    label: 'horizon-skirt layout',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 1,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      {
        binding: 2,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float' },
      },
      {
        binding: 3,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float' },
      },
      {
        binding: 4,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        sampler: { type: 'filtering' },
      },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  const buildBasePipelines = (useF16: boolean) =>
    createBaseSkirtPipelines(
      device,
      pipelineLayout,
      useF16 ? OVERVIEW_SKIRT_SHADER_F16_WGSL : OVERVIEW_SKIRT_SHADER_WGSL,
      useF16,
    );
  let usedF16 = hasF16;
  let compiled: Awaited<ReturnType<typeof buildBasePipelines>>;
  if (!hasF16) {
    compiled = await buildBasePipelines(false);
  } else {
    try {
      compiled = await buildBasePipelines(true);
    } catch {
      if (token !== getToken()) return null;
      usedF16 = false;
      compiled = await buildBasePipelines(false);
    }
  }
  if (token !== getToken()) return null;
  let uniformBuffer: GPUBuffer | undefined;
  let indexBuffer: GPUBuffer | undefined;
  try {
    uniformBuffer = device.createBuffer({
      label: 'horizon-skirt uniforms',
      size: SKIRT_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    const sampler = device.createSampler({
      label: 'horizon-skirt sampler',
      addressModeU: 'repeat',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    const indices = buildSkirtIndices();
    indexBuffer = device.createBuffer({
      label: 'horizon-skirt indices',
      size: indices.byteLength,
      usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      mappedAtCreation: true,
    });
    if (
      typeof indexBuffer.getMappedRange === 'function' &&
      typeof indexBuffer.unmap === 'function'
    ) {
      new Uint16Array(indexBuffer.getMappedRange()).set(indices);
      indexBuffer.unmap();
    } else {
      device.queue.writeBuffer(indexBuffer, 0, indices as Uint16Array<ArrayBuffer>);
    }
    return {
      layout,
      pipelineLayout,
      module: compiled.module,
      pipeline: compiled.pipeline,
      pipelineEqual: compiled.pipelineEqual,
      prepassPipeline: compiled.prepassPipeline,
      uniformBuffer,
      sampler,
      indexBuffer,
      usingF16: usedF16,
    };
  } catch (err) {
    safeDestroy(indexBuffer);
    safeDestroy(uniformBuffer);
    throw err;
  }
}

export function isValidSkirtFrameContext(ctx: FrameContext): boolean {
  const ring = ctx?.ring;
  const view = ctx?.view;
  return Boolean(
    ring &&
      view &&
      ctx.frameUniforms &&
      ring.circumferenceM > 0 &&
      Number.isFinite(ring.circumferenceM) &&
      ring.widthM > 0 &&
      Number.isFinite(ring.widthM) &&
      Number.isFinite(view.ts0) &&
      Number.isFinite(view.s) &&
      Number.isFinite(view.u) &&
      Number.isFinite(view.h),
  );
}

export function packSkirtFrameUniforms(
  ctx: FrameContext,
  ring: RingSpec,
  overview: SkirtOverviewState,
  terrainOcclusion: MutableTerrainOcclusion,
  packOptions: {
    biasBaseM?: number;
    biasSlope?: number;
    terrain?: SkirtTerrainOcclusion | null;
    hasHifiSky?: boolean;
  },
  options: OverviewSkirtOptions | undefined,
  uniformData: Float32Array,
): void {
  sampleTerrainOcclusionInto(ctx, ring, terrainOcclusion);
  const hifiCtx = ctx as HifiFrameContext;
  packOptions.biasBaseM = options?.biasBaseM;
  packOptions.biasSlope = options?.biasSlope;
  packOptions.terrain = terrainOcclusion.active ? terrainOcclusion : null;
  packOptions.hasHifiSky = hasHifiSkyPass(hifiCtx.passes, hifiCtx.targets);
  packSkirtUniforms(
    ring,
    ctx.view,
    overview.overviewWidth,
    overview.overviewHeight,
    overview.overviewMaxMip,
    uniformData,
    packOptions,
  );
}
