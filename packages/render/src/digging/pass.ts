// Auto-discovered WebGPU render pass for M2 smooth edited terrain-volume chunks
// (`docs/tasks/m2-digging-mesh.md`, gated strictly behind `?flags=digging`).
import type { FrameContext, RenderPassFactory, RingPos, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import {
  collectDiggingActiveCutouts,
  type DiggingActiveCutout,
  diggingOneillBandPairCount,
  isDiggingPosInOneillWindow,
  safeDiggingDeltaS,
  wrapDiggingAbsS,
} from './cutouts.ts';
import {
  createDiggingGpuState,
  ensureDiggingBindGroup,
  initDiggingGpuResources,
  recordDiggingDraws,
  releaseDiggingGpuState,
  selectDiggingLitPipeline,
  selectDiggingPrepassPipeline,
  waitForDiggingPendingPipelines,
} from './pass-pipelines.ts';
import {
  clearDiggingQueueChunks,
  createDiggingQueueState,
  enqueueDiggingDensity,
  enqueueDiggingMesh,
  prepareDiggingFrame,
  removeDiggingChunk,
} from './pass-prepare.ts';
import {
  buildDiggingShaderWgsl,
  DEFAULT_MAX_CHUNKS,
  DEFAULT_MAX_INDEX_BYTES,
  DEFAULT_MAX_VERTEX_BYTES,
  DIGGING_HDR_CAP,
  DIGGING_PASS_ORDER,
  DIGGING_SHADER_F16_WGSL,
  DIGGING_SHADER_WGSL,
  type DiggingPassOptions,
  type DiggingPassStats,
  flag,
  safeDestroy,
} from './pass-shared.ts';
import {
  type DensityChunkView,
  DIG_MAX_UPLOADS_PER_FRAME,
  DIG_UPLOAD_SLICE_MS,
  DIG_VERTEX_STRIDE_BYTES,
  type DigChunkMesh,
} from './types.ts';

export {
  buildDiggingShaderWgsl,
  DIGGING_HDR_CAP,
  DIGGING_PASS_ORDER,
  DIGGING_SHADER_F16_WGSL,
  DIGGING_SHADER_WGSL,
  type DiggingActiveCutout,
  type DiggingPassOptions,
  type DiggingPassStats,
  diggingOneillBandPairCount,
  flag,
  isDiggingPosInOneillWindow,
  safeDiggingDeltaS,
  wrapDiggingAbsS,
};

export class DiggingPass implements FrameHookPass {
  readonly name = 'digging';
  readonly order = DIGGING_PASS_ORDER;
  readonly prepassKind = 'opaque' as const;

  readonly #maxVertexBytes: number;
  readonly #maxIndexBytes: number;
  readonly #gpu = createDiggingGpuState();
  readonly #queue;
  #reducedMotion = false;
  #debugSeamOverlay = false;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthWriteAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthEqualAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #litWriteDesc: GPURenderPassDescriptor = {
    label: 'digging.lit',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthWriteAttachment,
  };
  readonly #litEqualDesc: GPURenderPassDescriptor = {
    label: 'digging.litEqual',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthEqualAttachment,
  };

  constructor(options: DiggingPassOptions = {}) {
    const rawMaxChunks = options.maxChunks ?? DEFAULT_MAX_CHUNKS;
    const maxChunks =
      Number.isInteger(rawMaxChunks) && rawMaxChunks > 0 ? rawMaxChunks : DEFAULT_MAX_CHUNKS;
    const rawVert = options.maxVertexBytes ?? DEFAULT_MAX_VERTEX_BYTES;
    this.#maxVertexBytes =
      Number.isInteger(rawVert) && rawVert > 0 && rawVert % DIG_VERTEX_STRIDE_BYTES === 0
        ? rawVert
        : DEFAULT_MAX_VERTEX_BYTES;
    const rawIdx = options.maxIndexBytes ?? DEFAULT_MAX_INDEX_BYTES;
    this.#maxIndexBytes =
      Number.isInteger(rawIdx) && rawIdx > 0 && rawIdx % 4 === 0 ? rawIdx : DEFAULT_MAX_INDEX_BYTES;
    const rawUploads = options.maxUploadsPerFrame ?? DIG_MAX_UPLOADS_PER_FRAME;
    const maxUploadsPerFrame =
      Number.isFinite(rawUploads) && rawUploads >= 1
        ? Math.floor(rawUploads)
        : DIG_MAX_UPLOADS_PER_FRAME;
    const rawSlice = options.uploadSliceMs ?? DIG_UPLOAD_SLICE_MS;
    const uploadSliceMs =
      Number.isFinite(rawSlice) && rawSlice >= 0 ? rawSlice : DIG_UPLOAD_SLICE_MS;
    this.#reducedMotion = options.reducedMotion === true;
    this.#queue = createDiggingQueueState(maxChunks, maxUploadsPerFrame, uploadSliceMs);
  }

  /** Whether the active GPU shader compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#gpu.usingF16;
  }

  /** Number of in-flight async specialized pipeline compilations. */
  get pendingSpecializedPipelineCount(): number {
    return this.#gpu.pendingSpecPromises.size;
  }

  /** Pass-level `prefers-reduced-motion` toggle (excavation geometry is static & bit-exact frozen). */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Updates pass-level `prefers-reduced-motion` state. */
  setReducedMotion(enabled: boolean): void {
    this.#reducedMotion = enabled === true;
  }

  /** Waits for any in-flight specialized prepass/lit pipeline compilations to settle cleanly. */
  async waitForPendingPipelines(): Promise<void> {
    await waitForDiggingPendingPipelines(this.#gpu);
  }

  get stats(): DiggingPassStats {
    return {
      residentChunks: this.#queue.resident.size,
      pendingUploads: this.#queue.pending.size,
      drawnChunks: this.#queue.drawCount,
      excludedOptionB: this.#queue.excludedOptionB,
      lastFrameUploads: this.#queue.lastFrameUploads,
      lastUploadedBytes: this.#queue.lastUploadedBytes,
      totalUploads: this.#queue.totalUploads,
      droppedCapacity: this.#queue.droppedCapacity,
      usingF16: this.#gpu.usingF16,
      pool: this.#gpu.pool ? this.#gpu.pool.stats() : null,
    };
  }

  /** Queues a pre-meshed edited chunk for bounded GPU upload (replaces any earlier queued entry for `key`). */
  enqueueChunk(key: string, origin: RingPos, mesh: DigChunkMesh): void {
    enqueueDiggingMesh(this.#queue, key, origin, mesh);
  }

  /** Queues a padded density chunk to be meshed via Naive Surface Nets and uploaded inside the frame budget. */
  enqueueDensityChunk(key: string, origin: RingPos, chunk: DensityChunkView): void {
    enqueueDiggingDensity(this.#queue, key, origin, chunk);
  }

  /** Removes a resident or queued edited chunk and immediately frees its atlas spans. */
  removeChunk(key: string): boolean {
    return removeDiggingChunk(this.#queue, this.#gpu.pool, key);
  }

  /** Enables or disables the workbench voxel/chunk-seam grid line overlay (no WebGPU polygonMode required). */
  setDebugSeamOverlay(enabled: boolean): void {
    this.#debugSeamOverlay = enabled;
  }

  /** Clears all resident and pending edited chunks without releasing GPU pool buffers. */
  clearChunks(): void {
    clearDiggingQueueChunks(this.#queue);
    this.#gpu.pool?.clear();
  }

  #releaseGpuResources(): void {
    this.#queue.resident.clear();
    this.#queue.allAirChunks.clear();
    this.#queue.draws.length = 0;
    this.#queue.drawCount = 0;
    this.#queue.excludedOptionB = 0;
    this.#queue.lastUploadedBytes = 0;
    this.#queue.uploadedInstanceWordCount = -1;
    this.#queue.preparedEncoder = null;
    this.#queue.preparedFrameSeq = undefined;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthWriteAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthEqualAttachment.view = undefined as unknown as GPUTextureView;
    releaseDiggingGpuState(this.#gpu);
  }

  async init(device: GPUDevice, _ring: RingSpec): Promise<void> {
    this.#releaseGpuResources();
    this.#gpu.destroyed = false;
    const token = ++this.#gpu.initToken;
    try {
      await initDiggingGpuResources(
        this.#gpu,
        device,
        token,
        this.#maxVertexBytes,
        this.#maxIndexBytes,
        this.#queue.instanceData.byteLength,
        () => {
          this.#queue.preparedEncoder = null;
          this.#queue.preparedFrameSeq = undefined;
        },
      );
    } catch (err) {
      safeDestroy(this.#gpu.pool);
      if (this.#gpu.initToken === token) {
        this.#releaseGpuResources();
      }
      throw err;
    }
  }

  setRing(_ring: RingSpec): void {
    this.clearChunks();
  }

  /** Populates `out` with every visible 3D chunk box for `TerrainPass` cutout syncing. */
  collectActiveCutouts(baseCtx: FrameContext, out: DiggingActiveCutout[]): number {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#gpu.destroyed ||
      !ctx ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#gpu.device ||
      !this.#gpu.pool ||
      !this.#gpu.instanceBuffer
    ) {
      return 0;
    }
    prepareDiggingFrame(this.#queue, this.#gpu, ctx, this.#debugSeamOverlay);
    return collectDiggingActiveCutouts(
      ctx.ring,
      this.#queue.draws,
      this.#queue.drawCount,
      this.#queue.allAirChunks,
      this.#queue.originScratch,
      out,
    );
  }

  prepass(baseCtx: FrameContext, pass: GPURenderPassEncoder): void {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#gpu.destroyed ||
      !pass ||
      !ctx ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#gpu.prepassPipeline ||
      !this.#gpu.device ||
      !this.#gpu.bgl ||
      !this.#gpu.paletteBuffer ||
      !this.#gpu.instanceBuffer ||
      !this.#gpu.pool
    ) {
      return;
    }
    prepareDiggingFrame(this.#queue, this.#gpu, ctx, this.#debugSeamOverlay);
    if (this.#queue.drawCount === 0) return;
    const pipeline = selectDiggingPrepassPipeline(this.#gpu);
    if (!pipeline) return;
    const bg = ensureDiggingBindGroup(this.#gpu, ctx.frameUniforms);
    if (!bg) return;
    recordDiggingDraws(pass, this.#gpu, this.#queue.draws, this.#queue.drawCount, pipeline, bg);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext | null | undefined;
    if (
      this.#gpu.destroyed ||
      !ctx ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      !ctx.ring ||
      !ctx.view ||
      !this.#gpu.device ||
      !this.#gpu.bgl ||
      !this.#gpu.paletteBuffer ||
      !this.#gpu.instanceBuffer ||
      !this.#gpu.pool
    ) {
      return;
    }

    const useEqual = ctx.prepassRan === true;
    const shared = ctx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.hasDepth && shared.encoder);
    const canStandalone = Boolean(
      ctx.colorView && ctx.depthView && typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (!canCoalesce && !canStandalone) return;

    const rawW =
      ctx.targets && Number.isFinite(ctx.targets.internalWidth) && ctx.targets.internalWidth >= 1
        ? ctx.targets.internalWidth
        : ctx.width;
    const rawH =
      ctx.targets && Number.isFinite(ctx.targets.internalHeight) && ctx.targets.internalHeight >= 1
        ? ctx.targets.internalHeight
        : ctx.height;
    const fbW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const fbH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (fbW <= 0 || fbH <= 0) return;

    const hasLitFallback = this.#debugSeamOverlay
      ? useEqual
        ? this.#gpu.debugEqualPipeline
        : this.#gpu.debugGreaterPipeline
      : useEqual
        ? this.#gpu.litEqualPipeline
        : this.#gpu.litGreaterPipeline;
    if (!hasLitFallback) return;

    prepareDiggingFrame(this.#queue, this.#gpu, ctx, this.#debugSeamOverlay);
    if (this.#queue.drawCount === 0) return;
    const pipeline = selectDiggingLitPipeline(this.#gpu, useEqual, this.#debugSeamOverlay);
    if (!pipeline) return;
    const bg = ensureDiggingBindGroup(this.#gpu, ctx.frameUniforms);
    if (!bg) return;

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      recordDiggingDraws(
        shared.encoder,
        this.#gpu,
        this.#queue.draws,
        this.#queue.drawCount,
        pipeline,
        bg,
      );
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (useEqual) {
        this.#depthEqualAttachment.view = ctx.depthView;
      } else {
        this.#depthWriteAttachment.view = ctx.depthView;
      }
      pass = ctx.encoder.beginRenderPass(useEqual ? this.#litEqualDesc : this.#litWriteDesc);
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      recordDiggingDraws(pass, this.#gpu, this.#queue.draws, this.#queue.drawCount, pipeline, bg);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthEqualAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthWriteAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#gpu.initToken++;
    if (this.#gpu.destroyed) return;
    this.#gpu.destroyed = true;
    this.clearChunks();
    this.#releaseGpuResources();
  }
}

export function createDiggingPass(options?: DiggingPassOptions): DiggingPass {
  return new DiggingPass(options);
}

const defaultDiggingPassFactory: RenderPassFactory = () => createDiggingPass();
export default defaultDiggingPassFactory;
