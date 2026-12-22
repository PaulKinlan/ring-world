// WebGPU bind-group layouts, async base march/reproject/composite pipeline compilation, and core resource initialization.

import { QUALITY_TIERS, type RingSpec } from '@arcward/core';
import { HIFI_ATMOS_UNIFORM_BYTES } from '../atmosphere-hifi/uniforms.ts';
import { featureLevelOf } from '../device/device.ts';
import { deviceHasSubgroups } from '../device/subgroups.ts';
import { READ_ONLY_DEPTH_STENCIL } from '../frame/hifi-hooks.ts';
import { adaptSceneDepthWgsl, sceneDepthLayoutEntry } from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { CloudNoise } from './noise.ts';
import { CLOUD_COMPOSITE_F16_WGSL, CLOUD_COMPOSITE_WGSL } from './pass-shader-composite.ts';
import { CLOUD_MARCH_F16_WGSL, CLOUD_MARCH_WGSL } from './pass-shader-march.ts';
import {
  CLOUD_REPROJECT_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_F16_WGSL,
  CLOUD_REPROJECT_SUBGROUP_WGSL,
  CLOUD_REPROJECT_WGSL,
} from './pass-shader-reproject.ts';
import {
  type CloudRuntimeState,
  GPU_BUF_COPY_DST,
  GPU_BUF_INDIRECT,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_BUF_VERTEX,
  GPU_STAGE_COMPUTE,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  GPU_TEX_BINDING,
  HIFI_SKYLIGHT_BYTES,
  PASS_UNIFORM_BYTES,
} from './pass-shared.ts';
import { CloudShadowMap } from './shadowmap.ts';

