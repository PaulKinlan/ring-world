// Terrain render pass (order 200, behind `?flags=render-terrain`): CDLOD quadtree selection,
// tile streaming over JobPool<GenJob, GenResult>, fixed-pool LRU texture-array cache, and
// instanced 65x65 curved-cylinder drawing.
import type { ProvinceStyleData } from '@arcward/content';
import {
  type CraftTelemetry,
  createSeasonLook,
  type FrameContext,
  type PrepassKind,
  type Quality,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingPos,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  type TileData,
  tileKeyString,
  type ViewState,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { resetCraftLookaheadVector } from '../craft/lookahead.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import type { TerrainClipmapAdapterStats } from '../terrain-clipmap/index.ts';
import {
  type BuildProvinceSurfaceOptions,
  computeEffectiveSnowLineM,
  computeTerrainSnowAltitudeThresholdM,
  type ProvinceSurfaceSet,
  type SurfaceLibrary,
} from './materials/index.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  resolveCoastalFallbackMaterial,
  resolveWaterMaterial,
} from './materials.ts';
import {
  createTerrainDigCutoutState,
  destroyTerrainDigCutouts,
  setTerrainDigCutouts,
} from './pass-cutouts.ts';
import { drawTerrainGeometry } from './pass-draw.ts';
import {
  createTerrainColorDrawResult,
  prepareTerrainColorDraw,
  runTerrainPrepass,
  type TerrainColorDrawResult,
} from './pass-encode.ts';
import {
  initTerrainGpuResources,
  releaseTerrainGpuResources,
  setTerrainMaterialClipmapState,
  setTerrainSurfacesEnabledState,
  uploadTerrainParams,
  waitForPendingTerrainPipelines,
} from './pass-init.ts';
import {
  createTerrainLookaheadState,
  resetTerrainVelocity,
  setTerrainCraftLookaheadState,
} from './pass-lookahead.ts';
import { ensureTerrainSurfaceBaselines } from './pass-pipelines.ts';
import { createTerrainPrepareState } from './pass-prepare.ts';
import {
  applyTerrainSuppressFlatWaterM,
  createTerrainSampleState,
  createTerrainTileSource,
  lookupTerrainTileCurvatureM,
  lookupTerrainTileHeightBounds,
  sampleTerrainResidentHeight,
} from './pass-sampling.ts';
import {
  classifyOptionBWindowTile,
  clearTerrainAttachmentViews,
  createTerrainBucketState,
  createTerrainGpuState,
  createTerrainParamsState,
  createTerrainPassAttachmentDescs,
  flag,
  MAX_DRAW_TILES,
  MAX_TERRAIN_DIG_CUTOUTS,
  sanitizeSuppressFlatWaterM,
  TERRAIN_HDR_CAP,
  TERRAIN_PASS_ORDER,
  type TerrainDigCutoutRect,
  type TerrainPassAttachmentDescs,
  type TerrainPassOptions,
  type TerrainPassStats,
  type TerrainTileSource,
  terrainBandPairCount,
} from './pass-shared.ts';
import { RimEdgeRenderer } from './rim-edge.ts';
import { maxTerrainLevelForCircumference } from './select.ts';
import {
  buildTerrainShaderWgsl,
  TERRAIN_SHADER_F16_WGSL,
  TERRAIN_SHADER_WGSL,
} from './shader-compose.ts';
import type { TileJobClient } from './stream.ts';

export {
  buildTerrainShaderWgsl,
  classifyOptionBWindowTile,
  flag,
  MAX_DRAW_TILES,
  MAX_TERRAIN_DIG_CUTOUTS,
  TERRAIN_HDR_CAP,
  TERRAIN_SHADER_F16_WGSL,
  TERRAIN_SHADER_WGSL,
  type TerrainDigCutoutRect,
  type TerrainPassOptions,
  type TerrainPassStats,
  type TerrainTileSource,
  terrainBandPairCount,
};

