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
  type FrameContext,
  isQualityPreset,
  QUALITY_PRESET_SETTINGS,
  QUALITY_TIERS,
  type Quality,
  type QualityLevel,
  type QualityPreset,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HdrRgbStorageFormat } from '../device/capabilities.ts';
import {
  bloomSeedQuarterSize,
  clearBloomSeed,
  publishBloomSeed,
  wantsBloomSeed,
} from '../frame/bloom-seed.ts';
import { applySharedColorViewport } from '../frame/hifi-hooks.ts';
import type { DynamicResolution, DynResFloorInfo } from './dynres.ts';
import { jitterNdc } from './jitter.ts';
import {
  createResolveGpuState,
  destroyResolveGpuResources,
  initResolveGpuResources,
  resolveComputeGroupFor,
  resolveRenderGroupFor,
  selectSpecializedCsResolve,
  uploadResolveParams,
} from './pass-gpu.ts';
import {
  createResolveSeedState,
  destroyResolveSeed,
  initResolveSeedCapabilities,
  resolveSeedGroupFor,
  selectResolveSeedPipeline,
} from './pass-seed.ts';
import {
  buildResolveComputeWgsl,
  buildResolveSeedWgsl,
  buildResolveWgsl,
  clamp01,
  createDynResController,
  finiteMin,
  flag,
  MOTION_CLEAR_VALUE,
  RENDER_DYNRES_EVENT,
  RENDER_TIER_HEAVY_EVENT,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_MAX_RADIANCE,
  RESOLVE_PASS_ORDER,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_WGSL,
  RESOLVE_WGSL,
  type ResolveFrameHooks,
  type ResolveOptions,
  type ResolveStats,
  SEED_TILE_H,
  SEED_TILE_W,
  TEX_STORAGE_BINDING,
  tierBaseGpuBudgetMs,
  toQualityLevel,
  WG_SIZE_X,
  WG_SIZE_Y,
} from './pass-shared.ts';

export {
  buildResolveComputeWgsl,
  buildResolveSeedWgsl,
  buildResolveWgsl,
  flag,
  MOTION_CLEAR_VALUE,
  RENDER_DYNRES_EVENT,
  RENDER_TIER_HEAVY_EVENT,
  RESOLVE_COMPUTE_F16_WGSL,
  RESOLVE_COMPUTE_WGSL,
  RESOLVE_F16_WGSL,
  RESOLVE_MAX_RADIANCE,
  RESOLVE_SEED_F16_WGSL,
  RESOLVE_SEED_WGSL,
  RESOLVE_WGSL,
  type ResolveFrameHooks,
  type ResolveOptions,
  type ResolveStats,
};

export class ResolvePass implements RenderPass {
  readonly name = 'resolve';
  readonly order = RESOLVE_PASS_ORDER;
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
  #frame = 0;
  #wasTaa = false;

