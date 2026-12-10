// Auto-discovered M5-C screen-space Survey Lens visor pass (`?flags=gear`, order 785, #1616).
// Zero per-frame allocations in `encode()`, zero GPU work when inactive, depth-reconstruction
// safe under dynamic resolution (`textureDimensions(depthTex, 0)`), and prefers-reduced-motion safe.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl, DEPTH_RECONSTRUCT_WGSL } from '../wgsl/index.ts';
import lensBodyWgsl from './lens.wgsl?raw';
import {
  packSurveyLensUniformsInto,
  SURVEY_LENS_FLAG,
  SURVEY_LENS_PASS_ORDER,
  SURVEY_LENS_UNIFORM_BYTES,
  SURVEY_LENS_UNIFORM_FLOATS,
  type SurveyLensPassStats,
  type SurveyLensState,
} from './types.ts';

/** Feature flag gating `SurveyLensPass` (`?flags=gear`). */
export const flag = SURVEY_LENS_FLAG;

/** Full composed WGSL source for `SurveyLensPass`. */
export const SURVEY_LENS_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  DEPTH_RECONSTRUCT_WGSL,
  lensBodyWgsl,
);

// Numeric WebGPU spec bitflags so headless Node unit tests never require DOM globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const ALPHA_BLEND: GPUBlendState = {
  color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

export class SurveyLensPass implements RenderPass {
  readonly name = 'survey-lens';
  readonly order = SURVEY_LENS_PASS_ORDER;

  readonly stats: SurveyLensPassStats = {
    lastDrawn: false,
    lastCoalesced: false,
    lastMode: 'standard',
    lastRangeM: 0,
    lastMarkerCount: 0,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #baseDesc: GPURenderPipelineDescriptor | null = null;
  readonly #specPipes = new Map<number, GPURenderPipeline>();
  readonly #specPending = new Set<number>();
  #pendingSpecCount = 0;
  readonly #specWaiters = new Set<() => void>();
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #lensState: SurveyLensState | null = null;
  #reducedMotion = false;
  readonly #uniforms = new Float32Array(SURVEY_LENS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    SURVEY_LENS_UNIFORM_FLOATS,
  );
  readonly #uploadedUniformWords = new Uint32Array(SURVEY_LENS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'survey-lens',
    colorAttachments: [this.#colorAttachment],
  };

  /** Updates active lens configuration (`null` or `{ active: false }` disables rendering at 0 cost). */
  setLensState(state: SurveyLensState | null): void {
    this.#lensState = state && typeof state === 'object' && !Array.isArray(state) ? state : null;
  }

