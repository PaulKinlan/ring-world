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

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const GG_F32_HEADER =
  'alias gg_f = f32;\nalias gg_vec2 = vec2<f32>;\nalias gg_vec3 = vec3<f32>;\nalias gg_vec4 = vec4<f32>;';
const GG_F16_HEADER =
  'enable f16;\nalias gg_f = f16;\nalias gg_vec2 = vec2<f16>;\nalias gg_vec3 = vec3<f16>;\nalias gg_vec4 = vec4<f16>;';

/** Composes `f32` or `shader-f16` WGSL source for `CraftGhostPass`. */
export function buildCraftGhostShaderWgsl(useF16 = false): string {
  return `${useF16 ? GG_F16_HEADER : GG_F32_HEADER}\n${FRAME_UNIFORMS_WGSL}\n${ghostBodyWgsl}`;
}

/** Composed `f32` fallback WGSL source exported for inspection & shader checks. */
export const CRAFT_GHOST_SHADER_WGSL = buildCraftGhostShaderWgsl(false);
/** Composed `shader-f16` WGSL source exported for inspection & shader checks. */
export const CRAFT_GHOST_SHADER_F16_WGSL = buildCraftGhostShaderWgsl(true);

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
  #usingF16 = false;

  #active = true;
  #reducedMotion = false;
  #ghost: GhostRenderInput | null = null;

  readonly #uniforms = new Float32Array(GHOST_UNIFORM_FLOATS);
  readonly #uniformBits = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformBits = new Uint32Array(GHOST_UNIFORM_FLOATS);
  #uploadedUniformFloats = -1;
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
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor() {
    this.#passDesc = {
      label: 'craft-ghost',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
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
      let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'craft-ghost',
        entries: [
          { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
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
            color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
            alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
          },
        },
      ];

      const buildPipelines = async (
        f16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: f16 ? 'craft-ghost-f16' : 'craft-ghost',
          code: f16 ? CRAFT_GHOST_SHADER_F16_WGSL : CRAFT_GHOST_SHADER_WGSL,
        });
        const depthlessDesc: GPURenderPipelineDescriptor = {
          label: f16 ? 'craft-ghost-f16' : 'craft-ghost',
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
        if (this.#initToken !== token) return null;

        const roDesc: GPURenderPipelineDescriptor = {
          ...depthlessDesc,
          label: f16 ? 'craft-ghost-f16 (ro-depth, hw-z)' : 'craft-ghost (ro-depth, hw-z)',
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
        if (this.#initToken !== token) return null;
        return { depthless, readOnlyDepth };
      };

      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) {
          throw err;
        }
        useF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || this.#initToken !== token) return;

      paramsBuffer = device.createBuffer({
        label: 'craft-ghost-uniforms',
        size: GHOST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      if (this.#initToken !== token) {
        try {
          paramsBuffer.destroy();
        } catch {}
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#uploadedUniformFloats = -1;
      this.lastUploadedBytes = 0;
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
    this.lastUploadedBytes = 0;

    if (!ctx || typeof ctx !== 'object') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx.view ||
      !ctx.frameUniforms ||
      !ctx.depthView
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    const coalesced = Boolean(shared && sharedPipe);
    if (
      !coalesced &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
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

    const targets = hifiCtx.targets;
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
    let changed = uploadFloats !== this.#uploadedUniformFloats;
    if (!changed) {
      for (let i = 0; i < uploadFloats; i++) {
        if (this.#uniformBits[i] !== this.#uploadedUniformBits[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#uploadedUniformBits.set(this.#uniformBits.subarray(0, uploadFloats));
      this.#uploadedUniformFloats = uploadFloats;
      const uploadBytes = uploadFloats * 4;
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        uploadBytes,
      );
      this.lastUploadedBytes = uploadBytes;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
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

    if (coalesced && shared && sharedPipe) {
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
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#uploadedUniformFloats = -1;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

const createCraftGhostPass: RenderPassFactory = () => new CraftGhostPass();
export default createCraftGhostPass;