  readonly #gpu = createResolveGpuState();
  readonly #seed = createResolveSeedState();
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
  #targetFps = 60;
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
    internalScale: (quality, intervalMs) =>
      this.#dynresFor(quality).frame(intervalMs, this.#targetFps),
    recordSize: (pixels, pinned) => this.#dynres?.recordSize(pixels, pinned),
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
    return this.#gpu.useShaderF16;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#gpu.useShaderF16;
  }

  /** Byte count uploaded to the resolve params uniform buffer on the most recent encode (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#gpu.lastUploadedBytes;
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
    for (let i = 0; i < this.#gpu.csPending.length; i++) {
      if (this.#gpu.csPending[i]) n++;
    }
    for (let i = 0; i < this.#seed.csSeedPending.length; i++) {
      if (this.#seed.csSeedPending[i]) n++;
    }
    return n;
  }

  /** Resolves once all currently queued specialized compute pipelines have settled. */
  async waitForPendingPipelines(): Promise<void> {
    const active: Promise<void>[] = [];
    for (let i = 0; i < this.#gpu.csPromises.length; i++) {
      const p = this.#gpu.csPromises[i];
      if (p) active.push(p);
    }
    for (let i = 0; i < this.#seed.csSeedPromises.length; i++) {
      const p = this.#seed.csSeedPromises[i];
      if (p) active.push(p);
    }
    if (active.length > 0) await Promise.all(active);
  }

  /** True when the active device supports zero-barrier SIMD32 subgroup bloom seeding. */
  get usingSubgroups(): boolean {
    return this.#seed.canSubgroupSeed;
  }

  /** Frames whose compute resolve also wrote the post pass's 1/4-res subgroup bloom seed (#4722). */
  get seededFrames(): number {
    return this.#seed.seededFrames;
  }

  /** The 1/4-res bloom seed texture view written by `csResolveSeed`, when allocated. */
  get bloomSeedView(): GPUTextureView | null {
    return this.#seed.seedView;
  }

  /** Storage/sampled texture format used by `resolve.bloom.seed` (`rg11b10ufloat` on tier-1 GPUs). */
  get bloomSeedFormat(): HdrRgbStorageFormat {
    return this.#seed.seedFormat;
  }

  /** Sets an optional internal-resolution `r8unorm` reactive mask texture view (Prototype #3A T5). */
  setReactiveMaskView(view: GPUTextureView | null): void {
    this.#gpu.reactiveView = view;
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
  setGpuBudgetMs(budgetMs: number | null, targetFps = 60): void {
    this.#targetFps = targetFps;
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
    const ok = await initResolveGpuResources(
      this.#gpu,
      device,
      (readyDevice) => initResolveSeedCapabilities(this.#seed, readyDevice),
      () => this.destroy(),
    );
    if (ok) this.#reset = true;
  }

  setRing(_ring: RingSpec): void {}

  encode(ctx: FrameContext): void {
    const t = ctx.targets;
    const out = t?.historyWrite;
    const gpu = this.#gpu;
    const device = gpu.device;
    const resolve = gpu.resolve;
    const upscale = gpu.upscale;
    const paramsBuffer = gpu.paramsBuffer;
    if (!t || !out || !device || !resolve || !upscale || !paramsBuffer) {
      this.stats.skipped++;
      return;
    }
    const history = t.views.history;
    const taa = this.taaFor(ctx.quality) && history !== undefined;
    // Coming back from a plain upscale: what is in the history has no jitter history.
    const needReset = taa && (this.#reset || !this.#wasTaa);

    const outW =
      Number.isFinite(t.outputWidth) && t.outputWidth >= 1 ? Math.floor(t.outputWidth) : 1;
    const outH =
      Number.isFinite(t.outputHeight) && t.outputHeight >= 1 ? Math.floor(t.outputHeight) : 1;
    uploadResolveParams(
      gpu,
      device,
      paramsBuffer,
      this.#reducedMotion ? 0 : this.#sharpness,
      this.#historyFrames,
      this.#clampStill,
      this.#clampMoving,
      needReset,
      t.views.motion !== undefined,
      this.#falloff,
      this.#historyMoving,
      outW,
      outH,
    );

    const writeTex = (t as { historyWriteTexture?: GPUTexture }).historyWriteTexture;
    const csResolve = gpu.csResolve;
    const csUpscale = gpu.csUpscale;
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
        ((ctx as { reactiveView?: GPUTextureView }).reactiveView ?? gpu.reactiveView) !== null;
      const lowQuality =
        this.#qualityPreset !== null
          ? this.#qualityPreset === 'low'
          : toQualityLevel(ctx.quality) === 'laptop';
      const seedPipeline =
        taa && !needReset && this.#seed.canSubgroupSeed
          ? selectResolveSeedPipeline(
              this.#seed,
              gpu,
              device,
              outW,
              outH,
              hasMotion,
              scaleOne,
              hasReactive,
              lowQuality,
            )
          : null;
      const seedView = this.#seed.seedView;
      let pass: GPUComputePassEncoder | null = null;
      if (seedPipeline && seedView && this.#seed.seedChannel) {
        const group = resolveSeedGroupFor(
          this.#seed,
          gpu,
          device,
          ctx,
          t.views.motion,
          history,
          writeTex,
          this.#frame,
          this.stats,
        );
        try {
          pass = ctx.encoder.beginComputePass(this.#csDesc);
          pass.setPipeline(seedPipeline);
          pass.setBindGroup(0, group);
          pass.dispatchWorkgroups(Math.ceil(outW / SEED_TILE_W), Math.ceil(outH / SEED_TILE_H));
        } finally {
          pass?.end();
        }
        publishBloomSeed(
          this.#seed.seedChannel,
          out,
          outW,
          outH,
          seedView,
          this.#seed.seedW,
          this.#seed.seedH,
        );
        this.#seed.seededFrames++;
      } else {
        if (this.#seed.seedChannel) clearBloomSeed(this.#seed.seedChannel);
        const group = resolveComputeGroupFor(
          gpu,
          device,
          ctx,
          t.views.motion,
          history,
          writeTex,
          this.#frame,
          this.stats,
        );
        const awaitingSeed =
          this.#seed.canSubgroupSeed &&
          !needReset &&
          wantsBloomSeed(this.#seed.seedChannel) &&
          bloomSeedQuarterSize(outW, outH) !== null &&
          typeof device.createComputePipelineAsync === 'function';
        const computePipeline = taa
          ? awaitingSeed
            ? csResolve
            : selectSpecializedCsResolve(
                gpu,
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
      if (this.#seed.seedChannel) clearBloomSeed(this.#seed.seedChannel);
      const group = resolveRenderGroupFor(
        gpu,
        device,
        ctx,
        t.views.motion,
        history,
        this.#frame,
        this.stats,
      );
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
    destroyResolveGpuResources(this.#gpu, this.#color);
    destroyResolveSeed(this.#seed);
    this.#reset = true;
    this.#wasTaa = false;
  }

  /** One controller per tier: its limits and budget differ, so a tier change starts again. */
  #dynresFor(quality: Quality | QualityLevel): DynamicResolution {
    const level = toQualityLevel(quality);
    const preset = this.#qualityPreset;
    let d = this.#dynres;
    if (!d || this.#dynresLevel !== level || this.#dynresPreset !== preset) {
      d = createDynResController(level, preset, this.#gpuBudgetOverrideMs, () => this.#onTierHeavy);
      this.#dynres = d;
      this.#dynresLevel = level;
      this.#dynresPreset = preset;
    }
    return d;
  }
}

const factory: RenderPassFactory = () => new ResolvePass();
export default factory;
