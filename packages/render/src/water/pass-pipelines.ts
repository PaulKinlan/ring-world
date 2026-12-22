// GPU pipeline initialization, specialized variant caching, and bind-group management for WaterPass.
import { QUALITY_LEVEL_OF, type Quality, RENDER_TARGETS, TILE_QUADS } from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import { createSharedColorPipelines } from '../frame/hifi-hooks.ts';
import { adaptSceneDepthWgsl } from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_BYTES,
} from '../terrain/mesh.ts';
import type { WaterMotionReactiveHelper } from './motion-reactive.ts';
import {
  GPU_BUF_COPY_DST,
  GPU_BUF_INDEX,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_BUF_VERTEX,
  GPU_TEX_BINDING,
  GPU_TEX_COPY_DST,
  INSTANCE_BYTES,
  MAX_WATER_DRAW_TILES,
  UNDERWATER_PARAMS_BYTES,
  WATER_PARAMS_BYTES,
  type WaterBatchCounts,
  type WaterGpuResources,
} from './pass-shared.ts';
import {
  COARSE_WATER_GRID_STEP,
  createWaterIndexBuffer,
  createWaterLayouts,
  FAR_COARSE_WATER_GRID_STEP,
  PREPASS_MID_WATER_GRID_STEP,
  UNDERWATER_FOG_WGSL,
  WATER_SHADER_F16_WGSL,
  WATER_SHADER_WGSL,
} from './shaders.ts';
import { createFallbackSkyArchProbe } from './synthetic.ts';
import { createWaterRippleTexture, GpuWaterTileCache, waterCacheCapacity } from './tiles.ts';

