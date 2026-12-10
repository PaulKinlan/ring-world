// 3D Instanced Remote Explorer & AI-Agent Avatar Pass (`?flags=explorer-avatars`, order 349).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces directly
// into `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, supports client-side
// `hideAgents` filtering, allocates zero objects in `encode()`, and emits zero GPU draws when
// dormant or when 0 visible avatars remain.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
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
import avatarsBodyWgsl from './avatars.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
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
  EXPLORER_AVATARS_PASS_ORDER,
  isAvatarPosInOneillWindow,
};

const AVATAR_F32_ALIASES = [
  'alias avf16 = f32;',
  'alias avvec2 = vec2<f32>;',
  'alias avvec3 = vec3<f32>;',
  'alias avvec4 = vec4<f32>;',
].join('\n');
const AVATAR_F16_ALIASES = [
  'enable f16;',
  'alias avf16 = f16;',
  'alias avvec2 = vec2<f16>;',
  'alias avvec3 = vec3<f16>;',
  'alias avvec4 = vec4<f16>;',
].join('\n');

/** Builds composed `ExplorerAvatarsPass` WGSL with optional hardware `shader-f16` ALU. */
export function buildExplorerAvatarsShaderWgsl(useF16 = false): string {
  return `${useF16 ? AVATAR_F16_ALIASES : AVATAR_F32_ALIASES}\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${avatarsBodyWgsl}`;
}

export const EXPLORER_AVATARS_SHADER_WGSL = buildExplorerAvatarsShaderWgsl(false);
export const EXPLORER_AVATARS_SHADER_F16_WGSL = buildExplorerAvatarsShaderWgsl(true);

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

function compileAvatarPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export class ExplorerAvatarsPass implements RenderPass {
  readonly name = 'explorer-avatars';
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
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastHumanCount = 0;
  lastAgentCount = 0;
  lastAgentEmblemCount = 0;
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

    const layout = device.createBindGroupLayout({
      label: 'explorer-avatars',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });

    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
    const targets: GPUColorTargetState[] = [
      {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      },
    ];

    const compilePair = async (
      tryF16: boolean,
    ): Promise<[GPURenderPipeline, GPURenderPipeline]> => {
      const module = device.createShaderModule({
        label: tryF16 ? 'explorer-avatars.f16' : 'explorer-avatars',
        code: tryF16 ? EXPLORER_AVATARS_SHADER_F16_WGSL : EXPLORER_AVATARS_SHADER_WGSL,
      });
      const depthlessDesc: GPURenderPipelineDescriptor = {
        label: tryF16 ? 'explorer-avatars.f16' : 'explorer-avatars',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { AV_HW_DEPTH: 0 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { AV_HW_DEPTH: 0 },
          targets,
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };
      const roDesc: GPURenderPipelineDescriptor = {
        ...depthlessDesc,
        label: tryF16
          ? 'explorer-avatars.f16 (ro-depth, hw-z)'
          : 'explorer-avatars (ro-depth, hw-z)',
        vertex: { module, entryPoint: 'vs', constants: { AV_HW_DEPTH: 1 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { AV_HW_DEPTH: 1 },
          targets,
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      return await Promise.all([
        compileAvatarPipeline(device, depthlessDesc),
        compileAvatarPipeline(device, roDesc),
      ]);
    };

    let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    let depthless: GPURenderPipeline;
    let readOnlyDepth: GPURenderPipeline;
    try {
      [depthless, readOnlyDepth] = await compilePair(useF16);
    } catch (err) {
      if (!useF16 || this.#initToken !== token) throw err;
      useF16 = false;
      [depthless, readOnlyDepth] = await compilePair(false);
    }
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
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastHumanCount = 0;
    this.lastAgentCount = 0;
    this.lastAgentEmblemCount = 0;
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

    const packed = packExplorerAvatarsInto(
      this.#uniforms,
      this.#storage,
      this.#avatars,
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

    let uploadedBytes = 0;
    let uniformsDirty = !this.#uniformsUploaded;
    if (!uniformsDirty) {
      for (let i = 0; i < AVATAR_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#uniformsUploaded = true;
      uploadedBytes += AVATAR_UNIFORM_BYTES;
    }

    const storageFloats = packed.instances * AVATAR_INSTANCE_FLOATS;
    let storageDirty = storageFloats !== this.#lastUploadedStorageFloats;
    if (!storageDirty) {
      for (let i = 0; i < storageFloats; i++) {
        if (this.#storage[i] !== this.#lastUploadedStorage[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      const storageBytes = storageFloats * 4;
      device.queue.writeBuffer(
        storageBuffer,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      this.#lastUploadedStorage.set(this.#storage.subarray(0, storageFloats), 0);
      this.#lastUploadedStorageFloats = storageFloats;
      uploadedBytes += storageBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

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

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastHumanCount = packed.humanCount;
      this.lastAgentCount = packed.agentCount;
      this.lastAgentEmblemCount = packed.agentEmblems;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    if (!colorView) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastHumanCount = packed.humanCount;
    this.lastAgentCount = packed.agentCount;
    this.lastAgentEmblemCount = packed.agentEmblems;
    this.lastCoalesced = false;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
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
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastHumanCount = 0;
    this.lastAgentCount = 0;
    this.lastAgentEmblemCount = 0;
    this.lastUploadedBytes = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

export function createExplorerAvatarsPass(opts?: ExplorerAvatarsPassOptions): ExplorerAvatarsPass {
  return new ExplorerAvatarsPass(opts);
}
const defaultFactory: RenderPassFactory = () => new ExplorerAvatarsPass();
export default defaultFactory;
