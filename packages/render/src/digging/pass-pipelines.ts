// GPU resource initialization, specialized pipeline caching, bind groups, draw recording, and teardown.
import { RENDER_TARGETS } from '@arcward/core';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { DigAtlasPool } from './atlas-pool.ts';
import {
  BUFFER_USAGE_COPY_DST,
  BUFFER_USAGE_STORAGE,
  BUFFER_USAGE_UNIFORM,
  buildMaterialPalette,
  DEFAULT_LIT_SPEC_KEY,
  DEFAULT_PREPASS_SPEC_KEY,
  DIGGING_SHADER_F16_WGSL,
  DIGGING_SHADER_WGSL,
  type DrawEntry,
  LIT_SPEC_COUNT,
  PREPASS_SPEC_COUNT,
  SHADER_STAGE_FRAGMENT,
  SHADER_STAGE_VERTEX,
  safeDestroy,
} from './pass-shared.ts';
import { DIG_VERTEX_STRIDE_BYTES } from './types.ts';

export interface DiggingGpuState {
  device: GPUDevice | null;
  pool: DigAtlasPool | null;
  paletteBuffer: GPUBuffer | null;
  instanceBuffer: GPUBuffer | null;
  bgl: GPUBindGroupLayout | null;
  pipelineLayout: GPUPipelineLayout | null;
  module: GPUShaderModule | null;
  vertexBuffers: GPUVertexBufferLayout[] | null;
  primitive: GPUPrimitiveState | null;
  supportsAsyncPipeline: boolean;
  bindGroup: GPUBindGroup | null;
  cachedFrameUniforms: GPUBuffer | null;
  litGreaterPipeline: GPURenderPipeline | null;
  litEqualPipeline: GPURenderPipeline | null;
  debugGreaterPipeline: GPURenderPipeline | null;
  debugEqualPipeline: GPURenderPipeline | null;
  prepassPipeline: GPURenderPipeline | null;
  readonly litGreaterSpecs: (GPURenderPipeline | null)[];
  readonly litEqualSpecs: (GPURenderPipeline | null)[];
  readonly prepassSpecs: (GPURenderPipeline | null)[];
  readonly litGreaterPending: Uint8Array;
  readonly litEqualPending: Uint8Array;
  readonly prepassPending: Uint8Array;
  readonly pendingSpecPromises: Set<Promise<void>>;
  destroyWaiter: Promise<void> | null;
  resolveDestroyWaiter: (() => void) | null;
  activeSpecKey: number;
  activePrepassKey: number;
  usingF16: boolean;
  destroyed: boolean;
  initToken: number;
}

/** Allocates long-lived GPU handle and specialization cache container owned by `DiggingPass`. */
export function createDiggingGpuState(): DiggingGpuState {
  return {
    device: null,
    pool: null,
    paletteBuffer: null,
    instanceBuffer: null,
    bgl: null,
    pipelineLayout: null,
    module: null,
    vertexBuffers: null,
    primitive: null,
    supportsAsyncPipeline: false,
    bindGroup: null,
    cachedFrameUniforms: null,
    litGreaterPipeline: null,
    litEqualPipeline: null,
    debugGreaterPipeline: null,
    debugEqualPipeline: null,
    prepassPipeline: null,
    litGreaterSpecs: new Array(LIT_SPEC_COUNT).fill(null),
    litEqualSpecs: new Array(LIT_SPEC_COUNT).fill(null),
    prepassSpecs: new Array(PREPASS_SPEC_COUNT).fill(null),
    litGreaterPending: new Uint8Array(LIT_SPEC_COUNT),
    litEqualPending: new Uint8Array(LIT_SPEC_COUNT),
    prepassPending: new Uint8Array(PREPASS_SPEC_COUNT),
    pendingSpecPromises: new Set<Promise<void>>(),
    destroyWaiter: null,
    resolveDestroyWaiter: null,
    activeSpecKey: DEFAULT_LIT_SPEC_KEY,
    activePrepassKey: DEFAULT_PREPASS_SPEC_KEY,
    usingF16: false,
    destroyed: false,
    initToken: 0,
  };
}

