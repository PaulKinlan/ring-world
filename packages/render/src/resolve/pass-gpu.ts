// WebGPU resource lifecycle, bind-group slot LRU cache, and specialized compute resolve pipelines.
import { type FrameContext, RENDER_TARGETS } from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import {
  type BoundSlot,
  clearBoundSlot,
  createResolveBoundPair,
  GPU_BUF_COPY_DST,
  GPU_BUF_UNIFORM,
  GPU_STAGE_COMPUTE,
  GPU_STAGE_FRAGMENT,
  GPU_STAGE_VERTEX,
  GPU_TEX_BINDING,
  GPU_TEX_COPY_DST,
  PARAM_FLOATS,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_MOTION_F16_WGSL,
  RESOLVE_COMPUTE_MOTION_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_WGSL,
  type ResolveStats,
} from './pass-shared.ts';

export interface ResolveGpuState {
  device: GPUDevice | null;
  useShaderF16: boolean;
  lastUploadedBytes: number;
  layout: GPUBindGroupLayout | null;
  resolve: GPURenderPipeline | null;
  upscale: GPURenderPipeline | null;
  csLayout: GPUBindGroupLayout | null;
  csPipelineLayout: GPUPipelineLayout | null;
  csModule: GPUShaderModule | null;
  csMotionModule: GPUShaderModule | null;
  csResolve: GPUComputePipeline | null;
  csUpscale: GPUComputePipeline | null;
  readonly csSpecs: Array<GPUComputePipeline | null>;
  readonly csPending: boolean[];
  readonly csPromises: Array<Promise<void> | null>;
  sampler: GPUSampler | null;
  depthSampler: GPUSampler | null;
  paramsBuffer: GPUBuffer | null;
  /** 1x1, stands in for a missing motion, history, or reactive target. */
  blank: GPUTexture | null;
  blankView: GPUTextureView | null;
  reactiveView: GPUTextureView | null;
  initGen: number;
  readonly params: Float32Array<ArrayBuffer>;
  readonly written: Float32Array<ArrayBuffer>;
  /** The two history textures swap every frame, so two bind groups cover the steady state. */
  readonly bound: [BoundSlot, BoundSlot];
}

export function createResolveGpuState(): ResolveGpuState {
  return {
    device: null,
    useShaderF16: false,
    lastUploadedBytes: 0,
    layout: null,
    resolve: null,
    upscale: null,
    csLayout: null,
    csPipelineLayout: null,
    csModule: null,
    csMotionModule: null,
    csResolve: null,
    csUpscale: null,
    csSpecs: Array.from({ length: 32 }, () => null),
    csPending: Array.from({ length: 32 }, () => false),
    csPromises: Array.from({ length: 32 }, () => null),
    sampler: null,
    depthSampler: null,
    paramsBuffer: null,
    blank: null,
    blankView: null,
    reactiveView: null,
    initGen: 0,
    params: new Float32Array(PARAM_FLOATS),
    written: new Float32Array(PARAM_FLOATS).fill(Number.NaN),
    bound: createResolveBoundPair(),
  };
}

export function destroyResolveGpuResources(
  gpu: ResolveGpuState,
  colorAttachment: GPURenderPassColorAttachment,
): void {
  gpu.initGen++;
  try {
    gpu.paramsBuffer?.destroy();
  } catch {
    // Ignore lost-device destroy throws so remaining teardown still runs.
  }
  try {
    gpu.blank?.destroy();
  } catch {
    // Ignore lost-device destroy throws so remaining teardown still runs.
  }
  gpu.paramsBuffer = null;
  gpu.blank = null;
  gpu.blankView = null;
  gpu.resolve = null;
  gpu.upscale = null;
  gpu.layout = null;
  gpu.csResolve = null;
  gpu.csUpscale = null;
  gpu.csLayout = null;
  gpu.csPipelineLayout = null;
  gpu.csModule = null;
  gpu.csMotionModule = null;
  gpu.csSpecs.fill(null);
  gpu.csPending.fill(false);
  gpu.csPromises.fill(null);
  gpu.sampler = null;
  gpu.depthSampler = null;
  gpu.device = null;
  gpu.useShaderF16 = false;
  gpu.lastUploadedBytes = 0;
  gpu.written.fill(Number.NaN);
  colorAttachment.view = undefined as unknown as GPUTextureView;
  for (const b of gpu.bound) {
    clearBoundSlot(b);
  }
}

