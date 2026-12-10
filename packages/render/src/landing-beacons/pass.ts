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
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createLandingBeaconPackScratch,
  LANDING_BEACONS_FLAG,
  LANDING_BEACONS_HDR_CAP,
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

const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating landing-zone beacons rendering (`?flags=landing-beacons`). */
export const flag = LANDING_BEACONS_FLAG;

export { LANDING_BEACONS_HDR_CAP, LANDING_BEACONS_PASS_ORDER };

export interface LandingBeaconsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

const F32_ALIAS_WGSL =
  'alias lb_f = f32;\nalias lb_vec2 = vec2<f32>;\nalias lb_vec3 = vec3<f32>;\nalias lb_vec4 = vec4<f32>;';
const F16_ALIAS_WGSL =
  'enable f16;\nalias lb_f = f16;\nalias lb_vec2 = vec2<f16>;\nalias lb_vec3 = vec3<f16>;\nalias lb_vec4 = vec4<f16>;';

/** Builds composed `LandingBeaconsPass` WGSL with optional hardware `shader-f16`. */
export function buildLandingBeaconsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? F16_ALIAS_WGSL : F32_ALIAS_WGSL,
    FRAME_UNIFORMS_WGSL,
    beaconsBodyWgsl,
  );
}

/** Composed pure-`f32` WGSL source exported for inspection & non-f16 fallback. */
export const LANDING_BEACONS_SHADER_WGSL = buildLandingBeaconsShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `LandingBeaconsPass`. */
export const LANDING_BEACONS_SHADER_F16_WGSL = buildLandingBeaconsShaderWgsl(true);

async function createRenderPipelineCompat(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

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
  #usingF16 = false;
  #beacons: readonly LandingBeaconRenderInput[] = [];

  readonly #uniforms = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(LANDING_BEACONS_UNIFORM_FLOATS);
  #lastUploadedFloats = 0;
  readonly #scratch: LandingBeaconPackScratch = createLandingBeaconPackScratch();
  readonly #packResult: PackedLandingBeaconsResult = { instanceCount: 0 };
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastInstanceCount = 0;
  lastCoalesced = false;
  lastActive = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;
  lastSkipReason: LandingBeaconsSkipReason = 'uninitialized';

  constructor(options?: LandingBeaconsPassOptions) {
    if (options?.active !== undefined) {
      this.#active = Boolean(options.active);
    }
    if (options?.reducedMotion !== undefined) {
      this.#reducedMotion = Boolean(options.reducedMotion);
    }
    this.#passDesc = {
      label: 'landing-beacons',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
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
      const layout = device.createBindGroupLayout({
        label: 'landing-beacons',
        entries: [
          { binding: 0, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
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
      const primitive: GPUPrimitiveState = { topology: 'triangle-strip', cullMode: 'none' };

      const compilePair = async (
        tryF16: boolean,
      ): Promise<[GPURenderPipeline, GPURenderPipeline] | null> => {
        const module = device.createShaderModule({
          label: tryF16 ? 'landing-beacons-f16' : 'landing-beacons',
          code: tryF16 ? LANDING_BEACONS_SHADER_F16_WGSL : LANDING_BEACONS_SHADER_WGSL,
        });
        const depthlessPipe = await createRenderPipelineCompat(device, {
          label: 'landing-beacons',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { LB_HW_DEPTH: 0 } },
          fragment: { module, entryPoint: 'fs', constants: { LB_HW_DEPTH: 0 }, targets },
          primitive,
        });
        if (this.#initToken !== token) return null;

        const roPipe = await createRenderPipelineCompat(device, {
          label: 'landing-beacons (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { LB_HW_DEPTH: 1 } },
          fragment: { module, entryPoint: 'fs', constants: { LB_HW_DEPTH: 1 }, targets },
          primitive,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
        if (this.#initToken !== token) return null;
        return [depthlessPipe, roPipe];
      };

      let useF16 = device.features?.has('shader-f16') === true;
      let pair: [GPURenderPipeline, GPURenderPipeline] | null;
      try {
        pair = await compilePair(useF16);
      } catch (err) {
        if (!useF16 || this.#initToken !== token) throw err;
        useF16 = false;
        pair = await compilePair(false);
      }
      if (!pair || this.#initToken !== token) return;
      const [depthless, readOnlyDepth] = pair;

      paramsBuffer = device.createBuffer({
        label: 'landing-beacons-uniforms',
        size: LANDING_BEACONS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#paramsBuffer = paramsBuffer;
      this.#pipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#lastUploadedFloats = 0;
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
    const paramsBuffer = this.#paramsBuffer;
    const ring = (ctx as { readonly ring?: RingSpec }).ring ?? this.#ring;
    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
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
    let uniformChanged = uploadFloats !== this.#lastUploadedFloats;
    if (!uniformChanged) {
      for (let i = 0; i < uploadFloats; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(paramsBuffer, 0, this.#uniforms, 0, uploadFloats);
      for (let i = 0; i < uploadFloats; i++) {
        this.#lastUploadedUniforms[i] = this.#uniforms[i] as number;
      }
      this.#lastUploadedFloats = uploadFloats;
      this.lastUploadedBytes = uploadFloats * 4;
    }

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

    const standalonePipe = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, w, h, ctx.width, ctx.height);
      rp.setPipeline(standalonePipe);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(4, drawInstances);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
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
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.#lastUploadedFloats = 0;
    this.lastInstanceCount = 0;
    this.lastCoalesced = false;
    this.lastActive = false;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

export function createLandingBeaconsPass(options?: LandingBeaconsPassOptions): LandingBeaconsPass {
  return new LandingBeaconsPass(options);
}

const landingBeaconsPassFactory: RenderPassFactory = () => createLandingBeaconsPass();
export default landingBeaconsPassFactory;