/** Releases all GPU buffers, atlas pool, pipelines, and resets pending promises. */
export function releaseDiggingGpuState(gpu: DiggingGpuState): void {
  gpu.usingF16 = false;
  const pool = gpu.pool;
  const paletteBuffer = gpu.paletteBuffer;
  const instanceBuffer = gpu.instanceBuffer;
  gpu.pool = null;
  gpu.paletteBuffer = null;
  gpu.instanceBuffer = null;
  gpu.bgl = null;
  gpu.pipelineLayout = null;
  gpu.module = null;
  gpu.vertexBuffers = null;
  gpu.primitive = null;
  gpu.supportsAsyncPipeline = false;
  gpu.bindGroup = null;
  gpu.cachedFrameUniforms = null;
  gpu.litGreaterPipeline = null;
  gpu.litEqualPipeline = null;
  gpu.debugGreaterPipeline = null;
  gpu.debugEqualPipeline = null;
  gpu.prepassPipeline = null;
  gpu.litGreaterSpecs.fill(null);
  gpu.litEqualSpecs.fill(null);
  gpu.prepassSpecs.fill(null);
  gpu.litGreaterPending.fill(0);
  gpu.litEqualPending.fill(0);
  gpu.prepassPending.fill(0);
  gpu.pendingSpecPromises.clear();
  gpu.resolveDestroyWaiter?.();
  gpu.resolveDestroyWaiter = null;
  gpu.destroyWaiter = null;
  gpu.activeSpecKey = DEFAULT_LIT_SPEC_KEY;
  gpu.activePrepassKey = DEFAULT_PREPASS_SPEC_KEY;
  gpu.device = null;
  safeDestroy(pool);
  safeDestroy(paletteBuffer);
  safeDestroy(instanceBuffer);
}

/** Waits for any in-flight specialized prepass/lit pipeline compilations to settle cleanly. */
export async function waitForDiggingPendingPipelines(gpu: DiggingGpuState): Promise<void> {
  const token = gpu.initToken;
  while (gpu.pendingSpecPromises.size > 0 && token === gpu.initToken) {
    if (!gpu.destroyWaiter) {
      gpu.destroyWaiter = new Promise<void>((resolve) => {
        gpu.resolveDestroyWaiter = resolve;
      });
    }
    await Promise.race([Promise.all([...gpu.pendingSpecPromises]), gpu.destroyWaiter]);
  }
}