/** Compiles water lit/prepass/underwater pipelines and allocates GPU grid/uniform/tile resources. */
export async function initWaterGpuResources(
  device: GPUDevice,
  res: WaterGpuResources,
  quality: Quality,
  capacityOverride: number | undefined,
  initHasEmissive: boolean,
  motionReactive: WaterMotionReactiveHelper,
  isStale: () => boolean,
  onCommitStart: () => void,
  onCommitError: () => void,
): Promise<boolean> {
  const { layout, depthLayout, underwaterLayout } = createWaterLayouts(device);

  const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
  const waterCode = hasF16 ? WATER_SHADER_F16_WGSL : WATER_SHADER_WGSL;
  const level = featureLevelOf(device);
  const waterMod = device.createShaderModule({
    label: 'water',
    code: adaptSceneDepthWgsl(waterCode, level, ['sceneDepthTex']),
  });
  const uwMod = device.createShaderModule({
    label: 'water.underwater',
    code: adaptSceneDepthWgsl(UNDERWATER_FOG_WGSL, level, ['depthTex']),
  });
  const prepassPipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
  const litPipelineLayout = device.createPipelineLayout({
    bindGroupLayouts: [layout, depthLayout],
  });
  const vertexState: GPUVertexState = {
    module: waterMod,
    entryPoint: 'vs',
    buffers: [
      {
        arrayStride: GRID_VERTEX_STRIDE_BYTES,
        attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
      },
    ],
  };
  const primitive: GPUPrimitiveState = {
    topology: 'triangle-list',
    cullMode: 'none', // Visible from slightly underneath before submersion clips across the surface.
    frontFace: 'cw',
  };

  const initIsHero = QUALITY_LEVEL_OF[quality] === 'hero';
  const initKey =
    256 |
    (initIsHero ? 128 : 0) |
    (initHasEmissive ? 64 : 0) |
    (initIsHero ? 32 : 0) |
    (initIsHero ? 16 : 0) |
    8 |
    4 |
    2 |
    1;

  const litFragmentBase: GPUFragmentState = {
    module: waterMod,
    entryPoint: 'fs',
    targets: [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: {
            srcFactor: 'src-alpha',
            dstFactor: 'one-minus-src-alpha',
            operation: 'add',
          },
          alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
        },
      },
    ],
  };
  const litDescTemplate: GPURenderPipelineDescriptor = {
    label: 'water.lit',
    layout: litPipelineLayout,
    vertex: vertexState,
    fragment: litFragmentBase,
    primitive,
  };
  const litReadOnlyDepthDescTemplate: GPURenderPipelineDescriptor = {
    ...litDescTemplate,
    label: 'water.lit.readOnlyDepth',
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater',
    },
  };
  const initLitConstants = {
    W_IS_HERO: initIsHero ? 1 : 0,
    W_HAS_EMISSIVE: initHasEmissive ? 1 : 0,
    W_HAS_SCENE_COPY: initIsHero ? 1 : 0,
    W_HAS_REFL: initIsHero ? 1 : 0,
    W_CAN_FLY: 1,
    W_HAS_MICRO: 1,
    W_HAS_ONEILL_LIT: 1,
    W_HAS_FAR_LIT: 1,
    W_HAS_ICE: 1,
  };
  const litDesc: GPURenderPipelineDescriptor = {
    ...litDescTemplate,
    vertex: { ...vertexState, constants: { W_IS_HERO: initIsHero ? 1 : 0, W_HAS_ICE: 1 } },
    fragment: {
      ...litFragmentBase,
      constants: { ...initLitConstants, W_HW_DEPTH: 0 },
    },
  };
  const litReadOnlyDepthDesc: GPURenderPipelineDescriptor = {
    ...litReadOnlyDepthDescTemplate,
    vertex: { ...vertexState, constants: { W_IS_HERO: initIsHero ? 1 : 0, W_HAS_ICE: 1 } },
    fragment: {
      ...litFragmentBase,
      constants: { ...initLitConstants, W_HW_DEPTH: 1 },
    },
  };
  const prepassFragmentBase: GPUFragmentState = {
    module: waterMod,
    entryPoint: 'fsPrepass',
    targets: [
      { format: RENDER_TARGETS.waterDepth.format },
      { format: RENDER_TARGETS.waterSurface.format },
    ],
  };
  const prepassDescTemplate: GPURenderPipelineDescriptor = {
    label: 'water.prepass',
    layout: prepassPipelineLayout,
    vertex: {
      ...vertexState,
      entryPoint: 'vsPrepass',
      constants: { W_IS_HERO: 1, W_HAS_ICE: 1 },
    },
    fragment: prepassFragmentBase,
    primitive: {
      topology: 'triangle-list',
      cullMode: 'back',
      frontFace: 'cw',
    },
    depthStencil: {
      format: SCENE_DEPTH_FORMAT,
      depthWriteEnabled: false,
      depthCompare: 'greater',
    },
  };
  const prepassDesc: GPURenderPipelineDescriptor = {
    ...prepassDescTemplate,
    fragment: {
      ...prepassFragmentBase,
      constants: {
        W_CAN_FLY: 1,
        W_HAS_MICRO: 1,
        W_HAS_ONEILL_PREPASS: 1,
        W_HAS_FAR_PREPASS: 1,
        W_PREPASS_DISCARD: 1,
        W_HAS_ICE: 1,
      },
    },
  };
  const uwDesc: GPURenderPipelineDescriptor = {
    label: 'water.underwater',
    layout: device.createPipelineLayout({ bindGroupLayouts: [underwaterLayout] }),
    vertex: { module: uwMod, entryPoint: 'vs' },
    fragment: {
      module: uwMod,
      entryPoint: 'fs',
      targets: [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: {
              srcFactor: 'src-alpha',
              dstFactor: 'one-minus-src-alpha',
              operation: 'add',
            },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        },
      ],
    },
    primitive: { topology: 'triangle-list' },
  };

  const [pipeline, readOnlyDepthPipeline, prepassPipeline, uwPipes] =
    typeof device.createRenderPipelineAsync === 'function'
      ? await Promise.all([
          device.createRenderPipelineAsync(litDesc),
          device.createRenderPipelineAsync(litReadOnlyDepthDesc),
          device.createRenderPipelineAsync(prepassDesc),
          createSharedColorPipelines(device, uwDesc, isStale, true),
        ])
      : [
          device.createRenderPipeline(litDesc),
          device.createRenderPipeline(litReadOnlyDepthDesc),
          device.createRenderPipeline(prepassDesc),
          await createSharedColorPipelines(device, uwDesc, isStale),
        ];
  if (!uwPipes || isStale()) return false;

  try {
    onCommitStart();
    res.layout = layout;
    res.depthLayout = depthLayout;
    res.underwaterLayout = underwaterLayout;
    const maxLayers = device.limits?.maxTextureArrayLayers ?? 256;
    const cap =
      capacityOverride !== undefined
        ? Math.max(
            1,
            Math.min(
              capacityOverride,
              Number.isFinite(maxLayers) ? Math.max(1, Math.floor(maxLayers)) : capacityOverride,
            ),
          )
        : waterCacheCapacity(quality, maxLayers);
    res.cache = new GpuWaterTileCache(device, cap);

    // Reuse terrain's shared 65x65 indexed grid mesh so tile spacing and borders stay identical,
    // plus stride-2 (32x32), stride-4 (16x16), and stride-8 (8x8) coarse index buffers (#747, #6177).
    const mesh = buildTerrainGridMesh(TILE_QUADS);
    const idxUsage = GPU_BUF_INDEX | GPU_BUF_COPY_DST;
    res.vertexBuffer = device.createBuffer({
      label: 'water.gridVertices',
      size: mesh.vertices.byteLength,
      usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
    });
    device.queue.writeBuffer(res.vertexBuffer, 0, mesh.vertices);
    const fineIdx = createWaterIndexBuffer(device, 'water.gridIndices', mesh.indices, idxUsage);
    res.indexBuffer = fineIdx.buffer;
    res.indexCount = fineIdx.count;
    const midIdx = createWaterIndexBuffer(
      device,
      'water.gridIndicesPrepassMid',
      buildTerrainCoarseIndices(TILE_QUADS, PREPASS_MID_WATER_GRID_STEP),
      idxUsage,
    );
    res.prepassMidIndexBuffer = midIdx.buffer;
    res.prepassMidIndexCount = midIdx.count;
    const coarseIdx = createWaterIndexBuffer(
      device,
      'water.gridIndicesCoarse',
      buildTerrainCoarseIndices(TILE_QUADS, COARSE_WATER_GRID_STEP),
      idxUsage,
    );
    res.coarseIndexBuffer = coarseIdx.buffer;
    res.coarseIndexCount = coarseIdx.count;
    const farCoarseIdx = createWaterIndexBuffer(
      device,
      'water.gridIndicesFarCoarse',
      buildTerrainCoarseIndices(TILE_QUADS, FAR_COARSE_WATER_GRID_STEP),
      idxUsage,
    );
    res.farCoarseIndexBuffer = farCoarseIdx.buffer;
    res.farCoarseIndexCount = farCoarseIdx.count;

    res.instanceBuffer = device.createBuffer({
      label: 'water.instances',
      size: MAX_WATER_DRAW_TILES * INSTANCE_BYTES,
      usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
    });
    res.paramsBuffer = device.createBuffer({
      label: 'water.params',
      size: WATER_PARAMS_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    res.underwaterBuffer = device.createBuffer({
      label: 'water.underwaterParams',
      size: UNDERWATER_PARAMS_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    res.sampler = device.createSampler({
      label: 'water.linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
      mipmapFilter: 'linear',
    });
    res.dummyBlack = device.createTexture({
      label: 'water.dummyBlack',
      size: { width: 1, height: 1 },
      format: 'rgba8unorm',
      usage: GPU_TEX_BINDING | GPU_TEX_COPY_DST,
    });
    device.queue.writeTexture(
      { texture: res.dummyBlack },
      new Uint8Array([0, 0, 0, 0]),
      { bytesPerRow: 4 },
      { width: 1, height: 1 },
    );
    res.dummyBlackView = res.dummyBlack.createView();
    const probe = createFallbackSkyArchProbe(device, false);
    res.fallbackProbe = probe.texture;
    res.fallbackProbeView = probe.view;
    const ripples = createWaterRippleTexture(device);
    res.rippleTex = ripples.texture;
    res.rippleView = ripples.view;
    res.rippleSampler = ripples.sampler;
    res.litPipelines.fill(null);
    res.litReadOnlyDepthPipelines.fill(null);
    res.litPending.fill(0);
    res.litReadOnlyDepthPending.fill(0);
    res.litPipelines[initKey] = pipeline;
    res.litReadOnlyDepthPipelines[initKey] = readOnlyDepthPipeline;
    res.litDescTemplate = litDescTemplate;
    res.litReadOnlyDepthDescTemplate = litReadOnlyDepthDescTemplate;
    res.litVertexBase = vertexState;
    res.litFragmentBase = litFragmentBase;
    res.prepassPipelines.fill(null);
    res.prepassPending.fill(0);
    res.prepassPipelines[62] = prepassPipeline;
    res.prepassDescTemplate = prepassDescTemplate;
    res.prepassFragmentBase = prepassFragmentBase;
    res.pipeline = pipeline;
    res.readOnlyDepthPipeline = readOnlyDepthPipeline;
    res.prepassPipeline = prepassPipeline;
    res.underwaterPipeline = uwPipes.depthless;
    res.underwaterReadOnlyDepthPipeline = uwPipes.readOnlyDepth;
    res.usingF16 = hasF16;
    res.lastUsedF16 = hasF16;
    motionReactive.bindResources(prepassPipelineLayout, waterMod, vertexState, primitive);
    return true;
  } catch (err) {
    onCommitError();
    throw err;
  }
}

function resolvePipelineVariant(
  device: GPUDevice,
  cache: (GPURenderPipeline | null)[],
  pending: Uint8Array,
  key: number,
  fallbackKey: number,
  baseFallback: GPURenderPipeline | null,
  pendingSpecialized: Set<Promise<void>>,
  canCommit: () => boolean,
  makeDesc: () => GPURenderPipelineDescriptor | null,
): GPURenderPipeline | null {
  const cached = cache[key];
  if (cached) return cached;
  const fallback = cache[fallbackKey] ?? baseFallback;
  if (pending[key]) return fallback;
  const desc = makeDesc();
  if (!desc) return fallback;
  if (typeof device.createRenderPipelineAsync === 'function') {
    pending[key] = 1;
    const p = device
      .createRenderPipelineAsync(desc)
      .then(
        (compiled) => {
          pending[key] = 0;
          if (canCommit()) {
            cache[key] = compiled;
          }
        },
        () => {
          pending[key] = 0;
        },
      )
      .finally(() => {
        pendingSpecialized.delete(p);
      });
    pendingSpecialized.add(p);
    return fallback;
  }
  if (typeof device.createRenderPipeline !== 'function') return fallback;
  try {
    const compiled = device.createRenderPipeline(desc);
    cache[key] = compiled;
    return compiled;
  } catch {
    return fallback;
  }
}

/** Resolves or asynchronously compiles a specialized lit water pipeline variant. */
function resolveLitWaterPipeline(
  device: GPUDevice,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  paramsData: Float32Array,
  pendingSpecialized: Set<Promise<void>>,
  canCommit: () => boolean,
  hwDepth: boolean,
  hasIce: boolean,
): GPURenderPipeline | null {
  const em0 = paramsData[12] ?? 0;
  const em1 = paramsData[13] ?? 0;
  const em2 = paramsData[14] ?? 0;
  const isHero = (paramsData[18] ?? 0) > 0.5;
  const hasEmissive = em0 * em0 + em1 * em1 + em2 * em2 > 1e-8;
  const hasSceneCopy = (paramsData[19] ?? 0) > 0.5;
  const hasRefl = (paramsData[23] ?? 0) > 0.5;
  const canFly = counts.preparedCanFly;
  const hasMicro = counts.preparedHasMicro;
  const hasOneill = counts.preparedHasOneill;
  const hasFarFade = counts.preparedHasFarFade;
  const key =
    (hasIce ? 256 : 0) |
    (isHero ? 128 : 0) |
    (hasEmissive ? 64 : 0) |
    (hasSceneCopy ? 32 : 0) |
    (hasRefl ? 16 : 0) |
    (canFly ? 8 : 0) |
    (hasMicro ? 4 : 0) |
    (hasOneill ? 2 : 0) |
    (hasFarFade ? 1 : 0);
  return resolvePipelineVariant(
    device,
    hwDepth ? res.litReadOnlyDepthPipelines : res.litPipelines,
    hwDepth ? res.litReadOnlyDepthPending : res.litPending,
    key,
    key | 271,
    hwDepth ? res.readOnlyDepthPipeline : res.pipeline,
    pendingSpecialized,
    canCommit,
    () => {
      const tpl = hwDepth ? res.litReadOnlyDepthDescTemplate : res.litDescTemplate;
      const vBase = res.litVertexBase;
      const fBase = res.litFragmentBase;
      if (!tpl || !vBase || !fBase) return null;
      return {
        ...tpl,
        vertex: {
          ...vBase,
          entryPoint: 'vs',
          constants: { W_IS_HERO: isHero ? 1 : 0, W_HAS_ICE: hasIce ? 1 : 0 },
        },
        fragment: {
          ...fBase,
          entryPoint: 'fs',
          constants: {
            W_IS_HERO: isHero ? 1 : 0,
            W_HAS_EMISSIVE: hasEmissive ? 1 : 0,
            W_HAS_SCENE_COPY: hasSceneCopy ? 1 : 0,
            W_HAS_REFL: hasRefl ? 1 : 0,
            W_CAN_FLY: canFly ? 1 : 0,
            W_HAS_MICRO: hasMicro ? 1 : 0,
            W_HW_DEPTH: hwDepth ? 1 : 0,
            W_HAS_ONEILL_LIT: hasOneill ? 1 : 0,
            W_HAS_FAR_LIT: hasFarFade ? 1 : 0,
            W_HAS_ICE: hasIce ? 1 : 0,
          },
        },
      };
    },
  );
}

/** Resolves or asynchronously compiles a specialized water prepass pipeline variant. */
export function resolvePrepassWaterPipeline(
  device: GPUDevice,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  pendingSpecialized: Set<Promise<void>>,
  canCommit: () => boolean,
  noDiscard: boolean,
  hasIce: boolean,
): GPURenderPipeline | null {
  const canFly = counts.preparedCanFly;
  const hasMicro = counts.preparedHasMicro;
  const hasOneill = counts.preparedHasOneill;
  const hasFarFade = counts.preparedHasFarFade;
  const key =
    (hasIce ? 32 : 0) |
    (canFly ? 16 : 0) |
    (hasMicro ? 8 : 0) |
    (hasOneill ? 4 : 0) |
    (hasFarFade ? 2 : 0) |
    (noDiscard ? 1 : 0);
  return resolvePipelineVariant(
    device,
    res.prepassPipelines,
    res.prepassPending,
    key,
    62,
    res.prepassPipeline,
    pendingSpecialized,
    canCommit,
    () => {
      const tpl = res.prepassDescTemplate;
      const fBase = res.prepassFragmentBase;
      if (!tpl || !fBase) return null;
      return {
        ...tpl,
        vertex: {
          ...tpl.vertex,
          entryPoint: 'vsPrepass',
          constants: { W_IS_HERO: 1, W_HAS_ICE: hasIce ? 1 : 0 },
        },
        fragment: {
          ...fBase,
          entryPoint: 'fsPrepass',
          constants: {
            W_CAN_FLY: canFly ? 1 : 0,
            W_HAS_MICRO: hasMicro ? 1 : 0,
            W_HAS_ONEILL_PREPASS: hasOneill ? 1 : 0,
            W_HAS_FAR_PREPASS: hasFarFade ? 1 : 0,
            W_PREPASS_DISCARD: noDiscard ? 0 : 1,
            W_HAS_ICE: hasIce ? 1 : 0,
          },
        },
      };
    },
  );
}

/** Resolves both lit pipeline slots (`resolvedLitDepthless`, `resolvedLitReadOnlyDepth`) into `res`. */
export function resolveWaterLitPipelinePair(
  device: GPUDevice,
  res: WaterGpuResources,
  counts: WaterBatchCounts,
  paramsData: Float32Array,
  pendingSpecialized: Set<Promise<void>>,
  canCommit: () => boolean,
  useHwDepth: boolean,
  hasIce: boolean,
  basePipeline: GPURenderPipeline,
): void {
  res.resolvedLitDepthless = !useHwDepth
    ? (resolveLitWaterPipeline(
        device,
        res,
        counts,
        paramsData,
        pendingSpecialized,
        canCommit,
        false,
        hasIce,
      ) ?? basePipeline)
    : basePipeline;
  res.resolvedLitReadOnlyDepth = useHwDepth
    ? (resolveLitWaterPipeline(
        device,
        res,
        counts,
        paramsData,
        pendingSpecialized,
        canCommit,
        true,
        hasIce,
      ) ?? res.readOnlyDepthPipeline)
    : res.readOnlyDepthPipeline;
}
