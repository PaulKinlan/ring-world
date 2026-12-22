// The ring pulse (`?flags=ring-pulse`, design 79): a flash of light runs both ways round the ring,
// up the two sides of the arch, meets on the far side and comes home. One draw call while a pulse
// is out, and nothing drawn, uploaded or allocated per frame when there is none.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
  type SharedColorPipelinePair,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import bodyWgsl from './ring-pulse.wgsl?raw';
import {
  RING_PULSE_AFTERGLOW_S,
  RING_PULSE_DAY_COVER,
  RING_PULSE_DAY_GAIN,
  RING_PULSE_FLAG,
  RING_PULSE_PASS_ORDER,
  RING_PULSE_PEAK_EXPOSED_LUMINANCE,
  RING_PULSE_SEGMENTS,
  type RingPulseInput,
} from './types.ts';

export const flag = RING_PULSE_FLAG;

/** The composed shader, exported for tests and inspection. */
export const RING_PULSE_SHADER_WGSL = composeWgsl(
  FRAME_UNIFORMS_WGSL,
  CYLINDER_MATH_WGSL,
  `const PULSE_PEAK: f32 = ${RING_PULSE_PEAK_EXPOSED_LUMINANCE};
const PULSE_DAY_GAIN: f32 = ${RING_PULSE_DAY_GAIN};
const PULSE_DAY_COVER: f32 = ${RING_PULSE_DAY_COVER};
const PULSE_SEGMENTS: f32 = ${RING_PULSE_SEGMENTS}.0;`,
  bodyWgsl,
);

// Numeric WebGPU flags, so Node tests need no WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x8;
const GPU_USAGE_UNIFORM = 0x40;
const UNIFORM_FLOATS = 8;
const VERTICES = 2 * (RING_PULSE_SEGMENTS + 1);

const BLEND: GPUBlendState = {
  color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
  alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
};

/** Shortest signed distance along the ring from `from` to `to`, metres. */
function deltaS(from: number, to: number, circumferenceM: number): number {
  const d = (to - from) % circumferenceM;
  if (d > circumferenceM / 2) return d - circumferenceM;
  if (d < -circumferenceM / 2) return d + circumferenceM;
  return d;
}

export class RingPulsePass implements RenderPass {
  readonly name = 'ring-pulse';
  readonly order = RING_PULSE_PASS_ORDER;

  /** Wall clock in milliseconds. The ring's own time can be paused or sped up; a pulse is not. */
  readonly #nowMs: () => number;
  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipes: SharedColorPipelinePair | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #pulse: RingPulseInput | null = null;
  #startMs = 0;
  #reducedMotion = false;
  readonly #uniforms = new Float32Array(UNIFORM_FLOATS);
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'ring-pulse',
    colorAttachments: [this.#colorAttachment],
  };

  /** Draw calls in the last frame: 0 or 1. */
  lastDrawCalls = 0;

  constructor(nowMs: () => number = () => performance.now()) {
    this.#nowMs = nowMs;
  }

  /** True while a pulse is out or its glow is still fading. */
  get active(): boolean {
    return this.#pulse !== null;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Sends a pulse now, replacing one that is out. Null takes it away. */
  setPulse(pulse: RingPulseInput | null): void {
    const ok =
      pulse !== null &&
      Number.isFinite(pulse.originS) &&
      Number.isFinite(pulse.playS) &&
      pulse.playS > 0;
    this.#pulse = ok ? pulse : null;
    const ageS = pulse?.ageS ?? 0;
    this.#startMs = this.#nowMs() - (ageS > 0 && Number.isFinite(ageS) ? ageS * 1000 : 0);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    const layout = device.createBindGroupLayout({
      label: 'ring-pulse',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        { binding: 2, visibility: GPU_STAGE_FRAGMENT, texture: { sampleType: 'depth' } },
      ],
    });
    const module = device.createShaderModule({ label: 'ring-pulse', code: RING_PULSE_SHADER_WGSL });
    const pipes = await createSharedColorPipelines(
      device,
      {
        label: 'ring-pulse',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          targets: [{ format: SCENE_COLOR_FORMAT, blend: BLEND }],
        },
        primitive: { topology: 'triangle-strip', cullMode: 'none' },
      },
      () => this.#initToken !== token,
    );
    if (!pipes || this.#initToken !== token) return;
    this.#uniformBuffer = device.createBuffer({
      label: 'ring-pulse-uniforms',
      size: UNIFORM_FLOATS * 4,
      usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
    });
    this.#device = device;
    this.#layout = layout;
    this.#pipes = pipes;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#pulse = null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    const pulse = this.#pulse;
    if (!pulse) return;
    const elapsedS = (this.#nowMs() - this.#startMs) / 1000;
    if (elapsedS > pulse.playS + RING_PULSE_AFTERGLOW_S) {
      this.#pulse = null;
      return;
    }

    const device = this.#device;
    const pipes = this.#pipes;
    const layout = this.#layout;
    const uniformBuffer = this.#uniformBuffer;
    const ring = ctx.ring ?? this.#ring;
    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    if (!device || !pipes || !layout || !uniformBuffer || !ring) return;
    if (!ctx.view || !ctx.frameUniforms || !ctx.depthView) return;

    const view = ctx.view;
    const u = this.#uniforms;
    u[0] = deltaS(pulse.originS, view.ts0 * TILE_BASE_M + view.s, ring.circumferenceM);
    u[1] = view.u;
    u[2] = view.h;
    u[3] = ring.radiusM;
    u[4] = ring.widthM / 2;
    u[5] = elapsedS / pulse.playS;
    u[6] = pulse.playS;
    u[7] = this.#reducedMotion ? 1 : 0;
    for (let i = 0; i < UNIFORM_FLOATS; i++) if (!Number.isFinite(u[i])) return;
    device.queue.writeBuffer(uniformBuffer, 0, u);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'ring-pulse',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const sharedPipe = resolveSharedColorPipeline(shared, pipes.depthless, pipes.readOnlyDepth);
    if (shared && sharedPipe) {
      this.#draw(shared.encoder, sharedPipe, ctx);
      return;
    }
    if (!ctx.colorView || typeof ctx.encoder?.beginRenderPass !== 'function') return;
    this.#colorAttachment.view = ctx.colorView;
    const rp = ctx.encoder.beginRenderPass(this.#passDesc);
    try {
      applySharedColorViewport(
        rp,
        hifi.targets?.internalWidth,
        hifi.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      this.#draw(rp, pipes.depthless, ctx);
    } finally {
      rp.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
  }

  #draw(rp: GPURenderPassEncoder, pipeline: GPURenderPipeline, ctx: FrameContext): void {
    const targets = (ctx as HifiFrameContext).targets;
    applySharedColorViewport(
      rp,
      targets?.internalWidth,
      targets?.internalHeight,
      ctx.width,
      ctx.height,
    );
    rp.setPipeline(pipeline);
    rp.setBindGroup(0, this.#bindGroup);
    rp.draw(VERTICES, 2);
    this.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#initToken++;
    try {
      this.#uniformBuffer?.destroy();
    } catch {
      // The device may already be lost.
    }
    this.#uniformBuffer = null;
    this.#pipes = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#device = null;
    this.lastDrawCalls = 0;
  }
}

const createRingPulsePass: RenderPassFactory = () => new RingPulsePass();
export default createRingPulsePass;
