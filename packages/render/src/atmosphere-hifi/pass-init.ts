// Async GPU resource/pipeline initialization and SkyLight readback helper for AtmosphereHifiPass.
import type { QualityLevel } from '@arcward/core';
import type { FroxelVolumeManager } from './froxel-temporal.ts';
import {
  buildHifiMsShaderWgsl,
  buildHifiSkyViewShaderWgsl,
  buildHifiTransShaderWgsl,
} from './lut-shaders.ts';
import {
  buildHifiFroxelShaderWgsl,
  buildHifiSkyLightShaderWgsl,
  GPU_BUF_COPY_DST,
  GPU_BUF_COPY_SRC,
  GPU_BUF_MAP_READ,
  GPU_BUF_STORAGE,
  GPU_BUF_UNIFORM,
  GPU_MAP_READ,
  GPU_STAGE_COMPUTE,
  GPU_TEX_BINDING,
  GPU_TEX_STORAGE,
  LUT_FORMAT,
  SKYLIGHT_BUFFER_BYTES,
  safeDestroy,
} from './pass-shared.ts';
import { HIFI_ATMOS_QUALITY_SETTINGS, type SkyLightSample } from './tiers.ts';
import { HIFI_ATMOS_UNIFORM_BYTES } from './uniforms.ts';

interface InitHifiPassResult {
  usingF16: boolean;
  paramsBuffer: GPUBuffer;
  skyLightBuffer: GPUBuffer;
  skyLightStaging: GPUBuffer;
  sampler: GPUSampler;
  transTex: GPUTexture;
  transView: GPUTextureView;
  msTex: GPUTexture;
  msView: GPUTextureView;
  skyViewTex: GPUTexture;
  skyViewView: GPUTextureView;
  transPipe: GPUComputePipeline;
  transBG: GPUBindGroup;
  msPipe: GPUComputePipeline;
  msBG: GPUBindGroup;
  skyViewPipe: GPUComputePipeline;
  skyViewBG: GPUBindGroup;
  skyLightPipe: GPUComputePipeline;
  skyLightLayout: GPUBindGroupLayout;
  froxelPipe: GPUComputePipeline;
  froxMod: GPUShaderModule;
  volFroxelPipe: GPUComputePipeline | null;
}