  /** Freezes animated scan sweeps and pulses cleanly when `prefers-reduced-motion` is enabled. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Number of async specialized pipeline variants currently compiling. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecCount;
  }

  /** Resolves once all in-flight specialized async pipeline compiles settle (or pass is destroyed). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#pendingSpecCount === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#specWaiters.add(resolve);
    });
  }

  #notifySpecWaiters(): void {
    if (this.#pendingSpecCount !== 0) return;
    for (const resolve of this.#specWaiters) resolve();
    this.#specWaiters.clear();
  }

  #releaseResources(): void {
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#baseDesc = null;
    this.#specPipes.clear();
    this.#specPending.clear();
    this.#pendingSpecCount = 0;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
    this.#hasUploadedUniforms = false;
    this.stats.lastUploadedBytes = 0;
    this.#notifySpecWaiters();
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#releaseResources();

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const mod = device.createShaderModule({
        label: 'survey-lens',
        code: SURVEY_LENS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'survey-lens',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT | GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
        ],
      });
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'survey-lens',
        layout: device.createPipelineLayout({ label: 'survey-lens', bindGroupLayouts: [layout] }),
        vertex: { module: mod, entryPoint: 'vs' },
        fragment: {
          module: mod,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: ALPHA_BLEND }],
        },
        primitive: { topology: 'triangle-list' },
      };
      const pipes = await createSharedColorPipelines(
        device,
        baseDesc,
        () => this.#destroyed || token !== this.#initToken,
      );
      if (!pipes) return;

      paramsBuffer = device.createBuffer({
        label: 'survey-lens-uniforms',
        size: SURVEY_LENS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#baseDesc = baseDesc;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {}
      this.#releaseResources();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastDrawn = false;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const rawW =
      hifi.targets?.internalWidth !== undefined &&
      Number.isFinite(hifi.targets.internalWidth) &&
      hifi.targets.internalWidth >= 1
        ? hifi.targets.internalWidth
        : ctx.width;
    const rawH =
      hifi.targets?.internalHeight !== undefined &&
      Number.isFinite(hifi.targets.internalHeight) &&
      hifi.targets.internalHeight >= 1
        ? hifi.targets.internalHeight
        : ctx.height;
    if (!(Number.isFinite(rawW) && rawW > 0) || !(Number.isFinite(rawH) && rawH > 0)) {
      return;
    }

    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const useShared = Boolean(shared?.encoder && sharedPipe);
    if (!useShared && (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function')) {
      return;
    }

    const packed = packSurveyLensUniformsInto(
      this.#lensState,
      ring,
      ctx.view,
      this.#reducedMotion,
      this.#uniforms,
    );
    this.stats.lastMode = packed.mode;
    this.stats.lastRangeM = packed.rangeM;
    this.stats.lastMarkerCount = packed.markerCount;
    if (!packed.active) return;

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < SURVEY_LENS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#uploadedUniformWords[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      this.#uploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        SURVEY_LENS_UNIFORM_BYTES,
      );
      this.stats.lastUploadedBytes = SURVEY_LENS_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'survey-lens',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const markerCount = Math.min(4, Math.max(0, packed.markerCount | 0));
    const hasPulse = (this.#uniforms[8] ?? 0) > 0;
    const hasContour = (this.#uniforms[4] ?? 0) > 1e-4;
    const hasHydro = (this.#uniforms[5] ?? 0) > 1e-4;
    const hasRuin = (this.#uniforms[6] ?? 0) > 1e-4;

    if (useShared && shared && sharedPipe) {
      const isRoDepth = shared.hasDepth && shared.hasReadOnlyDepth === true;
      const activePipe = this.#pipelineFor(
        device,
        markerCount,
        hasPulse,
        hasContour,
        hasHydro,
        hasRuin,
        isRoDepth,
        sharedPipe,
      );
      applySharedColorViewport(
        shared.encoder,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(activePipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.stats.lastDrawn = true;
      this.stats.lastCoalesced = true;
      return;
    }

    const activePipe = this.#pipelineFor(
      device,
      markerCount,
      hasPulse,
      hasContour,
      hasHydro,
      hasRuin,
      false,
      pipeline,
    );
    this.#colorAttachment.view = ctx.colorView;
    let rp: GPURenderPassEncoder | null = null;
    try {
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(activePipe);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
      this.stats.lastDrawn = true;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  #pipelineFor(
    device: GPUDevice,
    markerCount: number,
    hasPulse: boolean,
    hasContour: boolean,
    hasHydro: boolean,
    hasRuin: boolean,
    isReadOnlyDepth: boolean,
    fallback: GPURenderPipeline,
  ): GPURenderPipeline {
    const key =
      (isReadOnlyDepth ? 128 : 0) |
      ((markerCount & 7) << 4) |
      (hasPulse ? 8 : 0) |
      (hasContour ? 4 : 0) |
      (hasHydro ? 2 : 0) |
      (hasRuin ? 1 : 0);
    const cached = this.#specPipes.get(key);
    if (cached) return cached;
    const baseDesc = this.#baseDesc;
    if (
      !this.#specPending.has(key) &&
      baseDesc?.fragment &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      this.#specPending.add(key);
      this.#pendingSpecCount++;
      const token = this.#initToken;
      const desc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: isReadOnlyDepth ? 'survey-lens (ro-depth)' : 'survey-lens',
        ...(isReadOnlyDepth ? { depthStencil: READ_ONLY_DEPTH_STENCIL } : {}),
        fragment: {
          ...baseDesc.fragment,
          constants: {
            SL_USE_SPEC: 1,
            SL_MARKER_COUNT: markerCount,
            SL_HAS_PULSE: hasPulse ? 1 : 0,
            SL_HAS_CONTOUR: hasContour ? 1 : 0,
            SL_HAS_HYDRO: hasHydro ? 1 : 0,
            SL_HAS_RUIN: hasRuin ? 1 : 0,
          },
        },
      };
      device.createRenderPipelineAsync(desc).then(
        (pipe) => {
          if (token === this.#initToken && !this.#destroyed) {
            this.#specPipes.set(key, pipe);
            this.#specPending.delete(key);
            this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
            this.#notifySpecWaiters();
          }
        },
        () => {
          if (token === this.#initToken && !this.#destroyed) {
            this.#specPending.delete(key);
            this.#pendingSpecCount = Math.max(0, this.#pendingSpecCount - 1);
            this.#notifySpecWaiters();
          }
        },
      );
    }
    return fallback;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#releaseResources();
  }
}

const createSurveyLensPass: RenderPassFactory = () => new SurveyLensPass();
export default createSurveyLensPass;
