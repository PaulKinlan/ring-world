// Low-cost overview-driven curved horizon skirt pass (issue #266 PR 2 of 2, M1.5 prepass &
// TBDR pass coalescing in #1090).
// Enabled behind `?flags=overview-skirt` (`discoverPasses()` auto-discovers `src/*/pass.ts`).
// In M1.5 (`render-hifi`), participates in `PrepassPass` (depth + octahedral cylinder normals +
// motion) and coalesces its `depthCompare: 'equal'` colour draw into `ctx.sharedColorPass` so
// `TerrainPass` -> `OverviewSkirtPass` -> `HifiSkyPass` share one TBDR tile pass. In M1 fallback,
// draws strictly behind resident CDLOD terrain (`depthCompare: 'greater'`, reversed Z).
import type { FrameContext, OverviewData, PrepassKind, RenderPass, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import type { OverviewTexelPatch } from '../sky/overview.ts';
import {
  horizonSkirtOneillBandPairCount,
  isHorizonSkirtPosInOneillWindow,
  packSkirtUniforms,
  SKIRT_FLAG,
  SKIRT_HDR_CAP,
  SKIRT_INDEX_COUNT,
  SKIRT_PASS_ORDER,
  SKIRT_UNIFORM_FLOATS,
  SKIRT_VERTEX_COUNT,
  type SkirtTerrainOcclusion,
} from './geometry.ts';
import {
  createSkirtOverviewState,
  destroySkirtOverviewTextures,
  patchSkirtOverviewTexels,
  resetSkirtOverviewForRing,
  uploadSkirtOverviewBand,
} from './pass-overview.ts';
import {
  ensureSkirtBindGroup,
  flushSkirtUniforms,
  initSkirtGpuResources,
  isValidSkirtFrameContext,
  packSkirtFrameUniforms,
  resolveSkirtOceanProbe,
} from './pass-resources.ts';
import {
  buildOverviewSkirtShaderWgsl,
  hasHifiSkyPass,
  type MutableTerrainOcclusion,
  OVERVIEW_SKIRT_SHADER_F16_WGSL,
  OVERVIEW_SKIRT_SHADER_WGSL,
  type OverviewSkirtOptions,
  safeDestroy,
  sampleTerrainOcclusionInto,
} from './pass-shared.ts';
import {
  countPendingSkirtSpecs,
  createSkirtSpecCache,
  resetSkirtSpecCache,
  resolveSkirtColorPipeline,
  resolveSkirtPrepassPipeline,
  waitPendingSkirtSpecs,
} from './pass-spec.ts';

export {
  buildOverviewSkirtShaderWgsl,
  horizonSkirtOneillBandPairCount,
  isHorizonSkirtPosInOneillWindow,
  OVERVIEW_SKIRT_SHADER_F16_WGSL,
  OVERVIEW_SKIRT_SHADER_WGSL,
  type OverviewSkirtOptions,
  SKIRT_HDR_CAP,
};
export const flag = SKIRT_FLAG;

export class OverviewSkirtPass implements FrameHookPass {
  readonly name = 'horizon-skirt';
  readonly order = SKIRT_PASS_ORDER;
  readonly prepassKind: PrepassKind = 'opaque';
  readonly prepassBackground = true;

  readonly #options: OverviewSkirtOptions | undefined;
  readonly #uniformData = new Float32Array(SKIRT_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniformData.buffer,
    this.#uniformData.byteOffset,
    this.#uniformData.length,
  );
  readonly #lastUploadedUniformU32 = new Uint32Array(SKIRT_UNIFORM_FLOATS);
  #hasUploadedUniform = false;
  #lastUploadedBytes = 0;
  readonly #terrainOcclusion: MutableTerrainOcclusion = {
    active: false,
    innerMinM: 0,
    nearFloorH: 0,
    nearReleaseM: 0,
  };
  readonly #packOptions: {
    biasBaseM?: number;
    biasSlope?: number;
    terrain?: SkirtTerrainOcclusion | null;
    hasHifiSky?: boolean;
    hasOceanProbe?: boolean;
  } = {};
  #device: GPUDevice | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #module: GPUShaderModule | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  readonly #spec = createSkirtSpecCache();
  #usingF16 = false;
  #reducedMotion = false;
  #initToken = 0;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #sampler: GPUSampler | null = null;
  #fallbackProbe: { tex: GPUTexture; view: GPUTextureView; sampler: GPUSampler } | null = null;
  readonly #overview = createSkirtOverviewState();
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundOceanProbeView: GPUTextureView | null = null;
  #boundOceanProbeSampler: GPUSampler | null = null;
  #preparedFrameSeq = -1;
  #preparedReady = false;
  #destroyed = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: null as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #passDescEqual: GPURenderPassDescriptor;

  constructor(options?: OverviewSkirtOptions) {
    this.#options = options;
    this.#reducedMotion = Boolean(options?.reducedMotion);
    this.#passDesc = {
      label: 'horizon-skirt',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#passDescEqual = {
      label: 'horizon-skirt.equal',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthReadOnly,
    };
  }

  /** True once every row band of the current ring's overview has been uploaded. */
  get ready(): boolean {
    return this.#overview.hasCompleteOverview;
  }

  /** True when active skirt pipelines compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` matching other core render passes' diagnostic interface. */
  get lastUsedF16(): boolean {
    return this.#usingF16;
  }

  /** Byte count uploaded to the skirt uniform buffer on the most recent uniform sync (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` is enabled (horizon skirt has zero animated sway). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Number of asynchronous specialized pipeline compilations currently in flight. */
  get pendingSpecializedPipelineCount(): number {
    return countPendingSkirtSpecs(this.#spec);
  }

  /** Resolves once all currently queued specialized pipeline compilations settle. */
  async waitForPendingPipelines(): Promise<void> {
    await waitPendingSkirtSpecs(this.#spec);
  }

  /** Latest terrain-aware skirt occlusion bounds (null when standalone without TerrainPass). */
  get lastTerrainOcclusion(): Readonly<SkirtTerrainOcclusion> | null {
    if (!this.#terrainOcclusion.active) return null;
    return {
      innerMinM: this.#terrainOcclusion.innerMinM,
      nearFloorH: this.#terrainOcclusion.nearFloorH,
      nearReleaseM: this.#terrainOcclusion.nearReleaseM,
    };
  }

  /** Tells `PrepassPass` whether the skirt has geometry to draw into the shared opaque prepass. */
  get hasPrepassWork(): boolean {
    return (
      !this.#destroyed &&
      this.#overview.hasCompleteOverview &&
      this.#preparedReady &&
      this.#prepassPipeline !== null
    );
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    try {
      const res = await initSkirtGpuResources(device, token, () => this.#initToken);
      if (!res || token !== this.#initToken) return;
      this.#layout = res.layout;
      this.#pipelineLayout = res.pipelineLayout;
      this.#module = res.module;
      this.#pipeline = res.pipeline;
      this.#pipelineEqual = res.pipelineEqual;
      this.#prepassPipeline = res.prepassPipeline;
      this.#hasUploadedUniform = false;
      this.#lastUploadedBytes = 0;
      this.#uniformBuffer = res.uniformBuffer;
      this.#sampler = res.sampler;
      this.#indexBuffer = res.indexBuffer;
      this.#fallbackProbe = {
        tex: res.fallbackProbeTex,
        view: res.fallbackProbeView,
        sampler: res.fallbackProbeSampler,
      };
      this.#usingF16 = res.usingF16;
      this.#device = device;
    } catch (err) {
      if (token === this.#initToken) this.destroy();
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    // Wait for the incoming ring's full overview bands (instant on 2-ring LRU cache hits) so the
    // previous ring's silhouette or half-filled uninitialised bands never flash during switches.
    resetSkirtOverviewForRing(this.#overview);
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#terrainOcclusion.active = false;
    this.#terrainOcclusion.innerMinM = 0;
    this.#terrainOcclusion.nearFloorH = 0;
    this.#terrainOcclusion.nearReleaseM = 0;
  }

  /**
   * Patches individual RGB overview texels (preserving alpha) via `1x1` `writeTexture` calls
   * and updates only their ancestor mip texels without rebuilding the full mip chain (#5202).
   * Returns `false` until the full overview is uploaded or if horizontally downsampled, so
   * callers fall back cleanly to `uploadOverview(band)`.
   */
  patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
    return patchSkirtOverviewTexels(this.#device, this.#destroyed, this.#overview, patches);
  }

  /** Receives a whole `OverviewData` map or a streamed row band from `linkWorldgen`. */
  uploadOverview(data: OverviewData): void {
    const res = uploadSkirtOverviewBand(this.#device, this.#destroyed, this.#overview, data);
    if (res.resetPrepared) {
      this.#preparedFrameSeq = -1;
      this.#preparedReady = false;
    }
    if (res.resized) {
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
    }
  }

  /**
   * Validates inputs, packs & uploads skirt uniforms, and refreshes the bind group once per frame.
   * Returns true when ready to draw in either `prepass()` or `encode()`.
   */
  #prepareFrame(ctx: FrameContext): boolean {
    const device = this.#device;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const sampler = this.#sampler;
    const fallbackProbe = this.#fallbackProbe;
    const albedoView = this.#overview.albedoView;
    const heightsView = this.#overview.heightsView;
    if (
      this.#destroyed ||
      !this.#overview.hasCompleteOverview ||
      !device ||
      !this.#pipeline ||
      !layout ||
      !uniformBuffer ||
      !sampler ||
      !fallbackProbe ||
      !albedoView ||
      !heightsView ||
      !isValidSkirtFrameContext(ctx)
    ) {
      return false;
    }

    const probe = resolveSkirtOceanProbe(ctx, fallbackProbe.view, fallbackProbe.sampler);
    packSkirtFrameUniforms(
      ctx,
      ctx.ring,
      this.#overview,
      this.#terrainOcclusion,
      this.#packOptions,
      this.#options,
      this.#uniformData,
      probe.isLive,
    );
    this.#flushUniforms(device, uniformBuffer);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundOceanProbeView !== probe.view ||
      this.#boundOceanProbeSampler !== probe.sampler
    ) {
      this.#bindGroup = ensureSkirtBindGroup(
        device,
        layout,
        ctx.frameUniforms,
        uniformBuffer,
        albedoView,
        heightsView,
        sampler,
        probe,
      );
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundOceanProbeView = probe.view;
      this.#boundOceanProbeSampler = probe.sampler;
    }
    return true;
  }

  preparePrepass(ctx: FrameContext): void {
    if (!ctx) {
      this.#preparedReady = false;
      this.#preparedFrameSeq = -1;
      return;
    }
    const seq = (ctx as HifiFrameContext).frameSeq;
    const ok = this.#prepassPipeline !== null && this.#prepareFrame(ctx);
    this.#preparedReady = ok;
    this.#preparedFrameSeq = ok ? (seq !== undefined ? seq : -2) : -1;
  }

  #drawSkirt(pass: GPURenderPassEncoder): void {
    const indexBuffer = this.#indexBuffer;
    if (
      indexBuffer &&
      typeof pass.setIndexBuffer === 'function' &&
      typeof pass.drawIndexed === 'function'
    ) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      pass.drawIndexed(SKIRT_INDEX_COUNT);
      return;
    }
    pass.draw(SKIRT_VERTEX_COUNT);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const prepassPipeline = this.#prepassPipeline;
    if (!prepassPipeline || !ctx || !pass) return;
    const seq = (ctx as HifiFrameContext).frameSeq;
    const reused =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    if (!reused) {
      if (!this.#prepareFrame(ctx)) {
        this.#preparedReady = false;
        this.#preparedFrameSeq = -1;
        return;
      }
      this.#preparedReady = true;
      this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    } else if (this.#device && this.#uniformBuffer && ctx.ring) {
      // TerrainPass.prepass() runs in Phase (b) between preparePrepass() and Phase (d): refresh
      // uniform occlusion bounds only if terrain coverage changed (0 extra writes in steady state).
      const prevActive = this.#terrainOcclusion.active;
      const prevInner = this.#terrainOcclusion.innerMinM;
      const prevFloor = this.#terrainOcclusion.nearFloorH;
      const prevRelease = this.#terrainOcclusion.nearReleaseM;
      const prevHifi = this.#packOptions.hasHifiSky === true;
      const hifiCtx = ctx as HifiFrameContext;
      const nextHifi = hasHifiSkyPass(hifiCtx.passes, hifiCtx.targets);
      sampleTerrainOcclusionInto(ctx, ctx.ring, this.#terrainOcclusion);
      if (
        nextHifi !== prevHifi ||
        this.#terrainOcclusion.active !== prevActive ||
        this.#terrainOcclusion.innerMinM !== prevInner ||
        this.#terrainOcclusion.nearFloorH !== prevFloor ||
        this.#terrainOcclusion.nearReleaseM !== prevRelease
      ) {
        this.#packOptions.biasBaseM = this.#options?.biasBaseM;
        this.#packOptions.biasSlope = this.#options?.biasSlope;
        this.#packOptions.terrain = this.#terrainOcclusion.active ? this.#terrainOcclusion : null;
        this.#packOptions.hasHifiSky = nextHifi;
        packSkirtUniforms(
          ctx.ring,
          ctx.view,
          this.#overview.overviewWidth,
          this.#overview.overviewHeight,
          this.#overview.overviewMaxMip,
          this.#uniformData,
          this.#packOptions,
        );
        this.#flushUniforms(this.#device, this.#uniformBuffer);
      }
    }
    if (!this.#bindGroup || !this.#device) return;
    const hasBands = (this.#uniformData[20] ?? 0) > 0;
    const activePrepass = resolveSkirtPrepassPipeline(
      this.#spec,
      this.#device,
      this.#pipelineLayout,
      this.#module,
      prepassPipeline,
      this.#overview.hasWater,
      hasBands,
      this.#initToken,
      () => this.#initToken,
      () => this.#destroyed,
    );
    pass.setPipeline(activePrepass);
    pass.setBindGroup(0, this.#bindGroup);
    this.#drawSkirt(pass);
  }

  encode(ctx: FrameContext): void {
    const pipeline = this.#pipeline;
    if (!pipeline || !ctx) return;
    const hifiCtx = ctx as HifiFrameContext;
    const useEqual = !!hifiCtx.prepassRan && this.#pipelineEqual !== null;
    // Coalesce into TerrainPass's open read-only-depth TBDR pass when prepass populated depth (#1090).
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.hasDepth && shared.encoder);
    if (
      !canCoalesce &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    ) {
      return;
    }

    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      this.#preparedReady &&
      ((seq !== undefined && this.#preparedFrameSeq === seq) ||
        (seq === undefined && this.#preparedFrameSeq === -2));
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;

    if (!reusedPrepass && !this.#prepareFrame(ctx)) {
      this.#terrainOcclusion.active = false;
      this.#terrainOcclusion.innerMinM = 0;
      this.#terrainOcclusion.nearFloorH = 0;
      this.#terrainOcclusion.nearReleaseM = 0;
      return;
    }
    if (!this.#bindGroup || !this.#device) return;

    const hasAir = (this.#uniformData[15] ?? 0) > 0.5;
    const activePipeline = resolveSkirtColorPipeline(
      this.#spec,
      this.#device,
      this.#pipelineLayout,
      this.#module,
      pipeline,
      this.#pipelineEqual,
      hasAir,
      this.#overview.hasWater,
      useEqual,
      this.#initToken,
      () => this.#initToken,
      () => this.#destroyed,
    );

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(activePipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      this.#drawSkirt(shared.encoder);
      return;
    }

    const desc = useEqual ? this.#passDescEqual : this.#passDesc;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (useEqual) {
        this.#depthReadOnly.view = ctx.depthView;
      } else {
        this.#depthAttachment.view = ctx.depthView;
      }
      const pass = ctx.encoder.beginRenderPass(desc);
      try {
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(activePipeline);
        pass.setBindGroup(0, this.#bindGroup);
        this.#drawSkirt(pass);
      } finally {
        pass.end();
      }
    } finally {
      const none = undefined as unknown as GPUTextureView;
      this.#colorAttachment.view = none;
      this.#depthAttachment.view = none;
      this.#depthReadOnly.view = none;
    }
  }

  #flushUniforms(device: GPUDevice, uniformBuffer: GPUBuffer): void {
    const uploaded = flushSkirtUniforms(
      device,
      uniformBuffer,
      this.#uniformData,
      this.#uniformU32,
      this.#lastUploadedUniformU32,
      this.#hasUploadedUniform,
    );
    this.#lastUploadedBytes = uploaded;
    if (uploaded > 0) this.#hasUploadedUniform = true;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#hasUploadedUniform = false;
    this.#lastUploadedBytes = 0;
    this.#preparedFrameSeq = -1;
    this.#preparedReady = false;
    this.#terrainOcclusion.active = false;
    this.#terrainOcclusion.innerMinM = 0;
    this.#terrainOcclusion.nearFloorH = 0;
    this.#terrainOcclusion.nearReleaseM = 0;
    resetSkirtSpecCache(this.#spec);
    this.#usingF16 = false;
    const uniformBuffer = this.#uniformBuffer;
    const indexBuffer = this.#indexBuffer;
    const fallbackProbeTex = this.#fallbackProbe?.tex ?? null;
    this.#uniformBuffer = null;
    this.#indexBuffer = null;
    this.#fallbackProbe = null;
    const none = undefined as unknown as GPUTextureView;
    this.#colorAttachment.view = none;
    this.#depthAttachment.view = none;
    this.#depthReadOnly.view = none;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundOceanProbeView = null;
    this.#boundOceanProbeSampler = null;
    this.#pipelineLayout = null;
    this.#module = null;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#prepassPipeline = null;
    this.#layout = null;
    this.#sampler = null;
    this.#device = null;
    safeDestroy(fallbackProbeTex);
    safeDestroy(uniformBuffer);
    safeDestroy(indexBuffer);
    destroySkirtOverviewTextures(this.#overview);
  }
}

export function createOverviewSkirtPass(options?: OverviewSkirtOptions): OverviewSkirtPass {
  return new OverviewSkirtPass(options);
}

export default function create(): RenderPass {
  return new OverviewSkirtPass();
}