/** Compiles march/reproject/composite pipelines and allocates persistent device resources on `state`. */
export async function initCloudGpuResources(
  state: CloudRuntimeState,
  device: GPUDevice,
  ring: RingSpec,
  gen: number,
): Promise<void> {
  const marchLayout = device.createBindGroupLayout({
    label: 'clouds march layout',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      sceneDepthLayoutEntry(device, 2, GPU_STAGE_COMPUTE),
      { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
      { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 6, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      { binding: 7, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      {
        binding: 8,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
      },
      {
        binding: 9,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
      },
    ],
  });
  const reprojLayout = device.createBindGroupLayout({
    label: 'clouds reproject layout',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 6, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
      {
        binding: 7,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
      },
      {
        binding: 8,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'rgba16float', viewDimension: '2d' },
      },
      { binding: 9, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 10, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      { binding: 11, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
    ],
  });
  const compLayout = device.createBindGroupLayout({
    label: 'clouds composite layout',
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
      sceneDepthLayoutEntry(device, 2, GPU_STAGE_FRAGMENT),
      { binding: 3, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
      { binding: 4, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
      { binding: 5, visibility: GPU_STAGE_FRAGMENT, texture: { viewDimension: '2d' } },
      { binding: 6, visibility: GPU_STAGE_FRAGMENT, sampler: { type: 'filtering' } },
      { binding: 7, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
    ],
  });
  const atmoLayout = device.createBindGroupLayout({
    label: 'clouds hifi atmosphere layout',
    entries: [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '2d' } },
      { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { viewDimension: '3d' } },
      { binding: 5, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
    ],
  });

  const marchPipeLayout = device.createPipelineLayout({
    bindGroupLayouts: [marchLayout, atmoLayout],
  });
  const compPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [compLayout] });
  const reprojPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [reprojLayout] });

  const laptopTier = QUALITY_TIERS.laptop;
  const heroTier = QUALITY_TIERS.hero;
  const compileVariantPipelines = async (
    f16: boolean,
  ): Promise<{
    marchMod: GPUShaderModule;
    compMod: GPUShaderModule;
    laptopPipe: GPUComputePipeline;
    heroPipe: GPUComputePipeline;
    compPipe: GPURenderPipeline;
    compPipeReadOnly: GPURenderPipeline;
  }> => {
    const marchMod = device.createShaderModule({
      label: f16 ? 'clouds march (f16)' : 'clouds march',
      code: adaptSceneDepthWgsl(
        f16 ? CLOUD_MARCH_F16_WGSL : CLOUD_MARCH_WGSL,
        featureLevelOf(device),
        ['depthTex'],
      ),
    });
    const compMod = device.createShaderModule({
      label: f16 ? 'clouds composite (f16)' : 'clouds composite',
      code: adaptSceneDepthWgsl(
        f16 ? CLOUD_COMPOSITE_F16_WGSL : CLOUD_COMPOSITE_WGSL,
        featureLevelOf(device),
        ['depthTex'],
      ),
    });
    const compPipeDesc: GPURenderPipelineDescriptor = {
      label: 'clouds composite',
      layout: compPipeLayout,
      vertex: {
        module: compMod,
        entryPoint: 'vs',
        buffers: [
          {
            arrayStride: 4,
            stepMode: 'instance',
            attributes: [{ shaderLocation: 0, offset: 0, format: 'uint32' }],
          },
        ],
      },
      fragment: {
        module: compMod,
        entryPoint: 'fs',
        constants: { CLOUD_SHADOW_OVERLAY: 0 },
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'src-alpha', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-strip' },
    };
    const [laptopPipe, heroPipe, compPipe, compPipeReadOnly] = await Promise.all([
      device.createComputePipelineAsync({
        label: 'clouds march laptop',
        layout: marchPipeLayout,
        compute: {
          module: marchMod,
          entryPoint: 'main',
          constants: {
            CLOUD_STEPS: laptopTier.cloudSteps,
            CLOUD_LIGHT_STEPS: laptopTier.cloudLightSteps,
            CLOUD_DETAIL_LIGHT_STEPS: 1,
            CLOUD_MAX_EMPTY_STRIDE: 2,
            CLOUD_USE_SUN: 1,
            CLOUD_USE_DETAIL: 1,
            CLOUD_USE_FAR_DISSOLVE: 1,
          },
        },
      }),
      device.createComputePipelineAsync({
        label: 'clouds march hero',
        layout: marchPipeLayout,
        compute: {
          module: marchMod,
          entryPoint: 'main',
          constants: {
            CLOUD_STEPS: heroTier.cloudSteps,
            CLOUD_LIGHT_STEPS: heroTier.cloudLightSteps,
            CLOUD_DETAIL_LIGHT_STEPS: 2,
            CLOUD_MAX_EMPTY_STRIDE: 4,
            CLOUD_USE_SUN: 1,
            CLOUD_USE_DETAIL: 1,
            CLOUD_USE_FAR_DISSOLVE: 1,
          },
        },
      }),
      device.createRenderPipelineAsync(compPipeDesc),
      device.createRenderPipelineAsync({
        ...compPipeDesc,
        label: 'clouds composite (ro-depth)',
        depthStencil: READ_ONLY_DEPTH_STENCIL,
      }),
    ]);
    return { marchMod, compMod, laptopPipe, heroPipe, compPipe, compPipeReadOnly };
  };

  const wantsF16 = device.features?.has('shader-f16') === true;
  const wantsSubgroupReproj = deviceHasSubgroups(device);
  const compileReprojPipeline = async (
    f16: boolean,
  ): Promise<{
    usedSubgroups: boolean;
    usedF16: boolean;
    pipeline: GPUComputePipeline;
  }> => {
    const build = (useSubgroups: boolean, useHalf: boolean) => {
      const labelBase = useSubgroups ? 'clouds reproject.subgroups' : 'clouds reproject';
      const label = useHalf ? `${labelBase} (f16)` : labelBase;
      const code = useSubgroups
        ? useHalf
          ? CLOUD_REPROJECT_SUBGROUP_F16_WGSL
          : CLOUD_REPROJECT_SUBGROUP_WGSL
        : useHalf
          ? CLOUD_REPROJECT_F16_WGSL
          : CLOUD_REPROJECT_WGSL;
      const mod = device.createShaderModule({ label, code });
      return device.createComputePipelineAsync({
        label,
        layout: reprojPipeLayout,
        compute: { module: mod, entryPoint: 'main' },
      });
    };
    if (wantsSubgroupReproj) {
      if (f16) {
        try {
          return { usedSubgroups: true, usedF16: true, pipeline: await build(true, true) };
        } catch (err) {
          if (gen !== state.initGen) throw err;
        }
      }
      try {
        return { usedSubgroups: true, usedF16: false, pipeline: await build(true, false) };
      } catch (err) {
        if (gen !== state.initGen) throw err;
      }
    }
    if (f16) {
      try {
        return { usedSubgroups: false, usedF16: true, pipeline: await build(false, true) };
      } catch (err) {
        if (gen !== state.initGen) throw err;
      }
    }
    return { usedSubgroups: false, usedF16: false, pipeline: await build(false, false) };
  };

  const reprojPipePromise = compileReprojPipeline(wantsF16);
  let useF16 = wantsF16;
  let compiled: Awaited<ReturnType<typeof compileVariantPipelines>>;
  try {
    compiled = await compileVariantPipelines(useF16);
  } catch (err) {
    if (!useF16) {
      void reprojPipePromise.catch(() => {});
      throw err;
    }
    useF16 = false;
    compiled = await compileVariantPipelines(false);
  }
  const reprojRes = await reprojPipePromise;
  const reprojPipe = reprojRes.pipeline;
  const { marchMod, compMod, laptopPipe, heroPipe, compPipe, compPipeReadOnly } = compiled;
  if (gen !== state.initGen) return;

  const noise = new CloudNoise(device, state.opts.noise);
  let shadows: ShadowResources | null = null;
  let shadow: CloudShadowMap | null = null;
  let uniformBuffer: GPUBuffer | null = null;
  let indirectArgsBuf: GPUBuffer | null = null;
  let fullQuadInstanceBuf: GPUBuffer | null = null;
  let fallbackAtmoParams: GPUBuffer | null = null;
  let fallbackSkyLight: GPUBuffer | null = null;
  let fallbackTex2d: GPUTexture | null = null;
  let fallbackTex3d: GPUTexture | null = null;
  let atmoFallbackBg: GPUBindGroup;
  try {
    shadows = ShadowResources.acquire(device);
    shadow = new CloudShadowMap(device, {
      extentM: state.opts.shadowExtentM,
      size: state.opts.shadowSize,
    });
    uniformBuffer = device.createBuffer({
      label: 'clouds pass uniforms',
      size: PASS_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    indirectArgsBuf = device.createBuffer({
      label: 'clouds composite indirect args',
      size: 16,
      usage: GPU_BUF_STORAGE | GPU_BUF_INDIRECT | GPU_BUF_COPY_DST,
    });
    device.queue.writeBuffer(indirectArgsBuf, 0, new Uint32Array([4, 0, 0, 0]));
    fullQuadInstanceBuf = device.createBuffer({
      label: 'clouds full quad instance',
      size: 4,
      usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
    });
    device.queue.writeBuffer(fullQuadInstanceBuf, 0, new Uint32Array([0xffff_ffff]));
    fallbackAtmoParams = device.createBuffer({
      label: 'clouds hifi atmos fallback params',
      size: HIFI_ATMOS_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM,
    });
    fallbackSkyLight = device.createBuffer({
      label: 'clouds hifi skylight fallback',
      size: HIFI_SKYLIGHT_BYTES,
      usage: GPU_BUF_UNIFORM,
    });
    fallbackTex2d = device.createTexture({
      label: 'clouds hifi fallback 2d',
      size: { width: 1, height: 1 },
      format: 'rgba16float',
      usage: GPU_TEX_BINDING,
    });
    fallbackTex3d = device.createTexture({
      label: 'clouds hifi fallback 3d',
      dimension: '3d',
      size: { width: 1, height: 1, depthOrArrayLayers: 1 },
      format: 'rgba16float',
      usage: GPU_TEX_BINDING,
    });
    const fallback2dView = fallbackTex2d.createView();
    atmoFallbackBg = device.createBindGroup({
      label: 'clouds hifi atmosphere fallback bg',
      layout: atmoLayout,
      entries: [
        { binding: 0, resource: { buffer: fallbackAtmoParams } },
        { binding: 1, resource: { buffer: fallbackSkyLight } },
        { binding: 2, resource: fallback2dView },
        { binding: 3, resource: fallback2dView },
        { binding: 4, resource: fallbackTex3d.createView({ dimension: '3d' }) },
        { binding: 5, resource: noise.clampSampler },
      ],
    });
  } catch (err) {
    fallbackTex3d?.destroy();
    fallbackTex2d?.destroy();
    fallbackSkyLight?.destroy();
    fallbackAtmoParams?.destroy();
    fullQuadInstanceBuf?.destroy();
    indirectArgsBuf?.destroy();
    uniformBuffer?.destroy();
    shadow?.destroy();
    shadows?.release();
    noise.destroy();
    throw err;
  }

  state.device = device;
  state.ring = ring;
  state.shadows = shadows;
  state.noise = noise;
  state.shadow = shadow;
  state.uniformBuffer = uniformBuffer;
  state.indirectArgsBuf = indirectArgsBuf;
  state.fullQuadInstanceBuf = fullQuadInstanceBuf;
  state.marchLayout = marchLayout;
  state.reprojLayout = reprojLayout;
  state.compLayout = compLayout;
  state.atmoLayout = atmoLayout;
  state.marchPipeLayout = marchPipeLayout;
  state.compPipeLayout = compPipeLayout;
  state.marchMod = marchMod;
  state.compMod = compMod;
  state.usingF16 = useF16;
  state.usingF16Reproj = reprojRes.usedF16;
  state.usingSubgroupReproj = reprojRes.usedSubgroups;
  state.lastUploadedBytes = 0;
  state.hasUploadedUniforms = false;
  state.fallbackAtmoParams = fallbackAtmoParams;
  state.fallbackSkyLight = fallbackSkyLight;
  state.fallbackTex2d = fallbackTex2d;
  state.fallbackTex3d = fallbackTex3d;
  state.atmoFallbackBg = atmoFallbackBg;
  state.marchPipes = { laptop: laptopPipe, hero: heroPipe };
  state.marchSpecPipes[7] = laptopPipe;
  state.marchSpecPipes[23] = heroPipe;
  state.marchSpecPendingMask.fill(0);
  state.marchSpecFailedMask.fill(0);
  state.reprojPipe = reprojPipe;
  state.compPipe = compPipe;
  state.compPipeReadOnly = compPipeReadOnly;
  state.compPipeOverlay = null;
  state.compPipeReadOnlyOverlay = null;
  state.compOverlayPendingMask = 0;
  state.compOverlayFailedMask = 0;
  state.hasPreparedFrameInputs = false;
  state.lastShadowCleared = false;
  state.preparedShadowSeq = -1;
  state.preparedShadowCpuMs = 0;
  state.preparedCompSeq = -1;
  state.preparedCompCpuMs = 0;
  state.preparedCompActive = false;
  state.preparedActive = false;
  state.resetNext = true;
  state.hasPrevCam = false;
}
