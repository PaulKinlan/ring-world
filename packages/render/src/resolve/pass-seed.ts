// Optional SIMD32 subgroup quarter-res bloom seed specialization, texture cache, and bind groups.
import { type FrameContext, RENDER_TARGETS } from '@arcward/core';
import { type HdrRgbStorageFormat, selectHdrRgbStorageFormat } from '../device/capabilities.ts';
import { featureLevelOf } from '../device/device.ts';
import {
  type BloomSeedChannel,
  bloomSeedChannel,
  bloomSeedQuarterSize,
  clearBloomSeed,
  supportsSubgroup32BloomSeed,
  wantsBloomSeed,
} from '../frame/bloom-seed.ts';
import { adaptSceneDepthWgsl, sceneDepthLayoutEntry } from '../frame/scene-depth.ts';
import { acquireResolveSlot, type ResolveGpuState, sharedResolveEntries } from './pass-gpu.ts';
import {
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_STAGE_COMPUTE,
  GPU_TEX_BINDING,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_MOTION_F16_WGSL,
  RESOLVE_SEED_MOTION_WGSL,
  RESOLVE_SEED_WGSL,
  type ResolveStats,
  SEED_PARAM_FLOATS,
  TEX_STORAGE_BINDING,
} from './pass-shared.ts';
import { selectSeedModuleCode } from './shaders.ts';

interface ResolveSeedState {
  canSubgroupSeed: boolean;
  seedChannel: BloomSeedChannel | null;
  seedFormat: HdrRgbStorageFormat;
  seedLayout: GPUBindGroupLayout | null;
  seedPipelineLayout: GPUPipelineLayout | null;
  seedModule: GPUShaderModule | null;
  seedMotionModule: GPUShaderModule | null;
  readonly csSeedSpecs: Array<GPUComputePipeline | null>;
  readonly csSeedPending: boolean[];
  readonly csSeedPromises: Array<Promise<void> | null>;
  seedTex: GPUTexture | null;
  seedView: GPUTextureView | null;
  seedW: number;
  seedH: number;
  seedParamsBuffer: GPUBuffer | null;
  readonly seedParams: Float32Array<ArrayBuffer>;
  readonly seedWritten: Float32Array<ArrayBuffer>;
  seededFrames: number;
}

export function createResolveSeedState(): ResolveSeedState {
  return {
    canSubgroupSeed: false,
    seedChannel: null,
    seedFormat: 'rgba16float',
    seedLayout: null,
    seedPipelineLayout: null,
    seedModule: null,
    seedMotionModule: null,
    csSeedSpecs: Array.from({ length: 16 }, () => null),
    csSeedPending: Array.from({ length: 16 }, () => false),
    csSeedPromises: Array.from({ length: 16 }, () => null),
    seedTex: null,
    seedView: null,
    seedW: 0,
    seedH: 0,
    seedParamsBuffer: null,
    seedParams: new Float32Array(SEED_PARAM_FLOATS),
    seedWritten: new Float32Array(SEED_PARAM_FLOATS).fill(Number.NaN),
    seededFrames: 0,
  };
}

export function initResolveSeedCapabilities(seed: ResolveSeedState, device: GPUDevice): void {
  seed.canSubgroupSeed = supportsSubgroup32BloomSeed(device);
  seed.seedFormat = selectHdrRgbStorageFormat(device);
  seed.seedChannel = bloomSeedChannel(device);
}

export function destroyResolveSeed(seed: ResolveSeedState): void {
  if (seed.seedChannel) clearBloomSeed(seed.seedChannel);
  try {
    seed.seedTex?.destroy();
  } catch {
    // Ignore lost-device destroy throws.
  }
  try {
    seed.seedParamsBuffer?.destroy();
  } catch {
    // Ignore lost-device destroy throws.
  }
  seed.seedChannel = null;
  seed.canSubgroupSeed = false;
  seed.seedFormat = 'rgba16float';
  seed.seedLayout = null;
  seed.seedPipelineLayout = null;
  seed.seedModule = null;
  seed.seedMotionModule = null;
  seed.csSeedSpecs.fill(null);
  seed.csSeedPending.fill(false);
  seed.csSeedPromises.fill(null);
  seed.seedTex = null;
  seed.seedView = null;
  seed.seedW = 0;
  seed.seedH = 0;
  seed.seedParamsBuffer = null;
  seed.seedWritten.fill(Number.NaN);
  seed.seededFrames = 0;
}

