// Aviation anti-solar cloud glory & concentric Mie diffraction corona render pass
// (`?flags=cloud-glory`, order 344). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Strictly reversed-Z depth-gated (`depth > 1e-6`, never paints open sky), coalesces cleanly into
// both depthless and read-only-depth `ctx.sharedColorPass` via `createSharedColorPipelines`,
// allocates zero objects in `encode()`, and fast-skips low-altitude (`<= 120 m`), airless,
// night, below-horizon, behind-camera, and off-screen views with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import cloudGloryWgsl from './cloud-glory.wgsl?raw';
import {
  CLOUD_GLORY_FLAG,
  CLOUD_GLORY_PASS_ORDER,
  CLOUD_GLORY_UNIFORM_BYTES,
  CLOUD_GLORY_UNIFORM_FLOATS,
  type CloudGloryDebugOverride,
  type CloudGlorySkipReason,
  createCloudGloryPackScratch,
  packCloudGloryUniformsInto,
} from './model.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = CLOUD_GLORY_FLAG;
export { CLOUD_GLORY_PASS_ORDER };
export const CLOUD_GLORY_SHADER_WGSL = cloudGloryWgsl;

export interface CloudGloryPassOptions {
  readonly reducedMotion?: boolean;
}

export class CloudGloryPass implements RenderPass {
  readonly name = 'cloud-glory';
  readonly order = CLOUD_GLORY_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #override: CloudGloryDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createCloudGloryPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as CloudGlorySkipReason,
    strength: 0,
    dotFwd: 0,
    antiNdcX: 0,
    antiNdcY: 0,
  };
  readonly #uniforms = new Float32Array(CLOUD_GLORY_UNIFORM_FLOATS);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastStrength = 0;
  lastSkipReason: CloudGlorySkipReason = 'uninitialized';

  constructor(opts: CloudGloryPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'cloud-glory',
      colorAttachments: [this.#color],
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

  setDebugOverride(override: CloudGloryDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const module = device.createShaderModule({
      label: 'cloud-glory',
      code: CLOUD_GLORY_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'cloud-glory',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_FRAGMENT,
          texture: { sampleType: 'depth' },
        },
      ],
    });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'cloud-glory',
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
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const pipes = await createSharedColorPipelines(
      device,
      pipelineDesc,
      () => this.#initToken !== token,
    );
    if (!pipes) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'cloud-glory-uniforms',
        size: CLOUD_GLORY_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#pipeline = pipes.depthless;
    this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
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

    const packed = packCloudGloryUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
    );
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'cloud-glory',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastStrength = packed.strength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createCloudGloryPass: RenderPassFactory = () => new CloudGloryPass();
export default createCloudGloryPass;
