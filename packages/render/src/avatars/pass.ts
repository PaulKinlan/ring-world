// 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`, order 349).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, supports client-side
// `hideAgents` filtering, allocates zero objects in `encode()`, and emits zero GPU draws when
// dormant or when 0 visible avatars remain.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { AuthoredVisibility } from '../frame/authored-visibility.ts';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import {
  AVATAR_HDR_CAP,
  AVATAR_INSTANCE_FLOATS,
  AVATAR_ONEILL_SEAM_MARGIN,
  AVATAR_STORAGE_BYTES,
  AVATAR_STORAGE_FLOATS,
  AVATAR_UNIFORM_BYTES,
  AVATAR_UNIFORM_FLOATS,
  type AvatarRenderInput,
  type AvatarSkipReason,
  avatarOneillBandPairCount,
  EXPLORER_AVATARS_FLAG,
  EXPLORER_AVATARS_PASS_ORDER,
  isAvatarPosInOneillWindow,
  packExplorerAvatarsInto,
} from './avatars.ts';
import {
  buildExplorerAvatarsShaderWgsl,
  createBillboardPipelines,
  EXPLORER_AVATARS_SHADER_F16_WGSL,
  EXPLORER_AVATARS_SHADER_WGSL,
} from './billboard-pipelines.ts';
import { createExplorerSuitRig, type ExplorerSuitRig } from './explorer-suit.ts';
import {
  createExplorerPartitionScratch,
  type ExplorerPartitionResult,
  type ExplorerPartitionScratch,
  partitionExplorerInstances,
  writeDirtyF32,
} from './suit-partition.ts';

const GPU_USAGE_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x08;
const GPU_USAGE_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x40;
const GPU_USAGE_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x80;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = EXPLORER_AVATARS_FLAG;
export {
  AVATAR_HDR_CAP,
  AVATAR_ONEILL_SEAM_MARGIN,
  avatarOneillBandPairCount,
  buildExplorerAvatarsShaderWgsl,
  EXPLORER_AVATARS_PASS_ORDER,
  EXPLORER_AVATARS_SHADER_F16_WGSL,
  EXPLORER_AVATARS_SHADER_WGSL,
  isAvatarPosInOneillWindow,
};

export interface ExplorerAvatarsPassOptions {
  readonly active?: boolean;
  readonly hideAgents?: boolean;
  readonly reducedMotion?: boolean;
}

