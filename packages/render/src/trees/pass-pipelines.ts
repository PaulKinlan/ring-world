// GPU buffer/layout creation and asynchronous shader/pipeline compilation for `TreePass`.
import { type FrameContext, RENDER_TARGETS, type RingKey } from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { registerShadowCaster } from '../shadows/casters.ts';
import { ShadowResources } from '../shadows/resources.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import { SPECIES_FROND_META_BYTES } from './canopy-archetypes.ts';
import { createFrondCardLibrary, createTreeMeshBindGroupLayout } from './frond-cards.ts';
import { createFallbackHiZTexture, createTreeCullBindGroupLayout } from './hiz-cull.ts';
import { ImpostorAtlas } from './impostors.ts';
import { TREE_VERTEX_STRIDE_BYTES, TreeMeshCache } from './meshes.ts';
import { SPECIES_PALETTE_BYTES } from './palette.ts';
import {
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
} from './pass-shaders.ts';
import {
  BUCKET_COUNT,
  CHUNK_MASK_U32S,
  COUNTERS_U32S,
  CULL_CONFIG_BYTES,
  CULL_TILE_STRIDE_BYTES,
  createTreePackedPoolBuffer,
  DRAW_BUCKET_BYTES,
  GPU_BUF_COPY_DST,
  GPU_BUF_COPY_SRC,
  GPU_BUF_INDEX,
  GPU_BUF_INDIRECT,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  IMPOSTOR_QUAD_INDICES,
  INDIRECT_ARGS_BYTES,
  MAX_CHUNKS,
  MAX_CULL_TILES,
  MAX_VISIBLE_IMPOSTOR,
  MAX_VISIBLE_MESH,
  reportTreeMemory,
  TREE_PARAMS_BYTES,
  type TreeGpuHandles,
  VARIANT_TABLE_BYTES,
  VISIBLE_AUX_BYTES,
  VISIBLE_TREE_BYTES,
} from './pass-shared.ts';
import { TreeShadowCaster, type TreeShadowSources } from './shadow-caster.ts';

interface InitTreeGpuParams {
  device: GPUDevice;
  gpu: TreeGpuHandles;
  ringKey: RingKey;
  poolClient: TileJobClient | null;
  poolCapacity: number;
  bucketStrideBytes: number;
  speciesPaletteData: Float32Array;
  speciesFrondMetaData: Float32Array;
  isCurrentGen: () => boolean;
  syncForShadow: (ctx: FrameContext) => TreeShadowSources | null;
  onReady: () => void;
}

