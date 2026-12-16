// Trees render pass (order 220, behind `?flags=render-trees`): level-2 (256 m) `genPlants`
// residency within 3 km (1.5 km on low), lazy `genTreeMesh` loading into one shared vertex and
// uint32 index buffer, amortized 8x2 (128 px) impostor atlas baking, GPU frustum + LOD band +
// rank-prefix compaction compute pass, and instanced LOD draws (full mesh -> simplified mesh ->
// impostor billboards) with complementary 20% dithered cross-fades and terrain-matched lighting.
import type { PlantSpecies } from '@arcward/content';
import {
  type FrameContext,
  PASS_ORDER,
  type PlantTile,
  type PrepassKind,
  type Quality,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  type TreeMesh,
  type ViewState,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { groveTileKeys, renderGroves, withGroveJobs } from '../groves/index.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import { advanceSmoothedAglM, treeBandDistances } from './bands.ts';
import { readVisibleTreeCountsFromCounters, type TreeHiZSource } from './hiz-cull.ts';
import { DEFAULT_BAKE_VIEWS_PER_FRAME } from './impostors.ts';
import { TREE_HDR_CAP } from './lighting.ts';
import type { TreeVariantAllocation } from './meshes.ts';
import { defaultPlantSpecies } from './palette.ts';
import { ensureTreeBucketUniformCapacity, packAndUploadTreeTile } from './pass-cull.ts';
import { destroyTreeGpuResources, recordTreeDraws } from './pass-draws.ts';
import {
  createTreeRuntimeState,
  resetTreeRuntimeState,
  runTreePrepareCull,
  runTreePrepassStage,
  syncTreeForShadowStage,
  syncTreeOneillWindowFilter,
  type TreeCullStageCallbacks,
} from './pass-frame.ts';
import { initTreeGpuResources } from './pass-pipelines.ts';
import {
  buildTreeCullShaderWgsl,
  buildTreeImpostorShaderWgsl,
  buildTreeMeshShaderWgsl,
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
} from './pass-shaders.ts';
import {
  applyTreeFloraGrammars,
  type FloraGrammarSet,
  resolveTreeResidencyConfig,
  type TreePassOptions,
  type TreePassStats,
} from './pass-shared.ts';
import {
  isTreePosInOneillWindow,
  MAX_INSTANCES_PER_TILE,
  PACKED_TREE_INSTANCE_BYTES,
  type PackedTileMeta,
  PlantResidency,
  packPlantTile,
  treeOneillBandPairCount,
} from './residency.ts';

export type { TreeHiZSource, TreePassOptions, TreePassStats };
export {
  advanceSmoothedAglM,
  buildTreeCullShaderWgsl,
  buildTreeImpostorShaderWgsl,
  buildTreeMeshShaderWgsl,
  isTreePosInOneillWindow,
  TREE_CULL_SHADER_F16_WGSL,
  TREE_CULL_SHADER_WGSL,
  TREE_HDR_CAP,
  TREE_IMPOSTOR_SHADER_F16_WGSL,
  TREE_IMPOSTOR_SHADER_WGSL,
  TREE_MESH_SHADER_F16_WGSL,
  TREE_MESH_SHADER_WGSL,
  treeOneillBandPairCount,
};

export const flag = 'render-trees';

export class TreePass implements RenderPass {
  readonly name = 'trees';
  readonly order = PASS_ORDER.trees;
  readonly prepassKind: PrepassKind = 'opaque';
  readonly prepassHasDiscard = true;

  readonly #residency: PlantResidency;
  readonly #state: ReturnType<typeof createTreeRuntimeState>;
  #floraGrammars: FloraGrammarSet | null = null;
  #species: readonly PlantSpecies[];
  #poolClient: TileJobClient | null;
  #groveWrapped: { inner: TileJobClient; outer: TileJobClient } | null = null;
  #unsubscribeGroves: (() => void) | null = null;
  #explicitRingKey: RingKey | undefined;
  #pendingPipelines = 0;
  #initPromise: Promise<void> | null = null;
  #initGen = 0;

  readonly #variantSlotLookup = (species: number, variant: number): number => {
    const sp = this.#species[species];
    if (sp?.kind !== 'tree') return -1;
    const meshes = this.#state.gpu.meshes;
    if (!meshes) return -1;
    const prevCount = meshes.atlas.slotCount;
    const slot = meshes.ensureVariant(species, variant);
    if (slot >= 0 && meshes.atlas.slotCount !== prevCount) this.#state.variantsDirty = true;
    return slot;
  };

  readonly #handleTileUpload = (slotIndex: number, tile: PlantTile): PackedTileMeta =>
    packAndUploadTreeTile(
      this.#state.device,
      this.#state.gpu.packedPoolBuffer,
      slotIndex,
      tile,
      this.#state.packScratch,
      this.#variantSlotLookup,
      this.#state.oneillWindowFilter,
    );

  readonly #handleMeshReady = (alloc: TreeVariantAllocation): void => {
    this.#state.variantsDirty = true;
    const impostors = this.#state.gpu.impostors;
    if (impostors && alloc.slot < impostors.maxLayers) impostors.queue.enqueue(alloc.slot);
  };

  readonly #handleImpostorReady = (_slot: number): void => {
    this.#state.variantsDirty = true;
  };

  readonly #cullCallbacks: TreeCullStageCallbacks = {
    setRing: (ring) => this.setRing(ring),
    handleTileUpload: this.#handleTileUpload,
    handleMeshReady: this.#handleMeshReady,
    handleImpostorReady: this.#handleImpostorReady,
  };

  constructor(opts: TreePassOptions = {}) {
    this.#species = opts.species ?? defaultPlantSpecies();
    this.#poolClient = opts.pool ?? null;
    this.#explicitRingKey = opts.ringKey;
    const quality = opts.initialQuality ?? 'low';
    const cfg = resolveTreeResidencyConfig(quality, opts.residencyConfig);
    this.#residency = new PlantResidency(this.#groveJobs(this.#poolClient), {
      capacity: cfg.capacity,
      maxOutstanding: cfg.maxOutstanding,
    });
    this.#state = createTreeRuntimeState(opts, this.#residency);
    const bakeViews = opts.bakeViewsPerFrame ?? DEFAULT_BAKE_VIEWS_PER_FRAME;
    this.#state.bakeViewsPerFrame = Number.isFinite(bakeViews)
      ? Math.max(1, Math.floor(bakeViews))
      : DEFAULT_BAKE_VIEWS_PER_FRAME;
    this.#state.poolCapacity = cfg.capacity;
    this.#state.uploadBytesPerFrame = cfg.uploadBytesPerFrame;
    this.#state.lastMaxDistM = treeBandDistances(quality).impostorEndM;
    this.#applyFloraGrammars(opts.floraGrammars ?? null);
  }

  /** Planted groves (#5133): plant tiles a grove can reach are asked for as `genGrovePlants`. */
  #groveJobs(pool: TileJobClient | null): TileJobClient | null {
    if (!pool) return null;
    if (this.#groveWrapped?.inner !== pool) {
      this.#groveWrapped = {
        inner: pool,
        outer: withGroveJobs(pool, {
          store: renderGroves,
          circumferenceM: () => this.#state.ring?.circumferenceM ?? 0,
        }),
      };
    }
    return this.#groveWrapped.outer;
  }

  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    this.#poolClient = pool;
    this.#residency.setJobClient(this.#groveJobs(pool));
    this.#state.gpu.meshes?.setJobClient(pool);
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      if (ringKey !== this.#state.ringKey) {
        resetTreeRuntimeState(this.#state, { clearDevice: false, nextRingKey: ringKey });
      }
    }
  }

  setSpecies(species: readonly PlantSpecies[]): void {
    this.#species = species;
    this.#applyFloraGrammars(this.#floraGrammars);
  }

  setFloraGrammars(grammars: FloraGrammarSet | null): void {
    if (grammars === this.#floraGrammars) return;
    this.#applyFloraGrammars(grammars);
  }

  #applyFloraGrammars(grammars: FloraGrammarSet | null): void {
    this.#floraGrammars = applyTreeFloraGrammars(
      this.#species,
      grammars,
      this.#state.speciesPaletteData,
      this.#state.speciesFrondMetaData,
    );
    this.#state.paletteDirty = true;
    this.#state.variantsDirty = true;
    this.#state.gpu.shadowCaster?.markVariantsDirty();
  }

  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: UniformInputs,
  ): void {
    if (inputs.season !== undefined) sanitizeSeasonLook(inputs.season, this.#state.seasonLook);
  }

  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#state.seasonLook);
  }

  get seasonLook(): Readonly<SeasonLook> {
    return this.#state.seasonLook;
  }

  get usingF16(): boolean {
    return this.#state.gpu.usingF16;
  }

  get lastUsedF16(): boolean {
    return this.#state.gpu.usingF16;
  }

  get cullUsingF16(): boolean {
    return this.#state.gpu.cullUsingF16;
  }

  get lastParamsUploadedBytes(): number {
    return this.#state.uploadState.lastParamsUploadedBytes;
  }

  get pendingSpecializedPipelineCount(): number {
    return this.#pendingPipelines;
  }

  async waitForPendingPipelines(): Promise<void> {
    const p = this.#initPromise;
    if (p) await p.catch(() => undefined);
  }

  get reducedMotion(): boolean {
    return this.#state.reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    const next = Boolean(reduced);
    if (this.#state.reducedMotion !== next) {
      this.#state.reducedMotion = next;
      this.#state.uploadState.treeParamsFrameSeq = -1;
    }
  }

  setWindStrength(strength: number): void {
    if (Number.isFinite(strength)) this.#state.windStrength = Math.max(0, strength);
  }

  setHiZCullEnabled(enabled: boolean): void {
    this.#state.hizCullEnabled = Boolean(enabled);
  }

  get hizCullEnabled(): boolean {
    return this.#state.hizCullEnabled;
  }

  setHiZPyramid(source: TreeHiZSource | null): void {
    this.#state.hizSource = source;
  }

  async readVisibleCounts(): Promise<{ mesh: number; impostor: number; total: number } | null> {
    if (!this.#state.device || !this.#state.gpu.countersBuffer) return null;
    return readVisibleTreeCountsFromCounters(this.#state.device, this.#state.gpu.countersBuffer);
  }

  flushImpostorsNextFrame(): void {
    this.#state.flushImpostors = true;
  }

  preloadTile(tile: PlantTile): boolean {
    const s = this.#state;
    if (!s.device || !s.gpu.packedPoolBuffer || !s.gpu.meshes) return false;
    const meta = packPlantTile(
      tile,
      s.packScratch,
      this.#variantSlotLookup,
      s.oneillWindowFilter.bandPairs > 0 ? s.oneillWindowFilter : null,
    );
    const slot = this.#residency.preload(tile, meta, s.frame);
    if (!slot) return false;
    if (meta.count > 0) {
      s.device.queue.writeBuffer(
        s.gpu.packedPoolBuffer,
        slot.slot * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES,
        s.packScratch.buffer,
        s.packScratch.byteOffset,
        meta.count * PACKED_TREE_INSTANCE_BYTES,
      );
    }
    return true;
  }

  preloadMesh(mesh: TreeMesh): boolean {
    const slot = this.#state.gpu.meshes?.preload(mesh) ?? -1;
    if (slot >= 0) this.#state.variantsDirty = true;
    return slot >= 0;
  }

  get stats(): TreePassStats {
    const s = this.#state;
    return {
      selectedTiles: s.lastSelected,
      visibleTiles: s.lastVisible,
      residentTiles: this.#residency.pool.size,
      cacheCapacity: s.poolCapacity,
      activeChunks: s.lastChunks,
      loadedVariants: s.gpu.meshes?.loadedCount ?? 0,
      inFlightMeshes: s.gpu.meshes?.inFlightCount ?? 0,
      bakedVariants: s.gpu.impostors?.queue.readyCount ?? 0,
      pendingBakeViews: s.gpu.impostors?.queue.pendingViews ?? 0,
      maxDistM: s.lastMaxDistM,
      lastEncodeCpuMs: s.lastEncodeCpuMs,
      stream: this.#residency.stats,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const run = this.#initInternal(device, ring);
    this.#initPromise = run;
    try {
      await run;
    } finally {
      if (this.#initPromise === run) this.#initPromise = null;
    }
  }

  async #initInternal(device: GPUDevice, ring: RingSpec): Promise<void> {
    const s = this.#state;
    if (s.device) this.destroy();
    const gen = ++this.#initGen;
    this.#pendingPipelines = 1;
    s.uploadState.hasUploadedTreeParams = false;
    s.uploadState.lastParamsUploadedBytes = 0;
    try {
      s.device = device;
      s.ring = ring;
      syncTreeOneillWindowFilter(s, ring);
      s.ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      ensureTreeBucketUniformCapacity(s.scratch, device.limits.minUniformBufferOffsetAlignment);

      const cfg = resolveTreeResidencyConfig(s.quality, s.opts.residencyConfig);
      s.poolCapacity = cfg.capacity;
      s.uploadBytesPerFrame = cfg.uploadBytesPerFrame;
      this.#residency.reconfigure(cfg.capacity, cfg.maxOutstanding);
      this.#residency.setJobClient(this.#groveJobs(this.#poolClient));
      this.#unsubscribeGroves?.();
      this.#unsubscribeGroves = renderGroves.subscribe((change) => {
        const c = s.ring?.circumferenceM ?? 0;
        if (change.ringKey !== s.ringKey || !(c > 0)) return;
        this.#residency.refreshTiles(change.ringKey, groveTileKeys(change.changed, c));
      });

      s.paletteDirty = false;
      await initTreeGpuResources({
        device,
        gpu: s.gpu,
        ringKey: s.ringKey,
        poolClient: this.#poolClient,
        poolCapacity: cfg.capacity,
        bucketStrideBytes: s.scratch.bucketStrideBytes,
        speciesPaletteData: s.speciesPaletteData,
        speciesFrondMetaData: s.speciesFrondMetaData,
        isCurrentGen: () => gen === this.#initGen,
        syncForShadow: (ctx) =>
          syncTreeForShadowStage(s, ctx, (r) => this.setRing(r), this.#handleMeshReady),
        onReady: () => {
          s.variantsDirty = true;
        },
      });
    } catch (err) {
      if (gen === this.#initGen) this.destroy();
      throw err;
    } finally {
      if (gen === this.#initGen) this.#pendingPipelines = 0;
    }
  }

  setRing(ring: RingSpec, ringKey?: RingKey): void {
    const s = this.#state;
    s.ring = ring;
    syncTreeOneillWindowFilter(s, ring);
    if (ringKey !== undefined) this.#explicitRingKey = ringKey;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== s.ringKey)
      resetTreeRuntimeState(s, { clearDevice: false, nextRingKey: nextKey });
  }

  resetHistory(): void {
    this.#state.uploadState.hasPrevWind = false;
  }

  get hasPrepassWork(): boolean {
    return this.#state.preparedReady;
  }

  preparePrepass(baseCtx: FrameContext): void {
    this.#state.opaquePrepassFrameSeq = -1;
    this.#prepareCull(baseCtx as HifiFrameContext);
  }

  prepassOpaque(baseCtx: FrameContext, rpass: GPURenderPassEncoder): void {
    runTreePrepassStage(this.#state, baseCtx, rpass, true);
  }

  prepass(baseCtx: FrameContext, rpass: GPURenderPassEncoder): void {
    runTreePrepassStage(this.#state, baseCtx, rpass, false);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const t0 = performance.now();
    const s = this.#state;
    const seq = ctx.frameSeq;
    const reused = seq !== undefined && s.preparedFrameSeq === seq;
    if (!reused) this.#prepareCull(ctx);
    s.preparedFrameSeq = -1;
    if (!s.preparedReady) return;

    const g = s.gpu;
    const useEqual = ctx.prepassRan === true;
    const thinningActive = s.seasonLook.leaf < 0.999;
    const opaqueP = useEqual
      ? g.meshOpaqueEqualPipeline
      : thinningActive
        ? g.meshFadePipeline
        : g.meshOpaquePipeline;
    const fadeP = useEqual ? g.meshOpaqueEqualPipeline : g.meshFadePipeline;
    const impostorP = useEqual ? g.impostorEqualPipeline : g.impostorPipeline;
    if (!opaqueP || !fadeP || !impostorP) return;

    const shared = ctx.sharedColorPass;
    if (reused && useEqual && shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      recordTreeDraws(
        shared.encoder,
        g,
        s.masks,
        s.scratch.bucketStrideBytes,
        s.descs.dynOffset,
        opaqueP,
        fadeP,
        impostorP,
      );
    } else {
      let rpass: GPURenderPassEncoder | null = null;
      try {
        s.descs.color.view = ctx.colorView;
        let desc: GPURenderPassDescriptor;
        if (useEqual) {
          s.descs.depthReadOnly.view = ctx.depthView;
          desc = s.descs.passDescReadOnly;
        } else {
          s.descs.depth.view = ctx.depthView;
          desc = s.descs.passDesc;
        }
        rpass = ctx.encoder.beginRenderPass(desc);
        applySharedColorViewport(
          rpass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        recordTreeDraws(
          rpass,
          g,
          s.masks,
          s.scratch.bucketStrideBytes,
          s.descs.dynOffset,
          opaqueP,
          fadeP,
          impostorP,
        );
      } finally {
        try {
          rpass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          s.descs.color.view = none;
          s.descs.depth.view = none;
          s.descs.depthReadOnly.view = none;
        }
      }
    }
    const elapsedMs = performance.now() - t0;
    s.lastEncodeCpuMs = reused ? s.lastEncodeCpuMs + elapsedMs : elapsedMs;
  }

  #prepareCull(ctx: HifiFrameContext): void {
    const t0 = performance.now();
    if (runTreePrepareCull(this.#state, ctx, t0, this.#cullCallbacks)) {
      this.#state.lastEncodeCpuMs = performance.now() - t0;
    }
  }

  destroy(): void {
    this.#initGen++;
    this.#unsubscribeGroves?.();
    this.#unsubscribeGroves = null;
    this.#pendingPipelines = 0;
    this.#initPromise = null;
    destroyTreeGpuResources(this.#state.gpu);
    resetTreeRuntimeState(this.#state, { clearDevice: true });
  }
}

const factory: RenderPassFactory = () => new TreePass();
export default factory;