export async function initAtmosphereHifiResources(
  device: GPUDevice,
  activeTier: QualityLevel,
  froxel: FroxelVolumeManager,
  isCurrent: () => boolean,
): Promise<InitHifiPassResult | null> {
  const texUsage = GPU_TEX_BINDING | GPU_TEX_STORAGE;
  const cfg = HIFI_ATMOS_QUALITY_SETTINGS[activeTier];
  const compileCompute = (desc: GPUComputePipelineDescriptor): Promise<GPUComputePipeline> =>
    typeof device.createComputePipelineAsync === 'function'
      ? device.createComputePipelineAsync(desc)
      : Promise.resolve(device.createComputePipeline(desc));

  let paramsBuffer: GPUBuffer | null = null;
  let skyLightBuffer: GPUBuffer | null = null;
  let skyLightStaging: GPUBuffer | null = null;
  let transTex: GPUTexture | null = null;
  let msTex: GPUTexture | null = null;
  let skyViewTex: GPUTexture | null = null;

  try {
    paramsBuffer = device.createBuffer({
      label: 'atmo-hifi uniforms',
      size: HIFI_ATMOS_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    skyLightBuffer = device.createBuffer({
      label: 'atmo-hifi skylight',
      size: SKYLIGHT_BUFFER_BYTES,
      usage: GPU_BUF_STORAGE | GPU_BUF_UNIFORM | GPU_BUF_COPY_SRC,
    });
    skyLightStaging = device.createBuffer({
      label: 'atmo-hifi skylight readback',
      size: SKYLIGHT_BUFFER_BYTES,
      usage: GPU_BUF_MAP_READ | GPU_BUF_COPY_DST,
    });
    const sampler = device.createSampler({
      label: 'atmo-hifi lut sampler',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
      addressModeW: 'clamp-to-edge',
      magFilter: 'linear',
      minFilter: 'linear',
    });

    transTex = device.createTexture({
      label: 'atmo-hifi transmittance lut',
      size: { width: cfg.transmittanceW, height: cfg.transmittanceH },
      format: LUT_FORMAT,
      usage: texUsage,
    });
    const transView = transTex.createView();

    msTex = device.createTexture({
      label: 'atmo-hifi multi-scatter lut',
      size: { width: cfg.msSize, height: cfg.msSize },
      format: LUT_FORMAT,
      usage: texUsage,
    });
    const msView = msTex.createView();

    skyViewTex = device.createTexture({
      label: 'atmo-hifi sky-view lut',
      size: { width: cfg.skyViewW, height: cfg.skyViewH },
      format: LUT_FORMAT,
      usage: texUsage,
    });
    const skyViewView = skyViewTex.createView();

    const froxelBaseLayout = froxel.initResources(device, cfg);

    // 1..5. Bind-group layouts for Transmittance, Multi-Scatter, Sky-View, SkyLight, and Froxel
    const transLayout = device.createBindGroupLayout({
      label: 'atmo-hifi trans',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: LUT_FORMAT },
        },
      ],
    });
    const msLayout = device.createBindGroupLayout({
      label: 'atmo-hifi ms',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
        {
          binding: 3,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: LUT_FORMAT },
        },
      ],
    });
    const svLayout = device.createBindGroupLayout({
      label: 'atmo-hifi skyview',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
        { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
        {
          binding: 4,
          visibility: GPU_STAGE_COMPUTE,
          storageTexture: { access: 'write-only', format: LUT_FORMAT },
        },
      ],
    });
    const skyLightLayout = device.createBindGroupLayout({
      label: 'atmo-hifi skylight',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, sampler: { type: 'filtering' } },
        { binding: 3, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
        { binding: 4, visibility: GPU_STAGE_COMPUTE, texture: { sampleType: 'float' } },
        { binding: 5, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const transPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [transLayout] });
    const msPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [msLayout] });
    const svPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [svLayout] });
    const slPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [skyLightLayout] });
    const froxPipeLayout = device.createPipelineLayout({ bindGroupLayouts: [froxelBaseLayout] });

    let useF16 = Boolean(device.features?.has('shader-f16'));
    const compileVariant = async (f16: boolean) => {
      const transMod = device.createShaderModule({
        label: 'atmo-hifi trans',
        code: buildHifiTransShaderWgsl(f16),
      });
      const msMod = device.createShaderModule({
        label: 'atmo-hifi ms',
        code: buildHifiMsShaderWgsl(f16),
      });
      const svMod = device.createShaderModule({
        label: 'atmo-hifi skyview',
        code: buildHifiSkyViewShaderWgsl(f16),
      });
      const slMod = device.createShaderModule({
        label: 'atmo-hifi skylight',
        code: buildHifiSkyLightShaderWgsl(f16),
      });
      const froxMod = device.createShaderModule({
        label: 'atmo-hifi froxel',
        code: buildHifiFroxelShaderWgsl(f16),
      });
      const [transPipe, msPipe, skyViewPipe, skyLightPipe, froxelPipe, volFroxelPipe] =
        await Promise.all([
          compileCompute({
            label: 'atmo-hifi trans',
            layout: transPipeLayout,
            compute: { module: transMod, entryPoint: 'buildTransmittance' },
          }),
          compileCompute({
            label: 'atmo-hifi ms',
            layout: msPipeLayout,
            compute: { module: msMod, entryPoint: 'buildMultiScatter' },
          }),
          compileCompute({
            label: 'atmo-hifi skyview',
            layout: svPipeLayout,
            compute: { module: svMod, entryPoint: 'buildSkyView' },
          }),
          compileCompute({
            label: 'atmo-hifi skylight',
            layout: slPipeLayout,
            compute: { module: slMod, entryPoint: 'integrateSkyLight' },
          }),
          compileCompute({
            label: 'atmo-hifi froxel',
            layout: froxPipeLayout,
            compute: { module: froxMod, entryPoint: 'buildFroxel' },
          }),
          froxel.initVolumetricPipeline(device, froxMod, compileCompute),
        ]);
      if (!isCurrent()) return null;
      return { transPipe, msPipe, skyViewPipe, skyLightPipe, froxelPipe, froxMod, volFroxelPipe };
    };

    let compiled: Awaited<ReturnType<typeof compileVariant>>;
    try {
      compiled = await compileVariant(useF16);
    } catch (err) {
      if (!useF16 || !isCurrent()) throw err;
      useF16 = false;
      compiled = await compileVariant(false);
    }
    if (!compiled || !isCurrent()) {
      froxel.destroy();
      safeDestroy(paramsBuffer);
      safeDestroy(skyLightBuffer);
      safeDestroy(skyLightStaging);
      safeDestroy(transTex);
      safeDestroy(msTex);
      safeDestroy(skyViewTex);
      return null;
    }

    const transBG = device.createBindGroup({
      label: 'atmo-hifi trans',
      layout: transLayout,
      entries: [
        { binding: 0, resource: { buffer: paramsBuffer } },
        { binding: 1, resource: transView },
      ],
    });
    const msBG = device.createBindGroup({
      label: 'atmo-hifi ms',
      layout: msLayout,
      entries: [
        { binding: 0, resource: { buffer: paramsBuffer } },
        { binding: 1, resource: sampler },
        { binding: 2, resource: transView },
        { binding: 3, resource: msView },
      ],
    });
    const skyViewBG = device.createBindGroup({
      label: 'atmo-hifi skyview',
      layout: svLayout,
      entries: [
        { binding: 0, resource: { buffer: paramsBuffer } },
        { binding: 1, resource: sampler },
        { binding: 2, resource: transView },
        { binding: 3, resource: msView },
        { binding: 4, resource: skyViewView },
      ],
    });

    return {
      usingF16: useF16,
      paramsBuffer,
      skyLightBuffer,
      skyLightStaging,
      sampler,
      transTex,
      transView,
      msTex,
      msView,
      skyViewTex,
      skyViewView,
      transPipe: compiled.transPipe,
      transBG,
      msPipe: compiled.msPipe,
      msBG,
      skyViewPipe: compiled.skyViewPipe,
      skyViewBG,
      skyLightPipe: compiled.skyLightPipe,
      skyLightLayout,
      froxelPipe: compiled.froxelPipe,
      froxMod: compiled.froxMod,
      volFroxelPipe: compiled.volFroxelPipe,
    };
  } catch (err) {
    froxel.destroy();
    safeDestroy(paramsBuffer);
    safeDestroy(skyLightBuffer);
    safeDestroy(skyLightStaging);
    safeDestroy(transTex);
    safeDestroy(msTex);
    safeDestroy(skyViewTex);
    throw err;
  }
}

export function scheduleSkyLightReadback(
  device: GPUDevice,
  staging: GPUBuffer,
  isValid: () => boolean,
  applySample: (sample: SkyLightSample) => void,
  onDone: () => void,
): void {
  queueMicrotask(() => {
    void device.queue
      .onSubmittedWorkDone()
      .then(() => {
        if (!isValid()) return;
        return staging.mapAsync(GPU_MAP_READ);
      })
      .then(() => {
        if (!isValid()) return;
        try {
          const f32 = new Float32Array(staging.getMappedRange());
          applySample({
            up: [f32[0] ?? 0, f32[1] ?? 0, f32[2] ?? 0],
            side: [f32[4] ?? 0, f32[5] ?? 0, f32[6] ?? 0],
            down: [f32[8] ?? 0, f32[9] ?? 0, f32[10] ?? 0],
            sunAtCam: [f32[12] ?? 0, f32[13] ?? 0, f32[14] ?? 0],
          });
        } finally {
          try {
            staging.unmap();
          } catch {
            // Buffer may already be destroyed or unmapped on device loss.
          }
        }
      })
      .catch(() => {})
      .finally(onDone);
  });
}