export class TerrainPass implements RenderPass {
  readonly name = 'terrain';
  readonly order = TERRAIN_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'opaque';

  readonly #opts: TerrainPassOptions;
  readonly #attachments: TerrainPassAttachmentDescs = createTerrainPassAttachmentDescs();
  readonly #buckets = createTerrainBucketState();
  readonly #params = createTerrainParamsState();
  readonly #digCutouts = createTerrainDigCutoutState();
  readonly #sample = createTerrainSampleState();
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lookahead = createTerrainLookaheadState(this.#camPos);
  readonly #gpu: ReturnType<typeof createTerrainGpuState>;
  readonly #prep: ReturnType<typeof createTerrainPrepareState>;
  readonly #seasonLook: SeasonLook = createSeasonLook();
  readonly #colorResult: TerrainColorDrawResult = createTerrainColorDrawResult();
  #tileSource: TerrainTileSource | null = null;
  #explicitRingKey?: RingKey;
  #suppressFlatWaterBeforeM: number;
  #startTimeMs = 0;
  #lastEncodeCpuMs = 0;

  constructor(opts: TerrainPassOptions = {}) {
    this.#opts = opts;
    const materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    const waterMaterial = resolveWaterMaterial(materials);
    const seabedMaterial = resolveCoastalFallbackMaterial(materials);
    const rimEdge = new RimEdgeRenderer();
    this.#gpu = createTerrainGpuState(opts, rimEdge);
    this.#suppressFlatWaterBeforeM = sanitizeSuppressFlatWaterM(opts.suppressFlatWaterBeforeM);
    this.#prep = createTerrainPrepareState(
      opts,
      this.#gpu,
      this.#camPos,
      (level, ts, tu) =>
        lookupTerrainTileHeightBounds(
          this.#prep.cache,
          this.#prep.ring,
          this.#gpu,
          this.#sample,
          this.#suppressFlatWaterBeforeM,
          level,
          ts,
          tu,
        ),
      (level, ts, tu) => lookupTerrainTileCurvatureM(this.#prep.cache, this.#gpu, level, ts, tu),
    );
    const pd = this.#params.paramsData;
    pd[4] = waterMaterial.baseColorRGB[0];
    pd[5] = waterMaterial.baseColorRGB[1];
    pd[6] = waterMaterial.baseColorRGB[2];
    pd[7] = waterMaterial.roughness;
    pd[8] = this.#prep.detailEnabled ? (this.#prep.quality === 'high' ? 1 : 0.5) : 0;
    pd[9] = this.#suppressFlatWaterBeforeM;
    pd[12] = seabedMaterial.baseColorRGB[0];
    pd[13] = seabedMaterial.baseColorRGB[1];
    pd[14] = seabedMaterial.baseColorRGB[2];
    pd[15] = seabedMaterial.roughness;
    this.#explicitRingKey = opts.ringKey;
  }

  /**
   * Synchronises the CPU-side snow altitude threshold and bucket snow flag with `Renderer`'s
   * active `SeasonLook` (62, #5210) before `writeFrameUniforms`, allocating nothing and
   * triggering zero tile re-uploads.
   */
  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: UniformInputs,
  ): void {
    if (inputs.season !== undefined) {
      sanitizeSeasonLook(inputs.season, this.#seasonLook);
    }
  }

  /**
   * Updates the pass's CPU-side `SeasonLook` directly (#5210). `null` restores neutral.
   * Allocates nothing and triggers zero tile re-uploads.
   */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
  }

  /** Active effective snow line in metres (`province.snowLineM + season.snowLineShiftM`). */
  get effectiveSnowLineM(): number {
    return computeEffectiveSnowLineM(
      this.#gpu.surfaces?.province.snowLineM ?? 420,
      this.#seasonLook,
    );
  }

  /** Active snow altitude threshold in metres (`effectiveSnowLineM - 90`), matching `surfaceSnowFactor`. */
  get snowAltitudeThresholdM(): number {
    return computeTerrainSnowAltitudeThresholdM(
      this.#gpu.surfaces?.province.snowLineM ?? 420,
      this.#seasonLook,
    );
  }

