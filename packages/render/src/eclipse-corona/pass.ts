// Auto-discovered Ringworld Shadow-Square Eclipse Diamond-Ring & Chromospheric Rim render pass
// (`?flags=eclipse-corona`, unused order 331 = PASS_ORDER.clouds + 21).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, fast solar-cone / horizon / Option B barrel window early-outs
// before depth load, reversed-Z open-sky depth gate, strict 0-draw skips, zero per-frame allocations,
// and exact 0-byte `reducedMotion` freeze.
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
import { composeWgsl } from '../wgsl/index.ts';
import eclipseCoronaBodyWgsl from './eclipse-corona.wgsl?raw';
import { createEclipseCoronaScratch, packEclipseCoronaInto } from './model.ts';
import {
  ECLIPSE_CORONA_FLAG,
  ECLIPSE_CORONA_PASS_ORDER,
  ECLIPSE_CORONA_UNIFORM_BYTES,
  ECLIPSE_CORONA_UNIFORM_FLOATS,
  type EclipseCoronaDebugOverride,
  type EclipseCoronaHabitatMode,
  type EclipseCoronaOptions,
  type EclipseCoronaSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=eclipse-corona`). */
export const flag = ECLIPSE_CORONA_FLAG;
export { ECLIPSE_CORONA_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias ec_f = f32;\nalias ec_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias ec_f = f16;\nalias ec_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `EclipseCoronaPass`. */
export const ECLIPSE_CORONA_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  eclipseCoronaBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `EclipseCoronaPass`. */
export const ECLIPSE_CORONA_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  eclipseCoronaBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class EclipseCoronaPass implements RenderPass {
  readonly name = 'eclipse-corona';
  readonly order = ECLIPSE_CORONA_PASS_ORDER;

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
  #reducedMotion: boolean;
  #override: EclipseCoronaDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
  readonly #scratch = createEclipseCoronaScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'eclipse-corona',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: EclipseCoronaSkipReason = 'uninitialized';
  lastHabitatMode: EclipseCoronaHabitatMode | null = null;
  lastBandPairs = 0;
  lastDiamondWeight = 0;
  lastEncodeCpuMs = 0;

  constructor(opts: EclipseCoronaOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: EclipseCoronaDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#device = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
      const module = device.createShaderModule({
        label: hasF16 ? 'eclipse-corona-f16' : 'eclipse-corona-f32',
        code: hasF16 ? ECLIPSE_CORONA_SHADER_F16_WGSL : ECLIPSE_CORONA_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'eclipse-corona',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'eclipse-corona',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs_main' },
        fragment: {
          module,
          entryPoint: 'fs_main',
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

      const pipelines = await createSharedColorPipelines(
        device,
        baseDesc,
        () => this.#initToken !== token || this.#destroyed,
      );
      if (!pipelines || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'eclipse-corona-uniforms',
        size: ECLIPSE_CORONA_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipelines.depthless;
      this.#readOnlyDepthPipeline = pipelines.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    const t0 = performance.now();
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      this.lastHabitatMode = null;
      this.lastBandPairs = 0;
      this.lastDiamondWeight = 0;
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const lightTimeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packEclipseCoronaInto(
      ring,
      ctx.view,
      lightTimeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
    );
    this.lastHabitatMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;
    this.lastDiamondWeight = packed.diamondWeight;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    this.lastSkipReason = 'active';

    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      ECLIPSE_CORONA_UNIFORM_BYTES,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      if (!this.#layout) {
        this.lastEncodeCpuMs = performance.now() - t0;
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'eclipse-corona',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: ctx.depthView },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.#boundDepthView = ctx.depthView;
    }

    const shared = hifiCtx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawCalls = 1;
    } finally {
      rp?.end();
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    }
    this.lastEncodeCpuMs = performance.now() - t0;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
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
  }
}

export function createEclipseCoronaPass(opts: EclipseCoronaOptions = {}): EclipseCoronaPass {
  return new EclipseCoronaPass(opts);
}

const factory: RenderPassFactory = () => createEclipseCoronaPass();
export default factory;
