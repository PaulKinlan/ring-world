// Auto-discovered post-tonemap screen-space survival body cues pass (`?flags=survival`, order 860, #5964).
// Renders edge crystal frost (`cold`), dry warm outer vignette (`thirst`), and cool hypoxia edge vignette (`air`)
// with zero GPU work and zero allocations when all cues are zero or disabled, and static steady cues under `reducedMotion`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type Quality,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import survivalCuesBodyWgsl from './survival-cues.wgsl?raw';
import {
  clampCueUnit,
  DEFAULT_SURVIVAL_CUES_STATE,
  isLinearTargetFormat,
  isSurvivalCuesIdle,
  normalizeSurvivalCuesState,
  packSurvivalCuesUniformsInto,
  SURVIVAL_CUES_FLAG,
  SURVIVAL_CUES_PASS_NAME,
  SURVIVAL_CUES_PASS_ORDER,
  SURVIVAL_CUES_UNIFORM_BYTES,
  SURVIVAL_CUES_UNIFORM_FLOATS,
  type SurvivalCuesInput,
  type SurvivalCuesPassOptions,
  type SurvivalCuesPassStats,
  type SurvivalCuesState,
} from './types.ts';

/** Feature flag gating `SurvivalCuesPass` (`?flags=survival`). */
export const flag = SURVIVAL_CUES_FLAG;

/** Full composed WGSL shader source for `SurvivalCuesPass`. */
export const SURVIVAL_CUES_SHADER_WGSL = composeWgsl(FRAME_UNIFORMS_WGSL, survivalCuesBodyWgsl);

// Numeric WebGPU spec bitflags so headless Node tests never depend on DOM globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const PREMUL_BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

function safeDestroy(resource: { destroy?: () => void } | null | undefined): void {
  if (!resource || typeof resource.destroy !== 'function') return;
  try {
    resource.destroy();
  } catch {
    // Best-effort cleanup on device teardown.
  }
}

function isGpuDeviceLike(value: unknown): value is GPUDevice {
  return (
    Boolean(value) &&
    typeof value === 'object' &&
    typeof (value as GPUDevice).createShaderModule === 'function' &&
    typeof (value as GPUDevice).createBuffer === 'function'
  );
}

export class SurvivalCuesPass implements RenderPass {
  readonly name = SURVIVAL_CUES_PASS_NAME;
  readonly order = SURVIVAL_CUES_PASS_ORDER;