export function selectResolveSeedPipeline(
  seed: ResolveSeedState,
  gpu: ResolveGpuState,
  device: GPUDevice,
  outW: number,
  outH: number,
  hasMotion: boolean,
  scaleOne: boolean,
  hasReactive: boolean,
  lowQuality: boolean,
): GPUComputePipeline | null {
  const ch = seed.seedChannel;
  if (!wantsBloomSeed(ch)) return null;
  const sz = bloomSeedQuarterSize(outW, outH);
  if (!sz) return null;
  if (typeof device.createComputePipelineAsync !== 'function') return null;

  if (!seed.seedPipelineLayout) {
    const stageCompute =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : GPU_STAGE_COMPUTE;
    const bufUniformDst =
      typeof GPUBufferUsage !== 'undefined'
        ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
        : GPU_BUF_UNIFORM | GPU_BUF_COPY_DST;
    seed.seedLayout = device.createBindGroupLayout({
      label: 'resolve compute bloom seed',
      entries: [
        { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
        sceneDepthLayoutEntry(device, 3, stageCompute),
        { binding: 4, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 5, visibility: stageCompute, texture: { sampleType: 'float' } },
        { binding: 6, visibility: stageCompute, sampler: { type: 'filtering' } },
        {
          binding: 7,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format: RENDER_TARGETS.history.format },
        },
        {
          binding: 8,
          visibility: stageCompute,
          storageTexture: { access: 'write-only', format: seed.seedFormat },
        },
        { binding: 9, visibility: stageCompute, buffer: { type: 'uniform' } },
        { binding: 10, visibility: stageCompute, sampler: { type: 'non-filtering' } },
        { binding: 11, visibility: stageCompute, texture: { sampleType: 'float' } },
      ],
    });
    seed.seedPipelineLayout = device.createPipelineLayout({
      label: 'resolve compute bloom seed',
      bindGroupLayouts: [seed.seedLayout],
    });
    seed.seedParamsBuffer = device.createBuffer({
      label: 'resolve bloom seed params',
      size: SEED_PARAM_FLOATS * 4,
      usage: bufUniformDst,
    });
    seed.seedWritten.fill(Number.NaN);
  }

  if (!seed.seedTex || seed.seedW !== sz.width || seed.seedH !== sz.height) {
    const prev = seed.seedTex;
    const texUsage =
      typeof GPUTextureUsage !== 'undefined'
        ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
        : GPU_TEX_BINDING | TEX_STORAGE_BINDING;
    const next = device.createTexture({
      label: 'resolve.bloom.seed',
      size: { width: sz.width, height: sz.height },
      format: seed.seedFormat,
      usage: texUsage,
    });
    seed.seedTex = next;
    seed.seedView = next.createView({ label: 'resolve.bloom.seed' });
    seed.seedW = sz.width;
    seed.seedH = sz.height;
    for (const b of gpu.bound) {
      b.seedGroup = null;
      b.seedTex = null;
    }
    if (prev) {
      try {
        prev.destroy();
      } catch {
        // Ignore lost-device destroy throws.
      }
    }
  }

  const sp = seed.seedParams;
  const sw = seed.seedWritten;
  const rawK = ch?.fireflyStrength ?? 0;
  sp[0] = Number.isFinite(rawK) && rawK > 0 ? rawK : 0;
  sp[1] = sz.width;
  sp[2] = sz.height;
  sp[3] = 0;
  let dirty = false;
  for (let i = 0; i < SEED_PARAM_FLOATS; i++) {
    if (sw[i] !== sp[i]) {
      dirty = true;
      break;
    }
  }
  if (dirty && seed.seedParamsBuffer) {
    device.queue.writeBuffer(seed.seedParamsBuffer, 0, sp.buffer, sp.byteOffset, sp.byteLength);
    for (let i = 0; i < SEED_PARAM_FLOATS; i++) sw[i] = sp[i] as number;
  }

  const k = (lowQuality ? 8 : 0) | (hasReactive ? 4 : 0) | (hasMotion ? 2 : 0) | (scaleOne ? 1 : 0);
  const cached = seed.csSeedSpecs[k];
  if (cached) return cached;
  if (!seed.csSeedPending[k]) {
    const layout = seed.seedPipelineLayout;
    const codeOpts = {
      plain: RESOLVE_SEED_WGSL,
      plainF16: RESOLVE_SEED_F16_WGSL,
      motion: RESOLVE_SEED_MOTION_WGSL,
      motionF16: RESOLVE_SEED_MOTION_F16_WGSL,
    };
    if (hasMotion) {
      seed.seedMotionModule ??= device.createShaderModule({
        label: 'resolve compute seed motion',
        code: adaptSceneDepthWgsl(
          selectSeedModuleCode(gpu.useShaderF16, true, seed.seedFormat, codeOpts),
          featureLevelOf(device),
          ['sceneDepth'],
        ),
      });
    } else {
      seed.seedModule ??= device.createShaderModule({
        label: 'resolve compute seed',
        code: adaptSceneDepthWgsl(
          selectSeedModuleCode(gpu.useShaderF16, false, seed.seedFormat, codeOpts),
          featureLevelOf(device),
          ['sceneDepth'],
        ),
      });
    }
    const mod = hasMotion ? seed.seedMotionModule : seed.seedModule;
    if (layout && mod) {
      seed.csSeedPending[k] = true;
      const gen = gpu.initGen;
      const p = device
        .createComputePipelineAsync({
          label: 'resolve csResolveSeed',
          layout,
          compute: {
            module: mod,
            entryPoint: 'csResolveSeed',
            constants: {
              R_USE_SPEC: 1,
              R_NEED_RESET: 0,
              R_SCALE_ONE: scaleOne ? 1 : 0,
              R_HAS_REACTIVE: hasReactive ? 1 : 0,
              R_LOW_QUALITY: lowQuality ? 1 : 0,
            },
          },
        })
        .then(
          (pipe) => {
            if (gen === gpu.initGen) {
              seed.csSeedSpecs[k] = pipe;
              seed.csSeedPending[k] = false;
              seed.csSeedPromises[k] = null;
            }
          },
          () => {
            // Permanently fall back to unseeded csResolve if subgroup seed compilation fails.
            if (gen === gpu.initGen) {
              seed.canSubgroupSeed = false;
              seed.csSeedPending[k] = false;
              seed.csSeedPromises[k] = null;
            }
          },
        );
      seed.csSeedPromises[k] = p;
    }
  }
  return null;
}

