// Instanced procedural fauna render pass (`?flags=fauna`, order 250, #1304).
// Auto-discovered by `packages/render/src/frame/passes.ts`. Coalesces directly into
// `ctx.sharedColorPass` (before `sceneCopy`) when available, receives CSM shadows (`@group(1)`)
// and GTAO ambient occlusion (`@group(2)`), and allocates zero objects per frame in `encode()`.
import type { FrameContext, RenderPass, RenderPassFactory, RingPos, RingSpec } from '@arcward/core';
import type { AmbientResources } from '../ambient/resources.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import { createFaunaPackScratch } from './batch.ts';
import {
  createFaunaDrawContext,
  createModularFaunaDrawScratch,
  resetFaunaDrawContext,
} from './modular/draw.ts';
import { ModularFaunaAtlas, type ModularFaunaAtlasStats } from './modular-atlas.ts';
import {
  applyPendingOverridesAndSkins,
  disposeFaunaInitResources,
  disposeFaunaOverrideBuffers,
  encodeFaunaDrawCalls,
  type FaunaSpeciesSyncState,
  initializeFaunaGpuResources,
  resetFaunaSpeciesSyncState,
  syncAndBindFaunaFrame,
  syncModularFaunaAtlasState,
  uploadFaunaPlanOverrideBuffers,
} from './pass-resources.ts';
import {
  buildFaunaShaderWgsl,
  computeFaunaHorizontalFrustum,
  FAUNA_CONTACT_SHADOW_DIST_M,
  FAUNA_CONTACT_SHADOW_PLANS,
  FAUNA_SHADER_F16_WGSL,
  FAUNA_SHADER_WGSL,
  type FaunaPassOptions,
  type FaunaPlanOverrideMesh,
  flag,
  hasValidFaunaFrameCtx,
  packFaunaVisibleInstances,
  type UploadedPlanOverride,
} from './pass-shared.ts';
import type { FaunaSkinLibrary, FaunaSkinUploadInput } from './skins.ts';
import {
  FAUNA_DRAW_DISTANCE_M,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_PASS_ORDER,
  FAUNA_PLAN_COUNT,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaPassStats,
  type FaunaRenderBatch,
  MAX_VISIBLE_FAUNA,
} from './types.ts';

export {
  buildFaunaShaderWgsl,
  FAUNA_CONTACT_SHADOW_DIST_M,
  FAUNA_CONTACT_SHADOW_PLANS,
  FAUNA_SHADER_F16_WGSL,
  FAUNA_SHADER_WGSL,
  type FaunaPassOptions,
  type FaunaPlanOverrideMesh,
  flag,
};

export class FaunaPass implements RenderPass {
  readonly name = 'fauna';
  readonly order = FAUNA_PASS_ORDER;

