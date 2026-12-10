// High-altitude orbital cargo contrails & stratospheric glider vapor arcs curving along the Arch
// (`?flags=sky-trails`, order 348, Refs #736).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces
// into `ctx.sharedColorPass`, reads `depthTex` for reversed-Z occlusion, allocates zero objects
// in `encode()`, and emits zero GPU work when dormant, empty, or out of range.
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
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import {
  packSkyTrailsInto,
  SKY_TRAIL_NODE_FLOATS,
  SKY_TRAIL_STORAGE_BYTES,
  SKY_TRAIL_STORAGE_FLOATS,
  SKY_TRAIL_UNIFORM_BYTES,
  SKY_TRAIL_UNIFORM_FLOATS,
  SKY_TRAIL_VERTICES_PER_INSTANCE,
  SKY_TRAILS_FLAG,
  SKY_TRAILS_HDR_CAP,
  SKY_TRAILS_PASS_ORDER,
  type SkyTrailNodeInput,
  type SkyTrailSkipReason,
} from './trails.ts';
import trailsBodyWgsl from './trails.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc);
  }
  return Promise.resolve(device.createRenderPipeline(desc));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = SKY_TRAILS_FLAG;
export { SKY_TRAILS_HDR_CAP, SKY_TRAILS_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

export function buildSkyTrailsShaderWgsl(useF16: boolean): string {
  const header = useF16
    ? 'enable f16;\nalias stf16 = f16;\nalias stvec3 = vec3<f16>;\n'
    : 'alias stf16 = f32;\nalias stvec3 = vec3<f32>;\n';
  return `${header}${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${trailsBodyWgsl}`;
}

export const SKY_TRAILS_SHADER_WGSL = buildSkyTrailsShaderWgsl(false);
export const SKY_TRAILS_SHADER_F16_WGSL = buildSkyTrailsShaderWgsl(true);

export interface SkyTrailsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export type SkyTrailsPassSkipReason =
  | SkyTrailSkipReason
  | 'uninitialized'
  | 'inactive'
  | 'zero-viewport';

export class SkyTrailsPass implements RenderPass {
  readonly name = 'sky-trails';
  readonly order = SKY_TRAILS_PASS_ORDER;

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
  #usingF16 = false;
  #nodes: readonly SkyTrailNodeInput[] = [];

  readonly #uniforms = new Float32Array(SKY_TRAIL_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(SKY_TRAIL_STORAGE_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastSkipReason: SkyTrailsPassSkipReason = 'uninitialized';

  constructor(options: SkyTrailsPassOptions = {}) {
    if (options.active !== undefined) {
      this.#active = Boolean(options.active);
    }
    if (options.reducedMotion !== undefined) {
      this.#reducedMotion = Boolean(options.reducedMotion);
    }
    this.#passDesc = {
      label: 'sky-trails',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setNodes(nodes: readonly SkyTrailNodeInput[]): void {
    this.#nodes = Array.isArray(nodes) ? nodes : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    const useF16 = deviceHasShaderF16(device);

    const module = device.createShaderModule({
      label: useF16 ? 'sky-trails-f16' : 'sky-trails',
      code: buildSkyTrailsShaderWgsl(useF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'sky-trails',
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
      label: 'sky-trails',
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

    const depthless = await createPipeline(device, pipelineDesc);
    if (this.#initToken !== token) return;
    const roConstants = { ST_HW_DEPTH: 1 };
    const readOnlyDepth = await createPipeline(device, {
      ...pipelineDesc,
      label: 'sky-trails (ro-depth)',
      vertex: { ...pipelineDesc.vertex, constants: roConstants },
      fragment: pipelineDesc.fragment
        ? { ...pipelineDesc.fragment, constants: roConstants }
        : undefined,
      depthStencil: { ...READ_ONLY_DEPTH_STENCIL, depthCompare: 'greater-equal' },
    });
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'sky-trails-uniforms',
        size: SKY_TRAIL_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'sky-trails-storage',
        size: SKY_TRAIL_STORAGE_BYTES,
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
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.#usingF16 = useF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;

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

    const packed = packSkyTrailsInto(
      this.#uniforms,
      this.#storage,
      this.#nodes,
      ring,
      ctx.view,
      ctx.timeS,
      this.#reducedMotion,
    );
    if (packed.instances <= 0) {
      this.lastSkipReason = packed.reason;
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (!(shared && sharedPipe) && typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);
    device.queue.writeBuffer(
      storageBuffer,
      0,
      this.#storage,
      0,
      packed.instances * SKY_TRAIL_NODE_FLOATS,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'sky-trails',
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

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(SKY_TRAIL_VERTICES_PER_INSTANCE, packed.instances);
      this.lastInstanceCount = packed.instances;
      this.lastCoalesced = true;
      this.lastActive = true;
      this.lastUsedF16 = this.#usingF16;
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
      rp.draw(SKY_TRAIL_VERTICES_PER_INSTANCE, packed.instances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastInstanceCount = packed.instances;
    this.lastActive = true;
    this.lastUsedF16 = this.#usingF16;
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
    this.#usingF16 = false;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
    safeDestroy(storageBuffer);
  }
}

export function createSkyTrailsPass(options?: SkyTrailsPassOptions): SkyTrailsPass {
  return new SkyTrailsPass(options);
}

const createDefaultSkyTrailsPass: RenderPassFactory = createSkyTrailsPass;
export default createDefaultSkyTrailsPass;