/** Initializes shaders, baseline pipelines, atlas pool, palette, and instance buffers. */
export async function initDiggingGpuResources(
  gpu: DiggingGpuState,
  device: GPUDevice,
  token: number,
  maxVertexBytes: number,
  maxIndexBytes: number,
  instanceByteLength: number,
  onResetPrepared: () => void,
): Promise<boolean> {
  let pool: DigAtlasPool | null = null;
  let paletteBuffer: GPUBuffer | null = null;
  let instanceBuffer: GPUBuffer | null = null;
  try {
    const bgl = device.createBindGroupLayout({
      label: 'digging-bgl',
      entries: [
        {
          binding: 0,
          visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 1, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
      ],
    });
    const layout = device.createPipelineLayout({
      label: 'digging-layout',
      bindGroupLayouts: [bgl],
    });
    const wantsF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const vertexBuffers: GPUVertexBufferLayout[] = [
      {
        arrayStride: DIG_VERTEX_STRIDE_BYTES,
        stepMode: 'vertex',
        attributes: [
          { shaderLocation: 0, offset: 0, format: 'float32x3' },
          { shaderLocation: 1, offset: 12, format: 'snorm8x4' },
          { shaderLocation: 2, offset: 16, format: 'uint32' },
        ],
      },
    ];
    const primitive: GPUPrimitiveState = {
      topology: 'triangle-list',
      frontFace: 'cw',
      cullMode: 'back',
    };
    const compile = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
      typeof device.createRenderPipelineAsync === 'function'
        ? device.createRenderPipelineAsync(desc)
        : Promise.resolve(device.createRenderPipeline(desc));

    const compileAll = async (f16: boolean) => {
      const nextModule = device.createShaderModule({
        label: f16 ? 'digging-shader-f16' : 'digging-shader',
        code: f16 ? DIGGING_SHADER_F16_WGSL : DIGGING_SHADER_WGSL,
      });
      const pipelines = await Promise.all([
        compile({
          label: 'digging-lit-greater',
          layout,
          vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: {
            module: nextModule,
            entryPoint: 'fs',
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        compile({
          label: 'digging-lit-equal',
          layout,
          vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: {
            module: nextModule,
            entryPoint: 'fs',
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
        compile({
          label: 'digging-debug-greater',
          layout,
          vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: {
            module: nextModule,
            entryPoint: 'fsDebug',
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
        compile({
          label: 'digging-debug-equal',
          layout,
          vertex: { module: nextModule, entryPoint: 'vs', buffers: vertexBuffers },
          fragment: {
            module: nextModule,
            entryPoint: 'fsDebug',
            targets: [{ format: SCENE_COLOR_FORMAT }],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        }),
        compile({
          label: 'digging-prepass',
          layout,
          vertex: { module: nextModule, entryPoint: 'vsPrepass', buffers: vertexBuffers },
          fragment: {
            module: nextModule,
            entryPoint: 'fsPrepass',
            targets: [
              { format: RENDER_TARGETS.normalRoughness.format },
              { format: RENDER_TARGETS.motion.format },
            ],
          },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
        }),
      ]);
      return { module: nextModule, pipelines };
    };

    let useF16 = wantsF16;
    let compiled: Awaited<ReturnType<typeof compileAll>>;
    try {
      compiled = await compileAll(wantsF16);
    } catch (err) {
      if (!wantsF16 || gpu.initToken !== token || gpu.destroyed) throw err;
      useF16 = false;
      compiled = await compileAll(false);
    }
    const { module } = compiled;
    const [
      litGreaterPipeline,
      litEqualPipeline,
      debugGreaterPipeline,
      debugEqualPipeline,
      prepassPipeline,
    ] = compiled.pipelines;

    if (gpu.initToken !== token || gpu.destroyed) return false;

    pool = new DigAtlasPool(device, { maxVertexBytes, maxIndexBytes });
    const palette = buildMaterialPalette();
    paletteBuffer = device.createBuffer({
      label: 'digging-material-palette',
      size: palette.byteLength,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });
    device.queue.writeBuffer(paletteBuffer, 0, palette);

    instanceBuffer = device.createBuffer({
      label: 'digging-chunk-instances',
      size: instanceByteLength,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });

    gpu.device = device;
    gpu.usingF16 = useF16;
    gpu.pool = pool;
    gpu.paletteBuffer = paletteBuffer;
    gpu.instanceBuffer = instanceBuffer;
    gpu.bgl = bgl;
    gpu.pipelineLayout = layout;
    gpu.module = module;
    gpu.vertexBuffers = vertexBuffers;
    gpu.primitive = primitive;
    gpu.supportsAsyncPipeline = typeof device.createRenderPipelineAsync === 'function';
    gpu.litGreaterPipeline = litGreaterPipeline;
    gpu.litEqualPipeline = litEqualPipeline;
    gpu.debugGreaterPipeline = debugGreaterPipeline;
    gpu.debugEqualPipeline = debugEqualPipeline;
    gpu.prepassPipeline = prepassPipeline;
    gpu.litGreaterSpecs[DEFAULT_LIT_SPEC_KEY] = litGreaterPipeline;
    gpu.litEqualSpecs[DEFAULT_LIT_SPEC_KEY] = litEqualPipeline;
    gpu.prepassSpecs[DEFAULT_PREPASS_SPEC_KEY] = prepassPipeline;
    gpu.activeSpecKey = DEFAULT_LIT_SPEC_KEY;
    gpu.activePrepassKey = DEFAULT_PREPASS_SPEC_KEY;
    gpu.cachedFrameUniforms = null;
    gpu.bindGroup = null;
    onResetPrepared();
    return true;
  } catch (err) {
    safeDestroy(pool);
    safeDestroy(paletteBuffer);
    safeDestroy(instanceBuffer);
    throw err;
  }
}

/** Creates or reuses bind group matching `frameUniforms`. */
export function ensureDiggingBindGroup(
  gpu: DiggingGpuState,
  frameUniforms: GPUBuffer,
): GPUBindGroup | null {
  if (!gpu.device || !gpu.bgl || !gpu.paletteBuffer || !gpu.instanceBuffer) return null;
  if (gpu.bindGroup && gpu.cachedFrameUniforms === frameUniforms) return gpu.bindGroup;
  const bindGroup = gpu.device.createBindGroup({
    label: 'digging-bg',
    layout: gpu.bgl,
    entries: [
      { binding: 0, resource: { buffer: frameUniforms } },
      { binding: 1, resource: { buffer: gpu.paletteBuffer } },
      { binding: 2, resource: { buffer: gpu.instanceBuffer } },
    ],
  });
  gpu.bindGroup = bindGroup;
  gpu.cachedFrameUniforms = frameUniforms;
  return bindGroup;
}

/** Selects (and lazily compiles) specialized prepass pipeline for active chunk materials. */
export function selectDiggingPrepassPipeline(gpu: DiggingGpuState): GPURenderPipeline | null {
  const key = gpu.activePrepassKey;
  const cached = gpu.prepassSpecs[key];
  if (cached) return cached;
  const fallback = gpu.prepassPipeline;
  if (
    !gpu.prepassPending[key] &&
    gpu.supportsAsyncPipeline &&
    gpu.device &&
    gpu.module &&
    gpu.pipelineLayout &&
    gpu.vertexBuffers &&
    gpu.primitive
  ) {
    gpu.prepassPending[key] = 1;
    const hasFoundation = (key & 1) !== 0 ? 1 : 0;
    const hasRock = (key & 2) !== 0 ? 1 : 0;
    const largeRing = (key & 4) !== 0 ? 1 : 0;
    const token = gpu.initToken;
    const specPromise: Promise<void> = gpu.device
      .createRenderPipelineAsync({
        label: `digging-prepass-s${key}`,
        layout: gpu.pipelineLayout,
        vertex: {
          module: gpu.module,
          entryPoint: 'vsPrepass',
          buffers: gpu.vertexBuffers,
          constants: { DIG_LARGE_RING: largeRing },
        },
        fragment: {
          module: gpu.module,
          entryPoint: 'fsPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
          constants: { DIG_HAS_FOUNDATION: hasFoundation, DIG_HAS_ROCK: hasRock },
        },
        primitive: gpu.primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: true,
          depthCompare: 'greater',
        },
      })
      .then(
        (pipeline) => {
          gpu.pendingSpecPromises.delete(specPromise);
          if (!gpu.destroyed && gpu.initToken === token) {
            gpu.prepassSpecs[key] = pipeline;
          }
        },
        () => {
          gpu.pendingSpecPromises.delete(specPromise);
        },
      );
    gpu.pendingSpecPromises.add(specPromise);
  }
  return fallback;
}

/** Selects (and lazily compiles) specialized lit pipeline for active chunk materials and detail tier. */
export function selectDiggingLitPipeline(
  gpu: DiggingGpuState,
  useEqual: boolean,
  debugSeamOverlay: boolean,
): GPURenderPipeline | null {
  if (debugSeamOverlay) {
    return useEqual ? gpu.debugEqualPipeline : gpu.debugGreaterPipeline;
  }
  const key = gpu.activeSpecKey;
  const specs = useEqual ? gpu.litEqualSpecs : gpu.litGreaterSpecs;
  const cached = specs[key];
  if (cached) return cached;
  const fallback = useEqual ? gpu.litEqualPipeline : gpu.litGreaterPipeline;
  const pending = useEqual ? gpu.litEqualPending : gpu.litGreaterPending;
  if (
    !pending[key] &&
    gpu.supportsAsyncPipeline &&
    gpu.device &&
    gpu.module &&
    gpu.pipelineLayout &&
    gpu.vertexBuffers &&
    gpu.primitive
  ) {
    pending[key] = 1;
    const hasFoundation = (key & 1) !== 0 ? 1 : 0;
    const hasRock = (key & 2) !== 0 ? 1 : 0;
    const detailTier = (key >> 2) & 3;
    const largeRing = (key & 16) !== 0 ? 1 : 0;
    const token = gpu.initToken;
    const specPromise: Promise<void> = gpu.device
      .createRenderPipelineAsync({
        label: useEqual ? `digging-lit-equal-s${key}` : `digging-lit-greater-s${key}`,
        layout: gpu.pipelineLayout,
        vertex: {
          module: gpu.module,
          entryPoint: 'vs',
          buffers: gpu.vertexBuffers,
          constants: { DIG_LARGE_RING: largeRing },
        },
        fragment: {
          module: gpu.module,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT }],
          constants: {
            DIG_HAS_FOUNDATION: hasFoundation,
            DIG_HAS_ROCK: hasRock,
            DIG_DETAIL_TIER: detailTier,
          },
        },
        primitive: gpu.primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: !useEqual,
          depthCompare: useEqual ? 'equal' : 'greater',
        },
      })
      .then(
        (pipeline) => {
          gpu.pendingSpecPromises.delete(specPromise);
          if (!gpu.destroyed && gpu.initToken === token) {
            specs[key] = pipeline;
          }
        },
        () => {
          gpu.pendingSpecPromises.delete(specPromise);
        },
      );
    gpu.pendingSpecPromises.add(specPromise);
  }
  return fallback;
}

/** Encodes indexed draw calls across visible sorted chunk entries. */
export function recordDiggingDraws(
  pass: GPURenderPassEncoder,
  gpu: DiggingGpuState,
  draws: readonly DrawEntry[],
  drawCount: number,
  pipeline: GPURenderPipeline,
  bg: GPUBindGroup,
): void {
  const pool = gpu.pool;
  if (!pool || drawCount === 0) return;
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bg);
  pass.setVertexBuffer(0, pool.vertexBuffer);
  pass.setIndexBuffer(pool.indexBuffer, 'uint32');
  for (let i = 0; i < drawCount; i++) {
    const d = draws[i];
    if (!d) continue;
    const baseVertex = d.slot.vertexOffset / DIG_VERTEX_STRIDE_BYTES;
    const firstIndex = d.slot.indexOffset / 4;
    pass.drawIndexed(d.slot.indexCount, 1, firstIndex, baseVertex, d.instanceIndex);
  }
}
