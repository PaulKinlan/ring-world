// Instanced modular structures (`?flags=building`, order 212, #1366).
import type { FrameContext, RenderPass, RenderPassFactory, RingPos, RingSpec } from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import { AuthoredVisibility } from '../frame/authored-visibility.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { createBuildingPackScratch, packBuildingBatchInto } from './batch.ts';
import {
  allocateBuildingGpuBuffers,
  type BuildingGpuBuffers,
  compileBuildingMainPipelineWithFallback,
  computeBuildingSpecKey,
  createBuildingBindGroup,
  createBuildingBindGroupLayout,
  encodeBuildingDraws,
  launchAsyncBuildingPipeline,
  normalizeBuildingBatchInput,
  releaseBuildingGpuResources,
  sumBuildingVisibleParts,
  syncBuildingFrameBuffers,
} from './pass-resources.ts';
import {
  BUILDING_HDR_CAP,
  BUILDING_SHADER_F16_WGSL,
  BUILDING_SHADER_WGSL,
  type BuildingPassOptions,
  buildBuildingGhostPipelineDesc,
  buildBuildingShaderWgsl,
  buildBuildingSpecPipelineDesc,
  DEFAULT_SPEC_KEY,
  flag,
  hasValidBuildingEncodeContext,
  SPEC_SLOT_COUNT,
} from './pass-shared.ts';
import {
  BUILDING_DRAW_DISTANCE_M,
  BUILDING_INSTANCE_FLOATS,
  BUILDING_PASS_ORDER,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  type BuildingMeshRange,
  type BuildingPassStats,
  type BuildingPreviewMode,
  type BuildingRenderBatch,
  type BuildingStateSnapshotLike,
  MAX_VISIBLE_BUILDINGS,
} from './types.ts';

export {
  BUILDING_HDR_CAP,
  BUILDING_PREVIEW_BLOCKED,
  BUILDING_PREVIEW_NONE,
  BUILDING_PREVIEW_PLACED,
  BUILDING_PREVIEW_VALID,
  BUILDING_SHADER_F16_WGSL,
  BUILDING_SHADER_WGSL,
  type BuildingPassOptions,
  type BuildingPreviewMode,
  buildBuildingShaderWgsl,
  flag,
};

export class BuildingPass implements RenderPass {
  readonly name = 'building';
  readonly authoredVisibility = new AuthoredVisibility();
  readonly order = BUILDING_PASS_ORDER;

  readonly stats: BuildingPassStats = {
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
  #shaderModule: GPUShaderModule | null = null;
  #pipeLayout: GPUPipelineLayout | null = null;
  #specPipes: Array<GPURenderPipeline | null> = new Array<GPURenderPipeline | null>(
    SPEC_SLOT_COUNT,
  ).fill(null);
  #specPending = new Uint8Array(SPEC_SLOT_COUNT);
  #ghostPipeline: GPURenderPipeline | null = null;
  #ghostLargeRing = false;
  #ghostPending = false;
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #supportsAsyncPipeline = false;
  #usingF16 = false;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #meshRanges: readonly BuildingMeshRange[] = [];

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #batch: BuildingRenderBatch | null = null;
  #reducedMotion = false;
  #drawDistanceM = BUILDING_DRAW_DISTANCE_M;

  constructor(opts: BuildingPassOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
    if (opts.drawDistanceM !== undefined) {
      this.setDrawDistance(opts.drawDistanceM);
    }
  }

