// Auto-discovered Nocturnal Zodiacal Light Cone, Ecliptic Dust Band & Gegenschein pass
// (`?flags=zodiacal-band`, unused order 362 = PASS_ORDER.clouds + 52).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, strictly open-sky reversed-Z depth gating, 0-draw fast-skips
// on closed cylinders/wrecked/daylight/disabled, zero per-frame allocations, and exact 0-byte `reducedMotion`.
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
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { createZodiacalBandScratch, packZodiacalBandInto } from './model.ts';
import {
  ZODIACAL_BAND_FLAG,
  ZODIACAL_BAND_PASS_ORDER,
  ZODIACAL_BAND_UNIFORM_BYTES,
  ZODIACAL_BAND_UNIFORM_FLOATS,
  type ZodiacalBandDebugOverride,
  type ZodiacalBandOptions,
  type ZodiacalBandSkipReason,
} from './types.ts';
import zodiacalBandBodyWgsl from './zodiacal-band.wgsl?raw';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=zodiacal-band`). */
export const flag = ZODIACAL_BAND_FLAG;
export { ZODIACAL_BAND_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias zb_f = f32;\nalias zb_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias zb_f = f16;\nalias zb_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `ZodiacalBandPass`. */
export const ZODIACAL_BAND_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  zodiacalBandBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `ZodiacalBandPass`. */
export const ZODIACAL_BAND_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  zodiacalBandBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

function u32SliceChanged(src: Uint32Array, prev: Uint32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (src[i] !== prev[i]) return true;
  }
  return false;
}

function copyU32Slice(src: Uint32Array, dst: Uint32Array, count: number): void {
  for (let i = 0; i < count; i++) {
    dst[i] = src[i] ?? 0;
  }
}

export class ZodiacalBandPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'zodiacal-band';
  readonly order = ZODIACAL_BAND_PASS_ORDER;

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
  #override: ZodiacalBandDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    this.#uniforms.length,
  );
  readonly #lastUniformsU32 = new Uint32Array(ZODIACAL_BAND_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createZodiacalBandScratch();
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

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: ZodiacalBandSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Bytes uploaded to GPU buffers on the last `encode()` call (`0` on unchanged steady frames). */
  lastUploadedBytes = 0;

  constructor(opts: ZodiacalBandOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'zodiacal-band',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setDebugOverride(override: ZodiacalBandDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'zodiacal-band',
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
      const additiveTargets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      const compilePair = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const code = useF16 ? ZODIACAL_BAND_SHADER_F16_WGSL : ZODIACAL_BAND_SHADER_WGSL;
        const module = device.createShaderModule({
          label: useF16 ? 'zodiacal-band.f16' : 'zodiacal-band',
          code,
        });
        const depthless = await createPipe({
          label: 'zodiacal-band',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { ZB_HW_DEPTH: 0 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { ZB_HW_DEPTH: 0 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        });
        if (this.#initToken !== token || this.#destroyed) {
          return null;
        }
        const readOnlyDepth = await createPipe({
          label: 'zodiacal-band (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { ZB_HW_DEPTH: 1 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { ZB_HW_DEPTH: 1 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
        if (this.#initToken !== token || this.#destroyed) {
          return null;
        }
        return { depthless, readOnlyDepth };
      };

      let usingF16 = wantsF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        compiled = await compilePair(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) {
          throw err;
        }
        usingF16 = false;
        compiled = await compilePair(false);
      }
      if (!compiled || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'zodiacal-band-uniforms',
        size: ZODIACAL_BAND_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = compiled.depthless;
      this.#readOnlyDepthPipeline = compiled.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usingF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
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
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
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
      !layout ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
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

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packZodiacalBandInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';

    if (
      !this.#hasUploadedUniforms ||
      u32SliceChanged(this.#uniformsU32, this.#lastUniformsU32, ZODIACAL_BAND_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        ZODIACAL_BAND_UNIFORM_BYTES,
      );
      copyU32Slice(this.#uniformsU32, this.#lastUniformsU32, ZODIACAL_BAND_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ZODIACAL_BAND_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'zodiacal-band',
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
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

export function createZodiacalBandPass(opts: ZodiacalBandOptions = {}): ZodiacalBandPass {
  return new ZodiacalBandPass(opts);
}

const factory: RenderPassFactory = () => createZodiacalBandPass();
export default factory;
