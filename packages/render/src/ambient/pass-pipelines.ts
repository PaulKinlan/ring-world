// WebGPU shader/pipeline compilation (`f16` fallback + direct `r8unorm` storage + `csPackR8` + blit) for AmbientPass.

import type { RingSpec } from '@arcward/core';
import { ringKey } from '@arcward/ringspec';
import { supportsR8UnormStorage } from '../device/capabilities.ts';
import { featureLevelOf } from '../device/device.ts';
import { adaptSceneDepthWgsl, sceneDepthLayoutEntry } from '../frame/scene-depth.ts';
import {
  AMBIENT_BLIT_WGSL,
  AMBIENT_PACK_R8_WGSL,
  buildGtaoShaderWgsl,
  GTAO_SHADER_F16_WGSL,
  GTAO_SHADER_WGSL,
  GTAO_UNIFORM_BYTES,
  PACK_R8_UNIFORM_BYTES,
} from './gtao-shader.ts';
import {
  AMBIENT_TARGET_FORMAT,
  type AmbientPipelineHandles,
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_STAGE_COMPUTE,
  GPU_STAGE_FRAGMENT,
  safeDestroy,
  safeRelease,
} from './pass-shared.ts';
import { AmbientResources } from './resources.ts';

export function createAmbientPipelineHandles(): AmbientPipelineHandles {
  return {
    device: null,
    resources: null,
    ringKey: '',
    computeBgl: null,
    gtaoPipeline: null,
    denoisePipeline: null,
    denoiseDirectBgl: null,
    denoiseDirectPipeline: null,
    packBgl: null,
    packPipeline: null,
    blitBgl: null,
    blitPipeline: null,
    uniformBuffer: null,
    packParamsBuf: null,
    usingF16: false,
    pendingPipelines: 0,
    initPromise: null,
    initGen: 0,
  };
}

