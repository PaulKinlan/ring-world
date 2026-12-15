// The temporal resolve pass (order 800): temporal anti-aliasing with upscaling from the
// internal resolution to the output (34, "The frame"; docs/tasks/render-taa.md). The
// shader and what it does are in resolve.wgsl; the jitter it relies on is jitter.ts and
// the internal resolution is chosen by dynres.ts.
//
// It reads, from the frame context: scene colour and depth at the internal resolution,
// the `motion` target where there is one, last frame's `history`, and the frame uniforms
// (`invViewProj`, `prevViewProj`, `jitter`). It writes the resolved image, at the output
// resolution, into `targets.historyWrite`: that texture is both this frame's output (the
// post pass at 850 reads it) and next frame's history.
//
// Until the frame loop provides `ctx.targets` (task render-hifi-integration) there is
// nothing to resolve and `encode` does nothing.
//
// With `taa: false` in the quality tier it is a plain bilinear upscale of this frame.
//
// `frameHooks` is what the frame loop calls before it draws: this frame's jitter, the
// internal resolution, and the GPU time that dynamic resolution steers by.
import {
  FRAME_BUDGET_MS,
  type FrameContext,
  isQualityPreset,
  PASS_ORDER,
  QUALITY_LEVEL_OF,
  QUALITY_PRESET_SETTINGS,
  QUALITY_TIERS,
  type Quality,
  type QualityLevel,
  type QualityPreset,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { type HdrRgbStorageFormat, selectHdrRgbStorageFormat } from '../device/capabilities.ts';
import {
  type BloomSeedChannel,
  bloomSeedChannel,
  bloomSeedQuarterSize,
  clearBloomSeed,
  publishBloomSeed,
  supportsSubgroup32BloomSeed,
  wantsBloomSeed,
} from '../frame/bloom-seed.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { DynamicResolution, type DynResFloorInfo, type DynResStepInfo } from './dynres.ts';
import { jitterNdc } from './jitter.ts';
import {
  buildResolveComputeWgsl,
  buildResolveSeedWgsl,
  buildResolveWgsl,
  RESOLVE_COMPUTE_MOTION_BODY,
  selectSeedModuleCode,
} from './reactive.ts';
import { MOTION_UNWRITTEN } from './reproject.ts';

export { buildResolveComputeWgsl, buildResolveSeedWgsl, buildResolveWgsl };

/**
 * The pass runs only behind `?flags=taa` until it has been looked at in the deployed
 * page (decision 2026-12-08-temporal-resolve-choices).
 */
export const flag = 'taa';

/** Obs event emitted whenever dynamic resolution changes internal scale (#4573). */
export const RENDER_DYNRES_EVENT = 'render.dynres';
/** Obs event emitted when dynamic resolution stays over budget at its floor (`min`, #4573). */
export const RENDER_TIER_HEAVY_EVENT = 'render.tier-heavy';

function roundScale(v: number): number {
  return Math.round(v * 1000) / 1000;
}

function roundMs(v: number): number {
  return Math.round(v * 100) / 100;
}

function safeObsEvent(name: string, data: Record<string, string | number | boolean>): void {
  try {
    obs.event(name, data);
  } catch {
    // Telemetry errors must never disrupt the render pass.
  }
}

export const RESOLVE_MAX_RADIANCE = 60_000;
export const RESOLVE_WGSL = buildResolveWgsl(false);
export const RESOLVE_F16_WGSL = buildResolveWgsl(true);
export const RESOLVE_COMPUTE_WGSL = buildResolveComputeWgsl(false);
export const RESOLVE_COMPUTE_F16_WGSL = buildResolveComputeWgsl(true);
export const RESOLVE_SEED_WGSL = buildResolveSeedWgsl(false);
export const RESOLVE_SEED_F16_WGSL = buildResolveSeedWgsl(true);

const RESOLVE_COMPUTE_MOTION_WGSL = `${RESOLVE_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;
const RESOLVE_COMPUTE_MOTION_F16_WGSL = `${RESOLVE_F16_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;
const RESOLVE_SEED_MOTION_WGSL = buildResolveSeedWgsl(false).replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);
const RESOLVE_SEED_MOTION_F16_WGSL = buildResolveSeedWgsl(true).replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);

/** Floats in the ResolveParams uniform block of resolve.wgsl: three vec4. */
const PARAM_FLOATS = 12;
const SEED_PARAM_FLOATS = 4;
const WG_SIZE_X = 16;
const WG_SIZE_Y = 4;
const SEED_TILE_W = 16;
const SEED_TILE_H = 4;
const GPU_STAGE_VERTEX = 0x01;
const GPU_STAGE_FRAGMENT = 0x02;
const GPU_STAGE_COMPUTE = 0x04;
const GPU_BUF_COPY_DST = 0x08;
const GPU_BUF_UNIFORM = 0x40;
const GPU_TEX_COPY_DST = 0x02;
const GPU_TEX_BINDING = 0x04;
const TEX_STORAGE_BINDING = 0x08;