  readonly stats: FaunaPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #farPipeline: GPURenderPipeline | null = null;
  #shadowPipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #prepassFar: GPURenderPipeline | null = null;
  #equalPipeline: GPURenderPipeline | null = null;
  #equalFar: GPURenderPipeline | null = null;
  #depthEncoder: GPUCommandEncoder | null = null;
  #depthSeq = -1;
  #depthVisible = 0;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #meshRanges: readonly FaunaMeshRange[] = [];
  #lodRanges: readonly (readonly FaunaMeshRange[])[] = [];
  readonly #pendingOverrides = new Map<number, FaunaPlanOverrideMesh>();
  readonly #gpuOverrides = new Map<number, UploadedPlanOverride>();
  readonly #pendingSkins = new Map<number, FaunaSkinUploadInput>();

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #skins: FaunaSkinLibrary | null = null;
  #modularAtlas: ModularFaunaAtlas | null = null;
  #modularDisabled = false;
  readonly #speciesSync: FaunaSpeciesSyncState = {
    ringKey: null,
    speciesRef: null,
    speciesLen: -1,
  };
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #batch: FaunaRenderBatch | null = null;
  #reducedMotion = false;
  #usingF16 = false;
  #drawDistanceM = FAUNA_DRAW_DISTANCE_M;
  #forcedLod: FaunaLodLevel | null = null;
  #isolate = false;
  #contactShadowsEnabled = true;

  // Pre-allocated CPU scratch (zero heap allocations in encode()).
  readonly #scratch = createFaunaPackScratch(MAX_VISIBLE_FAUNA);
  readonly #modularScratch = createModularFaunaDrawScratch(MAX_VISIBLE_FAUNA);
  readonly #drawCtx = createFaunaDrawContext(this.#gpuOverrides);
  readonly #instanceU32 = new Uint32Array(this.#scratch.lodInstances.buffer);
  readonly #uploadedInstanceU32 = new Uint32Array(MAX_VISIBLE_FAUNA * FAUNA_INSTANCE_FLOATS);
  #uploadedInstanceCount = -1;
  readonly #paramsData = new Float32Array(4);
  readonly #syncOut = new Int32Array(3);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #frustum = { fwdS: 1, fwdU: 0, tanHalfFovX: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts?: FaunaPassOptions) {
    this.#reducedMotion = opts?.reducedMotion === true;
    this.#modularDisabled = opts?.modularFauna === false;
    this.#passDesc = {
      label: 'fauna',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active GPU pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when `prefers-reduced-motion` freezes fauna locomotion and bioluminescent pulse. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Profiling only: keep downstream draws (notably sky) out of gpu.fauna. */
  setIsolatedTiming(enabled: boolean): void {
    this.#isolate = enabled;
  }

  /** True when per-species modular `MorphologyGenome` assembly is enabled (`?flags=no-modular-fauna` disables it). */
  get modularFaunaEnabled(): boolean {
    return !this.#modularDisabled;
  }

  /** Toggles `?flags=no-modular-fauna` fallback mode cleanly at runtime. */
  setModularFaunaEnabled(enabled: boolean): void {
    const disabled = !enabled;
    if (this.#modularDisabled === disabled) return;
    this.#modularDisabled = disabled;
    this.#modularAtlas?.setDisabledByFlag(disabled);
    resetFaunaSpeciesSyncState(this.#speciesSync);
  }

  /** Returns live `ModularFaunaAtlas` telemetry counters (`null` before `init()`). */
  get modularAtlasStats(): ModularFaunaAtlasStats | null {
    return this.#modularAtlas?.stats() ?? null;
  }

  /** Supplies the active creature SoA batch rendered by `FaunaPass` (`null` resets to 0 draws). */
  setFaunaBatch(batch: FaunaRenderBatch | null): void {
    this.#batch = batch;
    if (batch && this.#modularAtlas && !this.#destroyed) {
      syncModularFaunaAtlasState(
        this.#modularAtlas,
        this.#modularDisabled,
        batch,
        this.#speciesSync,
      );
    }
  }

  /** Returns the currently bound batch (mostly for diagnostics/tests). */
  getFaunaBatch(): FaunaRenderBatch | null {
    return this.#batch;
  }

  /** Enables/disables skeletal-free locomotion cycles (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  /** Sets optional draw-distance override (`[50, FAUNA_DRAW_DISTANCE_M * 2]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM) && distM >= 50) {
      this.#drawDistanceM = Math.min(FAUNA_DRAW_DISTANCE_M * 2, distM);
    }
  }

  /** Optional LOD override (`0 | 1 | 2`, or `null` for automatic distance selection: `<35 m / 35–90 m / >90 m`). */
  setForcedLod(lod: FaunaLodLevel | null): void {
    this.#forcedLod = lod === 0 || lod === 1 || lod === 2 ? lod : null;
  }

  /** Alias for `setForcedLod`, matching `packages/render/workbench/fauna.ts` (`#5227`). */
  setLodOverride(lod: FaunaLodLevel | null): void {
    this.setForcedLod(lod);
  }

  get forcedLod(): FaunaLodLevel | null {
    return this.#forcedLod;
  }

  /** Toggles grounded contact shadow / ground AO discs beneath grounded & low-hovering fauna. */
  setContactShadowsEnabled(enabled: boolean): void {
    this.#contactShadowsEnabled = Boolean(enabled);
  }

  get contactShadowsEnabled(): boolean {
    return this.#contactShadowsEnabled;
  }

  /** True when the active GPU supports `bc5-rg-unorm` fauna UV detail skins. */
  get supportsBc5Skins(): boolean {
    return this.#skins?.supportsBc5 === true;
  }

  /** Uploads or clears a colour-free UV skin pair for `planId` (`0..4`, safe before/after `init`). */
  async setPlanSkin(planId: number, skin: FaunaSkinUploadInput | null): Promise<boolean> {
    if (!Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT) return false;
    if (!skin) {
      this.#pendingSkins.delete(planId);
      this.#skins?.clearPlanSkin(planId);
      return true;
    }
    this.#pendingSkins.set(planId, skin);
    if (this.#skins && !this.#destroyed) {
      return this.#skins.uploadPlanSkin(planId, skin);
    }
    return false;
  }

  /**
   * Registers or clears a runtime `.glb` mesh override (`#5230`) for `planId` (`0..4`).
   * Safe to call before or after `init()`; `null` restores the procedural v2 mesh cleanly.
   */
  setPlanOverride(planId: number, override: FaunaPlanOverrideMesh | null): void {
    if (!Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT) return;
    disposeFaunaOverrideBuffers(this.#gpuOverrides, planId);
    if (!override) {
      this.#pendingOverrides.delete(planId);
      return;
    }
    this.#pendingOverrides.set(planId, override);
    if (this.#device && !this.#destroyed) {
      uploadFaunaPlanOverrideBuffers(this.#device, planId, override, this.#gpuOverrides);
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    try {
      const initRes = await initializeFaunaGpuResources(
        device,
        () => this.#destroyed || token !== this.#initToken,
      );
      if (!initRes) return;

      const { layout, compiled, hasF16, buffers, shadows, ambient, skins } = initRes;
      this.#device = device;
      this.#usingF16 = hasF16;
      this.#pipeline = compiled.body;
      this.#farPipeline = compiled.far;
      this.#shadowPipeline = compiled.shadow;
      this.#prepassPipeline = compiled.depth;
      this.#prepassFar = compiled.depthFar;
      this.#equalPipeline = compiled.equal;
      this.#equalFar = compiled.equalFar;
      this.#layout = layout;
      this.#vertexBuffer = buffers.vertexBuffer;
      this.#indexBuffer = buffers.indexBuffer;
      this.#instanceBuffer = buffers.instanceBuffer;
      this.#paramsBuffer = buffers.paramsBuffer;
      this.#meshRanges = buffers.meshRanges;
      this.#lodRanges = buffers.lodRanges;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#skins = skins;
      this.#modularAtlas = new ModularFaunaAtlas(device, {
        disabledByFlag: this.#modularDisabled,
      });
      resetFaunaSpeciesSyncState(this.#speciesSync);
      applyPendingOverridesAndSkins(
        device,
        this.#pendingOverrides,
        this.#gpuOverrides,
        this.#pendingSkins,
        skins,
      );
      if (this.#batch) {
        syncModularFaunaAtlasState(
          this.#modularAtlas,
          this.#modularDisabled,
          this.#batch,
          this.#speciesSync,
        );
      }
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
      this.#uploadedInstanceCount = -1;
      this.stats.lastUploadedBytes = 0;
    } catch (err) {
      if (token === this.#initToken) {
        this.#destroyed = true;
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring && this.#ring !== ring) {
      this.#modularAtlas?.clearSlots();
      resetFaunaSpeciesSyncState(this.#speciesSync);
    }
    this.#ring = ring;
  }

  #prepare(ctx: FrameContext): number {
    this.stats.lastUploadedBytes = 0;

    const ring = this.#ring ?? ctx.ring;
    const batch = this.#batch;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !this.#skins ||
      !ring ||
      !hasValidFaunaFrameCtx(ctx, ring, batch)
    ) {
      return 0;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    syncModularFaunaAtlasState(this.#modularAtlas, this.#modularDisabled, batch, this.#speciesSync);
    const frustum = computeFaunaHorizontalFrustum(ctx, this.#frustum);
    const visible = packFaunaVisibleInstances(
      batch,
      this.#modularAtlas,
      this.#camPos,
      ctx.view.yaw,
      ring,
      this.#drawDistanceM,
      this.#forcedLod,
      frustum,
      this.#modularScratch,
      this.#scratch,
    );
    if (visible <= 0) return 0;

    const bindGroup = syncAndBindFaunaFrame(
      this.#device,
      this.#layout,
      ctx,
      batch,
      this.#scratch,
      this.#instanceU32,
      this.#uploadedInstanceU32,
      this.#uploadedInstanceCount,
      this.#instanceBuffer,
      this.#paramsData,
      this.#paramsBuffer,
      this.#drawDistanceM,
      this.#reducedMotion,
      visible,
      this.#bindGroup,
      this.#boundFrameUniforms,
      this.#syncOut,
    );
    this.#uploadedInstanceCount = this.#syncOut[0] ?? this.#uploadedInstanceCount;
    this.stats.lastUploadedBytes = this.#syncOut[1] ?? 0;
    if (this.#syncOut[2] === 1) {
      this.#bindGroup = bindGroup;
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    return visible;
  }

  // Discard-free opaque hook. Keep the exact same instance order, animation
  // uniforms and vertex specialization for the subsequent depth-equal draw.
  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#depthEncoder = null;
    if (this.#isolate || !this.#prepassPipeline || !this.#prepassFar) return;
    const visible = this.#prepare(ctx);
    if (visible && this.#bindGroup) {
      pass.setBindGroup(0, this.#bindGroup);
      this.#draw(pass, this.#prepassPipeline, this.#prepassFar, false);
    }
    this.#depthEncoder = ctx.encoder;
    this.#depthSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
    this.#depthVisible = visible;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    if (!ctx || !this.#shadows || !this.#ambient || !this.#skins) {
      this.stats.lastUploadedBytes = 0;
      return;
    }
    const hifiCtx = ctx as HifiFrameContext;
    const equal =
      hifiCtx.prepassRan === true &&
      this.#depthEncoder === ctx.encoder &&
      this.#depthSeq === (hifiCtx.frameSeq ?? -1);
    this.#depthEncoder = null;
    if (!equal) this.stats.lastUploadedBytes = 0;
    const shared = hifiCtx.sharedColorPass;
    const readOnly = shared?.hasReadOnlyDepth ?? hifiCtx.prepassRan;
    const coalesced = Boolean(
      !this.#isolate && shared?.hasDepth && shared.encoder && (equal || !readOnly),
    );
    if (
      !coalesced &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    )
      return;
    const visible = equal ? this.#depthVisible : this.#prepare(ctx);
    if (!visible || !this.#bindGroup) return;
    const targets = hifiCtx.targets;
    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      this.#skins.flushRetired();
      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setBindGroup(3, this.#skins.bindGroup);

      draws = this.#draw(
        pass,
        equal ? this.#equalPipeline : this.#pipeline,
        equal ? this.#equalFar : this.#farPipeline,
        this.#contactShadowsEnabled,
      );
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    // The coalescer defers end() until the next command-encoder operation.
    // Force that boundary only in diagnostic runs: splitting in production
    // would add a full HDR/depth store and reload on tile GPUs.
    if (this.#isolate) ctx.encoder.insertDebugMarker('fauna-isolate:end');
    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = draws;
    this.stats.lastCoalesced = coalesced;
  }

  #draw(
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline | null,
    far: GPURenderPipeline | null,
    contacts: boolean,
  ): number {
    return encodeFaunaDrawCalls(
      this.#drawCtx,
      pass,
      pipeline,
      far,
      this.#shadowPipeline,
      contacts,
      this.#forcedLod,
      this.#vertexBuffer,
      this.#indexBuffer,
      this.#meshRanges,
      this.#lodRanges,
      this.#modularAtlas,
      this.#modularScratch,
      this.#scratch,
    );
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#device = null;
    this.#depthEncoder = null;
    this.#prepassPipeline = null;
    this.#prepassFar = null;
    this.#equalPipeline = null;
    this.#equalFar = null;
    this.#pipeline = null;
    this.#farPipeline = null;
    this.#shadowPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#meshRanges = [];
    this.#lodRanges = [];

    disposeFaunaOverrideBuffers(this.#gpuOverrides);
    disposeFaunaInitResources(
      this.#vertexBuffer,
      this.#indexBuffer,
      this.#instanceBuffer,
      this.#paramsBuffer,
      this.#shadows,
      this.#ambient,
      this.#skins,
      this.#modularAtlas,
    );
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#skins = null;
    this.#modularAtlas = null;
    resetFaunaSpeciesSyncState(this.#speciesSync);
    resetFaunaDrawContext(this.#drawCtx);
    this.#uploadedInstanceCount = -1;
    this.stats.lastUploadedBytes = 0;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new FaunaPass();
export default factory;