export async function initAmbientPipelineResources(
  pipes: AmbientPipelineHandles,
  device: GPUDevice,
  ring: RingSpec,
  onReadyReset: () => void,
): Promise<void> {
  const gen = ++pipes.initGen;
  pipes.pendingPipelines = 1;
  const nextRingKey = ringKey(ring);
  try {
    const computeEntries: GPUBindGroupLayoutEntry[] = [
      { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      { binding: 1, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
      sceneDepthLayoutEntry(device, 2, GPU_STAGE_COMPUTE),
      {
        binding: 3,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'float', viewDimension: '2d' },
      },
      {
        binding: 4,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'unfilterable-float', viewDimension: '2d' },
      },
      {
        binding: 5,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'uint', viewDimension: '2d' },
      },
      {
        binding: 6,
        visibility: GPU_STAGE_COMPUTE,
        texture: { sampleType: 'uint', viewDimension: '2d' },
      },
      {
        binding: 7,
        visibility: GPU_STAGE_COMPUTE,
        storageTexture: { access: 'write-only', format: 'r32uint', viewDimension: '2d' },
      },
    ];
    const computeBgl = device.createBindGroupLayout({
      label: 'ambient gtao',
      entries: computeEntries,
    });
    const computeLayout = device.createPipelineLayout({
      label: 'ambient gtao',
      bindGroupLayouts: [computeBgl],
    });
    const requestedF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const packBgl = device.createBindGroupLayout({
      label: 'ambient pack r8',
      entries: [
        { binding: 0, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_COMPUTE,
          texture: { sampleType: 'uint', viewDimension: '2d' },
        },
        { binding: 2, visibility: GPU_STAGE_COMPUTE, buffer: { type: 'storage' } },
      ],
    });
    const packLayout = device.createPipelineLayout({
      label: 'ambient pack r8',
      bindGroupLayouts: [packBgl],
    });
    const packModule = device.createShaderModule({
      label: 'ambient pack r8',
      code: AMBIENT_PACK_R8_WGSL,
    });
    const packDesc: GPUComputePipelineDescriptor = {
      label: 'ambient csPackR8',
      layout: packLayout,
      compute: { module: packModule, entryPoint: 'csPackR8' },
    };
    const compileComputePair = async (
      useF16: boolean,
    ): Promise<[GPUComputePipeline, GPUComputePipeline]> => {
      const computeModule = device.createShaderModule({
        label: useF16 ? 'ambient gtao.f16' : 'ambient gtao',
        code: adaptSceneDepthWgsl(
          useF16 ? GTAO_SHADER_F16_WGSL : GTAO_SHADER_WGSL,
          featureLevelOf(device),
          ['depthTex'],
        ),
      });
      const gtaoDesc: GPUComputePipelineDescriptor = {
        label: 'ambient csGtao',
        layout: computeLayout,
        compute: { module: computeModule, entryPoint: 'csGtao' },
      };
      const denoiseDesc: GPUComputePipelineDescriptor = {
        label: 'ambient csTemporalBilateral',
        layout: computeLayout,
        compute: { module: computeModule, entryPoint: 'csTemporalBilateral' },
      };
      return typeof device.createComputePipelineAsync === 'function'
        ? Promise.all([
            device.createComputePipelineAsync(gtaoDesc),
            device.createComputePipelineAsync(denoiseDesc),
          ])
        : [device.createComputePipeline(gtaoDesc), device.createComputePipeline(denoiseDesc)];
    };
    const createPackPipeline = (): Promise<GPUComputePipeline> =>
      typeof device.createComputePipelineAsync === 'function'
        ? device.createComputePipelineAsync(packDesc)
        : Promise.resolve(device.createComputePipeline(packDesc));
    let usingF16 = requestedF16;
    let gtaoPipeline: GPUComputePipeline;
    let denoisePipeline: GPUComputePipeline;
    let packPipeline: GPUComputePipeline;
    if (requestedF16) {
      const packP = createPackPipeline();
      try {
        [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
          compileComputePair(true),
          packP,
        ]);
      } catch {
        usingF16 = false;
        [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
          compileComputePair(false),
          packP,
        ]);
      }
    } else {
      [[gtaoPipeline, denoisePipeline], packPipeline] = await Promise.all([
        compileComputePair(false),
        createPackPipeline(),
      ]);
    }
    if (gen !== pipes.initGen) return;

    let denoiseDirectBgl: GPUBindGroupLayout | null = null;
    let denoiseDirectPipeline: GPUComputePipeline | null = null;
    if (supportsR8UnormStorage(device)) {
      try {
        const directBgl = device.createBindGroupLayout({
          label: 'ambient gtao direct r8',
          entries: [
            ...computeEntries,
            {
              binding: 8,
              visibility: GPU_STAGE_COMPUTE,
              storageTexture: { access: 'write-only', format: 'r8unorm', viewDimension: '2d' },
            },
          ],
        });
        const directLayout = device.createPipelineLayout({
          label: 'ambient gtao direct r8',
          bindGroupLayouts: [directBgl],
        });
        const directMod = device.createShaderModule({
          label: usingF16 ? 'ambient gtao.f16.r8' : 'ambient gtao.r8',
          code: adaptSceneDepthWgsl(buildGtaoShaderWgsl(usingF16, true), featureLevelOf(device), [
            'depthTex',
          ]),
        });
        const directDesc: GPUComputePipelineDescriptor = {
          label: 'ambient csTemporalBilateral.r8',
          layout: directLayout,
          compute: { module: directMod, entryPoint: 'csTemporalBilateral' },
        };
        const directPipe =
          typeof device.createComputePipelineAsync === 'function'
            ? await device.createComputePipelineAsync(directDesc)
            : device.createComputePipeline(directDesc);
        if (gen !== pipes.initGen) return;
        denoiseDirectBgl = directBgl;
        denoiseDirectPipeline = directPipe;
      } catch {
        denoiseDirectBgl = null;
        denoiseDirectPipeline = null;
      }
    }

    const blitBgl = device.createBindGroupLayout({
      label: 'ambient blit',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'uint', viewDimension: '2d' },
        },
      ],
    });
    const blitModule = device.createShaderModule({
      label: 'ambient blit',
      code: AMBIENT_BLIT_WGSL,
    });
    const blitDesc: GPURenderPipelineDescriptor = {
      label: 'ambient r8unorm blit',
      layout: device.createPipelineLayout({
        label: 'ambient blit',
        bindGroupLayouts: [blitBgl],
      }),
      vertex: { module: blitModule, entryPoint: 'vsFullscreen' },
      fragment: {
        module: blitModule,
        entryPoint: 'fsBlitAmbient',
        targets: [{ format: AMBIENT_TARGET_FORMAT }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
    const blitPipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(blitDesc)
        : device.createRenderPipeline(blitDesc);
    if (gen !== pipes.initGen) return;

    const uniformBuffer = device.createBuffer({
      label: 'ambient gtao uniforms',
      size: GTAO_UNIFORM_BYTES,
      usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
    });
    let packParamsBuf: GPUBuffer | null = null;
    let resources: AmbientResources | null = null;
    try {
      packParamsBuf = device.createBuffer({
        label: 'ambient pack r8 params',
        size: PACK_R8_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      resources = AmbientResources.acquire(device);
      resources.clear();
    } catch (err) {
      safeRelease(resources);
      safeDestroy(packParamsBuf);
      safeDestroy(uniformBuffer);
      throw err;
    }

    pipes.device = device;
    pipes.resources = resources;
    pipes.ringKey = nextRingKey;
    pipes.computeBgl = computeBgl;
    pipes.gtaoPipeline = gtaoPipeline;
    pipes.denoisePipeline = denoisePipeline;
    pipes.denoiseDirectBgl = denoiseDirectBgl;
    pipes.denoiseDirectPipeline = denoiseDirectPipeline;
    pipes.packBgl = packBgl;
    pipes.packPipeline = packPipeline;
    pipes.blitBgl = blitBgl;
    pipes.blitPipeline = blitPipeline;
    pipes.uniformBuffer = uniformBuffer;
    pipes.packParamsBuf = packParamsBuf;
    pipes.usingF16 = usingF16;
    onReadyReset();
  } finally {
    if (gen === pipes.initGen) {
      pipes.pendingPipelines = 0;
    }
  }
}

export function destroyAmbientPipelineResources(pipes: AmbientPipelineHandles): void {
  const uniformBuffer = pipes.uniformBuffer;
  const packParamsBuf = pipes.packParamsBuf;
  const resources = pipes.resources;
  pipes.initGen++;
  pipes.usingF16 = false;
  pipes.pendingPipelines = 0;
  pipes.initPromise = null;
  pipes.uniformBuffer = null;
  pipes.packParamsBuf = null;
  pipes.computeBgl = null;
  pipes.gtaoPipeline = null;
  pipes.denoisePipeline = null;
  pipes.denoiseDirectBgl = null;
  pipes.denoiseDirectPipeline = null;
  pipes.packBgl = null;
  pipes.packPipeline = null;
  pipes.blitBgl = null;
  pipes.blitPipeline = null;
  pipes.resources = null;
  pipes.device = null;
  safeDestroy(uniformBuffer);
  safeDestroy(packParamsBuf);
  try {
    resources?.clear();
  } catch {
    // Ignore lost-device errors during teardown.
  }
  safeRelease(resources);
}
