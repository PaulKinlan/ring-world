// Stacked stone Trail Cairns & subtle warm Signal Beacons pass (`?flags=signal-cairns`).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces cleanly
// into depthless `ctx.sharedColorPass`, fast-skips at 0 GPU work when empty/dormant, and reads
// reversed-Z `depthTex` in both vertex and fragment shaders with zero per-frame allocations.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import cairnsBodyWgsl from './cairns.wgsl?raw';
import {
  createSignalCairnPackScratch,
  type PackedSignalCairnsResult,
  packSignalCairnsInto,
  SIGNAL_CAIRNS_FLAG,
  SIGNAL_CAIRNS_PASS_ORDER,
  SIGNAL_CAIRNS_UNIFORM_BYTES,
  SIGNAL_CAIRNS_UNIFORM_FLOATS,
  type SignalCairnRenderInput,
} from './types.ts';

/** Feature flag gating Signal Cairns & Beacons rendering (`?flags=signal-cairns`). */
export const flag = SIGNAL_CAIRNS_FLAG;

export { SIGNAL_CAIRNS_PASS_ORDER };

/** Composed WGSL source exported for inspection & shader verification. */
export const SIGNAL_CAIRNS_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${cairnsBodyWgsl}`;

export type SignalCairnsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'none-in-range'
  | 'zero-viewport';

const DEFAULT_STAR_RGB: readonly [number, number, number] = [1, 1, 1];

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class SignalCairnsPass implements RenderPass {
  readonly name = 'signal-cairns';
  readonly order = SIGNAL_CAIRNS_PASS_ORDER;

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
  #cairns: readonly SignalCairnRenderInput[] = [];

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(SIGNAL_CAIRNS_UNIFORM_FLOATS);
  readonly #scratch = createSignalCairnPackScratch();
  readonly #packResult: PackedSignalCairnsResult = { instanceCount: 0 };
  readonly #lightSample = createLightSample();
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
  lastSkipReason: SignalCairnsSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'signal-cairns',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Enables or mutes signal cairn rendering cleanly with zero GPU work when disabled. */
  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  /** Disables beacon lantern shimmer under `prefers-reduced-motion`. */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Replaces the active visible cairns/beacons list (`[]` fast-skips at zero cost). */
  setCairns(cairns: readonly SignalCairnRenderInput[]): void {
    this.#cairns = Array.isArray(cairns) ? cairns : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const module = device.createShaderModule({
      label: 'signal-cairns',
      code: SIGNAL_CAIRNS_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'signal-cairns',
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
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'signal-cairns',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
              alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha', operation: 'add' },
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

    let paramsBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'signal-cairns-uniforms',
        size: SIGNAL_CAIRNS_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      this.destroy();
      throw err;
    }

    this.#device = device;
    this.#layout = layout;
    this.#paramsBuffer = paramsBuffer;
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
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (!device || !pipeline || !paramsBuffer || !ring) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    if (this.#cairns.length === 0) {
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

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS) ? rawAbsS : 0;
    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camUClamped = Math.min(halfW, Math.max(-halfW, rawU));
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    this.#camPos.ts0 = Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0;
    this.#camPos.s = Number.isFinite(ctx.view.s) ? ctx.view.s : 0;
    this.#camPos.u = rawU;
    this.#camPos.h = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const light = lightAtInto(ring, camAbsS, camUClamped, safeTimeS, this.#lightSample);
    const packed = packSignalCairnsInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      light.sunDirLocal,
      ring.star?.colorRGB ?? DEFAULT_STAR_RGB,
      light.skyLight,
      this.#reducedMotion,
      this.#cairns,
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'none-in-range';
      return;
    }

    const uploadBytes = (4 + packed.instanceCount * 2) * 16;
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadBytes / 4);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'signal-cairns',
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
      applySharedColorViewport(shared.encoder, w, h);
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
    const paramsBuffer = this.#paramsBuffer;
    this.#initToken++;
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
    safeDestroy(paramsBuffer);
  }
}

const createSignalCairnsPass: RenderPassFactory = () => new SignalCairnsPass();
export default createSignalCairnsPass;
