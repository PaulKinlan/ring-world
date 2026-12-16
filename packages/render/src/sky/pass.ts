// Sky pass (order 240, after terrain 200 and before atmosphere 300; writes no depth,
// early-Z depthCompare: 'equal' against clear 0.0 with depthReadOnly: true; #276).
// Discovered automatically by packages/render/src/frame/passes.ts (`src/*/pass.ts`).
import {
  type FrameContext,
  type OverviewData,
  PASS_ORDER,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from './cylinder-sources.ts';
import {
  SKY_FRUSTUM_PLATES_BIT,
  SKY_FRUSTUM_WALL_BIT,
  SKY_PASS_ORDER,
  skyFrustumVisibilityMask,
} from './geometry.ts';
import { generateStandInOverview, type OverviewTexelPatch } from './overview.ts';
import {
  createSkyOverviewState,
  destroySkyOverviewResources,
  flushRetiredSkyTextures,
  patchSkyOverview,
  uploadSkyOverviewData,
} from './pass-overview.ts';
import {
  createSkyPipelineState,
  destroySkyPipelineResources,
  getSpecializedSkyPipeline,
  initSkyPipelineResources,
} from './pass-pipelines.ts';
import {
  buildSkyShaderWgsl,
  flag,
  SKY_HDR_CAP,
  SKY_SHADER_F16_WGSL,
  SKY_SHADER_WGSL,
  type SkyLightKindIndex,
  type SkyPassOptions,
  skyLightKindForRing,
  supersededBy,
} from './pass-shared.ts';
import {
  createSkyUniformState,
  packAndUploadSkyUniforms,
  resetSkyUniformState,
} from './pass-uniforms.ts';

export {
  buildSkyShaderWgsl,
  flag,
  PASS_ORDER,
  SKY_HDR_CAP,
  SKY_PASS_ORDER,
  SKY_SHADER_F16_WGSL,
  SKY_SHADER_WGSL,
  type SkyLightKindIndex,
  type SkyPassOptions,
  skyLightKindForRing,
  supersededBy,
};

export class SkyPass implements RenderPass {
  readonly name = 'sky';
  readonly order = SKY_PASS_ORDER;

  #reducedMotion: boolean;
  #cylinderSourcesEnabled = false;
  #initStartMs = 0;
  #pipelineReadyMs = 0;
  #firstFrameEmitted = false;
  #hasRealOverview = false;

  readonly #pipes = createSkyPipelineState();
  readonly #overview = createSkyOverviewState();
  readonly #uniforms = createSkyUniformState();

  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sky',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  constructor(opts: SkyPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** True when the active sky pipeline compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#pipes.usingF16;
  }

  /** Alias of `usingF16` matching the shared render-pass f16 diagnostic contract. */
  get lastUsedF16(): boolean {
    return this.#pipes.usingF16;
  }

  /** Bytes uploaded to the sky uniform buffer on the most recent `encode()` (`0` when deduplicated). */
  get lastUploadedBytes(): number {
    return this.#uniforms.lastUploadedBytes;
  }

  /** True when `prefers-reduced-motion` freezes sky time-driven drift and shimmer. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or disables `prefers-reduced-motion` sky time freeze cleanly. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /**
   * Reads the worker's render flags (called by the Renderer after mounting): `cylinder-light-sources`
   * lights closed cylinders from `RingSpec.lightSources` instead of the ring's light scheme.
   */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSourcesEnabled = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  /** True when `?flags=cylinder-light-sources` is on for this pass. */
  get cylinderLightSources(): boolean {
    return this.#cylinderSourcesEnabled;
  }

  /** Number of in-flight async background sky pipeline prewarm compilations currently pending. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pipes.pendingPrewarm.size;
  }

  /** Resolves once all currently in-flight background sky pipeline prewarm compilations have settled. */
  async waitForPendingPipelines(): Promise<void> {
    while (this.#pipes.pendingPrewarm.size > 0) {
      await Promise.allSettled(Array.from(this.#pipes.pendingPrewarm));
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#initStartMs = performance.now();
    this.#firstFrameEmitted = false;
    this.#hasRealOverview = false;
    resetSkyUniformState(this.#uniforms);
    await initSkyPipelineResources(
      this.#pipes,
      device,
      ring,
      () => this.#uploadOverviewData(generateStandInOverview(ring)),
      () => {
        this.#pipelineReadyMs = performance.now();
      },
      () => this.destroy(),
    );
  }

  setRing(ring: RingSpec): void {
    if (!this.#pipes.device) return;
    this.#hasRealOverview = false;
    // Generate a ring-seeded procedural stand-in immediately; worldgen-overview replaces it
    // via uploadOverview() once overview jobs finish.
    this.#uploadOverviewData(generateStandInOverview(ring));
  }

  /**
   * Uploads a whole OverviewData map or a row band `[rows[0], rows[1])` to the sky pass's
   * albedo (`rgba8unorm`, mipmapped) and heights (`r16float`) textures.
   */
  uploadOverview(data: OverviewData): void {
    if (this.#uploadOverviewData(data)) {
      this.#hasRealOverview = true;
    }
  }

  /**
   * Patches individual RGB overview texels (preserving alpha) via `1x1` `writeTexture` calls
   * and updates only their ancestor mip texels without rebuilding the full mip chain (#5202).
   * Returns `false` when the pass is not ready or the overview was horizontally downsampled,
   * allowing the caller to fall back to `uploadOverview(band)`.
   */
  patchOverview(patches: readonly OverviewTexelPatch[]): boolean {
    return patchSkyOverview(this.#overview, this.#pipes.device, patches);
  }

  #uploadOverviewData(data: OverviewData): boolean {
    return uploadSkyOverviewData(this.#overview, this.#pipes.device, data, () => {
      this.#pipes.bindGroup = null;
      this.#pipes.boundFrameUniforms = null;
    });
  }

  encode(ctx: FrameContext): void {
    const pipes = this.#pipes;
    const overview = this.#overview;
    const device = pipes.device;
    const layout = pipes.layout;
    const paramsBuffer = pipes.paramsBuffer;
    const sampler = pipes.sampler;
    const albedoView = overview.albedoView;
    const heightsView = overview.heightsView;
    if (
      !device ||
      !pipes.shaderModule ||
      !pipes.pipelineLayout ||
      !layout ||
      !paramsBuffer ||
      !sampler ||
      !albedoView ||
      !heightsView
    ) {
      return;
    }

    flushRetiredSkyTextures(overview);
    const ring = ctx.ring;
    const rawTimeS = ctx.timeS ?? ctx.view.timeS;
    if (
      !ring ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM) ||
      !Number.isFinite(rawTimeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h)
    ) {
      this.#uniforms.lastUploadedBytes = 0;
      return;
    }
    const timeS = this.#reducedMotion ? 0 : rawTimeS;

    if (!pipes.bindGroup || pipes.boundFrameUniforms !== ctx.frameUniforms) {
      pipes.bindGroup = device.createBindGroup({
        label: 'sky',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: albedoView },
          { binding: 3, resource: heightsView },
          { binding: 4, resource: sampler },
        ],
      });
      pipes.boundFrameUniforms = ctx.frameUniforms;
    }

    const frameMeta = packAndUploadSkyUniforms(
      this.#uniforms,
      device,
      paramsBuffer,
      ctx,
      timeS,
      this.#reducedMotion,
      this.#cylinderSourcesEnabled,
      overview.overviewWidth,
      overview.overviewHeight,
      overview.overviewMaxMip,
      this.name,
    );

    const hifiCtx = ctx as HifiFrameContext;
    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const effW =
      typeof targetW === 'number' && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const effH =
      typeof targetH === 'number' && Number.isFinite(targetH) && targetH >= 1
        ? targetH
        : ctx.height;

    let hasWall = frameMeta.baseHasWall;
    let hasPlates = frameMeta.baseHasPlates;
    if ((frameMeta.baseHasWall && !frameMeta.isCapped) || frameMeta.baseHasPlates) {
      const visMask = skyFrustumVisibilityMask(
        ctx.view.yaw,
        ctx.view.pitch,
        ctx.view.fovRad,
        effW,
        effH,
        frameMeta.camInside,
        frameMeta.isCapped,
        frameMeta.rc,
        frameMeta.cCyl,
        frameMeta.u0Norm,
        frameMeta.u0OverR,
        frameMeta.halfWOverR,
        frameMeta.wallOverR,
        frameMeta.platePOverR,
        frameMeta.starAlpha,
      );
      if (frameMeta.baseHasWall && !frameMeta.isCapped && (visMask & SKY_FRUSTUM_WALL_BIT) === 0) {
        hasWall = false;
      }
      if (frameMeta.baseHasPlates && (visMask & SKY_FRUSTUM_PLATES_BIT) === 0) {
        hasPlates = false;
      }
    }

    const pipeline = getSpecializedSkyPipeline(
      pipes,
      device,
      frameMeta.kindIdx,
      frameMeta.camInside,
      hasWall,
      frameMeta.hasAtmos,
      hasPlates,
      frameMeta.isCapped,
      frameMeta.cylMode,
    );
    // Coalesce into the open depth-attached TBDR pass (e.g. TerrainPass / opaque stack, #1219).
    const shared = hifiCtx.sharedColorPass;
    if (shared?.hasDepth) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, pipes.bindGroup);
      shared.encoder.draw(3);
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(pass, targetW, targetH, ctx.width, ctx.height);
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, pipes.bindGroup);
        pass.draw(3);
      } finally {
        try {
          pass?.end();
        } finally {
          const none = undefined as unknown as GPUTextureView;
          this.#color.view = none;
          this.#depth.view = none;
        }
      }
    }

    if (!this.#firstFrameEmitted) {
      this.#firstFrameEmitted = true;
      const nowMs = performance.now();
      obs.event('boot.sky_first_frame_ms', {
        ms: Math.round(nowMs),
        initMs: Math.round(nowMs - this.#initStartMs),
        pipelineMs: Math.round(this.#pipelineReadyMs - this.#initStartMs),
        lightKind: frameMeta.kindIdx,
        overviewReady: this.#hasRealOverview,
      });
    }
  }

  destroy(): void {
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#firstFrameEmitted = false;
    this.#hasRealOverview = false;
    resetSkyUniformState(this.#uniforms);
    destroySkyPipelineResources(this.#pipes);
    destroySkyOverviewResources(this.#overview);
  }
}

export function createSkyPass(opts?: SkyPassOptions): SkyPass {
  return new SkyPass(opts);
}

const factory: RenderPassFactory = () => createSkyPass();
export default factory;
