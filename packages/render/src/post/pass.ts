// Post-processing render pass at PASS_ORDER.post = 850 (docs/tasks/render-post.md).
// Runs in order:
//   1. 64-bin log2 luminance histogram & asymmetric temporal exposure adaptation (star disc excluded)
//   2. 6-level threshold-free energy-conserving dual-filter bloom (skipped when bloom mix is 0)
//   3. ACES-fitted filmic tone map, star-class white balance, lift/gamma/gain grade, vignette & grain
//   4. Post-tone-map hooks (the WCAG 3 Hz flash limit from docs/design/30 runs here, last)
//
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
// Gated behind `?flags=render-post` matching the other render passes.
import {
  ART_DIAL,
  type OutputRange,
  PASS_ORDER,
  type Quality,
  type RenderPassFactory,
  type Rgb,
  type RingSpec,
} from '@arcward/core';
import {
  type BloomSeedChannel,
  bloomSeedChannel,
  clearBloomSeed,
  POST_BLOOM_MAX_QUARTER_LEVELS,
  takeBloomSeed,
} from '../frame/bloom-seed.ts';
import type { FrameHookPass, HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { PostToneMapHook } from '../frame/tonemap.ts';
import { BloomPyramid, DEFAULT_BLOOM_RADIUS, DEFAULT_FIREFLY_STRENGTH } from './bloom.ts';
import {
  DEFAULT_EXPOSURE_CONFIG,
  DEFAULT_MIN_EXPOSURE_LOG2,
  type ExposureConfig,
  type ExposureRange,
  ExposureStage,
  exposureRangeForRing,
  histogramStrideForQuality,
} from './exposure.ts';
import { HdrLimitTracker } from './hdr-limit.ts';
import { clampRcasSharpness, safeDestroyResource as safeDestroy } from './rcas.ts';
import {
  applyGradePreset,
  computeStarWhiteBalance,
  DEFAULT_POST_DIALS,
  type GradePresetId,
  type PackTonemapInputs,
  type PostArtDials,
  PostToneMapStage,
  packTonemapParams,
  TONEMAP_PARAMS_FLOATS,
  type TonemapEncodeOptions,
} from './tonemap.ts';

/**
 * Runtime extension of `HifiFrameContext` for `PostPass` at `PASS_ORDER.post` (850).
 * Explicit `artDials` and `exposureCompensationStops` override `FrameUniforms` when provided.
 */
export interface PostFrameContext extends HifiFrameContext {
  /** Optional frame art-dial multipliers `[hazeScale, archBrightness, bloom, grain]`. */
  artDials?: readonly [number, number, number, number];
  /** Optional exposure compensation override in EV stops. */
  exposureCompensationStops?: number;
}

/** Feature flag gating this pass until M1.5 enables it in the default pipeline. */
export const flag = 'render-post';

export interface PostOutputTarget {
  readonly view: GPUTextureView;
  readonly texture: GPUTexture;
  readonly format: GPUTextureFormat;
}

export interface StandalonePostOptions {
  readonly encoder: GPUCommandEncoder;
  readonly frameUniforms: GPUBuffer;
  readonly sourceView: GPUTextureView;
  readonly sourceWidth: number;
  readonly sourceHeight: number;
  readonly outputView: GPUTextureView;
  readonly outputTexture: GPUTexture;
  readonly outputFormat: GPUTextureFormat;
  readonly quality: Quality;
  readonly frameIndex: number;
  readonly dtS?: number;
  readonly artDials?: readonly [number, number, number, number];
  readonly exposureCompensationStops?: number;
  readonly extraHooks?: readonly PostToneMapHook[];
  /** What the output shows (42-hdr-sky). `extended` turns on the highlight gain. Left out: `standard`. */
  readonly outputRange?: OutputRange;
  /** Optional fused 5-tap RCAS sharpening strength `[0, 1]` override. */
  readonly rcasSharpness?: number;
}

const DEFAULT_RANGE: ExposureRange = {
  minLog2Lum: -8,
  maxLog2Lum: 8,
  minExposure: DEFAULT_EXPOSURE_CONFIG.keyValue / 256,
  maxExposure: DEFAULT_EXPOSURE_CONFIG.keyValue / 2 ** DEFAULT_MIN_EXPOSURE_LOG2,
};

/** Invokes registered post-tone-map (flash-limit) hooks in deterministic order without allocating. */
export function runPostToneMapHooks(
  localHooks: readonly PostToneMapHook[],
  contextHooks: readonly PostToneMapHook[] | undefined,
  encoder: GPUCommandEncoder,
  outputView: GPUTextureView,
  outputTexture: GPUTexture,
): void {
  if (localHooks) {
    for (let i = 0; i < localHooks.length; i++) {
      const hook = localHooks[i];
      if (typeof hook === 'function') hook(encoder, outputView, outputTexture);
    }
  }
  if (contextHooks) {
    for (let i = 0; i < contextHooks.length; i++) {
      const hook = contextHooks[i];
      if (typeof hook === 'function') hook(encoder, outputView, outputTexture);
    }
  }
}

export interface PostPassOptions {
  /** Freeze per-frame temporal grain seed for `prefers-reduced-motion` (0-px diff across frames; default false). */
  readonly reducedMotion?: boolean;
  /** Initial fused 5-tap RCAS sharpening strength `[0, 1]` (default `0`, off). */
  readonly rcasSharpness?: number;
}

export class PostPass implements FrameHookPass {
  readonly name = 'post';
  readonly order = PASS_ORDER.post;

  #reducedMotion: boolean;
  #initToken = 0;
  #exposure: ExposureStage | null = null;
  #bloom: BloomPyramid | null = null;
  #tonemap: PostToneMapStage | null = null;
  #ring: RingSpec | null = null;
  #range: ExposureRange = DEFAULT_RANGE;
  #exposureConfig: ExposureConfig = DEFAULT_EXPOSURE_CONFIG;
  #dials: PostArtDials = { ...DEFAULT_POST_DIALS };
  #whiteBalance: [number, number, number] = [1, 1, 1];
  #fireflyStrength = DEFAULT_FIREFLY_STRENGTH;
  #bloomRadius = DEFAULT_BLOOM_RADIUS;
  #rcasSharpness = 0;
  #outputTarget: PostOutputTarget | null = null;
  #fixedDtS: number | null = null;
  #lastWallMs = -1;
  #frameCounter = 0;
  #seedChannel: BloomSeedChannel | null = null;
  #bloomSeedFrames = 0;
  #device: GPUDevice | null = null;
  /** Created the first time the output is extended; null on every standard-only run. */
  #hdrLimit: HdrLimitTracker | null = null;
  #flashActive = false;
  #softenFlashes = false;
  readonly #computePassDesc: GPUComputePassDescriptor = { label: 'post.compute' };
  readonly #hooks: PostToneMapHook[] = [];
  readonly #tonemapParams = new Float32Array(TONEMAP_PARAMS_FLOATS);
  readonly #packScratch = {
    dials: this.#dials,
    whiteBalance: this.#whiteBalance,
    grainSeed: 0,
    artDialBloom: 1,
    artDialGrain: 1,
    exposureCompensationStops: 0,
    useFrameArtDials: false,
    useFrameExposureComp: false,
    hdrLimit: 0,
    rcasSharpness: 0,
  };
  readonly #exposureOpts: {
    frameUniforms: GPUBuffer;
    sceneView: GPUTextureView;
    width: number;
    height: number;
    stride: number;
    dtS: number;
    starAngularRadiusRad: number;
    range: ExposureRange;
    config: ExposureConfig;
  } = {
    frameUniforms: undefined as unknown as GPUBuffer,
    sceneView: undefined as unknown as GPUTextureView,
    width: 1,
    height: 1,
    stride: 1,
    dtS: 0,
    starAngularRadiusRad: 0,
    range: this.#range,
    config: this.#exposureConfig,
  };
  readonly #tonemapOpts: {
    frameUniforms: GPUBuffer;
    sceneView: GPUTextureView;
    bloomView: GPUTextureView;
    exposureStateBuffer: GPUBuffer;
    outputView: GPUTextureView;
    outputFormat: GPUTextureFormat;
    outputRange: OutputRange;
    params: Float32Array;
    outputWidth: number | undefined;
    outputHeight: number | undefined;
  } = {
    frameUniforms: undefined as unknown as GPUBuffer,
    sceneView: undefined as unknown as GPUTextureView,
    bloomView: undefined as unknown as GPUTextureView,
    exposureStateBuffer: undefined as unknown as GPUBuffer,
    outputView: undefined as unknown as GPUTextureView,
    outputFormat: 'rgba8unorm',
    outputRange: 'standard',
    params: this.#tonemapParams,
    outputWidth: undefined,
    outputHeight: undefined,
  };

  readonly #standaloneOpts: {
    encoder: GPUCommandEncoder;
    frameUniforms: GPUBuffer;
    sourceView: GPUTextureView;
    sourceWidth: number;
    sourceHeight: number;
    outputView: GPUTextureView;
    outputTexture: GPUTexture;
    outputFormat: GPUTextureFormat;
    outputRange: OutputRange | undefined;
    quality: Quality;
    frameIndex: number;
    dtS: number | undefined;
    artDials: readonly [number, number, number, number] | undefined;
    exposureCompensationStops: number | undefined;
    extraHooks: readonly PostToneMapHook[] | undefined;
  } = {
    encoder: undefined as unknown as GPUCommandEncoder,
    frameUniforms: undefined as unknown as GPUBuffer,
    sourceView: undefined as unknown as GPUTextureView,
    sourceWidth: 1,
    sourceHeight: 1,
    outputView: undefined as unknown as GPUTextureView,
    outputTexture: undefined as unknown as GPUTexture,
    outputFormat: 'rgba8unorm',
    outputRange: undefined,
    quality: 'high',
    frameIndex: 0,
    dtS: undefined,
    artDials: undefined,
    exposureCompensationStops: undefined,
    extraHooks: undefined,
  };

  constructor(opts: PostPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#rcasSharpness = clampRcasSharpness(opts.rcasSharpness);
  }

  /** Fused 5-tap RCAS contrast-adaptive sharpening strength `[0, 1]` (default `0`). */
  get rcasSharpness(): number {
    return this.#rcasSharpness;
  }

  setRcasSharpness(v: number): void {
    this.#rcasSharpness = clampRcasSharpness(v);
  }

  /** True when active bloom and tone-map stages compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return Boolean(this.#tonemap?.usingF16 && this.#bloom?.usingF16);
  }

  /** Mirror of `usingF16` for uniform render-pass diagnostics (reset in `destroy()`). */
  get lastUsedF16(): boolean {
    return this.usingF16;
  }

  /** Tone-map uniform bytes uploaded on the most recent `encodePost()` (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#tonemap?.lastUploadedBytes ?? 0;
  }

  /** True when `prefers-reduced-motion` locks temporal grain seed at 0 cleanly. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` temporal grain freeze without mutating art dials. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Total in-flight async specialized bloom + tone-map pipeline compilations currently pending. */
  get pendingSpecializedPipelineCount(): number {
    return (
      (this.#bloom?.pendingSpecializedPipelineCount ?? 0) +
      (this.#tonemap?.pendingSpecializedPipelineCount ?? 0)
    );
  }

  /** Resolves once all currently in-flight specialized bloom + tone-map pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    await Promise.all([
      this.#bloom?.waitForPendingPipelines(),
      this.#tonemap?.waitForPendingPipelines(),
    ]);
  }

  get dials(): Readonly<PostArtDials> {
    return this.#dials;
  }

  get resolvedWhiteBalance(): Rgb {
    return this.#dials.whiteBalanceOverride ?? this.#whiteBalance;
  }

  get exposureRange(): ExposureRange {
    return this.#range;
  }

  get exposureStateBuffer(): GPUBuffer | null {
    return this.#exposure?.stateBuffer ?? null;
  }

  get histogramBuffer(): GPUBuffer | null {
    return this.#exposure?.histogramSnapshotBuffer ?? null;
  }

  /** Frames on which `PostPass` consumed a subgroup bloom seed emitted by `ResolvePass` (#4722). */
  get bloomSeedFrames(): number {
    return this.#bloomSeedFrames;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    try {
      this.#device = device;
      const exposure = new ExposureStage(device, true);
      const bloom = new BloomPyramid(device, undefined, true);
      this.#exposure = exposure;
      this.#bloom = bloom;
      this.#tonemap = new PostToneMapStage(device);
      await Promise.all([exposure.initPipelines(), bloom.initPipelines()]);
      if (token !== this.#initToken) return;
      const ch = bloomSeedChannel(device);
      ch.consumers++;
      ch.fireflyStrength = this.#fireflyStrength;
      this.#seedChannel = ch;
      this.#bloomSeedFrames = 0;
      this.setRing(ring);
    } catch (err) {
      if (token === this.#initToken) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring) return;
    this.#ring = ring;
    this.#range = exposureRangeForRing(ring, this.#exposureConfig.keyValue);
    this.#whiteBalance = computeStarWhiteBalance(
      ring.star?.colorRGB ?? [1, 1, 1],
      this.#dials.whiteBalanceStrength,
    );
    this.#exposure?.reset();
    this.#lastWallMs = -1;
  }

  setDials(patch: Partial<PostArtDials>): void {
    if (!patch || typeof patch !== 'object') return;
    const next = { ...this.#dials } as Record<string, unknown>;
    for (const [k, v] of Object.entries(patch)) {
      if (v !== undefined && Object.hasOwn(DEFAULT_POST_DIALS, k)) next[k] = v;
    }
    this.#dials = next as unknown as PostArtDials;
    if (this.#ring) {
      this.#whiteBalance = computeStarWhiteBalance(
        this.#ring.star?.colorRGB ?? [1, 1, 1],
        this.#dials.whiteBalanceStrength,
      );
    }
  }

  setGradePreset(id: GradePresetId): void {
    this.setDials(applyGradePreset(this.#dials, id));
  }

  setExposureConfig(patch: Partial<ExposureConfig>, rangeOverride?: ExposureRange): void {
    if (patch && typeof patch === 'object') {
      const next = { ...this.#exposureConfig } as Record<string, unknown>;
      for (const [k, v] of Object.entries(patch)) {
        if (v !== undefined && Object.hasOwn(DEFAULT_EXPOSURE_CONFIG, k)) next[k] = v;
      }
      this.#exposureConfig = next as unknown as ExposureConfig;
    }
    if (rangeOverride) {
      this.#range = rangeOverride;
    } else if (this.#ring) {
      this.#range = exposureRangeForRing(this.#ring, this.#exposureConfig.keyValue);
    }
  }

  setBloomTuning(fireflyStrength: number, radius: number = DEFAULT_BLOOM_RADIUS): void {
    this.#fireflyStrength = Number.isFinite(fireflyStrength)
      ? Math.max(0, fireflyStrength)
      : DEFAULT_FIREFLY_STRENGTH;
    this.#bloomRadius = Number.isFinite(radius) ? Math.max(0.25, radius) : DEFAULT_BLOOM_RADIUS;
    if (this.#seedChannel) {
      this.#seedChannel.fireflyStrength = this.#fireflyStrength;
    }
  }

  /** Attaches an explicit output surface when the host frame loop does not pass one on `ctx`. */
  setOutputTarget(target: PostOutputTarget | null): void {
    this.#outputTarget = target;
  }

  /** Locks temporal adaptation delta to a fixed step (seconds), or `null` to use wall clock. */
  setFixedDt(dtS: number | null): void {
    this.#fixedDtS = dtS !== null && Number.isFinite(dtS) ? Math.max(0, dtS) : null;
  }

  /** Snaps exposure directly to the next frame's metered histogram target. */
  resetExposure(): void {
    this.#exposure?.reset();
    this.#lastWallMs = -1;
  }

  /** `FrameHookPass` hook invoked by `Renderer` on teleport (> 100 m) or ring swap. */
  resetHistory(): void {
    this.resetExposure();
  }

  /**
   * Tells the HDR gain that the flash limiter is holding a frame back (design 30). While
   * true the gain is 1: a flash is never brighter in HDR than on a standard screen. The
   * flash limiter calls this when it is built; until then nothing sets it.
   */
  setFlashActive(active: boolean): void {
    this.#flashActive = active === true;
  }

  /** The player's "soften flashes" setting: the HDR gain also stays 1 for 2 s after a flash. */
  setSoftenFlashes(on: boolean): void {
    this.#softenFlashes = on === true;
  }

  /** The HDR gain limit sent to the tone map on the last frame (0 while the output is standard). */
  get hdrLimit(): number {
    return this.#tonemapParams[31] ?? 0;
  }

  /** Registers a hook invoked last on the tone-mapped output (used by the 3 Hz flash limit). */
  addPostToneMapHook(hook: PostToneMapHook): () => void {
    this.#hooks.push(hook);
    return () => {
      const i = this.#hooks.indexOf(hook);
      if (i >= 0) this.#hooks.splice(i, 1);
    };
  }

  #resolveDt(explicitDtS: number | undefined): number {
    if (explicitDtS !== undefined)
      return Number.isFinite(explicitDtS) ? Math.max(0, explicitDtS) : 0;
    if (this.#fixedDtS !== null) {
      return Number.isFinite(this.#fixedDtS) ? Math.max(0, this.#fixedDtS) : 0;
    }
    const now = performance.now();
    const dt =
      this.#lastWallMs < 0 ? 0 : Math.min(0.25, Math.max(0, (now - this.#lastWallMs) * 0.001));
    this.#lastWallMs = now;
    return dt;
  }

  encode(ctx: PostFrameContext): void {
    const outView = ctx.outputView ?? this.#outputTarget?.view;
    const outTex = ctx.outputTexture ?? this.#outputTarget?.texture;
    const outFormat = ctx.outputFormat ?? this.#outputTarget?.format;
    // Wait cleanly for `render-hifi-integration` (#152) output hand-over (or `setOutputTarget`)
    // rather than writing tone-mapped output back over the HDR `colorView`.
    if (!outView || !outTex || !outFormat) return;
    const hasResolved = ctx.resolvedHistory === true && ctx.targets?.historyWrite !== undefined;
    const sourceView = hasResolved ? (ctx.targets?.historyWrite ?? ctx.colorView) : ctx.colorView;
    const targetOutW = ctx.targets?.outputWidth;
    const targetOutH = ctx.targets?.outputHeight;
    const sourceWidth =
      hasResolved && targetOutW !== undefined && Number.isFinite(targetOutW) && targetOutW >= 1
        ? targetOutW
        : ctx.width;
    const sourceHeight =
      hasResolved && targetOutH !== undefined && Number.isFinite(targetOutH) && targetOutH >= 1
        ? targetOutH
        : ctx.height;
    const so = this.#standaloneOpts;
    so.encoder = ctx.encoder;
    so.frameUniforms = ctx.frameUniforms;
    so.sourceView = sourceView;
    so.sourceWidth = sourceWidth;
    so.sourceHeight = sourceHeight;
    so.outputView = outView;
    so.outputTexture = outTex;
    so.outputFormat = outFormat;
    so.outputRange = ctx.outputRange;
    so.quality = ctx.quality;
    so.frameIndex = this.#frameCounter;
    so.dtS = ctx.dtS;
    so.artDials = ctx.artDials;
    so.exposureCompensationStops = ctx.exposureCompensationStops;
    so.extraHooks = ctx.postToneMapHooks;
    if (this.encodePost(so)) {
      ctx.postToneMapHooksRan = true;
    }
  }

  /** Zero-allocation full post pass entry point shared by `encode(ctx)` and the workbench. */
  encodePost(opts: StandalonePostOptions): boolean {
    const exposure = this.#exposure;
    const bloom = this.#bloom;
    const tonemap = this.#tonemap;
    if (!exposure || !bloom || !tonemap) return false;
    if (
      !Number.isFinite(opts.sourceWidth) ||
      !Number.isFinite(opts.sourceHeight) ||
      opts.sourceWidth <= 0 ||
      opts.sourceHeight <= 0
    ) {
      return false;
    }

    const artBloom = opts.artDials ? opts.artDials[ART_DIAL.bloom] : 1;
    const artGrain = opts.artDials ? opts.artDials[ART_DIAL.grain] : 1;
    const dtS = this.#resolveDt(opts.dtS);

    const eo = this.#exposureOpts;
    const to = this.#tonemapOpts;
    try {
      const autoExp = this.#dials.autoExposure;
      if (autoExp) {
        eo.frameUniforms = opts.frameUniforms;
        eo.sceneView = opts.sourceView;
        eo.width = opts.sourceWidth;
        eo.height = opts.sourceHeight;
        eo.stride = histogramStrideForQuality(opts.quality, opts.sourceWidth, opts.sourceHeight);
        eo.dtS = dtS;
        eo.starAngularRadiusRad = this.#ring?.star?.angularRadiusRad ?? 0;
        eo.range = this.#range;
        eo.config = this.#exposureConfig;
        exposure.prepare(eo);
      }

      const pack = this.#packScratch;
      pack.dials = this.#dials;
      pack.whiteBalance = this.#whiteBalance;
      pack.grainSeed = this.#reducedMotion
        ? 0
        : Number.isFinite(opts.frameIndex)
          ? ((Math.trunc(opts.frameIndex) % 97) + 97) % 97
          : 0;
      pack.artDialBloom = artBloom;
      pack.artDialGrain = artGrain;
      pack.exposureCompensationStops = opts.exposureCompensationStops ?? 0;
      pack.useFrameArtDials = opts.artDials === undefined;
      pack.useFrameExposureComp = opts.exposureCompensationStops === undefined;
      // 42-hdr-sky: only an extended output gets the gain; its limit comes from the
      // histogram (area) and the flash limiter, rate limited in hdr-gain.ts.
      const extended = opts.outputRange === 'extended';
      let hdrLimit = 0;
      if (extended && this.#device) {
        this.#hdrLimit ??= new HdrLimitTracker(this.#device);
        const d = this.#dials;
        const exposureScale =
          Math.max(0, d.manualExposure) *
          2 ** (d.exposureCompensation + (opts.exposureCompensationStops ?? 0)) *
          d.preExposureScale;
        hdrLimit = this.#hdrLimit.update(
          dtS,
          this.#range.minLog2Lum,
          this.#range.maxLog2Lum,
          exposureScale,
          autoExp,
          this.#flashActive,
          this.#softenFlashes || this.#reducedMotion,
        );
      } else {
        this.#hdrLimit?.rest();
      }
      pack.hdrLimit = hdrLimit;
      pack.rcasSharpness = clampRcasSharpness(opts.rcasSharpness ?? this.#rcasSharpness);
      packTonemapParams(this.#tonemapParams, pack as PackTonemapInputs);

      const bloomActive = (this.#tonemapParams[0] ?? 0) > 0;
      const seed = this.#seedChannel
        ? takeBloomSeed(this.#seedChannel, opts.sourceView, opts.sourceWidth, opts.sourceHeight)
        : null;
      const gateUniforms = opts.artDials === undefined ? opts.frameUniforms : null;
      let bloomView: GPUTextureView;
      if (bloomActive && seed !== null) {
        bloomView = bloom.prepareFromQuarterSeed(
          seed.view,
          opts.sourceWidth,
          opts.sourceHeight,
          seed.seedWidth,
          seed.seedHeight,
          gateUniforms,
          POST_BLOOM_MAX_QUARTER_LEVELS,
        );
        this.#bloomSeedFrames++;
      } else if (bloomActive) {
        bloomView = bloom.prepare(
          opts.sourceView,
          opts.sourceWidth,
          opts.sourceHeight,
          this.#fireflyStrength,
          this.#bloomRadius,
          gateUniforms,
          POST_BLOOM_MAX_QUARTER_LEVELS,
        );
      } else {
        bloom.releaseTargets();
        bloomView = opts.sourceView;
      }

      // Combine histogram metering, adaptation, and the bloom pyramid into one compute pass
      // scheduled in 2 disjoint-buffer waves (#5297): Wave 1 (`csGateBloom` || `csHistogram`)
      // followed by Wave 2 (`csReduce` || `csDown`/`csDownFused`), collapsing 3 serial GPU
      // barrier stages into 2 with bit-exact results.
      if (autoExp || bloomActive) {
        const computePass = opts.encoder.beginComputePass(this.#computePassDesc);
        try {
          if (bloomActive) bloom.encodeGateIntoPass(computePass);
          if (autoExp) exposure.encodeHistogramIntoPass(computePass);
          if (autoExp) exposure.encodeReduceIntoPass(computePass);
          if (bloomActive) bloom.encodeDispatchesIntoPass(computePass);
        } finally {
          computePass.end();
        }
      }

      if (extended && autoExp) {
        this.#hdrLimit?.sample(
          opts.encoder,
          exposure.histogramSnapshotBuffer,
          exposure.stateBuffer,
        );
      }

      to.outputRange = extended ? 'extended' : 'standard';
      to.frameUniforms = opts.frameUniforms;
      to.sceneView = opts.sourceView;
      to.bloomView = bloomView;
      to.exposureStateBuffer = exposure.stateBuffer;
      to.outputView = opts.outputView;
      to.outputFormat = opts.outputFormat;
      to.params = this.#tonemapParams;
      to.outputWidth = opts.outputTexture?.width ?? opts.sourceWidth;
      to.outputHeight = opts.outputTexture?.height ?? opts.sourceHeight;
      tonemap.encode(opts.encoder, to as TonemapEncodeOptions);

      runPostToneMapHooks(
        this.#hooks,
        opts.extraHooks,
        opts.encoder,
        opts.outputView,
        opts.outputTexture,
      );
      this.#frameCounter++;
      return true;
    } finally {
      // Clear transient per-frame GPU handles so swapchain views/textures and command encoders
      // are never retained on scratch structs across idle frames or resizes (#1265).
      eo.frameUniforms = undefined as unknown as GPUBuffer;
      eo.sceneView = undefined as unknown as GPUTextureView;
      to.frameUniforms = undefined as unknown as GPUBuffer;
      to.sceneView = undefined as unknown as GPUTextureView;
      to.bloomView = undefined as unknown as GPUTextureView;
      to.exposureStateBuffer = undefined as unknown as GPUBuffer;
      to.outputView = undefined as unknown as GPUTextureView;
      const so = this.#standaloneOpts;
      so.encoder = undefined as unknown as GPUCommandEncoder;
      so.frameUniforms = undefined as unknown as GPUBuffer;
      so.sourceView = undefined as unknown as GPUTextureView;
      so.outputView = undefined as unknown as GPUTextureView;
      so.outputTexture = undefined as unknown as GPUTexture;
      so.artDials = undefined;
      so.extraHooks = undefined;
    }
  }

  destroy(): void {
    this.#initToken++;
    const ch = this.#seedChannel;
    this.#seedChannel = null;
    this.#bloomSeedFrames = 0;
    if (ch) {
      ch.consumers = Math.max(0, ch.consumers - 1);
      if (ch.consumers === 0) clearBloomSeed(ch);
    }
    const exposure = this.#exposure;
    const bloom = this.#bloom;
    const tonemap = this.#tonemap;
    this.#exposure = null;
    this.#hdrLimit?.destroy();
    this.#hdrLimit = null;
    this.#device = null;
    this.#bloom = null;
    this.#tonemap = null;
    this.#outputTarget = null;
    this.#exposureOpts.frameUniforms = undefined as unknown as GPUBuffer;
    this.#exposureOpts.sceneView = undefined as unknown as GPUTextureView;
    this.#tonemapOpts.frameUniforms = undefined as unknown as GPUBuffer;
    this.#tonemapOpts.sceneView = undefined as unknown as GPUTextureView;
    this.#tonemapOpts.bloomView = undefined as unknown as GPUTextureView;
    this.#tonemapOpts.exposureStateBuffer = undefined as unknown as GPUBuffer;
    this.#tonemapOpts.outputView = undefined as unknown as GPUTextureView;
    this.#standaloneOpts.encoder = undefined as unknown as GPUCommandEncoder;
    this.#standaloneOpts.frameUniforms = undefined as unknown as GPUBuffer;
    this.#standaloneOpts.sourceView = undefined as unknown as GPUTextureView;
    this.#standaloneOpts.outputView = undefined as unknown as GPUTextureView;
    this.#standaloneOpts.outputTexture = undefined as unknown as GPUTexture;
    this.#standaloneOpts.artDials = undefined;
    this.#standaloneOpts.extraHooks = undefined;
    this.#lastWallMs = -1;
    safeDestroy(exposure);
    safeDestroy(bloom);
    safeDestroy(tonemap);
  }
}

export function createPostPass(opts?: PostPassOptions): PostPass {
  return new PostPass(opts);
}

const factory: RenderPassFactory = () => createPostPass();
export default factory;
