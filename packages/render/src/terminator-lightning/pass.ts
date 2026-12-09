// Terminator storm-front atmospheric electrical arcs & upper-atmosphere red-violet sprite halos
// (`?flags=rim-lightning`, order 352, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces into
// `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, allocates zero objects in
// `encode()`, enforces slow <= 0.22 Hz WCAG-safe blooms, and emits zero GPU work on clear sky,
// vacuum, dormant, or empty frames.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import {
  LIGHTNING_STORAGE_BYTES,
  LIGHTNING_STORAGE_FLOATS,
  LIGHTNING_UNIFORM_BYTES,
  LIGHTNING_UNIFORM_FLOATS,
  LIGHTNING_VERTICES_PER_INSTANCE,
  type LightningSkipReason,
  packTerminatorLightningInto,
  RIM_LIGHTNING_FLAG,
  TERMINATOR_LIGHTNING_PASS_ORDER,
  type TerminatorStormCellInput,
} from './lightning.ts';
import lightningBodyWgsl from './lightning.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = RIM_LIGHTNING_FLAG;
export { TERMINATOR_LIGHTNING_PASS_ORDER };

export const TERMINATOR_LIGHTNING_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${lightningBodyWgsl}`;

export type TerminatorLightningPassSkipReason =
  | LightningSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class TerminatorLightningPass implements RenderPass {
  readonly name = 'terminator-lightning';
  readonly order = TERMINATOR_LIGHTNING_PASS_ORDER;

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
  #reducedMotion = false;
  #stormActivity = 1.0;
  #cells: readonly TerminatorStormCellInput[] = [];

  readonly #uniforms = new Float32Array(LIGHTNING_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(LIGHTNING_STORAGE_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastSkipReason: TerminatorLightningPassSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'terminator-lightning',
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

  setStormActivity(activity: number): void {
    this.#stormActivity = Number.isFinite(activity) ? Math.min(Math.max(activity, 0), 1.5) : 0;
  }

  setCells(cells: readonly TerminatorStormCellInput[]): void {
    this.#cells = Array.isArray(cells) ? cells : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const module = device.createShaderModule({
      label: 'terminator-lightning',
      code: TERMINATOR_LIGHTNING_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'terminator-lightning',
      entries: [
        { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        {
          binding: 3,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'terminator-lightning',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
              alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
            },
          },
        ],
      },
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
    };

    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => this.#initToken !== token,
    );
    if (!pipes) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'terminator-lightning-uniforms',
        size: LIGHTNING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'terminator-lightning-storage',
        size: LIGHTNING_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !storageBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      !ctx.colorView ||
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

    const packed = packTerminatorLightningInto(
      this.#uniforms,
      this.#storage,
      this.#cells,
      ring,
      ctx.view,
      this.#stormActivity,
      ctx.timeS,
      this.#reducedMotion,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(storageBuffer, 0, this.#storage);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'terminator-lightning',
        layout,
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

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(LIGHTNING_VERTICES_PER_INSTANCE, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(LIGHTNING_VERTICES_PER_INSTANCE, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastActive = true;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    const storageBuffer = this.#storageBuffer;
    this.#initToken++;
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
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

const createTerminatorLightningPass: RenderPassFactory = () => new TerminatorLightningPass();
export default createTerminatorLightningPass;
