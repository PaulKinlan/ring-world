// Procedural ground cover render pass (order 240, behind `?flags=render-ground-cover`).
// Runs a fast compute scatter/cull pass (`scatter.wgsl`) over world-anchored 0.5 m cells
// sampling terrain height, slope, and material 2D texture arrays, followed by one indirect
// draw (`groundcover.wgsl`) of fanned curved blade clumps.
import type { GroundcoverSpecies } from '@arcward/content';
import {
  type FrameContext,
  PASS_ORDER,
  type PrepassKind,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingSpec,
  type TileData,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { DEFAULT_TERRAIN_MATERIALS, type TerrainMaterialColor } from '../terrain/materials.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import type { GroundCoverBiospherePalette as GcPal } from './biosphere-palette.ts';
import { resolveBiosphereGroundCoverSpecies as gcSpecies } from './biosphere-palette.ts';
import {
  groundCoverOneillBandPairCount,
  isGroundCoverPosInOneillWindow,
  MAX_GROUNDCOVER_SPEED_MPS,
} from './cell.ts';
import {
  buildGroundCoverRockPrepassShaderWgsl,
  buildGroundCoverRockShaderWgsl,
  buildGroundCoverScatterShaderWgsl,
  GROUNDCOVER_F16_ALIASES_WGSL,
  GROUNDCOVER_F32_ALIASES_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
  readGroundCoverInstanceCounts,
} from './hiz-cull.ts';
import { buildClumpMesh, buildRockMesh, type ClumpMeshData, type RockMeshData } from './mesh.ts';
import {
  createGroundCoverRuntimeState,
  dispatchGroundCoverScatter,
  ensureGroundCoverFallbackSource,
  packStaticGroundCoverUniforms,
  resetGroundCoverRuntimeOnDestroy,
  resetGroundCoverVelocity,
} from './pass-cull.ts';
import {
  destroyGroundCoverGpuHandles,
  recordGroundCoverDraws,
  recordGroundCoverPrepass,
} from './pass-draws.ts';
import {
  initGroundCoverGpuResources,
  readGroundCoverIndirectInstanceCount,
} from './pass-pipelines.ts';
import {
  buildGroundCoverPrepassShaderWgsl,
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_PREPASS_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
} from './pass-shaders.ts';
import type { GroundCoverPassOptions, GroundCoverPassStats } from './pass-shared.ts';
import { resolveGroundCoverSpecies } from './species.ts';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

export type { GroundCoverPassOptions, GroundCoverPassStats };
export {
  buildGroundCoverPrepassShaderWgsl,
  buildGroundCoverRockPrepassShaderWgsl,
  buildGroundCoverRockShaderWgsl,
  buildGroundCoverScatterShaderWgsl,
  buildGroundCoverShaderWgsl,
  GROUNDCOVER_F16_ALIASES_WGSL,
  GROUNDCOVER_F32_ALIASES_WGSL,
  GROUNDCOVER_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_PREPASS_SHADER_WGSL,
  GROUNDCOVER_ROCK_SHADER_F16_WGSL,
  GROUNDCOVER_ROCK_SHADER_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_F16_WGSL,
  GROUNDCOVER_SCATTER_SHADER_SUBGROUP_WGSL,
  GROUNDCOVER_SCATTER_SHADER_WGSL,
  GROUNDCOVER_SHADER_F16_WGSL,
  GROUNDCOVER_SHADER_WGSL,
  groundCoverOneillBandPairCount,
  isGroundCoverPosInOneillWindow,
};

export const flag = 'render-ground-cover';

/** Hue-preserving HDR radiance cap enforced on groundcover blades, blooms, pollen, and rocks. */
export const GROUNDCOVER_HDR_CAP = 3.2;

export class GroundCoverPass implements RenderPass, FrameHookPass {
  readonly name = 'groundcover';
  readonly order = PASS_ORDER.groundcover;
  readonly prepassKind: PrepassKind = 'opaque';

  readonly #materials: readonly TerrainMaterialColor[];
  readonly #overrideSpecies: readonly GroundcoverSpecies[] | undefined;
  readonly #meshData: ClumpMeshData;
  readonly #rockMeshData: RockMeshData;
  readonly #state: ReturnType<typeof createGroundCoverRuntimeState>;

  #biospherePalette: GcPal | null = null;
  #speciesList: readonly GroundcoverSpecies[];
  #explicitRingKey: RingKey | undefined;
  #pendingPipelines = 0;
  #initPromise: Promise<void> | null = null;
  #initGen = 0;

  constructor(opts: GroundCoverPassOptions = {}) {
    this.#explicitRingKey = opts.ringKey;
    this.#materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    this.#overrideSpecies = opts.species;
    this.#speciesList = resolveGroundCoverSpecies(opts.provinceStyleId, opts.species);
    this.#meshData = buildClumpMesh();
    this.#rockMeshData = buildRockMesh();
    const windStrength =
      opts.windStrength !== undefined && Number.isFinite(opts.windStrength)
        ? Math.max(0, Math.min(3, opts.windStrength))
        : 1.0;
    this.#state = createGroundCoverRuntimeState(
      this.#meshData,
      this.#rockMeshData,
      opts.initialQuality ?? 'low',
      opts.enabled ?? true,
      windStrength,
      Boolean(opts.reducedMotion),
      Boolean(opts.hizCull),
      Boolean(opts.hizUsePrevViewProj),
      opts.terrainSource ?? null,
      opts.pool ?? null,
    );
    packStaticGroundCoverUniforms(this.#state, this.#materials, this.#speciesList);
  }

  setEnabled(enabled: boolean): void {
    this.#state.enabled = enabled;
  }

  setProvinceStyle(id?: string): void {
    this.#speciesList = gcSpecies(id, this.#overrideSpecies, this.#biospherePalette);
    packStaticGroundCoverUniforms(this.#state, this.#materials, this.#speciesList);
  }

  /** Harmonizes groundcover foliage pigments with the ring biosphere (#6609). */
  setBiospherePalette(g: GcPal['grammars'], m: GcPal['mutation'] = null, id?: string): void {
    this.#biospherePalette = g || m ? { grammars: g, mutation: m, provinceStyleId: id } : null;
    this.setProvinceStyle(id);
  }

  setWindStrength(windStrength: number): void {
    if (Number.isFinite(windStrength)) {
      this.#state.windStrength = Math.max(0, Math.min(3, windStrength));
    }
  }

  get hizCullEnabled(): boolean {
    return this.#state.hizCull;
  }

  setHiZCullEnabled(enabled: boolean): void {
    this.#state.hizCull = Boolean(enabled);
  }

  /** Binds (or clears with `null`) the reversed-Z conservative min Hi-Z mip chain view. */
  setHiZPyramid(
    view: GPUTextureView | null,
    mip0Width = 0,
    mip0Height = 0,
    mipCount = 0,
    usePrevViewProj = false,
  ): void {
    const s = this.#state;
    s.hizView = view;
    s.hizMip0W = view ? Math.max(0, Math.floor(mip0Width)) : 0;
    s.hizMip0H = view ? Math.max(0, Math.floor(mip0Height)) : 0;
    s.hizMipCount = view ? Math.max(0, Math.floor(mipCount)) : 0;
    s.hizUsePrevViewProj = Boolean(usePrevViewProj);
  }

  /** Reads back surviving GPU clump & rock instance counts from the indirect draw buffers. */
  async readInstanceCounts(): Promise<{ clumps: number; rocks: number }> {
    const s = this.#state;
    if (!s.device || !s.gpu.indirectBuffer) return { clumps: 0, rocks: 0 };
    return readGroundCoverInstanceCounts(s.device, s.gpu.indirectBuffer, s.gpu.rockIndirectBuffer);
  }

  get usingF16(): boolean {
    return this.#state.gpu.usingF16;
  }

  get usingSubgroupScatter(): boolean {
    return this.#state.gpu.usingSubgroupScatter;
  }

  get lastUsedF16(): boolean {
    return this.#state.gpu.usingF16;
  }

  get lastParamsUploadedBytes(): number {
    return this.#state.lastParamsUploadedBytes;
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
    this.#state.reducedMotion = Boolean(reduced);
  }

  setTerrainSource(source: GroundCoverTerrainSource | null): void {
    const s = this.#state;
    s.externalSource = source;
    s.gpu.computeBindGroup = null;
    if (source && s.fallbackSource) {
      s.fallbackSource.destroy();
      s.fallbackSource = null;
    }
  }

  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    const s = this.#state;
    s.pool = pool;
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      s.ringKey = ringKey;
    }
    s.fallbackSource?.setPool(pool);
  }

  preloadTile(data: TileData): boolean {
    const src = ensureGroundCoverFallbackSource(this.#state, this.#materials);
    return src ? src.preloadTile(data) : false;
  }

  async readClumpCount(): Promise<number> {
    return readGroundCoverIndirectInstanceCount(
      this.#state.device,
      this.#state.gpu.indirectBuffer,
      'groundcover clump count readback',
    );
  }

  async readRockCount(): Promise<number> {
    return readGroundCoverIndirectInstanceCount(
      this.#state.device,
      this.#state.gpu.rockIndirectBuffer,
      'groundcover rock count readback',
      2,
    );
  }

  get stats(): GroundCoverPassStats {
    const s = this.#state;
    return {
      enabled: s.enabled && s.smoothedSpeedMps <= MAX_GROUNDCOVER_SPEED_MPS,
      speedMps: s.smoothedSpeedMps,
      maxRangeM: s.grid.maxRangeM,
      drawnCells: s.lastDrawnCells,
      residentWindowTiles: s.lastResidentTiles,
      usingSharedTerrainSource: s.externalSource !== null,
      quality: s.quality,
      lastEncodeCpuMs: s.lastEncodeCpuMs,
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
    if (s.device) {
      destroyGroundCoverGpuHandles(s.gpu);
      resetGroundCoverRuntimeOnDestroy(s);
    }
    const gen = ++this.#initGen;
    this.#pendingPipelines = 1;
    s.hasUploadedParams = false;
    s.lastParamsUploadedBytes = 0;
    try {
      s.device = device;
      s.ring = ring;
      s.ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      resetGroundCoverVelocity(s);
      await initGroundCoverGpuResources(
        device,
        s.gpu,
        this.#meshData,
        this.#rockMeshData,
        () => gen === this.#initGen,
      );
    } catch (err) {
      if (gen === this.#initGen) {
        destroyGroundCoverGpuHandles(s.gpu);
        resetGroundCoverRuntimeOnDestroy(s);
      }
      throw err;
    } finally {
      if (gen === this.#initGen) this.#pendingPipelines = 0;
    }
  }

  resetHistory(): void {
    this.#state.hasPrevWind = false;
  }

  setRing(ring: RingSpec): void {
    const s = this.#state;
    s.ring = ring;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== s.ringKey) {
      s.ringKey = nextKey;
      s.fallbackSource?.setRingKey(nextKey);
      resetGroundCoverVelocity(s);
      s.hasPrevWind = false;
    }
  }

  get hasPrepassWork(): boolean {
    return this.#state.preparedHasDraw;
  }

  /** Runs compute scatter/cull once before `PrepassPass` opens the opaque render pass. */
  preparePrepass(ctx: FrameContext): void {
    const t0 = performance.now();
    const s = this.#state;
    const ok = dispatchGroundCoverScatter(s, this.#materials, ctx, t0, (r) => this.setRing(r));
    const seq = (ctx as HifiFrameContext).frameSeq;
    s.preparedFrameSeq = seq !== undefined ? seq : -2;
    s.preparedHasDraw = ok;
    s.lastEncodeCpuMs = performance.now() - t0;
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const s = this.#state;
    const seq = (ctx as HifiFrameContext).frameSeq;
    const prepared =
      (seq !== undefined && s.preparedFrameSeq === seq) ||
      (seq === undefined && s.preparedFrameSeq === -2);
    if (!prepared || !s.preparedHasDraw) return;
    recordGroundCoverPrepass(pass, s.gpu, s.quality);
  }

  encode(ctx: FrameContext): void {
    const s = this.#state;
    const g = s.gpu;
    const renderPipeline = g.renderPipeline;
    const vertexBuffer = g.vertexBuffer;
    const indexBuffer = g.indexBuffer;
    const indirectBuffer = g.indirectBuffer;
    if (!renderPipeline || !vertexBuffer || !indexBuffer || !indirectBuffer) return;

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reused =
      (seq !== undefined && s.preparedFrameSeq === seq) ||
      (seq === undefined && s.preparedFrameSeq === -2);
    s.preparedFrameSeq = -1;

    const t0 = performance.now();
    const hasDraw = reused
      ? s.preparedHasDraw
      : dispatchGroundCoverScatter(s, this.#materials, ctx, t0, (r) => this.setRing(r));
    if (!hasDraw || !g.renderBindGroup) {
      if (!reused) s.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const useEqual = !!hifiCtx.prepassRan && g.renderPipelineEqual !== null;
    const shadows = g.shadows;
    const ambient = g.ambient;
    if (!shadows || !ambient) return;
    shadows.flush();
    const grassPipe = useEqual ? (g.renderPipelineEqual as GPURenderPipeline) : renderPipeline;
    const rockPipe = g.rockPipelines
      ? useEqual
        ? g.rockPipelines.equal
        : g.rockPipelines.render
      : null;
    const pebblePipe = g.rockPipelines
      ? useEqual
        ? g.rockPipelines.pebbleEqual
        : g.rockPipelines.pebbleRender
      : null;

    const shared = hifiCtx.sharedColorPass;
    if (reused && useEqual && shared?.hasDepth) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      recordGroundCoverDraws(
        shared.encoder,
        g,
        s.quality,
        grassPipe,
        rockPipe,
        pebblePipe,
        shadows.bindGroup,
        ambient.bindGroup,
        vertexBuffer,
        indexBuffer,
        indirectBuffer,
      );
    } else {
      const desc = useEqual ? s.descs.passDescEqual : s.descs.passDesc;
      let rpass: GPURenderPassEncoder | null = null;
      try {
        s.descs.color.view = ctx.colorView;
        if (useEqual) {
          s.descs.depthReadOnly.view = ctx.depthView;
        } else {
          s.descs.depth.view = ctx.depthView;
        }
        rpass = ctx.encoder.beginRenderPass(desc);
        applySharedColorViewport(
          rpass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        recordGroundCoverDraws(
          rpass,
          g,
          s.quality,
          grassPipe,
          rockPipe,
          pebblePipe,
          shadows.bindGroup,
          ambient.bindGroup,
          vertexBuffer,
          indexBuffer,
          indirectBuffer,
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

    s.lastDrawnCells = s.preparedCells;
    const elapsed = performance.now() - t0;
    s.lastEncodeCpuMs = reused ? s.lastEncodeCpuMs + elapsed : elapsed;
  }

  destroy(): void {
    this.#initGen++;
    this.#pendingPipelines = 0;
    this.#initPromise = null;
    destroyGroundCoverGpuHandles(this.#state.gpu);
    resetGroundCoverRuntimeOnDestroy(this.#state);
    this.#state.externalSource = null;
  }
}

const factory: RenderPassFactory = () => new GroundCoverPass();
export default factory;
