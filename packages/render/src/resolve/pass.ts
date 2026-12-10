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
  FRAME_UNIFORMS_WGSL,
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
import {
  type BloomSeedChannel,
  bloomSeedChannel,
  bloomSeedSize,
  clearBloomSeed,
  publishBloomSeed,
  wantsBloomSeed,
} from '../frame/bloom-seed.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import { DynamicResolution, type DynResFloorInfo, type DynResStepInfo } from './dynres.ts';
import { jitterNdc } from './jitter.ts';
import { MOTION_UNWRITTEN } from './reproject.ts';
import resolveBodyWgsl from './resolve.wgsl?raw';
import resolveComputeBodyWgsl from './resolve-compute.wgsl?raw';
import resolveSeedBodyWgsl from './resolve-seed.wgsl?raw';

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

/** Largest linear HDR radiance preserved by `sane()` (matches `MAX_RADIANCE` in `resolve.wgsl`). */
export const RESOLVE_MAX_RADIANCE = 60_000;

/** Builds the render-path temporal resolve WGSL with optional `shader-f16` bounded blend math. */
export function buildResolveWgsl(useShaderF16 = false): string {
  const body = useShaderF16
    ? resolveBodyWgsl
        .replace('alias hf = f32;', 'alias hf = f16;')
        .replace('alias hvec3 = vec3<f32>;', 'alias hvec3 = vec3<f16>;')
    : resolveBodyWgsl;
  return `${useShaderF16 ? 'enable f16;\n' : ''}${FRAME_UNIFORMS_WGSL}\n${body}`;
}

/** Builds the compute-path temporal resolve WGSL with optional `shader-f16` bounded blend math. */
export function buildResolveComputeWgsl(useShaderF16 = false): string {
  return `${buildResolveWgsl(useShaderF16)}\n${resolveComputeBodyWgsl}`;
}

export const RESOLVE_WGSL = buildResolveWgsl(false);
export const RESOLVE_F16_WGSL = buildResolveWgsl(true);
export const RESOLVE_COMPUTE_WGSL = buildResolveComputeWgsl(false);
export const RESOLVE_COMPUTE_F16_WGSL = buildResolveComputeWgsl(true);