  readonly #scratch = createBuildingPackScratch(MAX_VISIBLE_BUILDINGS);
  readonly #instanceWords = new Uint32Array(
    this.#scratch.instanceData.buffer,
    this.#scratch.instanceData.byteOffset,
    this.#scratch.instanceData.length,
  );
  readonly #uploadedInstanceWords = new Uint32Array(
    MAX_VISIBLE_BUILDINGS * BUILDING_INSTANCE_FLOATS,
  );
  #uploadedInstanceWordCount = -1;
  readonly #paramsData = new Float32Array(4);
  readonly #syncOut = new Int32Array(2);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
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
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'building',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  /** Feeds a zero-copy `BuildingRenderBatch` or `sim-building` `BuildingStateSnapshot` cleanly. */
  setBuildingBatch(batch: BuildingRenderBatch | BuildingStateSnapshotLike | null): void {
    this.#batch = normalizeBuildingBatchInput(batch);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDrawDistance(distM: number): void {
    if (!Number.isFinite(distM)) return;
    this.#drawDistanceM = Math.max(60, Math.min(800, distM));
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of in-flight asynchronous specialized building pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /** Waits for any in-flight specialized building pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;

    let gpuBuffers: BuildingGpuBuffers | null = null;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;

    try {
      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);

      const layout = createBuildingBindGroupLayout(device);
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const pipeLayout = device.createPipelineLayout({
        label: 'building',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout],
      });
      const { mod, pipeline, usingF16 } = await compileBuildingMainPipelineWithFallback(
        device,
        pipeLayout,
        wantsF16,
        () => this.#initToken !== token || this.#destroyed,
      );

      if (this.#initToken !== token || this.#destroyed) {
        shadows.release();
        ambient.release();
        return;
      }

      gpuBuffers = allocateBuildingGpuBuffers(device);
      if (this.#initToken !== token || this.#destroyed) {
        releaseBuildingGpuResources(
          gpuBuffers.vertexBuffer,
          gpuBuffers.indexBuffer,
          gpuBuffers.instanceBuffer,
          gpuBuffers.paramsBuffer,
          shadows,
          ambient,
        );
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#shaderModule = mod;
      this.#pipeLayout = pipeLayout;
      this.#pipeline = pipeline;
      this.#specPipes.fill(null);
      this.#specPending.fill(0);
      this.#ghostPipeline = null;
      this.#ghostLargeRing = false;
      this.#ghostPending = false;
      this.#specPipes[DEFAULT_SPEC_KEY] = pipeline;
      this.#supportsAsyncPipeline = typeof device.createRenderPipelineAsync === 'function';
      this.#usingF16 = usingF16;
      this.#vertexBuffer = gpuBuffers.vertexBuffer;
      this.#indexBuffer = gpuBuffers.indexBuffer;
      this.#instanceBuffer = gpuBuffers.instanceBuffer;
      this.#paramsBuffer = gpuBuffers.paramsBuffer;
      this.#meshRanges = gpuBuffers.meshRanges;
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
      this.#uploadedInstanceWordCount = -1;
      this.stats.lastUploadedBytes = 0;
    } catch (err) {
      releaseBuildingGpuResources(
        gpuBuffers?.vertexBuffer,
        gpuBuffers?.indexBuffer,
        gpuBuffers?.instanceBuffer,
        gpuBuffers?.paramsBuffer,
        shadows,
        ambient,
      );
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  #ensureBindGroup(
    device: GPUDevice,
    layout: GPUBindGroupLayout,
    frameUniforms: GPUBuffer,
  ): GPUBindGroup | null {
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    if (!this.#paramsBuffer || !this.#instanceBuffer) return null;
    this.#bindGroup = createBuildingBindGroup(
      device,
      layout,
      frameUniforms,
      this.#paramsBuffer,
      this.#instanceBuffer,
    );
    this.#boundFrameUniforms = frameUniforms;
    this.stats.lastBindGroupRebuilds++;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastUploadedBytes = 0;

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
      !this.#ring ||
      !this.#batch ||
      this.#batch.count <= 0 ||
      !hasValidBuildingEncodeContext(ctx)
    ) {
      return;
    }

    const hifi = ctx as HifiFrameContext;
    // BuildingPass writes depth (depthWriteEnabled: true) and does not run in PrepassPass, so
    // it must not coalesce into TerrainPass's depthReadOnly sharedColorPass when prepassRan is
    // true (WebGPU validation error). Writable non-prepass depth passes still coalesce (#1463).
    const shared =
      !hifi.prepassRan && hifi.sharedColorPass?.hasDepth && hifi.sharedColorPass.encoder
        ? hifi.sharedColorPass
        : undefined;
    if (
      !shared &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    ) {
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    const visible = packBuildingBatchInto(
      this.#batch,
      this.#camPos,
      this.#ring.circumferenceM,
      this.#scratch,
      this.#drawDistanceM,
      this.#ring,
      this.authoredVisibility.onlyLocal,
    );
    if (visible <= 0) return;

    const bg = this.#ensureBindGroup(this.#device, this.#layout, ctx.frameUniforms);
    if (!bg) return;

    syncBuildingFrameBuffers(
      this.#device,
      this.#scratch,
      this.#instanceWords,
      this.#uploadedInstanceWords,
      this.#uploadedInstanceWordCount,
      visible,
      this.#instanceBuffer,
      this.#paramsData,
      this.#paramsBuffer,
      this.#drawDistanceM,
      this.#reducedMotion,
      this.#syncOut,
    );
    this.#uploadedInstanceWordCount = this.#syncOut[0] ?? this.#uploadedInstanceWordCount;
    this.stats.lastUploadedBytes = this.#syncOut[1] ?? 0;

    this.#shadows.flush();
    sumBuildingVisibleParts(this.#scratch, this.#syncOut);
    const solidVisible = this.#syncOut[0] ?? 0;
    const ghostVisible = this.#syncOut[1] ?? 0;
    const activePipeline =
      solidVisible > 0 ? this.#resolvePipeline(solidVisible, this.#pipeline) : this.#pipeline;
    const ghostPipeline = ghostVisible > 0 ? this.#ensureGhostPipeline() : null;

    let pass: GPURenderPassEncoder | null = null;
    let drawCalls = 0;
    try {
      if (shared) {
        pass = shared.encoder;
        this.stats.lastCoalesced = true;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      pass.setBindGroup(0, bg);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setVertexBuffer(0, this.#vertexBuffer);
      pass.setIndexBuffer(this.#indexBuffer, 'uint16');

      drawCalls = encodeBuildingDraws(
        pass,
        this.#meshRanges,
        this.#scratch,
        solidVisible,
        activePipeline,
        ghostVisible,
        ghostPipeline,
        this.#pipeline,
      );
    } finally {
      if (!shared) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = drawCalls;
  }

  #resolvePipeline(visible: number, fallback: GPURenderPipeline): GPURenderPipeline {
    const batch = this.#batch;
    const ambient = this.#ambient;
    const ring = this.#ring;
    if (!batch || !ambient || !ring) return fallback;

    const specKey = computeBuildingSpecKey(
      batch,
      ambient,
      ring,
      this.#drawDistanceM,
      this.#scratch,
      visible,
    );
    const cached = this.#specPipes[specKey];
    if (cached) return cached;
    if (this.#supportsAsyncPipeline && this.#specPending[specKey] === 0) {
      this.#warmSpecPipeline(
        specKey,
        (specKey & 1) !== 0,
        (specKey & 2) !== 0,
        (specKey & 4) !== 0,
        (specKey & 8) !== 0,
        (specKey & 16) !== 0,
        (specKey & 32) !== 0,
      );
    }
    return fallback;
  }

  #warmSpecPipeline(
    specKey: number,
    hasAmbient: boolean,
    hasWeathering: boolean,
    hasBeacon: boolean,
    hasPitch: boolean,
    uniformScale: boolean,
    largeRing: boolean,
  ): void {
    const device = this.#device;
    const mod = this.#shaderModule;
    const pipeLayout = this.#pipeLayout;
    if (!device || !mod || !pipeLayout || typeof device.createRenderPipelineAsync !== 'function') {
      return;
    }

    this.#specPending[specKey] = 1;
    const token = this.#initToken;
    const desc = buildBuildingSpecPipelineDesc(
      pipeLayout,
      mod,
      specKey,
      hasAmbient,
      hasWeathering,
      hasBeacon,
      hasPitch,
      uniformScale,
      largeRing,
    );
    launchAsyncBuildingPipeline(
      device,
      desc,
      this.#pendingSpecPromises,
      () => this.#destroyed || this.#initToken !== token,
      (pipe) => {
        this.#specPipes[specKey] = pipe;
      },
    );
  }

  #ensureGhostPipeline(): GPURenderPipeline | null {
    const device = this.#device;
    const mod = this.#shaderModule;
    const pipeLayout = this.#pipeLayout;
    const ring = this.#ring;
    if (!device || !mod || !pipeLayout || !ring || this.#destroyed) return null;
    const largeRing = ring.radiusM >= 1e6 && this.#drawDistanceM <= 1000;
    if (this.#ghostPipeline && this.#ghostLargeRing === largeRing) {
      return this.#ghostPipeline;
    }

    const desc = buildBuildingGhostPipelineDesc(pipeLayout, mod, largeRing);

    if (typeof device.createRenderPipeline === 'function') {
      try {
        const pipe = device.createRenderPipeline(desc);
        this.#ghostPipeline = pipe;
        this.#ghostLargeRing = largeRing;
        return pipe;
      } catch {
        return null;
      }
    }

    if (!this.#ghostPending && typeof device.createRenderPipelineAsync === 'function') {
      this.#ghostPending = true;
      const token = this.#initToken;
      launchAsyncBuildingPipeline(
        device,
        desc,
        this.#pendingSpecPromises,
        () => this.#destroyed || this.#initToken !== token,
        (pipe) => {
          this.#ghostPipeline = pipe;
          this.#ghostLargeRing = largeRing;
        },
        () => {
          this.#ghostPending = false;
        },
      );
    }
    return this.#ghostPipeline;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#ghostPipeline = null;
    this.#ghostLargeRing = false;
    this.#ghostPending = false;
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    releaseBuildingGpuResources(
      this.#vertexBuffer,
      this.#indexBuffer,
      this.#instanceBuffer,
      this.#paramsBuffer,
      this.#shadows,
      this.#ambient,
    );
    this.#paramsData.fill(Number.NaN);
    this.#uploadedInstanceWordCount = -1;
    this.stats.lastUploadedBytes = 0;
    this.#vertexBuffer = null;
    this.#indexBuffer = null;
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#shadows = null;
    this.#ambient = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#shaderModule = null;
    this.#pipeLayout = null;
    this.#specPipes.fill(null);
    this.#specPending.fill(0);
    this.#supportsAsyncPipeline = false;
    this.#usingF16 = false;
    this.#layout = null;
    this.#device = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createBuildingPass(opts?: BuildingPassOptions): BuildingPass {
  return new BuildingPass(opts);
}

const factory: RenderPassFactory = () => new BuildingPass();

export default factory;