export function resolveSeedGroupFor(
  seed: ResolveSeedState,
  gpu: ResolveGpuState,
  device: GPUDevice,
  ctx: FrameContext,
  motion: GPUTextureView | undefined,
  history: GPUTextureView | undefined,
  writeTex: GPUTexture,
  frame: number,
  stats: ResolveStats,
): GPUBindGroup {
  const slot = acquireResolveSlot(gpu, ctx, motion, history, frame);
  const seedTex = seed.seedTex;
  if (slot.seedGroup && slot.seedWriteTex === writeTex && slot.seedTex === seedTex) {
    return slot.seedGroup;
  }
  const entries = sharedResolveEntries(
    gpu,
    ctx,
    slot.motion as GPUTextureView,
    slot.history as GPUTextureView,
    slot.reactive as GPUTextureView,
  );
  entries.push(
    { binding: 7, resource: writeTex.createView({ label: 'resolve history out' }) },
    { binding: 8, resource: seed.seedView as GPUTextureView },
    { binding: 9, resource: { buffer: seed.seedParamsBuffer as GPUBuffer } },
  );
  const nextGroup = device.createBindGroup({
    label: 'resolve compute bloom seed',
    layout: seed.seedLayout as GPUBindGroupLayout,
    entries,
  });
  slot.seedGroup = nextGroup;
  slot.seedWriteTex = writeTex;
  slot.seedTex = seedTex;
  stats.bindGroups++;
  return nextGroup;
}
