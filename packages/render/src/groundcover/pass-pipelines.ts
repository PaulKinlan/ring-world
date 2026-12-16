// GPU buffer/layout creation, async shader/pipeline compilation, and indirect readback for `GroundCoverPass`.
import { RENDER_TARGETS } from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import { deviceHasSubgroups } from '../device/subgroups.ts';
import { ShadowResources } from '../shadows/resources.ts';
import {
  createFallbackHiZTexture,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
} from './hiz-cull.ts';
import {
  BLADE_VERTEX_STRIDE_BYTES,
  buildRockPipelines,
  type ClumpMeshData,
  MAX_ROCK_INSTANCES,
  ROCK_VERTEX_STRIDE_BYTES,
  type RockMeshData,
} from './mesh.ts';
import {
  GROUNDCOVER_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_PREPASS_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
} from './pass-shaders.ts';
import {
  CLUMP_INSTANCE_BYTES,
  GPU_BUF_COPY_DST,
  GPU_BUF_COPY_SRC,
  GPU_BUF_INDEX,
  GPU_BUF_INDIRECT,
  GPU_BUF_MAP_READ,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_BUF_VERTEX,
  GPU_MAP_READ,
  GPU_STAGE_COMPUTE,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  type GroundCoverGpuHandles,
  INDIRECT_ARGS_BYTES,
  MAX_CLUMP_INSTANCES,
  PARAMS_BYTES,
  ROCK_INSTANCE_BYTES,
} from './pass-shared.ts';