export type ExplorerAvatarsPassSkipReason =
  | AvatarSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class ExplorerAvatarsPass implements RenderPass {
  readonly name = 'explorer-avatars';
  readonly authoredVisibility = new AuthoredVisibility();
  readonly order = EXPLORER_AVATARS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #hideAgents = false;
  #reducedMotion = false;
  #usingF16 = false;
  #lastUsedF16 = false;
  #avatars: readonly AvatarRenderInput[] = [];

  readonly #uniforms = new Float32Array(AVATAR_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(AVATAR_STORAGE_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(AVATAR_UNIFORM_FLOATS);
  readonly #lastUploadedStorage = new Float32Array(AVATAR_STORAGE_FLOATS);
  #uniformsUploaded = false;
  #lastUploadedStorageFloats = -1;
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #suitDepthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;
  readonly #suitPassDesc: GPURenderPassDescriptor;
  #suitRig: ExplorerSuitRig | null = null;
  #suitScratch: ExplorerPartitionScratch | null = null;
  #lastPart: ExplorerPartitionResult | null = null;
  #preparedSeq = -1;
  #preparedHasSuit = false;

  lastInstanceCount = 0;
  lastHumanCount = 0;
  lastAgentCount = 0;
  lastAgentEmblemCount = 0;
  last3dSuitCount = 0;
  lastBillboardCount = 0;
  lastUploadedBytes = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: ExplorerAvatarsPassSkipReason = 'uninitialized';

  constructor(opts: ExplorerAvatarsPassOptions = {}) {
    if (opts.active !== undefined) this.#active = Boolean(opts.active);
    if (opts.hideAgents !== undefined) this.#hideAgents = Boolean(opts.hideAgents);
    if (opts.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'explorer-avatars',
      colorAttachments: [this.#colorAttachment],
    };
    this.#suitPassDesc = {
      label: 'explorer-avatars-3d',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#suitDepthAttachment,
    };
  }

  /** Whether the active GPU pipelines were compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Mirror of `usingF16` for uniform render-pass diagnostics (reset in `destroy()`). */
  get lastUsedF16(): boolean {
    return this.#lastUsedF16;
  }

  get active(): boolean {
    return this.#active;
  }

  get hideAgents(): boolean {
    return this.#hideAgents;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setHideAgents(hide: boolean): void {
    this.#hideAgents = Boolean(hide);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setAvatars(avatars: readonly AvatarRenderInput[] | null | undefined): void {
    this.#avatars = Array.isArray(avatars) ? avatars : [];
  }

  clearAvatars(): void {
    this.#avatars = [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const { layout, depthless, readOnlyDepth, useF16 } = await createBillboardPipelines(device);
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'explorer-avatars-uniforms',
        size: AVATAR_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'explorer-avatars-storage',
        size: AVATAR_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#usingF16 = useF16;
    this.#lastUsedF16 = useF16;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;

    if (typeof device.createTexture === 'function' && typeof device.createSampler === 'function') {
      let rig: ExplorerSuitRig | null = null;
      try {
        rig = await createExplorerSuitRig(device, useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) throw err;
        rig = await createExplorerSuitRig(device, false);
      }
      if (this.#initToken !== token) {
        rig.destroy();
        return;
      }
      this.#suitRig = rig;
      this.#suitScratch = createExplorerPartitionScratch();
    }
  }

  get hasPrepassWork(): boolean {
    return this.#preparedHasSuit;
  }

  preparePrepass(ctx: FrameContext): void {
    const hifi = ctx as HifiFrameContext;
    const seq = hifi.frameSeq ?? -1;
    const ring = ctx?.ring ?? this.#ring;
    if (!this.#active || !this.#suitRig || !this.#suitScratch || !ring || !ctx?.view) {
      this.#preparedHasSuit = false;
      this.#lastPart = null;
      this.#preparedSeq = seq;
      return;
    }
    const avatars = this.authoredVisibility.visible(this.#avatars);
    const packed = packExplorerAvatarsInto(
      this.#uniforms,
      this.#storage,
      avatars,
      ring,
      ctx.view,
      ctx.timeS,
      { reducedMotion: this.#reducedMotion, hideAgents: this.#hideAgents },
    );
    if (packed.instances <= 0) {
      this.#preparedHasSuit = false;
      this.#lastPart = null;
      this.#preparedSeq = seq;
      return;
    }
    const part = partitionExplorerInstances(
      this.#storage,
      packed.instances,
      avatars,
      ctx.view.h,
      ring.radiusM,
      ctx.timeS,
      this.#reducedMotion,
      this.#hideAgents,
      this.#suitScratch,
    );
    this.#lastPart = part;
    this.#preparedSeq = seq;
    this.#preparedHasSuit = part.suitInstances > 0;
  }

  prepass(ctx: FrameContext, rp: GPURenderPassEncoder): void {
    const rig = this.#suitRig;
    const scratch = this.#suitScratch;
    const hifi = ctx as HifiFrameContext;
    if (!this.#active || !rig || !scratch) return;
    if (this.#preparedSeq !== (hifi.frameSeq ?? -2)) this.preparePrepass(ctx);
    const part = this.#lastPart;
    if (!part || part.suitInstances <= 0 || !this.#device) return;
    rig.uploadIfDirty(this.#device, scratch, part.suitInstances);
    rig.encodePrepass(rp, hifi, part);
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastHumanCount = 0;
    this.lastAgentCount = 0;
    this.lastAgentEmblemCount = 0;
    this.last3dSuitCount = 0;
    this.lastBillboardCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const avatars = this.authoredVisibility.visible(this.#avatars);
    const packed = packExplorerAvatarsInto(
      this.#uniforms,
      this.#storage,
      avatars,
      ring,
      ctx.view,
      ctx.timeS,
      { reducedMotion: this.#reducedMotion, hideAgents: this.#hideAgents },
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }
    if (!this.#layout) return;

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const colorView = ctx.colorView;
    if (!sharedPipe && (!colorView || typeof ctx.encoder.beginRenderPass !== 'function')) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const rig = this.#suitRig;
    const scratch = this.#suitScratch;
    const part =
      rig && scratch
        ? partitionExplorerInstances(
            this.#storage,
            packed.instances,
            avatars,
            ctx.view.h,
            ring.radiusM,
            ctx.timeS,
            this.#reducedMotion,
            this.#hideAgents,
            scratch,
          )
        : null;
    const suitCount = part?.suitInstances ?? 0;
    const bbCount = part ? part.billboardInstances : packed.instances;
    const bbSrc =
      part && suitCount > 0 ? (scratch?.billboardStorage ?? this.#storage) : this.#storage;
    if (part && suitCount > 0) this.#uniforms[0] = bbCount;

    let uploadedBytes = 0;
    if (rig && scratch && part && suitCount > 0) {
      uploadedBytes += rig.uploadIfDirty(device, scratch, suitCount);
    }
    if (bbCount > 0) {
      uploadedBytes += writeDirtyF32(
        device,
        uniformBuffer,
        this.#uniforms,
        this.#lastUploadedUniforms,
        AVATAR_UNIFORM_FLOATS,
        !this.#uniformsUploaded,
      );
      this.#uniformsUploaded = true;
      const bbFloats = bbCount * AVATAR_INSTANCE_FLOATS;
      uploadedBytes += writeDirtyF32(
        device,
        storageBuffer,
        bbSrc,
        this.#lastUploadedStorage,
        bbFloats,
        bbFloats !== this.#lastUploadedStorageFloats,
      );
      this.#lastUploadedStorageFloats = bbFloats;
      if (
        !this.#bindGroup ||
        this.#boundFrameUniforms !== ctx.frameUniforms ||
        this.#boundDepthView !== ctx.depthView
      ) {
        this.#bindGroup = device.createBindGroup({
          label: 'explorer-avatars',
          layout: this.#layout,
          entries: [
            { binding: 0, resource: { buffer: ctx.frameUniforms } },
            { binding: 1, resource: { buffer: uniformBuffer } },
            { binding: 2, resource: { buffer: storageBuffer } },
            { binding: 3, resource: ctx.depthView },
          ],
        });
        this.#boundFrameUniforms = ctx.frameUniforms;
        this.#boundDepthView = ctx.depthView;
      }
    }
    this.lastUploadedBytes = uploadedBytes;

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      if (rig && part && suitCount > 0) {
        rig.encodeColor(shared.encoder, ctx.frameUniforms, shared.hasDepth, shared.hasDepth, part);
      }
      if (bbCount > 0 && this.#bindGroup) {
        shared.encoder.setPipeline(sharedPipe);
        shared.encoder.setBindGroup(0, this.#bindGroup);
        shared.encoder.draw(4, bbCount);
      }
      this.lastCoalesced = true;
    } else {
      if (!colorView) {
        this.lastSkipReason = 'uninitialized';
        return;
      }
      if (rig && part && suitCount > 0) {
        this.#runStandalonePass(
          ctx.encoder,
          this.#suitPassDesc,
          colorView,
          ctx.depthView,
          targetW,
          targetH,
          ctx.width,
          ctx.height,
          (rp) => {
            rig.encodeColor(rp, ctx.frameUniforms, false, true, part);
          },
        );
      }
      if (bbCount > 0 && this.#bindGroup) {
        const bg = this.#bindGroup;
        this.#runStandalonePass(
          ctx.encoder,
          this.#passDesc,
          colorView,
          undefined,
          targetW,
          targetH,
          ctx.width,
          ctx.height,
          (rp) => {
            rp.setPipeline(pipeline);
            rp.setBindGroup(0, bg);
            rp.draw(4, bbCount);
          },
        );
      }
      this.lastCoalesced = false;
    }

    this.lastInstanceCount = packed.instances;
    this.lastHumanCount = packed.humanCount;
    this.lastAgentCount = packed.agentCount;
    this.lastAgentEmblemCount = packed.agentEmblems;
    this.last3dSuitCount = suitCount;
    this.lastBillboardCount = bbCount;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  #runStandalonePass(
    encoder: GPUCommandEncoder,
    desc: GPURenderPassDescriptor,
    colorView: GPUTextureView,
    depthView: GPUTextureView | undefined,
    internalW: number | undefined,
    internalH: number | undefined,
    width: number,
    height: number,
    drawFn: (rp: GPURenderPassEncoder) => void,
  ): void {
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = colorView;
      if (depthView) this.#suitDepthAttachment.view = depthView;
      rp = encoder.beginRenderPass(desc);
      applySharedColorViewport(rp, internalW, internalH, width, height);
      drawFn(rp);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#suitDepthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const suitRig = this.#suitRig;
    this.#initToken++;
    this.#usingF16 = false;
    this.#lastUsedF16 = false;
    this.#uniformsUploaded = false;
    this.#lastUploadedStorageFloats = -1;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#suitRig = null;
    this.#suitScratch = null;
    this.#lastPart = null;
    this.#preparedSeq = -1;
    this.#preparedHasSuit = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#suitDepthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastHumanCount = 0;
    this.lastAgentCount = 0;
    this.lastAgentEmblemCount = 0;
    this.last3dSuitCount = 0;
    this.lastBillboardCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
    suitRig?.destroy();
  }
}

export function createExplorerAvatarsPass(opts?: ExplorerAvatarsPassOptions): ExplorerAvatarsPass {
  return new ExplorerAvatarsPass(opts);
}
const defaultFactory: RenderPassFactory = () => new ExplorerAvatarsPass();
export default defaultFactory;
