// Holographic ghost craft replay & ribbon trail pass (`?flags=craft-ghost`, Refs #331, #1115).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import ghostBodyWgsl from './ghost.wgsl?raw';
import {
  CRAFT_GHOST_FLAG,
  CRAFT_GHOST_PASS_ORDER,
  createGhostPackScratch,
  GHOST_UNIFORM_BYTES,
  GHOST_UNIFORM_FLOATS,
  type GhostPackScratch,
  type GhostRenderInput,
  type PackedGhostResult,
  packGhostInto,
} from './trail.ts';

/** Feature flag gating craft ghost replay rendering (`?flags=craft-ghost`). */
export const flag = CRAFT_GHOST_FLAG;

export { CRAFT_GHOST_PASS_ORDER };

/** Composed WGSL source exported for inspection & shader checks. */
export const CRAFT_GHOST_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${ghostBodyWgsl}`;

export type CraftGhostSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'out-of-range'
  | 'zero-viewport';

function compileGhostPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : Promise.resolve(device.createRenderPipeline(desc));
}

export class CraftGhostPass implements RenderPass {
  readonly name = 'craft-ghost';
  readonly order = CRAFT_GHOST_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion = false;
  #ghost: GhostRenderInput | null = null;

  readonly #uniforms = new Float32Array(GHOST_UNIFORM_FLOATS);
  readonly #scratch: GhostPackScratch = createGhostPackScratch();
  readonly #packResult: PackedGhostResult = { instanceCount: 0 };
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: CraftGhostSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'craft-ghost',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Replaces the active ghost pose & trail (`null` fast-skips at zero GPU cost). */
  setGhostPose(ghost: GhostRenderInput | null): void {
    this.#ghost = ghost && typeof ghost === 'object' ? ghost : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    if (!device || typeof device !== 'object') {
      throw new TypeError('CraftGhostPass.init requires a GPUDevice');
    }
    const token = ++this.#initToken;
    this.#ring = ring;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const module = device.createShaderModule({
        label: 'craft-ghost',
        code: CRAFT_GHOST_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'craft-ghost',
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        },
      ];
      const depthlessDesc: GPURenderPipelineDescriptor = {
        label: 'craft-ghost',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs', constants: { GG_HW_DEPTH: 0 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { GG_HW_DEPTH: 0 },
          targets,
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      };

      const depthless = await compileGhostPipeline(device, depthlessDesc);
      if (this.#initToken !== token) return;

      const roDesc: GPURenderPipelineDescriptor = {
        ...depthlessDesc,
        label: 'craft-ghost (ro-depth, hw-z)',
        vertex: { module, entryPoint: 'vs', constants: { GG_HW_DEPTH: 1 } },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { GG_HW_DEPTH: 1 },
          targets,
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      const readOnlyDepth = await compileGhostPipeline(device, roDesc);
      if (this.#initToken !== token) return;

      paramsBuffer = device.createBuffer({
        label: 'craft-ghost-uniforms',
        size: GHOST_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {
        // Ignore lost-device destroy errors during OOM/cancel cleanup.
      }
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    if (!ctx || typeof ctx !== 'object') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx.encoder ||
      !ctx.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    if (!this.#ghost) {
      this.lastSkipReason = 'empty';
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

    this.#camPos.ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    this.#camPos.s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    this.#camPos.u = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    this.#camPos.h = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const packed = packGhostInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      this.#reducedMotion,
      this.#ghost,
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'out-of-range';
      return;
    }

    const uploadFloats = (4 + packed.instanceCount * 2) * 4;
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadFloats);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'craft-ghost',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, packed.instanceCount);
      this.lastInstanceCount = packed.instanceCount;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    if (!ctx.colorView || typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, packed.instanceCount);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instanceCount;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    this.#initToken++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // Ignore lost-device destroy errors.
    }
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
  }
}

const createCraftGhostPass: RenderPassFactory = () => new CraftGhostPass();
export default createCraftGhostPass;
