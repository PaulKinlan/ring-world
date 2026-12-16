// Live ?flags=shader-debug buffer inspector pass (orders 795..798, Deliverable 3 of #187).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
// Visualizes reversed-Z scene depth, reconstructed world-space surface normals, and
// logarithmic distance contours without modifying any geometry pass or core contract.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  type ShaderDebugMode,
  type ShaderDebugProbe,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import commonWgsl from './common.wgsl?raw';
import { ShaderDebugProbeSampler } from './probe.ts';
import shaderDebugBodyWgsl from './shader-debug.wgsl?raw';

export const flag = 'shader-debug';

/**
 * Scene-space debug order (`795..798` across modes): strictly after `DEBUG_GRID_ORDER`
 * (`790`) so depth-buffer inspection sees debug-grid geometry, and strictly before
 * `PASS_ORDER.resolve` (`800`) / `PASS_ORDER.post` (`850`) so M1.5 resolve and tone-map
 * present the inspector output instead of discarding writes to `ctx.colorView`.
 */
export const SHADER_DEBUG_ORDER = PASS_ORDER.resolve - 5;

export const SHADER_DEBUG_WGSL = `${FRAME_UNIFORMS_WGSL}\n${commonWgsl}\n${shaderDebugBodyWgsl}`;

export type { ShaderDebugMode, ShaderDebugProbe };

const MODE_INDEX: Record<ShaderDebugMode, number> = {
  split: 0,
  depth: 1,
  normals: 2,
  distance: 3,
};

export interface ShaderDebugOptions {
  /** Initial visualization mode (default 'split': depth left, normals right). */
  mode?: ShaderDebugMode;
  /** Horizontal split position in [0, 1] for 'split' mode (default 0.5). */
  splitX?: number;
  /** Upper log10(metres) range for depth heatmap (default 5 -> 100 km). */
  maxLogRange?: number;
  /** Optional pass name override (defaults to 'shader-debug' for split, 'shader-debug-<mode>' otherwise). */
  name?: string;
}

function isShaderDebugMode(mode: unknown): mode is ShaderDebugMode {
  return typeof mode === 'string' && Object.hasOwn(MODE_INDEX, mode);
}

/** Pure TypeScript mirror of `modeIndex` mapping for unit testing and UI wiring. */
export function shaderDebugModeIndex(mode: ShaderDebugMode): number {
  return isShaderDebugMode(mode) ? MODE_INDEX[mode] : 0;
}

/** Pure TypeScript mirror of `depthHeatmap` in `shader-debug.wgsl`. */
export function evalDepthHeatmap(t: number): [number, number, number] {
  const x = Number.isFinite(t) ? Math.max(0, Math.min(1, t)) : 0;
  const lerp3 = (
    a: readonly [number, number, number],
    b: readonly [number, number, number],
    k: number,
  ): [number, number, number] => [
    a[0] + (b[0] - a[0]) * k,
    a[1] + (b[1] - a[1]) * k,
    a[2] + (b[2] - a[2]) * k,
  ];
  const c0: readonly [number, number, number] = [0.98, 0.85, 0.25];
  const c1: readonly [number, number, number] = [0.18, 0.8, 0.44];
  const c2: readonly [number, number, number] = [0.1, 0.55, 0.88];
  const c3: readonly [number, number, number] = [0.16, 0.14, 0.45];
  if (x < 0.3333) return lerp3(c0, c1, x * 3);
  if (x < 0.6667) return lerp3(c1, c2, (x - 0.3333) * 3);
  return lerp3(c2, c3, (x - 0.6667) * 3);
}

/** Pure TypeScript mirror of `evalDepthColor` in `shader-debug.wgsl`. */
export function evalDepthColor(
  depth: number,
  nearM = NEAR_M,
  maxLogRange = 5,
): [number, number, number] {
  if (!Number.isFinite(depth) || depth <= 0 || !Number.isFinite(nearM) || nearM <= 0) {
    return [0.02, 0.025, 0.06];
  }
  const safeRange = Number.isFinite(maxLogRange) ? Math.max(1, maxLogRange) : 5;
  const linearM = nearM / depth;
  const logD = Math.log2(Math.max(linearM, 0.1)) * 0.30103;
  const t = Math.max(0, Math.min(1, (logD + 1) / (safeRange + 1)));
  return evalDepthHeatmap(t);
}

// Spec-defined WebGPU bitflag fallbacks so ShaderDebugPass works in headless Node runtimes
// where browser WebGPU globals are absent.
const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;

function gpuShaderStageFragment(): number {
  return (
    (globalThis as { GPUShaderStage?: { FRAGMENT?: number } }).GPUShaderStage?.FRAGMENT ??
    GPU_SHADER_STAGE_FRAGMENT
  );
}