/** Allocates GPU buffers/layouts and compiles scatter compute, grass, and rock render pipelines. */
export async function initGroundCoverGpuResources(
  device: GPUDevice,
  gpu: GroundCoverGpuHandles,
  meshData: ClumpMeshData,
  rockMeshData: RockMeshData,
  isCurrentGen: () => boolean,
): Promise<void> {
  gpu.sampler = device.createSampler({
    label: 'groundcover terrain linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });

  gpu.vertexBuffer = device.createBuffer({
    label: 'groundcover clump vertices',
    size: meshData.vertices.byteLength,
    usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(
    gpu.vertexBuffer,
    0,
    meshData.vertices.buffer,
    meshData.vertices.byteOffset,
    meshData.vertices.byteLength,
  );

  const paddedIdx = new Uint16Array(Math.ceil(meshData.indices.length / 2) * 2);
  paddedIdx.set(meshData.indices);
  gpu.indexBuffer = device.createBuffer({
    label: 'groundcover clump indices',
    size: paddedIdx.byteLength,
    usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(gpu.indexBuffer, 0, paddedIdx);

  gpu.rockVertexBuffer = device.createBuffer({
    label: 'groundcover rock vertices',
    size: rockMeshData.vertices.byteLength,
    usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(
    gpu.rockVertexBuffer,
    0,
    rockMeshData.vertices.buffer,
    rockMeshData.vertices.byteOffset,
    rockMeshData.vertices.byteLength,
  );

  const paddedRockIdx = new Uint16Array(Math.ceil(rockMeshData.indices.length / 2) * 2);
  paddedRockIdx.set(rockMeshData.indices);
  gpu.rockIndexBuffer = device.createBuffer({
    label: 'groundcover rock indices',
    size: paddedRockIdx.byteLength,
    usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(gpu.rockIndexBuffer, 0, paddedRockIdx);

  gpu.paramsBuffer = device.createBuffer({
    label: 'groundcover params',
    size: PARAMS_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  gpu.clumpBuffer = device.createBuffer({
    label: 'groundcover surviving clumps',
    size: MAX_CLUMP_INSTANCES * CLUMP_INSTANCE_BYTES,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
  });
  gpu.indirectBuffer = device.createBuffer({
    label: 'groundcover indirect args',
    size: INDIRECT_ARGS_BYTES,
    usage: GPU_BUF_INDIRECT | GPU_BUF_STORAGE | GPU_BUF_COPY_DST | GPU_BUF_COPY_SRC,
  });
  gpu.rockBuffer = device.createBuffer({
    label: 'groundcover surviving rocks',
    size: MAX_ROCK_INSTANCES * ROCK_INSTANCE_BYTES,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
  });
  gpu.rockIndirectBuffer = device.createBuffer({
    label: 'groundcover rock indirect args',
    size: INDIRECT_ARGS_BYTES * 2,
    usage: GPU_BUF_INDIRECT | GPU_BUF_STORAGE | GPU_BUF_COPY_DST | GPU_BUF_COPY_SRC,
  });
  const fallbackHiZ = createFallbackHiZTexture(device);
  gpu.fallbackHiZTex = fallbackHiZ.texture;
  gpu.fallbackHiZView = fallbackHiZ.view;

  gpu.computeLayout = device.createBindGroupLayout({
    label: 'groundcover cull',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      {
        binding: 2,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
      },
      {
        binding: 3,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 4,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      { binding: 6, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 7, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 8, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      {
        binding: 10,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
      },
    ],
  });

  gpu.renderLayout = device.createBindGroupLayout({
    label: 'groundcover render',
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
      { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });

  gpu.rockRenderLayout = device.createBindGroupLayout({
    label: 'groundcover rock render',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });

  const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  const wantsSubgroups = deviceHasSubgroups(device);
  const computePipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.computeLayout],
  });
  const buildComputePipeline = (useF16: boolean, useSubgroups: boolean) => {
    const label = `groundcover cull${useF16 ? '.f16' : ''}${useSubgroups ? '.subgroups' : ''}`;
    const code = useSubgroups
      ? useF16
        ? GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL
        : GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL
      : useF16
        ? GROUNDCOVER_SCATTER_SHADER_F16_WGSL
        : GROUNDCOVER_SCATTER_SHADER_WGSL;
    const computeModule = device.createShaderModule({ label, code });
    return device.createComputePipelineAsync({
      label,
      layout: computePipelineLayout,
      compute: { module: computeModule, entryPoint: 'cs' },
    });
  };
  const compileComputePipeline = async (): Promise<{
    usedF16: boolean;
    usedSubgroups: boolean;
    pipeline: GPUComputePipeline;
  }> => {
    const attempts: readonly [boolean, boolean][] =
      hasF16 && wantsSubgroups
        ? [
            [true, true],
            [true, false],
            [false, true],
            [false, false],
          ]
        : hasF16
          ? [
              [true, false],
              [false, false],
            ]
          : wantsSubgroups
            ? [
                [false, true],
                [false, false],
              ]
            : [[false, false]];
    let lastErr: unknown;
    for (let i = 0; i < attempts.length; i++) {
      const [tryF16, trySubgroups] = attempts[i] as [boolean, boolean];
      try {
        const pipeline = await buildComputePipeline(tryF16, trySubgroups);
        return { usedF16: tryF16, usedSubgroups: trySubgroups, pipeline };
      } catch (err) {
        if (!isCurrentGen()) throw err;
        lastErr = err;
      }
    }
    throw lastErr;
  };

  gpu.shadows?.release();
  const shadows = ShadowResources.acquire(device);
  gpu.shadows = shadows;
  const prevAmbient = gpu.ambient;
  const ambient = AmbientResources.acquire(device);
  gpu.ambient = ambient;
  prevAmbient?.release();
  const renderLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.renderLayout, shadows.layout, ambient.layout],
  });
  const prepassLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.renderLayout],
  });
  const rockRenderLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.rockRenderLayout, shadows.layout, ambient.layout],
  });
  const rockPrepassLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.rockRenderLayout],
  });
  const bladeVertexBuffers: GPUVertexBufferLayout[] = [
    {
      arrayStride: BLADE_VERTEX_STRIDE_BYTES,
      attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
    },
  ];
  const rockVertexBuffers: GPUVertexBufferLayout[] = [
    {
      arrayStride: ROCK_VERTEX_STRIDE_BYTES,
      attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
    },
  ];
  const primitiveState: GPUPrimitiveState = {
    topology: 'triangle-list',
    cullMode: 'none',
    frontFace: 'cw',
  };
  const rockPrimitiveState: GPUPrimitiveState = {
    topology: 'triangle-list',
    cullMode: 'back',
    frontFace: 'cw',
  };

  const buildDrawPipelines = (useF16: boolean) => {
    const renderModule = device.createShaderModule({
      label: useF16 ? 'groundcover render.f16' : 'groundcover render',
      code: useF16 ? GROUNDCOVER_SHADER_F16_WGSL : GROUNDCOVER_SHADER_WGSL,
    });
    const rockRenderModule = device.createShaderModule({
      label: useF16 ? 'groundcover rock render.f16' : 'groundcover rock render',
      code: useF16 ? GROUNDCOVER_ROCK_SHADER_F16_WGSL : GROUNDCOVER_ROCK_SHADER_WGSL,
    });
    const prepassModule = device.createShaderModule({
      label: useF16 ? 'groundcover prepass.f16' : 'groundcover prepass',
      code: useF16 ? GROUNDCOVER_PREPASS_SHADER_F16_WGSL : GROUNDCOVER_PREPASS_SHADER_WGSL,
    });
    const rockPrepassModule = device.createShaderModule({
      label: useF16 ? 'groundcover rock prepass.f16' : 'groundcover rock prepass',
      code: useF16
        ? GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL
        : GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
    });
    const vertexState: GPUVertexState = {
      module: renderModule,
      entryPoint: 'vs',
      buffers: bladeVertexBuffers,
    };
    return Promise.all([
      device.createRenderPipelineAsync({
        label: 'groundcover render',
        layout: renderLayout,
        vertex: vertexState,
        fragment: {
          module: renderModule,
          entryPoint: 'fs',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: primitiveState,
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'groundcover.equal',
        layout: renderLayout,
        vertex: vertexState,
        fragment: {
          module: renderModule,
          entryPoint: 'fs',
          targets: [{ format: 'rgba16float' }],
        },
        primitive: primitiveState,
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: false,
          depthCompare: 'equal',
        },
      }),
      device.createRenderPipelineAsync({
        label: 'groundcover.prepass',
        layout: prepassLayout,
        vertex: { module: prepassModule, entryPoint: 'vsPrepass', buffers: bladeVertexBuffers },
        fragment: {
          module: prepassModule,
          entryPoint: 'fsPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        },
        primitive: primitiveState,
        depthStencil: {
          format: 'depth32float',
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      }),
      buildRockPipelines(
        device,
        rockRenderLayout,
        rockPrepassLayout,
        rockRenderModule,
        rockPrepassModule,
        rockVertexBuffers,
        rockPrimitiveState,
        'depth32float',
        RENDER_TARGETS.normalRoughness.format,
        RENDER_TARGETS.motion.format,
      ),
    ]);
  };

  const compileDrawPipelines = async (): Promise<{
    usedF16: boolean;
    pipelines: Awaited<ReturnType<typeof buildDrawPipelines>>;
  }> => {
    if (!hasF16) {
      return { usedF16: false, pipelines: await buildDrawPipelines(false) };
    }
    try {
      return { usedF16: true, pipelines: await buildDrawPipelines(true) };
    } catch (err) {
      if (!isCurrentGen()) throw err;
      return { usedF16: false, pipelines: await buildDrawPipelines(false) };
    }
  };

  const [computeRes, drawRes] = await Promise.all([
    compileComputePipeline(),
    compileDrawPipelines(),
  ]);
  if (!isCurrentGen()) return;
  const [renderPipeline, renderPipelineEqual, prepassPipeline, rockPipelines] = drawRes.pipelines;
  gpu.computePipeline = computeRes.pipeline;
  gpu.renderPipeline = renderPipeline;
  gpu.renderPipelineEqual = renderPipelineEqual;
  gpu.prepassPipeline = prepassPipeline;
  gpu.rockPipelines = rockPipelines;
  gpu.usingF16 = computeRes.usedF16 && drawRes.usedF16;
  gpu.usingSubgroupScatter = computeRes.usedSubgroups;
}

/** Reads back surviving GPU instance counts from an indirect draw args buffer (tests/workbench only). */
export async function readGroundCoverIndirectInstanceCount(
  device: GPUDevice | null,
  indirect: GPUBuffer | null,
  label: string,
  slotCount = 1,
): Promise<number> {
  if (!device || !indirect) return 0;
  const staging = device.createBuffer({
    label,
    size: 4 * slotCount,
    usage: GPU_BUF_MAP_READ | GPU_BUF_COPY_DST,
  });
  let mapped = false;
  try {
    const encoder = device.createCommandEncoder();
    for (let slot = 0; slot < slotCount; slot++) {
      encoder.copyBufferToBuffer(indirect, 4 + slot * INDIRECT_ARGS_BYTES, staging, slot * 4, 4);
    }
    device.queue.submit([encoder.finish()]);
    await staging.mapAsync(GPU_MAP_READ);
    mapped = true;
    const counts = new Uint32Array(staging.getMappedRange());
    let total = 0;
    for (let slot = 0; slot < slotCount; slot++) total += counts[slot] ?? 0;
    return total;
  } finally {
    if (mapped) {
      try {
        staging.unmap();
      } catch {
        // Device may already be lost.
      }
    }
    staging.destroy();
  }
}