export interface ResolveOptions {
  /**
   * Sharpness, 0 to 1: how well fine detail survives reprojection while the camera
   * moves (the depth of the history filter's negative lobes). A still image is not
   * affected. Default 0.5.
   */
  sharpness?: number;
  /**
   * Frames a full history holds for a still pixel: each new frame is 1/n of the result.
   * Longer flickers less. Default 24.
   */
  historyFrames?: number;
  /** The same for a pixel that moves a pixel or more per frame: shorter blurs less. Default 8. */
  historyFramesMoving?: number;
  /** Width of the history clamp in standard deviations of the neighbourhood, for a still pixel. Default 1.5. */
  clampStill?: number;
  /** The same for a pixel that moves a pixel or more per frame. Default 1. */
  clampMoving?: number;
  /** How fast a sample's weight falls with distance from the output pixel centre. Default 1.5. */
  sampleFalloff?: number;
  /**
   * Overrides the quality tier's `taa` setting: true or false forces it, undefined (the
   * default) follows the tier. For the workbench and tests.
   */
  taa?: boolean;
  /**
   * WCAG `prefers-reduced-motion` toggle: suppresses sub-pixel camera jitter shimmer and
   * extra negative-lobe sharpening while keeping temporal resolve active. Default false.
   */
  reducedMotion?: boolean;
}

/**
 * What the frame loop asks of the resolve before each frame (render-hifi-integration
 * looks for `frameHooks` on a pass). All three are safe to call every frame: they
 * allocate nothing.
 */
export interface ResolveFrameHooks {
  /**
   * This frame's sub-pixel jitter in NDC for an internal resolution of `width` x
   * `height`, into `out[0..1]`: for `frame.jitter.xy`, and applied to the projection as
   * `clip.xy += jitter * clip.w`. Zero when anti-aliasing is off.
   */
  jitter(
    frameIndex: number,
    width: number,
    height: number,
    quality: QualityLevel,
    out: { [i: number]: number },
  ): void;
  /**
   * The internal resolution for this frame as a fraction of the output, per axis, inside
   * the tier's limits. Call once per frame; `intervalMs` is the time since the last one.
   */
  internalScale(quality: QualityLevel, intervalMs: number): number;
  /** A measured GPU time for one whole frame, ms. Need not be every frame, may be late. */
  gpuSample(ms: number): void;
  /** Optional 4-tier quality preset synchronization (#4603). */
  setQualityPreset?(preset: QualityPreset | null): void;
}

export interface ResolveStats {
  /** Frames resolved with history. */
  resolved: number;
  /** Frames that were a plain upscale (`taa: false`). */
  upscaled: number;
  /** Frames with no targets on the context: nothing done. */
  skipped: number;
  /** Bind groups made. Steady state makes none. */
  bindGroups: number;
}

interface Bound {
  color: GPUTextureView | null;
  depth: GPUTextureView | null;
  motion: GPUTextureView | null;
  history: GPUTextureView | null;
  reactive: GPUTextureView | null;
  uniforms: GPUBuffer | null;
  group: GPUBindGroup | null;
  writeTex: GPUTexture | null;
  csGroup: GPUBindGroup | null;
  seedGroup: GPUBindGroup | null;
  seedWriteTex: GPUTexture | null;
  seedTex: GPUTexture | null;
  /** Frame it was last used, to pick which to replace. */
  used: number;
}

function clamp01(v: number, fallback = 0): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.min(1, Math.max(0, v));
}

function finiteMin(v: number, min: number, fallback: number): number {
  if (!Number.isFinite(v)) return fallback;
  return Math.max(min, v);
}

function toQualityLevel(quality: Quality | QualityLevel): QualityLevel {
  return quality === 'laptop' || quality === 'hero' ? quality : QUALITY_LEVEL_OF[quality];
}

function tierBaseGpuBudgetMs(level: QualityLevel, preset: QualityPreset | null = null): number {
  if (preset === 'low') return FRAME_BUDGET_MS.gpu;
  if (preset === 'medium') return (FRAME_BUDGET_MS.gpu + FRAME_BUDGET_MS.gpuHero) * 0.5;
  if (preset === 'high' || preset === 'ultra') return FRAME_BUDGET_MS.gpuHero;
  return level === 'hero' ? FRAME_BUDGET_MS.gpuHero : FRAME_BUDGET_MS.gpu;
}

export class ResolvePass implements RenderPass {
  readonly name = 'resolve';
  readonly order = PASS_ORDER.resolve;
  readonly stats: ResolveStats = { resolved: 0, upscaled: 0, skipped: 0, bindGroups: 0 };

  #sharpness: number;
  #historyFrames: number;
  #historyMoving: number;
  #clampStill: number;
  #clampMoving: number;
  #falloff: number;
  #taaOverride: boolean | undefined;
  #reducedMotion: boolean;
  #reset = true;

  #device: GPUDevice | null = null;
  #useShaderF16 = false;
  #canSubgroupSeed = false;
  #lastUploadedBytes = 0;
  #layout: GPUBindGroupLayout | null = null;
  #resolve: GPURenderPipeline | null = null;
  #upscale: GPURenderPipeline | null = null;
  #csLayout: GPUBindGroupLayout | null = null;
  #csPipelineLayout: GPUPipelineLayout | null = null;
  #csModule: GPUShaderModule | null = null;
  #csMotionModule: GPUShaderModule | null = null;
  #csResolve: GPUComputePipeline | null = null;
  #csUpscale: GPUComputePipeline | null = null;
  readonly #csSpecs: Array<GPUComputePipeline | null> = Array.from({ length: 32 }, () => null);
  readonly #csPending: boolean[] = Array.from({ length: 32 }, () => false);
  readonly #csPromises: Array<Promise<void> | null> = Array.from({ length: 32 }, () => null);
  #seedChannel: BloomSeedChannel | null = null;
  #seedFormat: HdrRgbStorageFormat = 'rgba16float';
  #seedLayout: GPUBindGroupLayout | null = null;
  #seedPipelineLayout: GPUPipelineLayout | null = null;
  #seedModule: GPUShaderModule | null = null;
  #seedMotionModule: GPUShaderModule | null = null;
  readonly #csSeedSpecs: Array<GPUComputePipeline | null> = Array.from({ length: 16 }, () => null);
  readonly #csSeedPending: boolean[] = Array.from({ length: 16 }, () => false);
  readonly #csSeedPromises: Array<Promise<void> | null> = Array.from({ length: 16 }, () => null);
  #seedTex: GPUTexture | null = null;
  #seedView: GPUTextureView | null = null;
  #seedW = 0;
  #seedH = 0;
  #seedParamsBuffer: GPUBuffer | null = null;
  readonly #seedParams = new Float32Array(SEED_PARAM_FLOATS);
  readonly #seedWritten = new Float32Array(SEED_PARAM_FLOATS).fill(Number.NaN);
  #seededFrames = 0;
  #sampler: GPUSampler | null = null;
  #depthSampler: GPUSampler | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  /** 1x1, stands in for a missing motion, history, or reactive target. */
  #blank: GPUTexture | null = null;
  #blankView: GPUTextureView | null = null;
  #reactiveView: GPUTextureView | null = null;
  #frame = 0;
  #wasTaa = false;
  #initGen = 0;