  readonly stats: SurvivalCuesPassStats = {
    lastDrawn: false,
    lastDrawCalls: 0,
    lastSkipReason: 'idle',
    lastUploadedBytes: 0,
    lastTargetFormat: 'none',
    lastCold: 0,
    lastThirst: 0,
    lastAir: 0,
    lastReducedMotion: false,
    lastEnabled: true,
    lastHeroMode: false,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  readonly #pipelines = new Map<GPUTextureFormat, GPURenderPipeline>();
  readonly #bindGroups = new WeakMap<GPUBuffer, GPUBindGroup>();

  #state: SurvivalCuesState;
  #quality: Quality;
  #intensityScale: number;
  #initPromise: Promise<void> | null = null;

  readonly #uniforms = new Float32Array(SURVIVAL_CUES_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    SURVIVAL_CUES_UNIFORM_FLOATS,
  );
  readonly #uploadedWords = new Uint32Array(SURVIVAL_CUES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts: SurvivalCuesPassOptions = {}) {
    const base: SurvivalCuesState = {
      ...DEFAULT_SURVIVAL_CUES_STATE,
      ...(opts.enabled !== undefined ? { enabled: opts.enabled === true } : {}),
      ...(opts.reducedMotion !== undefined ? { reducedMotion: opts.reducedMotion === true } : {}),
    };
    this.#state = normalizeSurvivalCuesState(opts.initialState, base);
    this.#quality = opts.quality === 'high' ? 'high' : 'low';
    this.#intensityScale =
      opts.intensityScale !== undefined ? clampCueUnit(opts.intensityScale) : 1;
    this.#passDesc = {
      label: SURVIVAL_CUES_PASS_NAME,
      colorAttachments: [this.#colorAttachment],
    };
  }

  get device(): GPUDevice | null {
    return this.#device;
  }

  /** Returns the current clamped cue state (`cold`, `thirst`, `air`, `enabled`, `reducedMotion`). */
  getState(): Readonly<SurvivalCuesState> {
    return this.#state;
  }

  /** Sets one or more body cue intensities (`0..1`) and optional accessibility flags cleanly. */
  set(input: SurvivalCuesInput): void {
    this.#state = normalizeSurvivalCuesState(input, this.#state);
  }

  /** Accessibility off switch: `false` disables all cue drawing and uniform uploads immediately. */
  setEnabled(enabled: boolean): void {
    this.#state = { ...this.#state, enabled: enabled === true };
  }

  /** Accessibility reduced-motion switch: `true` freezes subtle frost shimmer and breath modulation. */
  setReducedMotion(reducedMotion: boolean): void {
    this.#state = { ...this.#state, reducedMotion: reducedMotion === true };
  }

  /** Optional quality tier override (`'low'` laptop vs `'high'` hero). */
  setQuality(quality: Quality): void {
    this.#quality = quality === 'high' ? 'high' : 'low';
  }

  setRing(_ring: RingSpec): void {
    // Screen-space cues depend on player needs and viewport dimensions rather than ring geometry.
  }

  /** Initializes GPU resources eagerly and pre-warms standard swapchain pipelines. */
  async init(device: GPUDevice, _ring?: RingSpec): Promise<void> {
    if (this.#destroyed) return;
    if (this.#device === device && this.#initPromise) {
      await this.#initPromise;
      return;
    }
    const token = ++this.#initToken;
    this.#initGpuSync(device, token);
    const run = this.#prewarmPipelines(device, token);
    this.#initPromise = run;
    await run;
  }

  /** Synchronously prepares shader module, uniform buffer, and layout when handed a live `GPUDevice`. */
  initSync(device: GPUDevice): void {
    if (this.#destroyed) return;
    if (this.#device === device && this.#paramsBuffer) return;
    const token = ++this.#initToken;
    this.#initGpuSync(device, token);
    this.#initPromise = this.#prewarmPipelines(device, token).catch(() => {});
  }

  #initGpuSync(device: GPUDevice, token: number): void {
    this.#releaseGpuResources();
    const layout = device.createBindGroupLayout({
      label: SURVIVAL_CUES_PASS_NAME,
      entries: [
        { binding: 0, visibility: GPU_STAGE_FRAGMENT, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({
      label: SURVIVAL_CUES_PASS_NAME,
      bindGroupLayouts: [layout],
    });
    const module = device.createShaderModule({
      label: SURVIVAL_CUES_PASS_NAME,
      code: SURVIVAL_CUES_SHADER_WGSL,
    });
    const paramsBuffer = device.createBuffer({
      label: `${SURVIVAL_CUES_PASS_NAME}-uniforms`,
      size: SURVIVAL_CUES_UNIFORM_BYTES,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });
    if (this.#initToken !== token || this.#destroyed) {
      safeDestroy(paramsBuffer);
      return;
    }
    this.#device = device;
    this.#layout = layout;
    this.#pipelineLayout = pipelineLayout;
    this.#module = module;
    this.#paramsBuffer = paramsBuffer;
    this.#hasUploadedUniforms = false;
  }

  async #prewarmPipelines(device: GPUDevice, token: number): Promise<void> {
    await this.#ensurePipelineAsync(device, 'bgra8unorm', token);
    if (this.#initToken !== token || this.#destroyed) return;
    await this.#ensurePipelineAsync(device, 'rgba8unorm', token);
    if (this.#initToken !== token || this.#destroyed) return;
    await this.#ensurePipelineAsync(device, SCENE_COLOR_FORMAT, token);
  }

  #pipelineDescriptor(
    pipelineLayout: GPUPipelineLayout,
    module: GPUShaderModule,
    format: GPUTextureFormat,
  ): GPURenderPipelineDescriptor {
    return {
      label: `${SURVIVAL_CUES_PASS_NAME} (${format})`,
      layout: pipelineLayout,
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: isLinearTargetFormat(format) ? 'fsLinearTarget' : 'fsSrgbEncode',
        targets: [{ format, blend: PREMUL_BLEND }],
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };
  }

  async #ensurePipelineAsync(
    device: GPUDevice,
    format: GPUTextureFormat,
    token: number,
  ): Promise<GPURenderPipeline | null> {
    const cached = this.#pipelines.get(format);
    if (cached) return cached;
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return null;
    const desc = this.#pipelineDescriptor(pipelineLayout, module, format);
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(desc)
        : device.createRenderPipeline(desc);
    if (this.#initToken !== token || this.#destroyed) return null;
    this.#pipelines.set(format, pipeline);
    return pipeline;
  }

  #getOrCreatePipeline(device: GPUDevice, format: GPUTextureFormat): GPURenderPipeline | null {
    const cached = this.#pipelines.get(format);
    if (cached) return cached;
    const pipelineLayout = this.#pipelineLayout;
    const module = this.#module;
    if (!pipelineLayout || !module) return null;
    const pipeline = device.createRenderPipeline(
      this.#pipelineDescriptor(pipelineLayout, module, format),
    );
    this.#pipelines.set(format, pipeline);
    return pipeline;
  }

  #bindGroupFor(device: GPUDevice, frameUniforms: GPUBuffer): GPUBindGroup | null {
    const cached = this.#bindGroups.get(frameUniforms);
    if (cached) return cached;
    const layout = this.#layout;
    const params = this.#paramsBuffer;
    if (!layout || !params) return null;
    const group = device.createBindGroup({
      label: SURVIVAL_CUES_PASS_NAME,
      layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: params } },
      ],
    });
    this.#bindGroups.set(frameUniforms, group);
    return group;
  }

  #recordSkipped(reason: SurvivalCuesPassStats['lastSkipReason'], activeQuality: Quality): void {
    const s = this.stats;
    s.lastDrawn = false;
    s.lastDrawCalls = 0;
    s.lastSkipReason = reason;
    s.lastUploadedBytes = 0;
    s.lastTargetFormat = 'none';
    s.lastCold = this.#state.cold;
    s.lastThirst = this.#state.thirst;
    s.lastAir = this.#state.air;
    s.lastReducedMotion = this.#state.reducedMotion;
    s.lastEnabled = this.#state.enabled;
    s.lastHeroMode = activeQuality === 'high';
  }

  encode(ctx: FrameContext): void {
    const effectiveQuality = ctx?.quality === 'high' ? 'high' : this.#quality;
    if (this.#destroyed) {
      this.#recordSkipped('destroyed', effectiveQuality);
      return;
    }
    if (!this.#state.enabled) {
      this.#recordSkipped('disabled', effectiveQuality);
      return;
    }
    if (isSurvivalCuesIdle(this.#state) || this.#intensityScale <= 0) {
      this.#recordSkipped('idle', effectiveQuality);
      return;
    }

    const device = this.#device;
    const paramsBuffer = this.#paramsBuffer;
    if (!device || !paramsBuffer) {
      this.#recordSkipped('uninitialized', effectiveQuality);
      return;
    }
    if (!ctx?.encoder || !ctx.frameUniforms) {
      this.#recordSkipped('no-output-target', effectiveQuality);
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const hasOverlayOutput = Boolean(hifi.outputView);
    const outView = hasOverlayOutput ? hifi.outputView : ctx.colorView;
    const outFormat: GPUTextureFormat = hasOverlayOutput
      ? (hifi.outputFormat ?? hifi.outputTexture?.format ?? 'bgra8unorm')
      : SCENE_COLOR_FORMAT;
    if (!outView) {
      this.#recordSkipped('no-output-target', effectiveQuality);
      return;
    }

    const rawW = hasOverlayOutput
      ? (hifi.outputTexture?.width ?? hifi.targets?.outputWidth ?? ctx.width)
      : ctx.width;
    const rawH = hasOverlayOutput
      ? (hifi.outputTexture?.height ?? hifi.targets?.outputHeight ?? ctx.height)
      : ctx.height;
    const w = Number.isFinite(rawW) ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.#recordSkipped('zero-viewport', effectiveQuality);
      return;
    }

    const pipeline = this.#getOrCreatePipeline(device, outFormat);
    const bindGroup = this.#bindGroupFor(device, ctx.frameUniforms);
    if (!pipeline || !bindGroup) {
      this.#recordSkipped('uninitialized', effectiveQuality);
      return;
    }

    packSurvivalCuesUniformsInto(this.#uniforms, this.#state, {
      width: w,
      height: h,
      timeS: ctx.timeS,
      quality: effectiveQuality,
      intensityScale: this.#intensityScale,
    });

    let dirty = !this.#hasUploadedUniforms;
    const words = this.#uniformWords;
    const uploaded = this.#uploadedWords;
    if (!dirty) {
      for (let i = 0; i < SURVIVAL_CUES_UNIFORM_FLOATS; i++) {
        if (words[i] !== uploaded[i]) {
          dirty = true;
          break;
        }
      }
    }
    let uploadedBytes = 0;
    if (dirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        SURVIVAL_CUES_UNIFORM_BYTES,
      );
      uploaded.set(words);
      this.#hasUploadedUniforms = true;
      uploadedBytes = SURVIVAL_CUES_UNIFORM_BYTES;
    }

    this.#colorAttachment.view = outView;
    const pass = ctx.encoder.beginRenderPass(this.#passDesc);
    try {
      applySharedColorViewport(pass, w, h, ctx.width, ctx.height);
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, bindGroup);
      pass.draw(24, 1, 0, 0);
    } finally {
      pass.end();
    }

    const s = this.stats;
    s.lastDrawn = true;
    s.lastDrawCalls = 1;
    s.lastSkipReason = 'ok';
    s.lastUploadedBytes = uploadedBytes;
    s.lastTargetFormat = outFormat;
    s.lastCold = this.#uniforms[0] ?? 0;
    s.lastThirst = this.#uniforms[1] ?? 0;
    s.lastAir = this.#uniforms[2] ?? 0;
    s.lastReducedMotion = this.#state.reducedMotion;
    s.lastEnabled = this.#state.enabled;
    s.lastHeroMode = effectiveQuality === 'high';
  }

  #releaseGpuResources(): void {
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipelines.clear();
    this.#layout = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#device = null;
    this.#hasUploadedUniforms = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#initPromise = null;
    this.#releaseGpuResources();
    this.#recordSkipped('destroyed', this.#quality);
  }
}

/**
 * Factory producing a `SurvivalCuesPass`.
 * Accepts either `(device, opts)` (`docs/tasks/render-survival-cues.md`) or `(opts?)` for `RenderPassFactory`.
 */
export function createSurvivalCuesPass(opts?: SurvivalCuesPassOptions): SurvivalCuesPass;
export function createSurvivalCuesPass(
  device: GPUDevice | null | undefined,
  opts?: SurvivalCuesPassOptions,
): SurvivalCuesPass;
export function createSurvivalCuesPass(
  deviceOrOpts?: GPUDevice | SurvivalCuesPassOptions | null,
  maybeOpts?: SurvivalCuesPassOptions,
): SurvivalCuesPass {
  const hasDevice = isGpuDeviceLike(deviceOrOpts);
  const opts = hasDevice
    ? (maybeOpts ?? {})
    : ((deviceOrOpts as SurvivalCuesPassOptions | null | undefined) ?? {});
  const pass = new SurvivalCuesPass(opts);
  if (hasDevice) {
    pass.initSync(deviceOrOpts);
  }
  return pass;
}

const survivalCuesPassFactory: RenderPassFactory = () => createSurvivalCuesPass();
export default survivalCuesPassFactory;