function gpuUniformCopyDstUsage(): number {
  const usage = (globalThis as { GPUBufferUsage?: { UNIFORM?: number; COPY_DST?: number } })
    .GPUBufferUsage;
  return (
    (usage?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM) | (usage?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST)
  );
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class ShaderDebugPass implements RenderPass {
  readonly name: string;
  readonly order: number;

  #mode: ShaderDebugMode;
  #splitX: number;
  #maxLogRange: number;
  #dirty = true;
  #destroyed = false;
  #initToken = 0;
  #lastUploadedBytes = 0;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #probe = new ShaderDebugProbeSampler();

  readonly #paramsData = new Float32Array(4);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'shader-debug',
    colorAttachments: [this.#color],
  };

  constructor(opts: ShaderDebugOptions = {}) {
    const safeOpts =
      opts && typeof opts === 'object' && !Array.isArray(opts)
        ? (opts as Record<string, unknown>)
        : {};
    const ownMode = Object.hasOwn(safeOpts, 'mode') ? safeOpts.mode : undefined;
    const ownName = Object.hasOwn(safeOpts, 'name') ? safeOpts.name : undefined;
    const ownSplit = Object.hasOwn(safeOpts, 'splitX') ? safeOpts.splitX : undefined;
    const ownRange = Object.hasOwn(safeOpts, 'maxLogRange') ? safeOpts.maxLogRange : undefined;

    this.#mode = isShaderDebugMode(ownMode) ? ownMode : 'split';
    this.name =
      typeof ownName === 'string' && ownName.length > 0
        ? ownName
        : this.#mode === 'split'
          ? 'shader-debug'
          : `shader-debug-${this.#mode}`;
    this.order = SHADER_DEBUG_ORDER + MODE_INDEX[this.#mode];
    const rawSplit = typeof ownSplit === 'number' ? ownSplit : 0.5;
    this.#splitX = Number.isFinite(rawSplit) ? Math.max(0, Math.min(1, rawSplit)) : 0.5;
    const rawRange = typeof ownRange === 'number' ? ownRange : 5;
    this.#maxLogRange = Number.isFinite(rawRange) ? Math.max(1, rawRange) : 5;
  }

  get mode(): ShaderDebugMode {
    return this.#mode;
  }

  /** Bytes uploaded to the uniform buffer on the most recent encode() call (0 on steady-state frames). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  setMode(mode: ShaderDebugMode): void {
    if (!isShaderDebugMode(mode) || this.#mode === mode) return;
    this.#mode = mode;
    this.#dirty = true;
  }

  setSplitX(splitX: number): void {
    if (!Number.isFinite(splitX)) return;
    const clamped = Math.max(0, Math.min(1, splitX));
    if (this.#splitX === clamped) return;
    this.#splitX = clamped;
    this.#dirty = true;
  }

  /** Queues an on-demand 1x1 depth/normal compute probe at normalized viewport `[normX, normY]`. */
  requestProbe(normX: number, normY: number): Promise<ShaderDebugProbe | null> {
    return this.#probe.request(normX, normY);
  }

  #releaseGpuResources(): void {
    const paramsBuffer = this.#paramsBuffer;
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundUniforms = null;
    this.#boundDepthView = null;
    this.#lastUploadedBytes = 0;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    safeDestroy(paramsBuffer);
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#probe.reset();
    this.#releaseGpuResources();

    const fragmentStage = gpuShaderStageFragment();
    const layout = device.createBindGroupLayout({
      label: 'shader-debug',
      entries: [
        { binding: 0, visibility: fragmentStage, buffer: { type: 'uniform' } },
        { binding: 1, visibility: fragmentStage, buffer: { type: 'uniform' } },
        { binding: 2, visibility: fragmentStage, texture: { sampleType: 'depth' } },
      ],
    });
    const module = device.createShaderModule({ label: 'shader-debug', code: SHADER_DEBUG_WGSL });
    // No depthStencil attachment so we can sample ctx.depthView as texture_depth_2d safely.
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'shader-debug',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [{ format: SCENE_COLOR_FORMAT }],
      },
      primitive: { topology: 'triangle-list' },
    };
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    if (this.#destroyed || token !== this.#initToken) return;

    let paramsBuffer: GPUBuffer;
    try {
      paramsBuffer = device.createBuffer({
        label: 'shader-debug params',
        size: 16,
        usage: gpuUniformCopyDstUsage(),
      });
    } catch (err) {
      this.#releaseGpuResources();
      throw err;
    }
    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#paramsBuffer = paramsBuffer;
    this.#dirty = true;
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    this.#lastUploadedBytes = 0;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!device || !pipeline || !layout || !paramsBuffer) return;
    if (!ctx?.encoder || !ctx.frameUniforms || !ctx.colorView || !ctx.depthView) return;

    if (this.#dirty) {
      this.#paramsData[0] = MODE_INDEX[this.#mode];
      this.#paramsData[1] = this.#splitX;
      this.#paramsData[2] = NEAR_M;
      this.#paramsData[3] = this.#maxLogRange;
      device.queue.writeBuffer(paramsBuffer, 0, this.#paramsData);
      this.#dirty = false;
      this.#lastUploadedBytes = this.#paramsData.byteLength;
    }

    if (
      !this.#bindGroup ||
      this.#boundUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'shader-debug',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      const targets = (ctx as HifiFrameContext).targets;
      this.#color.view = ctx.colorView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(3);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
      }
    }
    if (this.#probe.hasPending) {
      this.#probe.encode(device, ctx.encoder, ctx.frameUniforms, ctx.depthView);
    }
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#probe.destroy();
    this.#releaseGpuResources();
  }
}

const factory: RenderPassFactory = () => new ShaderDebugPass();
export default factory;