export async function initResolveGpuResources(
  gpu: ResolveGpuState,
  device: GPUDevice,
  onReady: (device: GPUDevice) => void,
  onDestroyAll: () => void,
): Promise<boolean> {
  const gen = ++gpu.initGen;
  const stageVertex =
    typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : GPU_STAGE_VERTEX;
  const stageFragment =
    typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : GPU_STAGE_FRAGMENT;
  const stageCompute =
    typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : GPU_STAGE_COMPUTE;
  const bufUniformDst =
    typeof GPUBufferUsage !== 'undefined'
      ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
      : GPU_BUF_UNIFORM | GPU_BUF_COPY_DST;
  const texBindingDst =
    typeof GPUTextureUsage !== 'undefined'
      ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.COPY_DST
      : GPU_TEX_BINDING | GPU_TEX_COPY_DST;
  const useShaderF16 = Boolean(device.features?.has('shader-f16'));

  const layout = device.createBindGroupLayout({
    label: 'resolve',
    entries: [
      {
        binding: 0,
        visibility: stageVertex | stageFragment,
        buffer: { type: 'uniform' },
      },
      { binding: 1, visibility: stageFragment, buffer: { type: 'uniform' } },
      { binding: 2, visibility: stageFragment, texture: { sampleType: 'float' } },
      sceneDepthLayoutEntry(device, 3, stageFragment),
      { binding: 4, visibility: stageFragment, texture: { sampleType: 'float' } },
      { binding: 5, visibility: stageFragment, texture: { sampleType: 'float' } },
      { binding: 6, visibility: stageFragment, sampler: { type: 'filtering' } },
      { binding: 10, visibility: stageFragment, sampler: { type: 'non-filtering' } },
      { binding: 11, visibility: stageFragment, texture: { sampleType: 'float' } },
    ],
  });
  const pipelineLayout = device.createPipelineLayout({
    label: 'resolve',
    bindGroupLayouts: [layout],
  });
  const hasComputeAsync = typeof device.createComputePipelineAsync === 'function';
  const hasComputeSync = typeof device.createComputePipeline === 'function';
  let csLayout: GPUBindGroupLayout | null = null;
  let csPipelineLayout: GPUPipelineLayout | null = null;
  if (hasComputeAsync || hasComputeSync) {
    csLayout = device.createBindGroupLayout({
      label: 'resolve compute',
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
        { binding: 10, visibility: stageCompute, sampler: { type: 'non-filtering' } },
        { binding: 11, visibility: stageCompute, texture: { sampleType: 'float' } },
      ],
    });
    csPipelineLayout = device.createPipelineLayout({
      label: 'resolve compute',
      bindGroupLayouts: [csLayout],
    });
  }

  const compilePipelines = async (useF16: boolean) => {
    const module = device.createShaderModule({
      label: 'resolve',
      code: adaptSceneDepthWgsl(useF16 ? RESOLVE_F16_WGSL : RESOLVE_WGSL, featureLevelOf(device), [
        'sceneDepth',
      ]),
    });
    const make = (entryPoint: string): Promise<GPURenderPipeline> => {
      const desc: GPURenderPipelineDescriptor = {
        label: `resolve ${entryPoint}`,
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: { module, entryPoint, targets: [{ format: RENDER_TARGETS.history.format }] },
        primitive: { topology: 'triangle-list' },
      };
      return typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));
    };
    let csModule: GPUShaderModule | null = null;
    let csPromises: readonly [Promise<GPUComputePipeline>, Promise<GPUComputePipeline>] | null =
      null;
    if (csPipelineLayout) {
      csModule = device.createShaderModule({
        label: 'resolve compute',
        code: adaptSceneDepthWgsl(
          useF16 ? RESOLVE_COMPUTE_F16_WGSL : RESOLVE_COMPUTE_WGSL,
          featureLevelOf(device),
          ['sceneDepth'],
        ),
      });
      const makeCs = (entryPoint: string): Promise<GPUComputePipeline> => {
        const desc: GPUComputePipelineDescriptor = {
          label: `resolve ${entryPoint}`,
          layout: csPipelineLayout,
          compute: { module: csModule as GPUShaderModule, entryPoint },
        };
        return hasComputeAsync
          ? device.createComputePipelineAsync(desc)
          : Promise.resolve(device.createComputePipeline(desc));
      };
      csPromises = [makeCs('csResolve'), makeCs('csUpscale')];
    }
    const [resolve, upscale, csResolve, csUpscale] = await Promise.all([
      make('fsResolve'),
      make('fsUpscale'),
      csPromises ? csPromises[0] : Promise.resolve(null),
      csPromises ? csPromises[1] : Promise.resolve(null),
    ]);
    if (gen !== gpu.initGen) return null;
    return { resolve, upscale, csModule, csResolve, csUpscale };
  };

  let actualUseF16 = useShaderF16;
  let compiled: Awaited<ReturnType<typeof compilePipelines>>;
  if (!useShaderF16) {
    compiled = await compilePipelines(false);
  } else {
    try {
      compiled = await compilePipelines(true);
    } catch (err) {
      if (gen !== gpu.initGen) throw err;
      actualUseF16 = false;
      compiled = await compilePipelines(false);
    }
  }
  if (gen !== gpu.initGen || !compiled) return false;
  const { resolve, upscale, csModule, csResolve, csUpscale } = compiled;
  try {
    gpu.device = device;
    gpu.useShaderF16 = actualUseF16;
    onReady(device);
    gpu.lastUploadedBytes = 0;
    gpu.layout = layout;
    gpu.resolve = resolve;
    gpu.upscale = upscale;
    gpu.csLayout = csLayout;
    gpu.csPipelineLayout = csPipelineLayout;
    gpu.csModule = csModule;
    gpu.csResolve = csResolve;
    gpu.csUpscale = csUpscale;
    gpu.sampler = device.createSampler({
      label: 'resolve linear clamp',
      magFilter: 'linear',
      minFilter: 'linear',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    gpu.depthSampler = device.createSampler({
      label: 'resolve depth nearest',
      magFilter: 'nearest',
      minFilter: 'nearest',
      addressModeU: 'clamp-to-edge',
      addressModeV: 'clamp-to-edge',
    });
    gpu.paramsBuffer = device.createBuffer({
      label: 'resolve params',
      size: PARAM_FLOATS * 4,
      usage: bufUniformDst,
    });
    gpu.blank = device.createTexture({
      label: 'resolve blank',
      size: { width: 1, height: 1 },
      format: 'rgba16float',
      usage: texBindingDst,
    });
    // As a motion target it reads "unwritten"; as a history its alpha 0 reads "empty".
    device.queue.writeTexture(
      { texture: gpu.blank },
      // float16: 2.0 is 0x4000.
      new Uint16Array([0x4000, 0x4000, 0, 0]),
      {},
      { width: 1, height: 1 },
    );
    gpu.blankView = gpu.blank.createView();
    gpu.written.fill(Number.NaN);
    return true;
  } catch (err) {
    onDestroyAll();
    throw err;
  }
}

export function acquireResolveSlot(
  gpu: ResolveGpuState,
  ctx: FrameContext,
  motion: GPUTextureView | undefined,
  history: GPUTextureView | undefined,
  frame: number,
): BoundSlot {
  const blank = gpu.blankView as GPUTextureView;
  const m = motion ?? blank;
  const h = history ?? blank;
  const r = (ctx as { reactiveView?: GPUTextureView }).reactiveView ?? gpu.reactiveView ?? blank;
  // Keyed on the depth view actually bound: on a compatibility device that is the depth
  // copy, so a group made before the copy existed is not kept (#7359).
  const d = sceneDepthView(ctx.device, ctx.depthView);
  let oldest = gpu.bound[0];
  for (const b of gpu.bound) {
    if (
      b.history === h &&
      b.color === ctx.colorView &&
      b.depth === d &&
      b.motion === m &&
      b.reactive === r &&
      b.uniforms === ctx.frameUniforms
    ) {
      b.used = frame;
      return b;
    }
    if (b.used < oldest.used) oldest = b;
  }
  oldest.color = ctx.colorView;
  oldest.depth = d;
  oldest.motion = m;
  oldest.history = h;
  oldest.reactive = r;
  oldest.uniforms = ctx.frameUniforms;
  oldest.group = null;
  oldest.csGroup = null;
  oldest.writeTex = null;
  oldest.seedGroup = null;
  oldest.seedWriteTex = null;
  oldest.seedTex = null;
  oldest.used = frame;
  return oldest;
}

export function sharedResolveEntries(
  gpu: ResolveGpuState,
  ctx: FrameContext,
  motion: GPUTextureView,
  history: GPUTextureView,
  reactive: GPUTextureView,
): GPUBindGroupEntry[] {
  return [
    { binding: 0, resource: { buffer: ctx.frameUniforms } },
    { binding: 1, resource: { buffer: gpu.paramsBuffer as GPUBuffer } },
    { binding: 2, resource: ctx.colorView },
    { binding: 3, resource: sceneDepthView(ctx.device, ctx.depthView) },
    { binding: 4, resource: motion },
    { binding: 5, resource: history },
    { binding: 6, resource: gpu.sampler as GPUSampler },
    { binding: 10, resource: gpu.depthSampler as GPUSampler },
    { binding: 11, resource: reactive },
  ];
}

export function resolveRenderGroupFor(
  gpu: ResolveGpuState,
  device: GPUDevice,
  ctx: FrameContext,
  motion: GPUTextureView | undefined,
  history: GPUTextureView | undefined,
  frame: number,
  stats: ResolveStats,
): GPUBindGroup {
  const slot = acquireResolveSlot(gpu, ctx, motion, history, frame);
  if (slot.group) return slot.group;
  slot.group = device.createBindGroup({
    label: 'resolve',
    layout: gpu.layout as GPUBindGroupLayout,
    entries: sharedResolveEntries(
      gpu,
      ctx,
      slot.motion as GPUTextureView,
      slot.history as GPUTextureView,
      slot.reactive as GPUTextureView,
    ),
  });
  stats.bindGroups++;
  return slot.group;
}

export function resolveComputeGroupFor(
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
  if (slot.csGroup && slot.writeTex === writeTex) return slot.csGroup;
  const entries = sharedResolveEntries(
    gpu,
    ctx,
    slot.motion as GPUTextureView,
    slot.history as GPUTextureView,
    slot.reactive as GPUTextureView,
  );
  entries.push({ binding: 7, resource: writeTex.createView({ label: 'resolve history out' }) });
  const nextGroup = device.createBindGroup({
    label: 'resolve compute',
    layout: gpu.csLayout as GPUBindGroupLayout,
    entries,
  });
  slot.csGroup = nextGroup;
  slot.writeTex = writeTex;
  stats.bindGroups++;
  return nextGroup;
}

export function selectSpecializedCsResolve(
  gpu: ResolveGpuState,
  device: GPUDevice,
  hasMotion: boolean,
  needReset: boolean,
  scaleOne: boolean,
  hasReactive: boolean,
  lowQuality: boolean,
  fallback: GPUComputePipeline,
): GPUComputePipeline {
  const k =
    (lowQuality ? 16 : 0) |
    (hasReactive ? 8 : 0) |
    (hasMotion ? 4 : 0) |
    (needReset ? 2 : 0) |
    (scaleOne ? 1 : 0);
  const cached = gpu.csSpecs[k];
  if (cached) return cached;
  if (!needReset && !gpu.csPending[k] && typeof device.createComputePipelineAsync === 'function') {
    const layout = gpu.csPipelineLayout;
    if (hasMotion && !gpu.csMotionModule) {
      gpu.csMotionModule = device.createShaderModule({
        label: 'resolve compute motion',
        code: adaptSceneDepthWgsl(
          gpu.useShaderF16 ? RESOLVE_COMPUTE_MOTION_F16_WGSL : RESOLVE_COMPUTE_MOTION_WGSL,
          featureLevelOf(device),
          ['sceneDepth'],
        ),
      });
    }
    const baseModule = hasMotion ? gpu.csMotionModule : gpu.csModule;
    if (layout && baseModule) {
      gpu.csPending[k] = true;
      const gen = gpu.initGen;
      const p = device
        .createComputePipelineAsync({
          label: 'resolve csResolve',
          layout,
          compute: {
            module: baseModule,
            entryPoint: 'csResolve',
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
              gpu.csSpecs[k] = pipe;
              gpu.csPending[k] = false;
              gpu.csPromises[k] = null;
            }
          },
          () => {
            // Keep the unspecialized fallback pipeline active and allow retry if async specialization fails.
            if (gen === gpu.initGen) {
              gpu.csPending[k] = false;
              gpu.csPromises[k] = null;
            }
          },
        );
      gpu.csPromises[k] = p;
    }
  }
  return fallback;
}

export function uploadResolveParams(
  gpu: ResolveGpuState,
  device: GPUDevice,
  paramsBuffer: GPUBuffer,
  sharpness: number,
  historyFrames: number,
  clampStill: number,
  clampMoving: number,
  needReset: boolean,
  hasMotion: boolean,
  falloff: number,
  historyMoving: number,
  outW: number,
  outH: number,
): void {
  const p = gpu.params;
  p[0] = sharpness;
  p[1] = historyFrames;
  p[2] = clampStill;
  p[3] = clampMoving;
  p[4] = needReset ? 1 : 0;
  p[5] = hasMotion ? 0 : 1;
  p[6] = falloff;
  p[7] = Math.min(historyMoving, historyFrames);
  p[8] = outW;
  p[9] = outH;
  p[10] = 1 / outW;
  p[11] = 1 / outH;
  const w = gpu.written;
  let dirty = false;
  for (let i = 0; i < PARAM_FLOATS; i++) {
    if (w[i] !== p[i]) {
      dirty = true;
      break;
    }
  }
  if (dirty) {
    device.queue.writeBuffer(paramsBuffer, 0, p.buffer, p.byteOffset, p.byteLength);
    for (let i = 0; i < PARAM_FLOATS; i++) w[i] = p[i] as number;
    gpu.lastUploadedBytes = p.byteLength;
  } else {
    gpu.lastUploadedBytes = 0;
  }
}