  /** Attaches or replaces the worldgen tile job pool (wired by `apps/web` worldgen-link). */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      this.#gpu.ringKey = ringKey;
    }
    this.#prep.streamer.setPool(pool);
  }

  /**
   * Updates velocity-predictive craft LOD look-ahead telemetry (`#1101`, `?flags=craft`).
   * Strictly inert when `enabled` is false (preserves exact default radial streaming).
   */
  setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void {
    setTerrainCraftLookaheadState(this.#lookahead, state, enabled);
  }

  /**
   * Synchronously inserts a tile directly into the GPU cache (useful for deterministic
   * rendering tests without async worker timing). Returns false if the device is not ready.
   */
  preloadTile(data: TileData): boolean {
    const cache = this.#prep.cache;
    if (!cache) return false;
    const slot = cache.pool.allocate(data, this.#prep.frame);
    if (!slot) return false;
    this.#prep.uploadLayer(slot.layer, data);
    this.#prep.preloadedTiles.set(tileKeyString(data.key), data);
    return true;
  }

  get shaderF16Enabled(): boolean {
    return this.#gpu.useShaderF16;
  }

  /** Standardized cross-pass alias for `shaderF16Enabled` (reset in `init()` and `destroy()`). */
  get usingF16(): boolean {
    return this.#gpu.useShaderF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#gpu.useShaderF16;
  }

  /** Byte count uploaded by the most recent `#paramsBuffer` flush (`0` when bit-identical). */
  get lastParamsUploadedBytes(): number {
    return this.#params.lastParamsUploadedBytes;
  }

  /** Number of specialized render pipelines currently compiling asynchronously. */
  get pendingSpecializedPipelineCount(): number {
    return this.#gpu.pendingSpecPromises.size;
  }

  /**
   * Waits for all in-flight specialized render pipeline compilations triggered by prior
   * `encode()` / `prepass()` calls to settle so subsequent frames render deterministically
   * through the compiled specialized pipelines instead of swapping mid-frame (#3014).
   */
  async waitForPendingPipelines(): Promise<void> {
    await waitForPendingTerrainPipelines(this.#gpu);
  }

  get suppressFlatWaterBeforeM(): number {
    return this.#suppressFlatWaterBeforeM;
  }

  /** Number of sanitized active digging cutout footprints registered on this pass. */
  get digCutoutCount(): number {
    return this.#digCutouts.rawList.length;
  }

  /**
   * Registers active horizontal `DiggingPass` chunk footprints that `TerrainPass` discards
   * across prepass and lit shading passes so carved craters are never occluded by the untouched
   * terrain heightfield. Passing `[]` restores `TER_HAS_DIG_CUTOUT = 0` (zero discard overhead).
   */
  setDigCutouts(rects: readonly TerrainDigCutoutRect[]): void {
    setTerrainDigCutouts(this.#digCutouts, rects);
  }

  /** Read-only GPU tile cache and slot-lookup handle for downstream passes (#309). */
  get terrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /** Active colour-free terrain surface texture library bound at `@group(3)`, or `null` before `init()`. */
  get surfaceLibrary(): SurfaceLibrary | null {
    return this.#gpu.surfaces;
  }

  /** Toggles hybrid terrain surface shading (`@group(3)`, #161). Safe before `init()`. */
  setSurfacesEnabled(enabled: boolean): void {
    setTerrainSurfacesEnabledState(this.#gpu, enabled);
  }

  /** Selects the province style (and optional ring mutation) tinting the terrain surface library. */
  setSurfaceProvince(
    styleOrId?: string | ProvinceStyleData | ProvinceSurfaceSet,
    opts?: BuildProvinceSurfaceOptions,
  ): void {
    this.#gpu.surfaceProvince = styleOrId;
    this.#gpu.surfaceProvinceOptions = opts;
    this.#gpu.surfaces?.setProvince(styleOrId, opts);
    this.#gpu.clipmap?.invalidateAll();
  }

  get materialClipmapEnabled(): boolean {
    return this.#gpu.materialClipmapEnabled;
  }

  get clipmapStats(): TerrainClipmapAdapterStats | null {
    return this.#gpu.clipmap?.stats() ?? null;
  }

  setMaterialClipmap(enabled: boolean): void {
    setTerrainMaterialClipmapState(
      this.#gpu,
      this.#prep.quality,
      this.#opts.clipmapBlocksPerFrame,
      enabled,
    );
  }

  /** Method alias for `terrainTileSource` (for duck-typed pass wiring in `worldgen-link`). */
  getTerrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /** Samples resident CPU terrain elevation (metres) at `(ts0, sOffsetM, uM)`. */
  sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null {
    return sampleTerrainResidentHeight(
      this.#prep.cache,
      this.#prep.ring,
      this.#gpu,
      this.#sample,
      ts0,
      sOffsetM,
      uM,
    );
  }

  /** Updates the horizontal radius (m) inside which submerged carved seabeds stay unclamped. */
  setSuppressFlatWaterBeforeM(distanceM: number): void {
    this.#suppressFlatWaterBeforeM = applyTerrainSuppressFlatWaterM(
      this.#suppressFlatWaterBeforeM,
      distanceM,
      this.#params,
      this.#gpu,
      this.#prep.cache,
      this.#prep.streamer,
    );
  }

  get stats(): TerrainPassStats {
    const s = this.#prep.streamer.stats;
    const elapsedS = Math.max(0.001, (performance.now() - this.#startTimeMs) / 1000);
    return {
      selectedTiles: this.#prep.lastSelected,
      drawnTiles: this.#prep.lastDrawn,
      residentTiles: this.#prep.cache?.pool.size ?? 0,
      cacheCapacity: this.#prep.cache?.capacity ?? 0,
      stream: s,
      tilesPerSecond: s.uploaded / elapsedS,
      meanRequestToVisibleMs:
        s.visibleSamples > 0 ? s.totalRequestToVisibleMs / s.visibleSamples : 0,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#gpu.initToken;
    try {
      this.#prep.ring = ring;
      await initTerrainGpuResources(
        device,
        ring,
        token,
        this.#gpu,
        this.#opts,
        this.#prep.quality,
        this.#explicitRingKey,
        this.#suppressFlatWaterBeforeM,
        this.#params,
        this.#digCutouts,
        (cache) => {
          this.#prep.cache = cache;
          this.#tileSource = createTerrainTileSource(cache, this.#gpu, () => this.#prep.cache);
        },
        () => {
          this.#startTimeMs = performance.now();
        },
        () => {
          ensureTerrainSurfaceBaselines(this.#gpu, this.#gpu.prepassRequested);
        },
      );
    } catch (err) {
      if (token === this.#gpu.initToken) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec, ringKey?: RingKey): void {
    this.#prep.ring = ring;
    this.#gpu.rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
    if (ringKey !== undefined) this.#explicitRingKey = ringKey;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#gpu.ringKey) {
      this.#gpu.ringKey = nextKey;
      this.#prep.streamer.reset();
      resetTerrainVelocity(this.#lookahead);
      this.#prep.cache?.clear();
      this.#prep.preloadedTiles.clear();
      this.#sample.smoothedRefH = null;
      this.#sample.refHHadSlot = false;
      this.#digCutouts.rawList.length = 0;
      this.#digCutouts.activeCount = 0;
      this.#gpu.clipmap?.invalidateAll();
    }
    uploadTerrainParams(this.#params, this.#gpu, ring);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    runTerrainPrepass(
      ctx,
      pass,
      this.#prep,
      this.#opts,
      this.#gpu,
      this.#params,
      this.#buckets,
      this.#sample,
      this.#lookahead,
      this.#digCutouts,
      this.#seasonLook,
      this.#suppressFlatWaterBeforeM,
      (ring) => this.setRing(ring),
      (ms) => {
        this.#lastEncodeCpuMs = ms;
      },
    );
  }

  encode(ctx: FrameContext): void {
    const gpu = this.#gpu;
    const pipeline = gpu.pipeline;
    const cache = this.#prep.cache;
    if (
      !ctx?.encoder ||
      !ctx?.colorView ||
      !ctx?.depthView ||
      !ctx?.ring ||
      !ctx?.view ||
      !ctx?.origin ||
      !ctx?.frameUniforms ||
      !gpu.device ||
      !pipeline ||
      !cache ||
      !gpu.instanceBuffer ||
      !gpu.vertexBuffer ||
      !gpu.indexBuffer
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      (seq !== undefined && this.#buckets.preparedFrameSeq === seq) ||
      (seq === undefined && this.#buckets.preparedFrameSeq === -2);
    this.#buckets.preparedFrameSeq = -1;
    const prepassSkipped =
      (seq !== undefined && gpu.prepassSkippedSeq === seq) ||
      (seq === undefined && gpu.prepassSkippedSeq === -2);
    gpu.prepassSkippedSeq = -1;

    const t0 = performance.now();
    const colorResult = this.#colorResult;
    if (
      !prepareTerrainColorDraw(
        ctx,
        hifiCtx,
        this.#prep,
        this.#opts,
        gpu,
        this.#params,
        this.#buckets,
        this.#sample,
        this.#lookahead,
        this.#digCutouts,
        this.#seasonLook,
        cache,
        gpu.device,
        gpu.instanceBuffer,
        pipeline,
        this.#camPos,
        this.#suppressFlatWaterBeforeM,
        reusedPrepass,
        prepassSkipped,
        t0,
        (ring) => this.setRing(ring),
        colorResult,
      )
    ) {
      if (!reusedPrepass) this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }
    const activePipeline = colorResult.activePipeline as GPURenderPipeline;

    this.#attachments.color.view = ctx.colorView;
    const desc = colorResult.useEqual
      ? this.#attachments.passDescEqual
      : this.#attachments.passDesc;
    if (colorResult.useEqual) {
      this.#attachments.depthReadOnly.view = ctx.depthView;
    } else {
      this.#attachments.depth.view = ctx.depthView;
    }
    const targets = hifiCtx.targets;
    try {
      const pass = ctx.encoder.beginRenderPass(desc);
      try {
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        drawTerrainGeometry(
          pass,
          gpu,
          this.#buckets,
          activePipeline,
          gpu.vertexBuffer,
          gpu.indexBuffer,
          false,
          null,
          colorResult.useBucketPipes ? this.#buckets.colorBucketPipes : null,
          colorResult.clipSampleBindGroup,
        );
        gpu.rimEdge.draw(pass, colorResult.useEqual ? 'color-equal' : 'color');
      } finally {
        pass.end();
      }
    } finally {
      clearTerrainAttachmentViews(this.#attachments);
    }

    const elapsed = performance.now() - t0;
    this.#lastEncodeCpuMs = reusedPrepass ? this.#lastEncodeCpuMs + elapsed : elapsed;
  }

  destroy(): void {
    this.#prep.streamer.reset();
    resetTerrainVelocity(this.#lookahead);
    resetCraftLookaheadVector(this.#lookahead.craftLookahead);
    this.#lookahead.craftPrefetchSeen.clear();
    this.#tileSource = null;
    this.#prep.cache?.destroy();
    this.#prep.preloadedTiles.clear();
    this.#prep.cache = null;
    this.#prep.ring = null;
    this.#sample.smoothedRefH = null;
    this.#sample.refHHadSlot = false;
    destroyTerrainDigCutouts(this.#digCutouts);
    clearTerrainAttachmentViews(this.#attachments);
    releaseTerrainGpuResources(this.#gpu, this.#buckets, this.#params);
  }
}

const factory: RenderPassFactory = () => new TerrainPass();
export default factory;