const RESOLVE_COMPUTE_MOTION_BODY = resolveComputeBodyWgsl.replace(
  'if (params.mode.y <= 0.5)',
  'if (true)',
);
const RESOLVE_COMPUTE_MOTION_WGSL = `${RESOLVE_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;
const RESOLVE_COMPUTE_MOTION_F16_WGSL = `${RESOLVE_F16_WGSL}\n${RESOLVE_COMPUTE_MOTION_BODY}`;

/**
 * Builds the compute resolve that also writes the post pass's 1/8-res bloom seed
 * (`csResolveSeed`, resolve-seed.wgsl; Refs #4722). `motion` selects the variant that always
 * reads the motion target, as the plain compute resolve's motion module does.
 */
export function buildResolveSeedWgsl(useShaderF16 = false, motion = false): string {
  const body = motion ? RESOLVE_COMPUTE_MOTION_BODY : resolveComputeBodyWgsl;
  return `${buildResolveWgsl(useShaderF16)}\n${body}\n${resolveSeedBodyWgsl}`;
}

export const RESOLVE_SEED_WGSL = buildResolveSeedWgsl(false);
export const RESOLVE_SEED_F16_WGSL = buildResolveSeedWgsl(true);

/** Floats in the ResolveParams uniform block of resolve.wgsl: three vec4. */
const PARAM_FLOATS = 12;
const WG_SIZE_X = 16;
const WG_SIZE_Y = 4;
/** `csResolveSeed` workgroups are 8x8: one 1/8-res bloom seed texel each. */
const SEED_WG_SIZE = 8;
const SEED_PARAM_FLOATS = 4;
const GPU_BUF_UNIFORM_DST = 0x40 | 0x08;
const GPU_TEX_BINDING_STORAGE = 0x04 | 0x08;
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
  uniforms: GPUBuffer | null;
  group: GPUBindGroup | null;
  writeTex: GPUTexture | null;
  csGroup: GPUBindGroup | null;
  /** Bind group for `csResolveSeed`, valid for `seedWriteTex` and `seedTex`. */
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
  readonly #csSpecs: Array<GPUComputePipeline | null> = [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ];
  readonly #csPending: boolean[] = [false, false, false, false, false, false, false, false];
  readonly #csPromises: Array<Promise<void> | null> = [
    null,
    null,
    null,
    null,
    null,
    null,
    null,
    null,
  ];
  // Fused bloom seed (Refs #4722): made only once a post pass on this device takes seeds.
  #seedChannel: BloomSeedChannel | null = null;
  #csSeedLayout: GPUBindGroupLayout | null = null;
  #csSeedPipelineLayout: GPUPipelineLayout | null = null;
  readonly #csSeedModules: [GPUShaderModule | null, GPUShaderModule | null] = [null, null];
  /** Keyed by `(hasMotion ? 2 : 0) | (scaleOne ? 1 : 0)`. */
  readonly #csSeedSpecs: Array<GPUComputePipeline | null> = [null, null, null, null];
  readonly #csSeedPending: boolean[] = [false, false, false, false];
  readonly #csSeedPromises: Array<Promise<void> | null> = [null, null, null, null];
  #seedTex: GPUTexture | null = null;
  #seedView: GPUTextureView | null = null;
  #seedWidth = 0;
  #seedHeight = 0;
  #seedParams: GPUBuffer | null = null;
  readonly #seedCfg = new Float32Array(SEED_PARAM_FLOATS);
  readonly #seedCfgWritten = new Float32Array(SEED_PARAM_FLOATS).fill(Number.NaN);
  #seededFrames = 0;
  #sampler: GPUSampler | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  /** 1x1, stands in for a missing motion or history target. */
  #blank: GPUTexture | null = null;
  #blankView: GPUTextureView | null = null;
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

  /** Frames whose compute resolve also wrote the post pass's 1/8-res bloom seed (Refs #4722). */
  get seededFrames(): number {
    return this.#seededFrames;
  }

  /** The 1/8-res bloom seed texture written by `csResolveSeed`, when one exists. */
  get bloomSeedView(): GPUTextureView | null {
    return this.#seedView;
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
      const [resolve, upscale] = await Promise.all([make('fsResolve'), make('fsUpscale')]);
      if (gen !== this.#initGen) return null;
      let csModule: GPUShaderModule | null = null;
      let csResolve: GPUComputePipeline | null = null;
      let csUpscale: GPUComputePipeline | null = null;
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
        [csResolve, csUpscale] = await Promise.all([makeCs('csResolve'), makeCs('csUpscale')]);
      }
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
      this.#lastUploadedBytes = 0;
      this.#layout = layout;
      this.#resolve = resolve;
      this.#upscale = upscale;
      this.#csLayout = csLayout;
      this.#csPipelineLayout = csPipelineLayout;
      this.#csModule = csModule;
      this.#csResolve = csResolve;
      this.#csUpscale = csUpscale;
      this.#seedChannel = bloomSeedChannel(device);
      this.#sampler = device.createSampler({
        label: 'resolve linear clamp',
        magFilter: 'linear',
        minFilter: 'linear',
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
      // The fused bloom seed needs the specialized, history-keeping resolve: on a reset frame
      // (or before its pipeline is ready) the post pass simply downsamples by itself.
      const seedPipeline =
        taa && !needReset ? this.#seedPipelineFor(device, outW, outH, hasMotion, scaleOne) : null;
      const seedView = this.#seedView;
      let pass: GPUComputePassEncoder | null = null;
      if (seedPipeline && seedView) {
        const group = this.#seedGroupFor(device, ctx, t.views.motion, history, writeTex);
        try {
          pass = ctx.encoder.beginComputePass(this.#csDesc);
          pass.setPipeline(seedPipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(outW / SEED_WG_SIZE), Math.ceil(outH / SEED_WG_SIZE));
        } finally {
          pass?.end();
        }
        publishBloomSeed(this.#seedChannel as BloomSeedChannel, out, outW, outH, seedView);
        this.#seededFrames++;
      } else {
        const group = this.#computeGroupFor(device, ctx, t.views.motion, history, writeTex);
        const computePipeline = taa
          ? this.#csResolveFor(device, hasMotion, needReset, scaleOne, csResolve)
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
      b.color = b.depth = b.motion = b.history = null;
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
    let oldest = this.#bound[0];
    for (const b of this.#bound) {
      if (
        b.history === h &&
        b.color === ctx.colorView &&
        b.depth === ctx.depthView &&
        b.motion === m &&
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
  ): GPUBindGroupEntry[] {
    return [
      { binding: 0, resource: { buffer: ctx.frameUniforms } },
      { binding: 1, resource: { buffer: this.#paramsBuffer as GPUBuffer } },
      { binding: 2, resource: ctx.colorView },
      { binding: 3, resource: ctx.depthView },
      { binding: 4, resource: motion },
      { binding: 5, resource: history },
      { binding: 6, resource: this.#sampler as GPUSampler },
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

  #destroySeed(): void {
    const ch = this.#seedChannel;
    if (ch && this.#seedView !== null && ch.readyView === this.#seedView) clearBloomSeed(ch);
    try {
      this.#seedTex?.destroy();
    } catch {
      // Ignore lost-device destroy throws so remaining teardown still runs.
    }
    try {
      this.#seedParams?.destroy();
    } catch {
      // Ignore lost-device destroy throws so remaining teardown still runs.
    }
    this.#seedTex = null;
    this.#seedView = null;
    this.#seedWidth = 0;
    this.#seedHeight = 0;
    this.#seedParams = null;
    this.#seedCfgWritten.fill(Number.NaN);
    this.#seedChannel = null;
    this.#csSeedLayout = null;
    this.#csSeedPipelineLayout = null;
    this.#csSeedModules[0] = null;
    this.#csSeedModules[1] = null;
    this.#csSeedSpecs.fill(null);
    this.#csSeedPending.fill(false);
    this.#csSeedPromises.fill(null);
  }

  /**
   * The `csResolveSeed` pipeline for this frame, or null to resolve without a seed: no post
   * pass takes seeds, the output is under the quarter-res bloom size, or the pipeline is still
   * compiling (it is then started here).
   */
  #seedPipelineFor(
    device: GPUDevice,
    outW: number,
    outH: number,
    hasMotion: boolean,
    scaleOne: boolean,
  ): GPUComputePipeline | null {
    const ch = this.#seedChannel;
    if (!ch || !wantsBloomSeed(ch)) return null;
    const size = bloomSeedSize(outW, outH);
    if (!size) return null;
    const key = (hasMotion ? 2 : 0) | (scaleOne ? 1 : 0);
    const pipe = this.#csSeedSpecs[key] ?? null;
    if (!pipe) {
      this.#startSeedPipeline(device, key, hasMotion, scaleOne);
      return null;
    }
    if (!this.#ensureSeedTarget(device, size.width, size.height)) return null;
    const cfg = this.#seedCfg;
    const k = Number.isFinite(ch.fireflyStrength) ? Math.max(0, ch.fireflyStrength) : 0;
    cfg[0] = k;
    cfg[1] = size.width;
    cfg[2] = size.height;
    cfg[3] = 0;
    const written = this.#seedCfgWritten;
    if (
      written[0] !== cfg[0] ||
      written[1] !== cfg[1] ||
      written[2] !== cfg[2] ||
      written[3] !== cfg[3]
    ) {
      device.queue.writeBuffer(
        this.#seedParams as GPUBuffer,
        0,
        cfg.buffer,
        cfg.byteOffset,
        cfg.byteLength,
      );
      written.set(cfg);
    }
    return pipe;
  }

  #startSeedPipeline(device: GPUDevice, key: number, hasMotion: boolean, scaleOne: boolean): void {
    if (this.#csSeedPending[key] || typeof device.createComputePipelineAsync !== 'function') return;
    const stageCompute =
      typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : GPU_STAGE_COMPUTE;
    if (!this.#csSeedLayout || !this.#csSeedPipelineLayout) {
      this.#csSeedLayout = device.createBindGroupLayout({
        label: 'resolve compute seed',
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
            storageTexture: { access: 'write-only', format: 'rgba16float' },
          },
          { binding: 9, visibility: stageCompute, buffer: { type: 'uniform' } },
        ],
      });
      this.#csSeedPipelineLayout = device.createPipelineLayout({
        label: 'resolve compute seed',
        bindGroupLayouts: [this.#csSeedLayout],
      });
    }
    const mi = hasMotion ? 1 : 0;
    let module = this.#csSeedModules[mi];
    if (!module) {
      module = device.createShaderModule({
        label: hasMotion ? 'resolve compute seed motion' : 'resolve compute seed',
        code: buildResolveSeedWgsl(this.#useShaderF16, hasMotion),
      });
      this.#csSeedModules[mi] = module;
    }
    this.#csSeedPending[key] = true;
    const gen = this.#initGen;
    const p = device
      .createComputePipelineAsync({
        label: 'resolve csResolveSeed',
        layout: this.#csSeedPipelineLayout,
        compute: {
          module,
          entryPoint: 'csResolveSeed',
          constants: { R_USE_SPEC: 1, R_NEED_RESET: 0, R_SCALE_ONE: scaleOne ? 1 : 0 },
        },
      })
      .then(
        (pipe) => {
          if (gen === this.#initGen) {
            this.#csSeedSpecs[key] = pipe;
            this.#csSeedPending[key] = false;
            this.#csSeedPromises[key] = null;
          }
        },
        (err: unknown) => {
          // Keep resolving without a seed: the post pass downsamples by itself.
          if (gen === this.#initGen) {
            this.#csSeedPending[key] = false;
            this.#csSeedPromises[key] = null;
          }
          safeObsEvent('render.resolve.seed-pipeline-failed', {
            message: err instanceof Error ? err.message : String(err),
          });
        },
      );
    this.#csSeedPromises[key] = p;
  }

  #ensureSeedTarget(device: GPUDevice, width: number, height: number): boolean {
    if (this.#seedTex && this.#seedWidth === width && this.#seedHeight === height) return true;
    const ch = this.#seedChannel;
    if (ch && this.#seedView !== null && ch.readyView === this.#seedView) clearBloomSeed(ch);
    try {
      this.#seedTex?.destroy();
    } catch {
      // Ignore lost-device destroy throws; a new seed target is made below.
    }
    this.#seedTex = null;
    this.#seedView = null;
    this.#seedWidth = 0;
    this.#seedHeight = 0;
    try {
      const usage =
        typeof GPUTextureUsage !== 'undefined'
          ? GPUTextureUsage.TEXTURE_BINDING | GPUTextureUsage.STORAGE_BINDING
          : GPU_TEX_BINDING_STORAGE;
      const tex = device.createTexture({
        label: 'resolve bloom seed',
        size: { width, height },
        format: 'rgba16float',
        usage,
      });
      if (!this.#seedParams) {
        this.#seedParams = device.createBuffer({
          label: 'resolve bloom seed params',
          size: SEED_PARAM_FLOATS * 4,
          usage:
            typeof GPUBufferUsage !== 'undefined'
              ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
              : GPU_BUF_UNIFORM_DST,
        });
        this.#seedCfgWritten.fill(Number.NaN);
      }
      this.#seedTex = tex;
      this.#seedView = tex.createView({ label: 'resolve bloom seed' });
      this.#seedWidth = width;
      this.#seedHeight = height;
      return true;
    } catch {
      return false;
    }
  }

  #seedGroupFor(
    device: GPUDevice,
    ctx: FrameContext,
    motion: GPUTextureView | undefined,
    history: GPUTextureView | undefined,
    writeTex: GPUTexture,
  ): GPUBindGroup {
    const slot = this.#acquireSlot(ctx, motion, history);
    if (slot.seedGroup && slot.seedWriteTex === writeTex && slot.seedTex === this.#seedTex) {
      return slot.seedGroup;
    }
    const entries = this.#sharedEntries(
      ctx,
      slot.motion as GPUTextureView,
      slot.history as GPUTextureView,
    );
    entries.push({ binding: 7, resource: writeTex.createView({ label: 'resolve history out' }) });
    entries.push({ binding: 8, resource: this.#seedView as GPUTextureView });
    entries.push({ binding: 9, resource: { buffer: this.#seedParams as GPUBuffer } });
    const nextGroup = device.createBindGroup({
      label: 'resolve compute seed',
      layout: this.#csSeedLayout as GPUBindGroupLayout,
      entries,
    });
    slot.seedGroup = nextGroup;
    slot.seedWriteTex = writeTex;
    slot.seedTex = this.#seedTex;
    this.stats.bindGroups++;
    return nextGroup;
  }

  #csResolveFor(
    device: GPUDevice,
    hasMotion: boolean,
    needReset: boolean,
    scaleOne: boolean,
    fallback: GPUComputePipeline,
  ): GPUComputePipeline {
    const k = (hasMotion ? 4 : 0) | (needReset ? 2 : 0) | (scaleOne ? 1 : 0);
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
              constants: { R_USE_SPEC: 1, R_NEED_RESET: 0, R_SCALE_ONE: scaleOne ? 1 : 0 },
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
