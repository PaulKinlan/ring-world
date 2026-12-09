// Auto-discovered Wave M4-A compressed transit ride pass (`?flags=transit`, #1334).
// Renders peripheral tube/rim speed streaks, weightless arch halo, and WCAG-clamped shadow-square
// day/night band shimmer (`0` draw calls when idle). Coalesces cleanly into `sharedColorPass`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import transitRideBodyWgsl from './transit-ride.wgsl?raw';
import {
  computeTransitRideUniformsInto,
  createTransitRidePackResult,
  TRANSIT_RIDE_FLAG,
  TRANSIT_RIDE_PASS_ORDER,
  TRANSIT_RIDE_UNIFORM_BYTES,
  TRANSIT_RIDE_UNIFORM_FLOATS,
  type TransitRideInput,
} from './types.ts';

/** Feature flag gating transit visuals (`?flags=transit`, OFF by default). */
export const flag = TRANSIT_RIDE_FLAG;

/** Full composed WGSL source for static inspection and WebGPU pipeline compilation. */
export const TRANSIT_RIDE_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${transitRideBodyWgsl}`;

export { TRANSIT_RIDE_PASS_ORDER };

export class TransitRidePass implements RenderPass {
  readonly name = 'transit-ride';
  readonly order = TRANSIT_RIDE_PASS_ORDER;

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #initGen = 0;

  #telemetry: TransitRideInput | null = null;
  #reducedMotion = false;

  readonly #uniforms = new Float32Array(TRANSIT_RIDE_UNIFORM_FLOATS);
  readonly #packResult = createTransitRidePackResult();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** True when the last frame issued GPU draws; false when idle/dormant. */
  lastActive = false;
  lastCoalesced = false;
  lastSpeedNorm = 0;
  lastClampedFlickerHz = 0;

  constructor() {
    this.#passDesc = {
      label: 'transit-ride',
      colorAttachments: [this.#colorAttachment],
    };
  }

  /** Pushes latest `sim-transit` compressed ride telemetry (`null` returns pass to idle skip). */
  setRideTelemetry(telemetry: TransitRideInput | null): void {
    this.#telemetry = telemetry;
  }

  /** Updates accessibility reduced-motion dampening (`<= 1.5 Hz`, attenuated streaks). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#ring = ring;

    const module = device.createShaderModule({
      label: 'transit-ride',
      code: TRANSIT_RIDE_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'transit-ride',
      entries: [
        { binding: 0, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 1, visibility: GPUShaderStage.FRAGMENT, buffer: { type: 'uniform' } },
        { binding: 2, visibility: GPUShaderStage.FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'transit-ride',
      layout: pipelineLayout,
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
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);

    if (gen !== this.#initGen) return;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'transit-ride-uniforms',
        size: TRANSIT_RIDE_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      paramsBuffer?.destroy();
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
    this.#pipeline = pipeline;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastActive = false;
    this.lastCoalesced = false;
    this.lastSpeedNorm = 0;
    this.lastClampedFlickerHz = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    if (!device || !pipeline || !paramsBuffer || !this.#ring) return;

    const packed = computeTransitRideUniformsInto(
      this.#uniforms,
      this.#telemetry,
      ctx.timeS,
      this.#reducedMotion,
      this.#packResult,
    );
    if (!packed.shouldDraw) return;

    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'transit-ride',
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
    if (shared && !shared.hasDepth) {
      const targets = (ctx as HifiFrameContext).targets;
      const tW = targets?.internalWidth;
      const tH = targets?.internalHeight;
      const rawW = tW !== undefined && Number.isFinite(tW) && tW >= 1 ? tW : ctx.width;
      const rawH = tH !== undefined && Number.isFinite(tH) && tH >= 1 ? tH : ctx.height;
      const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
      const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
      if (w > 0 && h > 0) {
        if (typeof shared.encoder.setViewport === 'function') {
          shared.encoder.setViewport(0, 0, w, h, 0, 1);
        }
        if (typeof shared.encoder.setScissorRect === 'function') {
          shared.encoder.setScissorRect(0, 0, w, h);
        }
      }
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastActive = true;
      this.lastCoalesced = true;
      this.lastSpeedNorm = packed.speedNorm;
      this.lastClampedFlickerHz = packed.clampedFlickerHz;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastActive = true;
    this.lastSpeedNorm = packed.speedNorm;
    this.lastClampedFlickerHz = packed.clampedFlickerHz;
  }

  destroy(): void {
    this.#initGen++;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastActive = false;
    this.lastCoalesced = false;
    this.lastSpeedNorm = 0;
    this.lastClampedFlickerHz = 0;
  }
}

const createTransitRidePass: RenderPassFactory = () => new TransitRidePass();
export default createTransitRidePass;
