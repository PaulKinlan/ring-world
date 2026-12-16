// High-fidelity water render pass at PASS_ORDER.water = 280 (`?flags=render-water`,
// docs/tasks/render-water.md, docs/design/35-water.md).
// - `prepass(ctx, pass)` (`prepassKind = 'waterSurface'`) writes full-precision reversed-Z
//   clip depth (`in.pos.z`) into `waterDepth` (`r32float`, colour 0) and octahedral local
//   normal, base roughness, and water-kind flags into `waterSurface` (`rgba8unorm`, colour 1)
//   using a read-only reversed-Z depth test (`'greater'`). (#349)
// - `encode(ctx)` renders only resident wet tiles reusing `buildTerrainGridMesh(TILE_QUADS)`
//   (dry tiles produce zero GPU uploads or draws).
// - Hero tier: 5 Gerstner waves, two-phase flow-mapped ripples, `sceneCopy` refraction with
//   Beer-Lambert absorption, animated foam, `reflectionAt(...)` (SSR + sky-and-arch probe),
//   GGX star glint, emissive glow, and smooth far-distance fade back to terrain's water material.
// - Laptop tier: 2 Gerstner waves, single-phase flow ripples, tinted depth fade (no `sceneCopy`
//   refraction distortion tap), `sampleReflectionProbe(...)` (probe only), foam, glint, emissive.
// - Encodes a fullscreen underwater Beer-Lambert tint + fog overlay whenever the camera sits
//   below the local water surface. Zero per-frame heap allocations in steady state.
import type { WaterLook } from '@arcward/content';
import {
  createSeasonLook,
  type FrameContext,
  type PrepassKind,
  QUALITY_LEVEL_OF,
  type Quality,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  type TileData,
  type TileKey,
  type ViewState,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import { CameraPoseTracker } from '../frame/camera-motion.ts';
import { applySharedColorViewport, resolveSharedColorPipeline } from '../frame/hifi-hooks.ts';
import { WaterMotionReactiveHelper } from './motion-reactive.ts';
import {
  computeWaterSubmersionDepth,
  drawWaterLitBatches,
  encodeWaterMotionReactive,
  encodeWaterPrepass,
  ensureWaterDepthBindGroup,
  ensureWaterUnderwaterBindGroup,
} from './pass-draw.ts';
import { initWaterGpuResources, resolveWaterLitPipelinePair } from './pass-pipelines.ts';
import { prepareWaterFrame, refreshWaterBindings } from './pass-prepare.ts';
import {
  applyRapidsTuningPatch,
  clearWaterPassAttachmentViews,
  createWaterBatchCounts,
  createWaterGpuResources,
  createWaterPassAttachmentDescs,
  createWaterPassConfig,
  createWaterPrepareScratch,
  DEFAULT_RAPIDS_TUNING,
  flag,
  hasEmissiveWaterLook,
  MAX_WATER_DRAW_TILES,
  PREPASS_WATER_MAX_DIST_M,
  type RapidsTuning,
  releaseWaterGpuResources,
  resetWaterBatchCounts,
  WATER_HDR_CAP,
  WATER_ICE_SNOW_LO,
  WATER_PASS_ORDER,
  type WaterBatchCounts,
  type WaterFrameContext,
  type WaterGpuResources,
  type WaterPassAttachmentDescs,
  type WaterPassConfig,
  type WaterPassOptions,
  type WaterPassStats,
  type WaterPrepareScratch,
  waterOneillBandPairCount,
} from './pass-shared.ts';
import {
  findReflectionsPass,
  packUnderwaterUniforms,
  WATER_SHADER_F16_WGSL,
  WATER_SHADER_WGSL,
} from './shaders.ts';
import { type PackWaterTileOptions, packWaterTileData } from './tiles.ts';

export {
  DEFAULT_RAPIDS_TUNING,
  flag,
  MAX_WATER_DRAW_TILES,
  PREPASS_WATER_MAX_DIST_M,
  type RapidsTuning,
  WATER_HDR_CAP,
  WATER_SHADER_F16_WGSL,
  WATER_SHADER_WGSL,
  type WaterFrameContext,
  type WaterPassOptions,
  type WaterPassStats,
  waterOneillBandPairCount,
};

export class WaterPass implements RenderPass {
  readonly name = 'water';
  readonly order = WATER_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'waterSurface';

  readonly #seasonLook = createSeasonLook();
  #hasExplicitSeason = false;
  readonly #pendingSpecialized = new Set<Promise<void>>();
  readonly #poseTracker = new CameraPoseTracker();
  readonly #motionReactive = new WaterMotionReactiveHelper(this.#pendingSpecialized);
  #pendingMotionSeq = -1;
  #pendingMotionMoved = false;

  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  readonly #config: WaterPassConfig;
  readonly #res: WaterGpuResources = createWaterGpuResources();
  readonly #scratch: WaterPrepareScratch = createWaterPrepareScratch();
  readonly #counts: WaterBatchCounts = createWaterBatchCounts();
  readonly #descs: WaterPassAttachmentDescs = createWaterPassAttachmentDescs();

  #lastDrawn = 0;
  #lastUnderwaterDepthM = 0;
  #initGen = 0;

  constructor(opts: WaterPassOptions = {}) {
    this.#config = createWaterPassConfig(opts);
  }

  get stats(): WaterPassStats {
    return {
      residentTiles: this.#res.cache?.size ?? 0,
      drawnTiles: this.#lastDrawn,
      capacity: this.#res.cache?.capacity ?? 0,
      underwaterDepthM: this.#lastUnderwaterDepthM,
      lookKey: this.#config.look.key,
    };
  }

  /** True when active water pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#res.usingF16;
  }

  /** Mirror of `usingF16` for uniform render-pass diagnostics (reset in `destroy()`). */
  get lastUsedF16(): boolean {
    return this.#res.lastUsedF16;
  }

  /** Water uniform bytes uploaded on the most recent prepare (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#scratch.lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes water wave phases and flow advection. */
  get reducedMotion(): boolean {
    return this.#config.reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` wave freeze without overwriting `windWaveGain` or explicit time. */
  setReducedMotion(reduced: boolean): void {
    this.#config.reducedMotion = Boolean(reduced);
  }

  /** Number of in-flight async specialized pipeline compilations currently pending. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecialized.size;
  }

  /** Resolves once all currently in-flight specialized async pipeline compilations have settled. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pendingSpecialized.size > 0) {
      await Promise.allSettled(Array.from(this.#pendingSpecialized));
    }
  }

  setLook(look: WaterLook): void {
    this.#config.look = look;
  }

  /** Synchronizes CPU-side SeasonLook with Renderer so non-winter frames compile with W_HAS_ICE=0. */
  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: { readonly season?: Readonly<SeasonLook> },
  ): void {
    if (inputs.season !== undefined) {
      sanitizeSeasonLook(inputs.season, this.#seasonLook);
      this.#hasExplicitSeason = true;
    }
  }

  /** Updates CPU-side SeasonLook directly; null restores neutral. */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
    this.#hasExplicitSeason = true;
  }

  #hasIceNow(): boolean {
    return !this.#hasExplicitSeason || this.#seasonLook.snow > WATER_ICE_SNOW_LO;
  }

  setWindWaveGain(gain: number): void {
    if (Number.isFinite(gain)) this.#config.windWaveGain = Math.max(0, gain);
  }

  setFarFade(startM: number, endM: number): void {
    if (Number.isFinite(startM)) this.#config.farFadeStartM = Math.max(10, startM);
    if (Number.isFinite(endM)) {
      this.#config.farFadeEndM = Math.max(this.#config.farFadeStartM + 10, endM);
    } else if (this.#config.farFadeEndM < this.#config.farFadeStartM + 10) {
      this.#config.farFadeEndM = this.#config.farFadeStartM + 10;
    }
  }

  /** Attaches a live octahedral sky-and-arch probe (or `null` to use the built-in fallback probe). */
  setReflectionProbe(view: GPUTextureView | null): void {
    this.#config.explicitProbeView = view;
  }

  /** Overrides automatic camera-submersion detection (useful for tests/workbench inspection). */
  setUnderwaterDepth(depthM: number | null): void {
    this.#config.explicitUnderwaterDepthM =
      depthM !== null && Number.isFinite(depthM) ? Math.max(0, depthM) : null;
  }

  /** Sets an explicit animation clock in seconds (or `null` to read `ctx.timeS`). */
  setAnimationTime(timeS: number | null): void {
    this.#config.explicitTimeS = timeS !== null && Number.isFinite(timeS) ? timeS : null;
  }

  /** Adjusts rapids & plunge-pool foam thresholds/intensity with zero per-frame allocation (#325). */
  setRapidsTuning(patch: Partial<RapidsTuning>): void {
    applyRapidsTuningPatch(this.#config, patch);
  }

  /** Uploads a terrain tile's water arrays if wet. Returns `false` when dry or before `init()`. */
  upsertTile(tile: TileData, opts?: PackWaterTileOptions): boolean {
    if (!this.#res.cache) return false;
    const packed = packWaterTileData(tile, opts);
    if (!packed) {
      this.#res.cache.markDry(tile.key);
      return false;
    }
    this.#res.cache.upsert(packed);
    return true;
  }

  removeTile(key: TileKey): boolean {
    return this.#res.cache?.remove(key) ?? false;
  }

  clearTiles(): void {
    this.#res.cache?.clear();
    this.#counts.preparedFrameSeq = -1;
    this.#counts.preparedDrawCount = 0;
    resetWaterBatchCounts(this.#counts);
    this.#counts.prepassEnabled = false;
    this.#lastDrawn = 0;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    await initWaterGpuResources(
      device,
      this.#res,
      this.#config.quality,
      this.#config.capacityOverride,
      hasEmissiveWaterLook(this.#config.look),
      this.#motionReactive,
      () => gen !== this.#initGen,
      () => {
        this.#device = device;
        this.#ring = ring;
      },
      () => this.destroy(),
    );
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#poseTracker.reset();
      this.clearTiles();
    }
  }

  encodeMotionReactive(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext & { reactiveView?: GPUTextureView };
    const seq = ctx.frameSeq;
    const match =
      (seq !== undefined && this.#pendingMotionSeq === seq) ||
      (seq === undefined && this.#pendingMotionSeq === -2);
    if (!match || !this.#device) return;
    this.#pendingMotionSeq = -1;
    encodeWaterMotionReactive(
      this.#device,
      ctx.encoder,
      this.#res,
      this.#counts,
      this.#motionReactive,
      this.#pendingMotionMoved ? ctx.targets?.views?.motion : undefined,
      ctx.reactiveView,
      ctx.depthView,
      ctx.targets?.internalWidth,
      ctx.targets?.internalHeight,
      ctx.width,
      ctx.height,
    );
  }

  get hasPrepassWork(): boolean {
    return this.#counts.prepassEnabled;
  }

  preparePrepass(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    if (
      !device ||
      !this.#res.prepassPipeline ||
      !this.#res.vertexBuffer ||
      !this.#res.indexBuffer
    ) {
      this.#counts.preparedFrameSeq = -1;
      this.#counts.preparedDrawCount = 0;
      resetWaterBatchCounts(this.#counts);
      this.#counts.prepassEnabled = false;
      return;
    }
    const drawCount = this.#prepareFrame(device, ctx);
    this.#counts.preparedFrameSeq = ctx.frameSeq !== undefined ? ctx.frameSeq : -2;
    this.#counts.preparedDrawCount = drawCount;
    // waterDepth/waterSurface are only consumed by hero-tier SSR (ReflectionsPass); skip opening
    // the full-res prepass.waterSurface pass on laptop tier or when reflections are disabled (#794).
    const needsWaterSurfacePrepass =
      QUALITY_LEVEL_OF[ctx.quality] === 'hero' &&
      (ctx.passes === undefined || findReflectionsPass(ctx.passes) !== null);
    const prepassDrawCount =
      this.#counts.preparedNearFineCount +
      this.#counts.preparedMidFineCount +
      this.#counts.preparedCoarsePrepassCount;
    this.#counts.prepassEnabled = drawCount > 0 && prepassDrawCount > 0 && needsWaterSurfacePrepass;
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const prepassPipeline = this.#res.prepassPipeline;
    if (!device || !prepassPipeline || !this.#res.vertexBuffer || !this.#res.indexBuffer) return;
    const seq = ctx.frameSeq;
    const reused =
      (seq !== undefined && this.#counts.preparedFrameSeq === seq) ||
      (seq === undefined && this.#counts.preparedFrameSeq === -2);
    const drawCount = reused ? this.#counts.preparedDrawCount : this.#prepareFrame(device, ctx);
    if (!reused) {
      this.#counts.preparedFrameSeq = seq !== undefined ? seq : -2;
      this.#counts.preparedDrawCount = drawCount;
    }
    if (drawCount === 0 || !this.#res.bindGroup) return;
    const gen = this.#initGen;
    encodeWaterPrepass(
      device,
      pass,
      this.#res,
      this.#counts,
      this.#pendingSpecialized,
      () => this.#initGen === gen && this.#device === device,
      prepassPipeline,
      this.#hasIceNow(),
    );
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as WaterFrameContext;
    const device = this.#device;
    const pipeline = this.#res.pipeline;
    if (
      !device ||
      !pipeline ||
      !this.#res.vertexBuffer ||
      !this.#res.indexBuffer ||
      !ctx.frameUniforms
    ) {
      return;
    }

    const seq = ctx.frameSeq;
    const reused =
      (seq !== undefined && this.#counts.preparedFrameSeq === seq) ||
      (seq === undefined && this.#counts.preparedFrameSeq === -2);
    this.#counts.preparedFrameSeq = -1;

    const drawCount = reused ? this.#counts.preparedDrawCount : this.#prepareFrame(device, ctx);
    // Refresh live sceneCopy / ReflectionsPass views after prepass (order 150 -> 270/275 -> 280).
    if (reused && drawCount > 0 && this.#res.cache) {
      refreshWaterBindings(
        device,
        ctx,
        this.#res,
        this.#scratch,
        this.#res.cache,
        this.#config.explicitProbeView,
        true,
      );
    }
    const sharedObj = ctx.sharedColorPass;
    this.#lastDrawn = drawCount;
    this.#pendingMotionSeq = -1;
    const camMoved = this.#poseTracker.shouldUpdateMotion(ctx);
    if (drawCount > 0 && this.#res.bindGroup) {
      const mCtx = ctx as WaterFrameContext & { reactiveView?: GPUTextureView };
      if ((camMoved && mCtx.targets?.views?.motion) || mCtx.reactiveView) {
        if (sharedObj) {
          this.#pendingMotionSeq = seq !== undefined ? seq : -2;
          this.#pendingMotionMoved = camMoved;
        } else {
          encodeWaterMotionReactive(
            device,
            mCtx.encoder,
            this.#res,
            this.#counts,
            this.#motionReactive,
            camMoved ? mCtx.targets?.views?.motion : undefined,
            mCtx.reactiveView,
            mCtx.depthView,
            mCtx.targets?.internalWidth,
            mCtx.targets?.internalHeight,
            mCtx.width,
            mCtx.height,
          );
        }
      }
      ensureWaterDepthBindGroup(device, this.#res, ctx.depthView);
      if (this.#res.depthBindGroup) {
        const useHwDepth =
          sharedObj !== undefined
            ? Boolean(sharedObj.hasDepth && sharedObj.hasReadOnlyDepth)
            : Boolean(ctx.depthView && this.#res.readOnlyDepthPipeline);
        const gen = this.#initGen;
        resolveWaterLitPipelinePair(
          device,
          this.#res,
          this.#counts,
          this.#scratch.paramsData,
          this.#pendingSpecialized,
          () => this.#initGen === gen && this.#device === device,
          useHwDepth,
          this.#hasIceNow(),
          pipeline,
        );
        const litDepthless = this.#res.resolvedLitDepthless ?? pipeline;
        const litReadOnlyDepth = this.#res.resolvedLitReadOnlyDepth;
        const sharedLitPipe = resolveSharedColorPipeline(sharedObj, litDepthless, litReadOnlyDepth);
        if (sharedObj && sharedLitPipe) {
          applySharedColorViewport(
            sharedObj.encoder,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          drawWaterLitBatches(
            sharedObj.encoder,
            this.#res,
            this.#counts,
            sharedLitPipe,
            this.#res.depthBindGroup,
          );
        } else if (ctx.colorView && ctx.encoder) {
          const standaloneHwDepth = Boolean(ctx.depthView && litReadOnlyDepth);
          let pass: GPURenderPassEncoder | null = null;
          try {
            this.#descs.colorAttachment.view = ctx.colorView;
            if (standaloneHwDepth) {
              this.#descs.depthReadOnlyAttachment.view = ctx.depthView;
              pass = ctx.encoder.beginRenderPass(this.#descs.passDescHwDepth);
            } else {
              pass = ctx.encoder.beginRenderPass(this.#descs.passDesc);
            }
            applySharedColorViewport(
              pass,
              ctx.targets?.internalWidth,
              ctx.targets?.internalHeight,
              ctx.width,
              ctx.height,
            );
            drawWaterLitBatches(
              pass,
              this.#res,
              this.#counts,
              standaloneHwDepth && litReadOnlyDepth ? litReadOnlyDepth : litDepthless,
              this.#res.depthBindGroup,
            );
          } finally {
            try {
              pass?.end();
            } finally {
              clearWaterPassAttachmentViews(this.#descs);
            }
          }
        }
      }
    }

    const subDepth = computeWaterSubmersionDepth(
      ctx,
      this.#res.cache,
      this.#config.explicitUnderwaterDepthM,
    );
    this.#lastUnderwaterDepthM = subDepth;
    if (subDepth > 0 && this.#res.underwaterPipeline && this.#res.underwaterBuffer) {
      ensureWaterUnderwaterBindGroup(device, this.#res, ctx.depthView);
      if (this.#res.uwBindGroup) {
        packUnderwaterUniforms(this.#scratch.uwData, this.#config.look, subDepth, NEAR_M);
        device.queue.writeBuffer(this.#res.underwaterBuffer, 0, this.#scratch.uwData);
        const sharedUwPipe = resolveSharedColorPipeline(
          sharedObj,
          this.#res.underwaterPipeline,
          this.#res.underwaterReadOnlyDepthPipeline,
        );
        if (sharedObj && sharedUwPipe) {
          applySharedColorViewport(
            sharedObj.encoder,
            ctx.targets?.internalWidth,
            ctx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          sharedObj.encoder.setPipeline(sharedUwPipe);
          sharedObj.encoder.setBindGroup(0, this.#res.uwBindGroup);
          sharedObj.encoder.draw(3);
        } else if (ctx.colorView && ctx.encoder) {
          let uwPass: GPURenderPassEncoder | null = null;
          try {
            this.#descs.uwColorAttachment.view = ctx.colorView;
            uwPass = ctx.encoder.beginRenderPass(this.#descs.uwPassDesc);
            applySharedColorViewport(
              uwPass,
              ctx.targets?.internalWidth,
              ctx.targets?.internalHeight,
              ctx.width,
              ctx.height,
            );
            uwPass.setPipeline(this.#res.underwaterPipeline);
            uwPass.setBindGroup(0, this.#res.uwBindGroup);
            uwPass.draw(3);
          } finally {
            try {
              uwPass?.end();
            } finally {
              this.#descs.uwColorAttachment.view = undefined as unknown as GPUTextureView;
            }
          }
        }
      }
    }
  }

  #prepareFrame(device: GPUDevice, ctx: WaterFrameContext): number {
    return prepareWaterFrame(device, ctx, this.#res, this.#counts, this.#scratch, this.#config);
  }

  destroy(): void {
    this.#initGen++;
    resetWaterBatchCounts(this.#counts);
    this.#counts.prepassEnabled = false;
    releaseWaterGpuResources(this.#res);
    clearWaterPassAttachmentViews(this.#descs);
    this.#counts.preparedFrameSeq = -1;
    this.#counts.preparedDrawCount = 0;
    this.#lastDrawn = 0;
    this.#lastUnderwaterDepthM = 0;
    this.#counts.preparedCanFly = true;
    this.#counts.preparedHasMicro = true;
    this.#scratch.paramsUploaded = false;
    this.#scratch.lastUploadedBytes = 0;
    this.#pendingSpecialized.clear();
    this.#poseTracker.reset();
    this.#motionReactive.destroy();
    this.#pendingMotionSeq = -1;
    this.#pendingMotionMoved = false;
    this.#ring = null;
    this.#device = null;
  }
}

export function createWaterPass(opts?: WaterPassOptions): WaterPass {
  return new WaterPass(opts);
}

const factory: RenderPassFactory = () => new WaterPass();
export default factory;