  readonly #params = new Float32Array(PARAM_FLOATS);
  readonly #written = new Float32Array(PARAM_FLOATS).fill(Number.NaN);
  /** The two history textures swap every frame, so two bind groups cover the steady state. */
  readonly #bound: [Bound, Bound] = [
    {
      color: null,
      depth: null,
      motion: null,
      history: null,
      reactive: null,
      uniforms: null,
      group: null,
      writeTex: null,
      csGroup: null,
      seedGroup: null,
      seedWriteTex: null,
      seedTex: null,
      used: -1,
    },
    {
      color: null,
      depth: null,
      motion: null,
      history: null,
      reactive: null,
      uniforms: null,
      group: null,
      writeTex: null,
      csGroup: null,
      seedGroup: null,
      seedWriteTex: null,
      seedTex: null,
      used: -1,
    },
  ];
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    // Every pixel is written: nothing to load.
    loadOp: 'clear',
    clearValue: { r: 0, g: 0, b: 0, a: 0 },
    storeOp: 'store',
  };
  readonly #desc: GPURenderPassDescriptor = { label: 'resolve', colorAttachments: [this.#color] };
  readonly #csDesc: GPUComputePassDescriptor = { label: 'resolve' };

  /** Dynamic resolution for the tier in use; made on the first `internalScale` call. */
  #dynres: DynamicResolution | null = null;
  #dynresLevel: QualityLevel | null = null;
  #dynresPreset: QualityPreset | null = null;
  #qualityPreset: QualityPreset | null = null;
  #gpuBudgetOverrideMs: number | null = null;
  #onTierHeavy: ((info: DynResFloorInfo) => void) | null = null;
  #onGpuSample: ((gpuMs: number) => void) | null = null;

  readonly frameHooks: ResolveFrameHooks = {
    jitter: (frameIndex, width, height, quality, out) => {
      if (this.taaFor(quality) && !this.#reducedMotion) {
        jitterNdc(frameIndex, width, height, out);
      } else {
        out[0] = 0;
        out[1] = 0;
      }
    },
    internalScale: (quality, intervalMs) => this.#dynresFor(quality).frame(intervalMs),
    gpuSample: (ms) => {
      this.#dynres?.addGpuSample(ms);
      const cb = this.#onGpuSample;
      if (cb) {
        try {
          cb(ms);
        } catch {
          // Isolate telemetry/pacing hooks from frame rendering.
        }
      }
    },
    setQualityPreset: (preset) => {
      this.setQualityPreset(preset);
    },
  };

  constructor(opts: ResolveOptions = {}) {
    this.#sharpness = clamp01(opts.sharpness ?? 0.5, 0.5);
    this.#historyFrames = finiteMin(opts.historyFrames ?? 24, 2, 24);
    this.#historyMoving = finiteMin(opts.historyFramesMoving ?? 8, 2, 8);
    this.#clampStill = finiteMin(opts.clampStill ?? 1.5, 0, 1.5);
    this.#clampMoving = finiteMin(opts.clampMoving ?? 1, 0, 1);
    this.#falloff = finiteMin(opts.sampleFalloff ?? 1.5, 0, 1.5);
    this.#taaOverride = opts.taa;
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when the active device enabled `shader-f16` bounded blend math. */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#useShaderF16;
  }

  /** Byte count uploaded to the resolve params uniform buffer on the most recent encode (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when WCAG `prefers-reduced-motion` suppresses sub-pixel jitter and extra sharpening. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Toggles WCAG `prefers-reduced-motion` mode, resetting temporal history on state changes. */
  setReducedMotion(enabled: boolean): void {
    const next = Boolean(enabled);
    if (this.#reducedMotion !== next) {
      this.#reducedMotion = next;
      this.resetHistory();
    }
  }

  /** Number of asynchronous specialized compute pipeline compilations currently in flight. */
  get pendingSpecializedPipelineCount(): number {
    let n = 0;
    for (let i = 0; i < this.#csPending.length; i++) {
      if (this.#csPending[i]) n++;
    }
    for (let i = 0; i < this.#csSeedPending.length; i++) {
      if (this.#csSeedPending[i]) n++;
    }
    return n;
  }

  /** Resolves once all currently queued specialized compute pipelines have settled. */
  async waitForPendingPipelines(): Promise<void> {
    const active: Promise<void>[] = [];
    for (let i = 0; i < this.#csPromises.length; i++) {
      const p = this.#csPromises[i];
      if (p) active.push(p);
    }
    for (let i = 0; i < this.#csSeedPromises.length; i++) {
      const p = this.#csSeedPromises[i];
      if (p) active.push(p);
    }
    if (active.length > 0) await Promise.all(active);
  }

  /** True when the active device supports zero-barrier SIMD32 subgroup bloom seeding. */
  get usingSubgroups(): boolean {
    return this.#canSubgroupSeed;
  }

  /** Frames whose compute resolve also wrote the post pass's 1/4-res subgroup bloom seed (#4722). */
  get seededFrames(): number {
    return this.#seededFrames;
  }

  /** The 1/4-res bloom seed texture view written by `csResolveSeed`, when allocated. */
  get bloomSeedView(): GPUTextureView | null {
    return this.#seedView;
  }

  /** Storage/sampled texture format used by `resolve.bloom.seed` (`rg11b10ufloat` on tier-1 GPUs). */
  get bloomSeedFormat(): HdrRgbStorageFormat {
    return this.#seedFormat;
  }

  /** Sets an optional internal-resolution `r8unorm` reactive mask texture view (Prototype #3A T5). */
  setReactiveMaskView(view: GPUTextureView | null): void {
    this.#reactiveView = view;
  }

  get sharpness(): number {
    return this.#sharpness;
  }

  /** Sharpness, 0 to 1 (see `ResolveOptions.sharpness`). */
  setSharpness(v: number): void {
    if (Number.isFinite(v)) this.#sharpness = clamp01(v, this.#sharpness);
  }

  /** Tuning, for the workbench. Fields left out or non-finite keep their value. */
  setTuning(o: Omit<ResolveOptions, 'taa' | 'sharpness'>): void {
    if (o.historyFrames !== undefined && Number.isFinite(o.historyFrames)) {
      this.#historyFrames = Math.max(2, o.historyFrames);
    }
    if (o.historyFramesMoving !== undefined && Number.isFinite(o.historyFramesMoving)) {
      this.#historyMoving = Math.max(2, o.historyFramesMoving);
    }
    if (o.clampStill !== undefined && Number.isFinite(o.clampStill)) {
      this.#clampStill = Math.max(0, o.clampStill);
    }
    if (o.clampMoving !== undefined && Number.isFinite(o.clampMoving)) {
      this.#clampMoving = Math.max(0, o.clampMoving);
    }
    if (o.sampleFalloff !== undefined && Number.isFinite(o.sampleFalloff)) {
      this.#falloff = Math.max(0, o.sampleFalloff);
    }
  }

  /** Sets the active 4-tier quality preset (`low | medium | high | ultra` or `null` for legacy). */
  setQualityPreset(preset: QualityPreset | null): void {
    if (preset !== null && !isQualityPreset(preset)) return;
    this.#qualityPreset = preset;
  }

  /** Forces anti-aliasing on or off, or (undefined) follows the quality tier again. */
  setTaa(taa: boolean | undefined): void {
    this.#taaOverride = taa;
  }

  /** Whether this quality gets temporal anti-aliasing (the tier's `taa`, or the override). */
  taaFor(quality: Quality | QualityLevel): boolean {
    if (this.#taaOverride !== undefined) return this.#taaOverride;
    if (this.#qualityPreset !== null) return QUALITY_PRESET_SETTINGS[this.#qualityPreset].taa;
    return QUALITY_TIERS[toQualityLevel(quality)].taa;
  }

  /** The dynamic resolution controller in use, for the HUD and benches; null before the first frame. */
  get dynamicResolution(): DynamicResolution | null {
    return this.#dynres;
  }

  /** Registers an optional hook invoked when dynamic resolution sits over budget at its floor (#4573). */
  setOnTierHeavy(cb: ((info: DynResFloorInfo) => void) | null): void {
    this.#onTierHeavy = cb;
  }

  /** Overrides dynamic resolution's GPU budget (ms), or passes `null` to restore tier defaults (#4574). */
  setGpuBudgetMs(budgetMs: number | null): void {
    if (budgetMs === null) {
      this.#gpuBudgetOverrideMs = null;
      if (this.#dynres && this.#dynresLevel !== null) {
        this.#dynres.setBudgetMs(tierBaseGpuBudgetMs(this.#dynresLevel, this.#dynresPreset));
      }
      return;
    }
    if (typeof budgetMs !== 'number' || !Number.isFinite(budgetMs) || !(budgetMs > 0)) return;
    this.#gpuBudgetOverrideMs = budgetMs;
    this.#dynres?.setBudgetMs(budgetMs);
  }

  /** Registers an optional hook invoked whenever a resolved whole-frame GPU sample arrives (#4574). */
  setOnGpuSample(cb: ((gpuMs: number) => void) | null): void {
    this.#onGpuSample = typeof cb === 'function' ? cb : null;
  }

  /**
   * Drops the history for the next frame: call on a camera cut (a teleport), where last
   * frame's image has nothing to do with this one.
   */
  resetHistory(): void {
    this.#reset = true;
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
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
        { binding: 3, visibility: stageFragment, texture: { sampleType: 'depth' } },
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
          { binding: 3, visibility: stageCompute, texture: { sampleType: 'depth' } },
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
        code: useF16 ? RESOLVE_F16_WGSL : RESOLVE_WGSL,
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
          code: useF16 ? RESOLVE_COMPUTE_F16_WGSL : RESOLVE_COMPUTE_WGSL,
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
      if (gen !== this.#initGen) return null;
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
        if (gen !== this.#initGen) throw err;
        actualUseF16 = false;
        compiled = await compilePipelines(false);
      }
    }
    if (gen !== this.#initGen || !compiled) return;
    const { resolve, upscale, csModule, csResolve, csUpscale } = compiled;
    try {
      this.#device = device;
      this.#useShaderF16 = actualUseF16;
      this.#canSubgroupSeed = supportsSubgroup32BloomSeed(device);
      this.#seedFormat = selectHdrRgbStorageFormat(device);
      this.#seedChannel = bloomSeedChannel(device);
      this.#lastUploadedBytes = 0;
      this.#layout = layout;
      this.#resolve = resolve;
      this.#upscale = upscale;
      this.#csLayout = csLayout;
      this.#csPipelineLayout = csPipelineLayout;
      this.#csModule = csModule;
      this.#csResolve = csResolve;
      this.#csUpscale = csUpscale;
      this.#sampler = device.createSampler({
        label: 'resolve linear clamp',
        magFilter: 'linear',
        minFilter: 'linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      this.#depthSampler = device.createSampler({
        label: 'resolve depth nearest',
        magFilter: 'nearest',
        minFilter: 'nearest',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
      });
      this.#paramsBuffer = device.createBuffer({
        label: 'resolve params',
        size: PARAM_FLOATS * 4,
        usage: bufUniformDst,
      });
      this.#blank = device.createTexture({
        label: 'resolve blank',
        size: { width: 1, height: 1 },
        format: 'rgba16float',
        usage: texBindingDst,
      });
      // As a motion target it reads "unwritten"; as a history its alpha 0 reads "empty".
      device.queue.writeTexture(
        { texture: this.#blank },
        // float16: 2.0 is 0x4000.
        new Uint16Array([0x4000, 0x4000, 0, 0]),
        {},
        { width: 1, height: 1 },
      );
      this.#blankView = this.#blank.createView();
      this.#written.fill(Number.NaN);
      this.#reset = true;
    } catch (err) {
      this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    const t = ctx.targets;
    const out = t?.historyWrite;
    const device = this.#device;
    const resolve = this.#resolve;
    const upscale = this.#upscale;
    const paramsBuffer = this.#paramsBuffer;
    if (!t || !out || !device || !resolve || !upscale || !paramsBuffer) {
      this.stats.skipped++;
      return;
    }
    const history = t.views.history;
    const taa = this.taaFor(ctx.quality) && history !== undefined;
    // Coming back from a plain upscale: what is in the history has no jitter history.
    const needReset = taa && (this.#reset || !this.#wasTaa);

    const p = this.#params;
    p[0] = this.#reducedMotion ? 0 : this.#sharpness;
    p[1] = this.#historyFrames;
    p[2] = this.#clampStill;
    p[3] = this.#clampMoving;
    p[4] = needReset ? 1 : 0;
    p[5] = t.views.motion ? 0 : 1;
    p[6] = this.#falloff;
    // A moving pixel never keeps a longer history than a still one.
    p[7] = Math.min(this.#historyMoving, this.#historyFrames);
    const outW =
      Number.isFinite(t.outputWidth) && t.outputWidth >= 1 ? Math.floor(t.outputWidth) : 1;
    const outH =
      Number.isFinite(t.outputHeight) && t.outputHeight >= 1 ? Math.floor(t.outputHeight) : 1;
    p[8] = outW;
    p[9] = outH;
    p[10] = 1 / outW;
    p[11] = 1 / outH;
    const w = this.#written;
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
      this.#lastUploadedBytes = p.byteLength;
    } else {
      this.#lastUploadedBytes = 0;
    }

    const writeTex = (t as { historyWriteTexture?: GPUTexture }).historyWriteTexture;
    const csResolve = this.#csResolve;
    const csUpscale = this.#csUpscale;
    const inW = t.internalWidth;
    const inH = t.internalHeight;
    const useCompute =
      csResolve !== null &&
      csUpscale !== null &&
      writeTex !== undefined &&
      (writeTex.usage & TEX_STORAGE_BINDING) !== 0 &&
      Number.isFinite(ctx.width) &&
      Number.isFinite(ctx.height) &&
      ctx.width >= 1 &&
      ctx.height >= 1 &&
      ctx.width <= outW &&
      ctx.height <= outH &&
      Number.isFinite(inW) &&
      Number.isFinite(inH) &&
      inW >= 1 &&
      inH >= 1 &&
      inW <= outW &&
      inH <= outH &&
      typeof ctx.encoder.beginComputePass === 'function';

    if (useCompute) {
      const hasMotion = t.views.motion !== undefined;
      const scaleOne = inW === outW && inH === outH;
      const hasReactive =
        ((ctx as { reactiveView?: GPUTextureView }).reactiveView ?? this.#reactiveView) !== null;
      const lowQuality =
        this.#qualityPreset !== null
          ? this.#qualityPreset === 'low'
          : toQualityLevel(ctx.quality) === 'laptop';
      const seedPipeline =
        taa && !needReset && this.#canSubgroupSeed
          ? this.#seedPipelineFor(device, outW, outH, hasMotion, scaleOne, hasReactive, lowQuality)
          : null;
      const seedView = this.#seedView;
      let pass: GPUComputePassEncoder | null = null;
      if (seedPipeline && seedView && this.#seedChannel) {
        const group = this.#seedGroupFor(device, ctx, t.views.motion, history, writeTex);
        try {
          pass = ctx.encoder.beginComputePass(this.#csDesc);
          pass.setPipeline(seedPipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(outW / SEED_TILE_W), Math.ceil(outH / SEED_TILE_H));
        } finally {
          pass?.end();
        }
        publishBloomSeed(this.#seedChannel, out, outW, outH, seedView, this.#seedW, this.#seedH);
        this.#seededFrames++;
      } else {
        if (this.#seedChannel) clearBloomSeed(this.#seedChannel);
        const group = this.#computeGroupFor(device, ctx, t.views.motion, history, writeTex);
        const awaitingSeed =
          this.#canSubgroupSeed &&
          !needReset &&
          wantsBloomSeed(this.#seedChannel) &&
          bloomSeedQuarterSize(outW, outH) !== null &&
          typeof device.createComputePipelineAsync === 'function';
        const computePipeline = taa
          ? awaitingSeed
            ? csResolve
            : this.#csResolveFor(
                device,
                hasMotion,
                needReset,
                scaleOne,
                hasReactive,
                lowQuality,
                csResolve,
              )
          : csUpscale;
        try {
          pass = ctx.encoder.beginComputePass(this.#csDesc);
          pass.setPipeline(computePipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(outW / WG_SIZE_X), Math.ceil(outH / WG_SIZE_Y));
        } finally {
          pass?.end();
        }
      }
    } else {
      if (this.#seedChannel) clearBloomSeed(this.#seedChannel);
      const group = this.#groupFor(device, ctx, t.views.motion, history);
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = out;
        pass = ctx.encoder.beginRenderPass(this.#desc);
        applySharedColorViewport(pass, outW, outH, ctx.width, ctx.height);
        pass.setPipeline(taa ? resolve : upscale);
        pass.setBindGroup(0, group);
        pass.draw(3);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
        }
      }
    }
    this.#wasTaa = taa;
    if (taa) {
      this.#reset = false;
      this.stats.resolved++;
    } else {
      this.stats.upscaled++;
    }
    this.#frame++;
  }

  destroy(): void {
    this.#initGen++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy throws so remaining teardown still runs.
    }
    try {
      this.#blank?.destroy();
    } catch {
      // Ignore lost-device destroy throws so remaining teardown still runs.
    }
    this.#paramsBuffer = null;
    this.#blank = null;
    this.#blankView = null;
    this.#destroySeed();
    this.#resolve = null;
    this.#upscale = null;
    this.#layout = null;
    this.#csResolve = null;
    this.#csUpscale = null;
    this.#csLayout = null;
    this.#csPipelineLayout = null;
    this.#csModule = null;
    this.#csMotionModule = null;
    this.#csSpecs.fill(null);
    this.#csPending.fill(false);
    this.#csPromises.fill(null);
    this.#sampler = null;
    this.#depthSampler = null;
    this.#device = null;
    this.#useShaderF16 = false;
    this.#lastUploadedBytes = 0;
    this.#reset = true;
    this.#wasTaa = false;
    this.#written.fill(Number.NaN);
    this.#color.view = undefined as unknown as GPUTextureView;
    for (const b of this.#bound) {
      b.group = null;
      b.csGroup = null;
      b.writeTex = null;
      b.seedGroup = null;
      b.seedWriteTex = null;
      b.seedTex = null;
      b.color = b.depth = b.motion = b.history = b.reactive = null;
      b.uniforms = null;
      b.used = -1;
    }
  }

  /** One controller per tier: its limits and budget differ, so a tier change starts again. */
  #dynresFor(quality: Quality | QualityLevel): DynamicResolution {
    const level = toQualityLevel(quality);
    const preset = this.#qualityPreset;
    let d = this.#dynres;
    if (!d || this.#dynresLevel !== level || this.#dynresPreset !== preset) {
      const tier = preset !== null ? QUALITY_PRESET_SETTINGS[preset] : QUALITY_TIERS[level];
      d = new DynamicResolution({
        min: tier.internalScaleMin,
        max: tier.internalScaleMax,
        budgetMs: this.#gpuBudgetOverrideMs ?? tierBaseGpuBudgetMs(level, preset),
        tier: preset ?? level,
        onStep: (step: DynResStepInfo) => {
          safeObsEvent(RENDER_DYNRES_EVENT, {
            tier: step.tier,
            from: roundScale(step.from),
            to: roundScale(step.to),
            gpuMs: roundMs(step.gpuMs),
            statMs: roundMs(step.statMs),
            budgetMs: roundMs(step.budgetMs),
            usesGpuTime: step.usesGpuTime,
          });
        },
        onFloorOverBudget: (info: DynResFloorInfo) => {
          safeObsEvent(RENDER_TIER_HEAVY_EVENT, {
            tier: info.tier,
            scale: roundScale(info.scale),
            gpuMs: roundMs(info.gpuMs),
            statMs: roundMs(info.statMs),
            budgetMs: roundMs(info.budgetMs),
            usesGpuTime: info.usesGpuTime,
            streak: info.streak,
          });
          this.#onTierHeavy?.(info);
        },
      });
      this.#dynres = d;
      this.#dynresLevel = level;
      this.#dynresPreset = preset;
    }
    return d;
  }

  #acquireSlot(
    ctx: FrameContext,
    motion: GPUTextureView | undefined,
    history: GPUTextureView | undefined,
  ): Bound {
    const blank = this.#blankView as GPUTextureView;
    const m = motion ?? blank;
    const h = history ?? blank;
    const r =
      (ctx as { reactiveView?: GPUTextureView }).reactiveView ?? this.#reactiveView ?? blank;
    let oldest = this.#bound[0];
    for (const b of this.#bound) {
      if (
        b.history === h &&
        b.color === ctx.colorView &&
        b.depth === ctx.depthView &&
        b.motion === m &&
        b.reactive === r &&
        b.uniforms === ctx.frameUniforms
      ) {
        b.used = this.#frame;
        return b;
      }
      if (b.used < oldest.used) oldest = b;
    }
    oldest.color = ctx.colorView;
    oldest.depth = ctx.depthView;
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
    oldest.used = this.#frame;
    return oldest;
  }

  #sharedEntries(
    ctx: FrameContext,
    motion: GPUTextureView,
    history: GPUTextureView,
    reactive: GPUTextureView,
  ): GPUBindGroupEntry[] {
    return [
      { binding: 0, resource: { buffer: ctx.frameUniforms } },
      { binding: 1, resource: { buffer: this.#paramsBuffer as GPUBuffer } },
      { binding: 2, resource: ctx.colorView },
      { binding: 3, resource: ctx.depthView },
      { binding: 4, resource: motion },
      { binding: 5, resource: history },
      { binding: 6, resource: this.#sampler as GPUSampler },
      { binding: 10, resource: this.#depthSampler as GPUSampler },
      { binding: 11, resource: reactive },
    ];
  }

  #groupFor(
    device: GPUDevice,
    ctx: FrameContext,
    motion: GPUTextureView | undefined,
    history: GPUTextureView | undefined,
  ): GPUBindGroup {
    const slot = this.#acquireSlot(ctx, motion, history);
    if (slot.group) return slot.group;
    slot.group = device.createBindGroup({
      label: 'resolve',
      layout: this.#layout as GPUBindGroupLayout,
      entries: this.#sharedEntries(
        ctx,
        slot.motion as GPUTextureView,
        slot.history as GPUTextureView,
        slot.reactive as GPUTextureView,
      ),
    });
    this.stats.bindGroups++;
    return slot.group;
  }

  #computeGroupFor(
    device: GPUDevice,
    ctx: FrameContext,
    motion: GPUTextureView | undefined,
    history: GPUTextureView | undefined,
    writeTex: GPUTexture,
  ): GPUBindGroup {
    const slot = this.#acquireSlot(ctx, motion, history);
    if (slot.csGroup && slot.writeTex === writeTex) return slot.csGroup;
    const entries = this.#sharedEntries(
      ctx,
      slot.motion as GPUTextureView,
      slot.history as GPUTextureView,
      slot.reactive as GPUTextureView,
    );
    entries.push({ binding: 7, resource: writeTex.createView({ label: 'resolve history out' }) });
    const nextGroup = device.createBindGroup({
      label: 'resolve compute',
      layout: this.#csLayout as GPUBindGroupLayout,
      entries,
    });
    slot.csGroup = nextGroup;
    slot.writeTex = writeTex;
    this.stats.bindGroups++;
    return nextGroup;
  }

  #csResolveFor(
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
    const cached = this.#csSpecs[k];
    if (cached) return cached;
    if (
      !needReset &&
      !this.#csPending[k] &&
      typeof device.createComputePipelineAsync === 'function'
    ) {
      const layout = this.#csPipelineLayout;
      if (hasMotion && !this.#csMotionModule) {
        this.#csMotionModule = device.createShaderModule({
          label: 'resolve compute motion',
          code: this.#useShaderF16 ? RESOLVE_COMPUTE_MOTION_F16_WGSL : RESOLVE_COMPUTE_MOTION_WGSL,
        });
      }
      const baseModule = hasMotion ? this.#csMotionModule : this.#csModule;
      if (layout && baseModule) {
        this.#csPending[k] = true;
        const gen = this.#initGen;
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
              if (gen === this.#initGen) {
                this.#csSpecs[k] = pipe;
                this.#csPending[k] = false;
                this.#csPromises[k] = null;
              }
            },
            () => {
              // Keep the unspecialized fallback pipeline active and allow retry if async specialization fails.
              if (gen === this.#initGen) {
                this.#csPending[k] = false;
                this.#csPromises[k] = null;
              }
            },
          );
        this.#csPromises[k] = p;
      }
    }
    return fallback;
  }

  #destroySeed(): void {
    if (this.#seedChannel) clearBloomSeed(this.#seedChannel);
    try {
      this.#seedTex?.destroy();
    } catch {
      // Ignore lost-device destroy throws.
    }
    try {
      this.#seedParamsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy throws.
    }
    this.#seedChannel = null;
    this.#canSubgroupSeed = false;
    this.#seedFormat = 'rgba16float';
    this.#seedLayout = null;
    this.#seedPipelineLayout = null;
    this.#seedModule = null;
    this.#seedMotionModule = null;
    this.#csSeedSpecs.fill(null);
    this.#csSeedPending.fill(false);
    this.#csSeedPromises.fill(null);
    this.#seedTex = null;
    this.#seedView = null;
    this.#seedW = 0;
    this.#seedH = 0;
    this.#seedParamsBuffer = null;
    this.#seedWritten.fill(Number.NaN);
    this.#seededFrames = 0;
  }

  #seedPipelineFor(
    device: GPUDevice,
    outW: number,
    outH: number,
    hasMotion: boolean,
    scaleOne: boolean,
    hasReactive: boolean,
    lowQuality: boolean,
  ): GPUComputePipeline | null {
    const ch = this.#seedChannel;
    if (!wantsBloomSeed(ch)) return null;
    const sz = bloomSeedQuarterSize(outW, outH);
    if (!sz) return null;
    if (typeof device.createComputePipelineAsync !== 'function') return null;

    if (!this.#seedPipelineLayout) {
      const stageCompute =
        typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : GPU_STAGE_COMPUTE;
      const bufUniformDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : GPU_BUF_UNIFORM | GPU_BUF_COPY_DST;
      this.#seedLayout = device.createBindGroupLayout({
        label: 'resolve compute bloom seed',
        entries: [
          { binding: 0, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 1, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 2, visibility: stageCompute, texture: { sampleType: 'float' } },
          { binding: 3, visibility: stageCompute, texture: { sampleType: 'depth' } },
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
            storageTexture: { access: 'write-only', format: this.#seedFormat },
          },
          { binding: 9, visibility: stageCompute, buffer: { type: 'uniform' } },
          { binding: 10, visibility: stageCompute, sampler: { type: 'non-filtering' } },
          { binding: 11, visibility: stageCompute, texture: { sampleType: 'float' } },
        ],
      });
      this.#seedPipelineLayout = device.createPipelineLayout({
        label: 'resolve compute bloom seed',
        bindGroupLayouts: [this.#seedLayout],
      });
      this.#seedParamsBuffer = device.createBuffer({
        label: 'resolve bloom seed params',
        size: SEED_PARAM_FLOATS * 4,
        usage: bufUniformDst,
      });
      this.#seedWritten.fill(Number.NaN);
    }

    if (!this.#seedTex || this.#seedW !== sz.width || this.#seedH !== sz.height) {
      const prev = this.#seedTex;
      const texUsage =
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
          : GPU_TEX_BINDING | TEX_STORAGE_BINDING;
      const next = device.createTexture({
        label: 'resolve.bloom.seed',
        size: { width: sz.width, height: sz.height },
        format: this.#seedFormat,
        usage: texUsage,
      });
      this.#seedTex = next;
      this.#seedView = next.createView({ label: 'resolve.bloom.seed' });
      this.#seedW = sz.width;
      this.#seedH = sz.height;
      for (const b of this.#bound) {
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

    const sp = this.#seedParams;
    const sw = this.#seedWritten;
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
    if (dirty && this.#seedParamsBuffer) {
      device.queue.writeBuffer(this.#seedParamsBuffer, 0, sp.buffer, sp.byteOffset, sp.byteLength);
      for (let i = 0; i < SEED_PARAM_FLOATS; i++) sw[i] = sp[i] as number;
    }

    const k =
      (lowQuality ? 8 : 0) | (hasReactive ? 4 : 0) | (hasMotion ? 2 : 0) | (scaleOne ? 1 : 0);
    const cached = this.#csSeedSpecs[k];
    if (cached) return cached;
    if (!this.#csSeedPending[k]) {
      const layout = this.#seedPipelineLayout;
      if (hasMotion) {
        this.#seedMotionModule ??= device.createShaderModule({
          label: 'resolve compute seed motion',
          code: selectSeedModuleCode(this.#useShaderF16, true, this.#seedFormat, {
            plain: RESOLVE_SEED_WGSL,
            plainF16: RESOLVE_SEED_F16_WGSL,
            motion: RESOLVE_SEED_MOTION_WGSL,
            motionF16: RESOLVE_SEED_MOTION_F16_WGSL,
          }),
        });
      } else {
        this.#seedModule ??= device.createShaderModule({
          label: 'resolve compute seed',
          code: selectSeedModuleCode(this.#useShaderF16, false, this.#seedFormat, {
            plain: RESOLVE_SEED_WGSL,
            plainF16: RESOLVE_SEED_F16_WGSL,
            motion: RESOLVE_SEED_MOTION_WGSL,
            motionF16: RESOLVE_SEED_MOTION_F16_WGSL,
          }),
        });
      }
      const mod = hasMotion ? this.#seedMotionModule : this.#seedModule;
      if (layout && mod) {
        this.#csSeedPending[k] = true;
        const gen = this.#initGen;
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
              if (gen === this.#initGen) {
                this.#csSeedSpecs[k] = pipe;
                this.#csSeedPending[k] = false;
                this.#csSeedPromises[k] = null;
              }
            },
            () => {
              // Permanently fall back to unseeded csResolve if subgroup seed compilation fails.
              if (gen === this.#initGen) {
                this.#canSubgroupSeed = false;
                this.#csSeedPending[k] = false;
                this.#csSeedPromises[k] = null;
              }
            },
          );
        this.#csSeedPromises[k] = p;
      }
    }
    return null;
  }

  #seedGroupFor(
    device: GPUDevice,
    ctx: FrameContext,
    motion: GPUTextureView | undefined,
    history: GPUTextureView | undefined,
    writeTex: GPUTexture,
  ): GPUBindGroup {
    const slot = this.#acquireSlot(ctx, motion, history);
    const seedTex = this.#seedTex;
    if (slot.seedGroup && slot.seedWriteTex === writeTex && slot.seedTex === seedTex) {
      return slot.seedGroup;
    }
    const entries = this.#sharedEntries(
      ctx,
      slot.motion as GPUTextureView,
      slot.history as GPUTextureView,
      slot.reactive as GPUTextureView,
    );
    entries.push(
      { binding: 7, resource: writeTex.createView({ label: 'resolve history out' }) },
      { binding: 8, resource: this.#seedView as GPUTextureView },
      { binding: 9, resource: { buffer: this.#seedParamsBuffer as GPUBuffer } },
    );
    const nextGroup = device.createBindGroup({
      label: 'resolve compute bloom seed',
      layout: this.#seedLayout as GPUBindGroupLayout,
      entries,
    });
    slot.seedGroup = nextGroup;
    slot.seedWriteTex = writeTex;
    slot.seedTex = seedTex;
    this.stats.bindGroups++;
    return nextGroup;
  }
}

/** The value the prepass should clear the `motion` target to: "no vector written here". */
export const MOTION_CLEAR_VALUE: GPUColor = {
  r: MOTION_UNWRITTEN,
  g: MOTION_UNWRITTEN,
  b: 0,
  a: 0,
};

const factory: RenderPassFactory = () => new ResolvePass();
export default factory;
