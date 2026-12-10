// Auto-discovered Nocturnal Deep-Sky Gegenschein Antisolar Counterglow render pass
// (`?flags=gegenschein`, unused order 323 = PASS_ORDER.clouds + 13).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, fast antisolar-cone / horizon / Option B barrel window early-outs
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
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import gegenscheinBodyWgsl from './gegenschein.wgsl?raw';
import { createGegenscheinScratch, packGegenscheinInto } from './model.ts';
import {
  GEGENSCHEIN_FLAG,
  GEGENSCHEIN_PASS_ORDER,
  GEGENSCHEIN_UNIFORM_BYTES,
  GEGENSCHEIN_UNIFORM_FLOATS,
  type GegenscheinDebugOverride,
  type GegenscheinHabitatMode,
  type GegenscheinOptions,
  type GegenscheinSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=gegenschein`). */
export const flag = GEGENSCHEIN_FLAG;
export { GEGENSCHEIN_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias gg_f = f32;\nalias gg_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias gg_f = f16;\nalias gg_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `GegenscheinPass`. */
export const GEGENSCHEIN_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  gegenscheinBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `GegenscheinPass`. */
export const GEGENSCHEIN_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  gegenscheinBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

async function createRenderPipelineCompat(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

export class GegenscheinPass implements RenderPass {
  readonly name = 'gegenschein';
  readonly order = GEGENSCHEIN_PASS_ORDER;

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
  #override: GegenscheinDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(GEGENSCHEIN_UNIFORM_FLOATS);
  readonly #scratch = createGegenscheinScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'gegenschein',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: GegenscheinSkipReason = 'uninitialized';
  lastHabitatMode: GegenscheinHabitatMode | null = null;
  lastBandPairs = 0;
  lastClarity = 0;

  constructor(opts: GegenscheinOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: GegenscheinDebugOverride | null): void {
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
        label: hasF16 ? 'gegenschein-f16' : 'gegenschein-f32',
        code: hasF16 ? GEGENSCHEIN_SHADER_F16_WGSL : GEGENSCHEIN_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'gegenschein',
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
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };

      const depthless = await createRenderPipelineCompat(device, {
        label: 'gegenschein',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs_main', constants: { GG_HW_DEPTH: 0 } },
        fragment: { module, entryPoint: 'fs_main', constants: { GG_HW_DEPTH: 0 }, targets },
        primitive,
      });
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      const readOnlyDepth = await createRenderPipelineCompat(device, {
        label: 'gegenschein (ro-depth)',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs_main', constants: { GG_HW_DEPTH: 1 } },
        fragment: { module, entryPoint: 'fs_main', constants: { GG_HW_DEPTH: 1 }, targets },
        primitive,
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      });
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'gegenschein-uniforms',
        size: GEGENSCHEIN_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = depthless;
      this.#readOnlyDepthPipeline = readOnlyDepth;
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
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe =
      pipeline && resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      this.lastHabitatMode = null;
      this.lastBandPairs = 0;
      this.lastClarity = 0;
      return;
    }

    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const lightTimeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packGegenscheinInto(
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
    this.lastClarity = packed.clarity;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';

    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      GEGENSCHEIN_UNIFORM_BYTES,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      if (!this.#layout) {
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'gegenschein',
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

    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    const standalonePipe = this.#readOnlyDepthPipeline ?? pipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(standalonePipe);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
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
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
  }
}

export function createGegenscheinPass(opts: GegenscheinOptions = {}): GegenscheinPass {
  return new GegenscheinPass(opts);
}

const factory: RenderPassFactory = () => createGegenscheinPass();
export default factory;