/** Allocates all GPU buffers/layouts, `ImpostorAtlas`, `TreeShadowCaster`, and async compute/render pipelines. */
export async function initTreeGpuResources(params: InitTreeGpuParams): Promise<void> {
  const {
    device,
    gpu,
    ringKey,
    poolClient,
    poolCapacity,
    bucketStrideBytes,
    speciesPaletteData,
    speciesFrondMetaData,
    isCurrentGen,
    syncForShadow,
    onReady,
  } = params;

  gpu.speciesPaletteBuffer = device.createBuffer({
    label: 'trees species palette',
    size: SPECIES_PALETTE_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(
    gpu.speciesPaletteBuffer,
    0,
    speciesPaletteData.buffer,
    speciesPaletteData.byteOffset,
    speciesPaletteData.byteLength,
  );
  gpu.speciesFrondMetaBuffer = device.createBuffer({
    label: 'trees frond meta',
    size: SPECIES_FROND_META_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(
    gpu.speciesFrondMetaBuffer,
    0,
    speciesFrondMetaData.buffer,
    speciesFrondMetaData.byteOffset,
    speciesFrondMetaData.byteLength,
  );
  gpu.frondCards = createFrondCardLibrary(device);

  gpu.meshes = new TreeMeshCache(device, poolClient, ringKey);
  createTreePackedPoolBuffer(device, gpu, poolCapacity);

  gpu.cullConfigBuffer = device.createBuffer({
    label: 'trees cull config',
    size: CULL_CONFIG_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  gpu.variantTableBuffer = device.createBuffer({
    label: 'trees variant table',
    size: VARIANT_TABLE_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  gpu.cullTilesBuffer = device.createBuffer({
    label: 'trees cull tiles',
    size: MAX_CULL_TILES * CULL_TILE_STRIDE_BYTES,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
  });
  gpu.chunksBuffer = device.createBuffer({
    label: 'trees cull chunks',
    size: MAX_CHUNKS * 4,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
  });
  gpu.countersBuffer = device.createBuffer({
    label: 'trees counters',
    size: (COUNTERS_U32S + CHUNK_MASK_U32S) * 4,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_SRC,
  });
  const fbHiZ = createFallbackHiZTexture(device);
  gpu.fallbackHiZTex = fbHiZ.texture;
  gpu.fallbackHiZView = fbHiZ.view;
  gpu.indirectArgsBuffer = device.createBuffer({
    label: 'trees indirect args',
    size: INDIRECT_ARGS_BYTES,
    usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT,
  });
  gpu.impostorIndexBuffer = device.createBuffer({
    label: 'trees impostor quad indices',
    size: IMPOSTOR_QUAD_INDICES.byteLength,
    usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
  });
  device.queue.writeBuffer(gpu.impostorIndexBuffer, 0, IMPOSTOR_QUAD_INDICES);
  gpu.visibleInstancesBuffer = device.createBuffer({
    label: 'trees visible instances',
    size: (MAX_VISIBLE_MESH + MAX_VISIBLE_IMPOSTOR) * VISIBLE_TREE_BYTES,
    usage: GPU_BUF_STORAGE,
  });
  gpu.visibleAuxBuffer = device.createBuffer({
    label: 'trees visible aux',
    size: VISIBLE_AUX_BYTES,
    usage: GPU_BUF_STORAGE,
  });
  gpu.treeParamsBuffer = device.createBuffer({
    label: 'trees params',
    size: TREE_PARAMS_BYTES,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  gpu.bucketUniformBuffer = device.createBuffer({
    label: 'trees draw buckets',
    size: BUCKET_COUNT * bucketStrideBytes,
    usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
  });
  gpu.sampler = device.createSampler({
    label: 'trees impostor linear',
    addressModeU: 'clamp-to-edge',
    addressModeV: 'clamp-to-edge',
    magFilter: 'linear',
    minFilter: 'linear',
  });

  gpu.cullBgl = createTreeCullBindGroupLayout(device);
  gpu.bucketBgl = device.createBindGroupLayout({
    label: 'trees draw bucket',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform', hasDynamicOffset: true, minBindingSize: DRAW_BUCKET_BYTES },
      },
    ],
  });
  gpu.bucketBindGroup = device.createBindGroup({
    label: 'trees draw buckets',
    layout: gpu.bucketBgl,
    entries: [
      {
        binding: 0,
        resource: { buffer: gpu.bucketUniformBuffer, offset: 0, size: DRAW_BUCKET_BYTES },
      },
    ],
  });
  gpu.meshBgl = createTreeMeshBindGroupLayout(device);
  gpu.impostorBgl = device.createBindGroupLayout({
    label: 'trees impostor',
    entries: [
      {
        binding: 0,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      { binding: 3, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 4,
        visibility: GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      {
        binding: 5,
        visibility: GPU_STAGE_FRAGMENT,
        texture: { sampleType: 'float', viewDimension: '2d-array' },
      },
      { binding: 6, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 7, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      {
        binding: 8,
        visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
        buffer: { type: 'uniform' },
      },
    ],
  });

  const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  const cullLayout = device.createPipelineLayout({ bindGroupLayouts: [gpu.cullBgl] });

  gpu.shadows?.release();
  const shadows = ShadowResources.acquire(device);
  gpu.shadows = shadows;
  const prevAmbient = gpu.ambient;
  const ambient = AmbientResources.acquire(device);
  gpu.ambient = ambient;
  prevAmbient?.release();
  const meshPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.meshBgl, gpu.bucketBgl, shadows.layout, ambient.layout],
  });
  const meshPrepassPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.meshBgl, gpu.bucketBgl],
  });
  const meshVertexBuffers: GPUVertexBufferLayout[] = [
    {
      arrayStride: TREE_VERTEX_STRIDE_BYTES,
      attributes: [
        { shaderLocation: 0, offset: 0, format: 'float32x3' },
        { shaderLocation: 1, offset: 12, format: 'float32x3' },
        { shaderLocation: 2, offset: 24, format: 'float32x2' },
      ],
    },
  ];

  const impostorPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.impostorBgl, gpu.bucketBgl, shadows.layout, ambient.layout],
  });
  const impostorPrepassPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [gpu.impostorBgl, gpu.bucketBgl],
  });
  const prepassTargets: GPUColorTargetState[] = [
    { format: RENDER_TARGETS.normalRoughness.format },
    { format: RENDER_TARGETS.motion.format },
  ];
  const meshPrimitive: GPUPrimitiveState = {
    topology: 'triangle-list',
    cullMode: 'back',
    frontFace: 'cw',
  };
  const impostorPrimitive: GPUPrimitiveState = {
    topology: 'triangle-list',
    cullMode: 'none',
  };
  const depthGreater: GPUDepthStencilState = {
    format: SCENE_DEPTH_FORMAT,
    depthWriteEnabled: true,
    depthCompare: 'greater',
  };
  const depthEqual: GPUDepthStencilState = {
    format: SCENE_DEPTH_FORMAT,
    depthWriteEnabled: false,
    depthCompare: 'equal',
  };

  const buildDrawPipelines = (useF16: boolean) => {
    const meshModule = device.createShaderModule({
      label: useF16 ? 'trees mesh.f16' : 'trees mesh',
      code: useF16 ? TREE_MESH_SHADER_F16_WGSL : TREE_MESH_SHADER_WGSL,
    });
    const impostorModule = device.createShaderModule({
      label: useF16 ? 'trees impostor.f16' : 'trees impostor',
      code: useF16 ? TREE_IMPOSTOR_SHADER_F16_WGSL : TREE_IMPOSTOR_SHADER_WGSL,
    });
    const meshVertex: GPUVertexState = {
      module: meshModule,
      entryPoint: 'vs',
      buffers: meshVertexBuffers,
    };
    const meshPrepassVertex: GPUVertexState = {
      module: meshModule,
      entryPoint: 'vsPrepass',
      buffers: meshVertexBuffers,
    };
    return Promise.all([
      device.createRenderPipelineAsync({
        label: 'trees mesh opaque',
        layout: meshPipelineLayout,
        vertex: meshVertex,
        fragment: {
          module: meshModule,
          entryPoint: 'fsOpaque',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: meshPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees mesh fade',
        layout: meshPipelineLayout,
        vertex: meshVertex,
        fragment: {
          module: meshModule,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: meshPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees impostor',
        layout: impostorPipelineLayout,
        vertex: { module: impostorModule, entryPoint: 'vs' },
        fragment: {
          module: impostorModule,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: impostorPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees mesh opaque equal',
        layout: meshPipelineLayout,
        vertex: meshVertex,
        fragment: {
          module: meshModule,
          entryPoint: 'fsOpaque',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: meshPrimitive,
        depthStencil: depthEqual,
      }),
      device.createRenderPipelineAsync({
        label: 'trees impostor equal',
        layout: impostorPipelineLayout,
        vertex: { module: impostorModule, entryPoint: 'vs' },
        fragment: {
          module: impostorModule,
          entryPoint: 'fsEqual',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        },
        primitive: impostorPrimitive,
        depthStencil: depthEqual,
      }),
      device.createRenderPipelineAsync({
        label: 'trees mesh opaque prepass',
        layout: meshPrepassPipelineLayout,
        vertex: meshPrepassVertex,
        fragment: {
          module: meshModule,
          entryPoint: 'fsPrepassOpaque',
          targets: prepassTargets,
        },
        primitive: meshPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees mesh fade prepass',
        layout: meshPrepassPipelineLayout,
        vertex: meshPrepassVertex,
        fragment: {
          module: meshModule,
          entryPoint: 'fsPrepassFade',
          targets: prepassTargets,
        },
        primitive: meshPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees impostor prepass',
        layout: impostorPrepassPipelineLayout,
        vertex: { module: impostorModule, entryPoint: 'vsPrepass' },
        fragment: {
          module: impostorModule,
          entryPoint: 'fsPrepass',
          targets: prepassTargets,
        },
        primitive: impostorPrimitive,
        depthStencil: depthGreater,
      }),
      device.createRenderPipelineAsync({
        label: 'trees impostor prepass far',
        layout: impostorPrepassPipelineLayout,
        vertex: { module: impostorModule, entryPoint: 'vsPrepass' },
        fragment: {
          module: impostorModule,
          entryPoint: 'fsPrepass',
          targets: prepassTargets,
          constants: { IMP_ALLOW_CLOSE_NORMAL: 0 },
        },
        primitive: impostorPrimitive,
        depthStencil: depthGreater,
      }),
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

  const impostorsPromise = ImpostorAtlas.create(device, gpu.speciesPaletteBuffer).then(
    (impostors) => {
      if (!isCurrentGen()) {
        impostors.destroy();
        return null;
      }
      gpu.impostors = impostors;
      return impostors;
    },
  );
  const shadowCasterPromise = TreeShadowCaster.create(device, {
    syncForShadow,
  }).then((shadowCaster) => {
    if (!isCurrentGen()) {
      shadowCaster.destroy();
      return null;
    }
    gpu.shadowCaster = shadowCaster;
    return shadowCaster;
  });

  const buildCullPipelines = (useF16: boolean) => {
    const cullModule = device.createShaderModule({
      label: useF16 ? 'trees cull.f16' : 'trees cull',
      code: useF16 ? TREE_CULL_SHADER_F16_WGSL : TREE_CULL_SHADER_WGSL,
    });
    return Promise.all([
      device.createComputePipelineAsync({
        label: 'trees cull clear',
        layout: cullLayout,
        compute: { module: cullModule, entryPoint: 'csClear' },
      }),
      device.createComputePipelineAsync({
        label: 'trees cull count',
        layout: cullLayout,
        compute: { module: cullModule, entryPoint: 'csCount' },
      }),
      device.createComputePipelineAsync({
        label: 'trees cull prefix',
        layout: cullLayout,
        compute: { module: cullModule, entryPoint: 'csPrefixSum' },
      }),
      device.createComputePipelineAsync({
        label: 'trees cull scatter',
        layout: cullLayout,
        compute: { module: cullModule, entryPoint: 'csScatter' },
      }),
    ]);
  };

  const compileCullPipelines = async (): Promise<{
    usedF16: boolean;
    pipelines: Awaited<ReturnType<typeof buildCullPipelines>>;
  }> => {
    if (!hasF16) {
      return { usedF16: false, pipelines: await buildCullPipelines(false) };
    }
    try {
      return { usedF16: true, pipelines: await buildCullPipelines(true) };
    } catch (err) {
      if (!isCurrentGen()) throw err;
      return { usedF16: false, pipelines: await buildCullPipelines(false) };
    }
  };

  const [impostors, shadowCaster, cullRes, drawRes] = await Promise.all([
    impostorsPromise,
    shadowCasterPromise,
    compileCullPipelines(),
    compileDrawPipelines(),
  ]);

  if (!isCurrentGen() || !impostors || !shadowCaster) return;
  const [clearP, countP, prefixP, scatterP] = cullRes.pipelines;
  const [
    meshOpaqueP,
    meshFadeP,
    impostorP,
    meshOpaqueEqP,
    impostorEqP,
    meshOpaquePreP,
    meshFadePreP,
    impostorPreP,
    impostorPreFarP,
  ] = drawRes.pipelines;
  gpu.clearPipeline = clearP;
  gpu.countPipeline = countP;
  gpu.prefixPipeline = prefixP;
  gpu.scatterPipeline = scatterP;
  gpu.meshOpaquePipeline = meshOpaqueP;
  gpu.meshFadePipeline = meshFadeP;
  gpu.impostorPipeline = impostorP;
  gpu.meshOpaqueEqualPipeline = meshOpaqueEqP;
  gpu.impostorEqualPipeline = impostorEqP;
  gpu.meshOpaquePrepassPipeline = meshOpaquePreP;
  gpu.meshFadePrepassPipeline = meshFadePreP;
  gpu.impostorPrepassPipeline = impostorPreP;
  gpu.impostorPrepassFarPipeline = impostorPreFarP;
  gpu.usingF16 = drawRes.usedF16;
  gpu.cullUsingF16 = cullRes.usedF16;
  if (gpu.shadowCaster) {
    gpu.unregisterShadowCaster = registerShadowCaster(device, gpu.shadowCaster);
  }
  onReady();
  reportTreeMemory(poolCapacity, gpu.meshes, gpu.impostors);
}
