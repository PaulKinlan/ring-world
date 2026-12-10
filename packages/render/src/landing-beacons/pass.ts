// Landing-zone beacons & approach light pillars pass (`?flags=landing-beacons`).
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
  createSharedColorPipelines,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  createLandingBeaconPackScratch,
  LANDING_BEACONS_FLAG,
  LANDING_BEACONS_HEADER_VEC4S,
  LANDING_BEACONS_ITEM_VEC4S,
  LANDING_BEACONS_PASS_ORDER,
  LANDING_BEACONS_UNIFORM_BYTES,
  LANDING_BEACONS_UNIFORM_FLOATS,
  type LandingBeaconPackScratch,
  type LandingBeaconRenderInput,
  type PackedLandingBeaconsResult,
  packLandingBeaconsInto,
} from './beacons.ts';
import beaconsBodyWgsl from './beacons.wgsl?raw';

/** Feature flag gating landing-zone beacons rendering (`?flags=landing-beacons`). */
export const flag = LANDING_BEACONS_FLAG;

export { LANDING_BEACONS_PASS_ORDER };

/** Composed WGSL source exported for inspection & shader checks. */
export const LANDING_BEACONS_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${beaconsBodyWgsl}`;

export type LandingBeaconsSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'empty'
  | 'none-in-range'
  | 'zero-viewport';

export class LandingBeaconsPass implements RenderPass {
  readonly name = 'landing-beacons';
  readonly order = LANDING_BEACONS_PASS_ORDER;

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
  #beacons: readonly LandingBeaconRenderInput[] = [];

  readonly #uniforms = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
  readonly #scratch: LandingBeaconPackScratch = createLandingBeaconPackScratch();
  readonly #packResult: PackedLandingBeaconsResult = { instanceCount: 0 };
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
  lastSkipReason: LandingBeaconsSkipReason = 'uninitialized';

  constructor() {
    this.#passDesc = {
      label: 'landing-beacons',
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

  /** Replaces the active visible landing beacons list (`[]` fast-skips at zero GPU cost). */
  setBeacons(beacons: readonly LandingBeaconRenderInput[]): void {
    this.#beacons = Array.isArray(beacons) ? beacons : [];
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    if (!device || typeof device !== 'object') {
      throw new TypeError('LandingBeaconsPass.init requires a GPUDevice');
    }
    const token = ++this.#initToken;
    this.#ring = ring;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const module = device.createShaderModule({
        label: 'landing-beacons',
        code: LANDING_BEACONS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'landing-beacons',
        entries: [
          { binding: 0, visibility: GPUShaderStage.VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPUShaderStage.FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'landing-beacons',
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
      if (!pipes || this.#initToken !== token) return;

      paramsBuffer = device.createBuffer({
        label: 'landing-beacons-uniforms',
        size: LANDING_BEACONS_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = pipes.depthless;
      this.#readOnlyDepthPipeline = pipes.readOnlyDepth;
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

    if (this.#beacons.length === 0) {
      this.lastSkipReason = 'empty';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const rawW =
      targets && Number.isFinite(targets.internalWidth) ? targets.internalWidth : ctx.width;
    const rawH =
      targets && Number.isFinite(targets.internalHeight) ? targets.internalHeight : ctx.height;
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
    const packed = packLandingBeaconsInto(
      this.#uniforms,
      this.#scratch,
      ring,
      this.#camPos,
      ctx.view.yaw,
      ctx.view.pitch,
      safeTimeS,
      this.#reducedMotion,
      this.#beacons,
      this.#packResult,
    );

    if (packed.instanceCount === 0) {
      this.lastSkipReason = 'none-in-range';
      return;
    }

    const uploadFloats =
      (LANDING_BEACONS_HEADER_VEC4S + packed.instanceCount * LANDING_BEACONS_ITEM_VEC4S) * 4;
    device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadFloats);

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'landing-beacons',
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

    // Draw 2 quads per beacon: ground landing ring (even) + sky-visible pillar (odd).
    const drawInstances = packed.instanceCount * 2;
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(4, drawInstances);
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
      try {
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(rp, w, h, ctx.width, ctx.height);
        rp.setPipeline(pipeline);
        rp.setBindGroup(0, this.#bindGroup);
        rp.draw(4, drawInstances);
      } finally {
        rp?.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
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

const createLandingBeaconsPass: RenderPassFactory = () => new LandingBeaconsPass();
export default createLandingBeaconsPass;
