// Auto-discovered Nocturnal Galactic Plane Star-Cloud Band & Dark Interstellar Dust Rift pass
// (`?flags=galactic-rift`, unused order 382 = PASS_ORDER.clouds + 72).
// Dual habitat support: Open rings AND O'Neill Option B 60-deg glass window strips.
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, fast latitude/habitat early-outs before depth load,
// reversed-Z open-sky depth gate, strict 0-draw fast-skips, zero per-frame allocations, and exact 0-byte `reducedMotion`.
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
import galacticRiftBodyWgsl from './galactic-rift.wgsl?raw';
import { createGalacticRiftScratch, packGalacticRiftInto } from './model.ts';
import {
  GALACTIC_RIFT_FLAG,
  GALACTIC_RIFT_PASS_ORDER,
  GALACTIC_RIFT_UNIFORM_BYTES,
  GALACTIC_RIFT_UNIFORM_FLOATS,
  type GalacticRiftDebugOverride,
  type GalacticRiftMode,
  type GalacticRiftOptions,
  type GalacticRiftSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=galactic-rift`). */
export const flag = GALACTIC_RIFT_FLAG;
export { GALACTIC_RIFT_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias gr_f = f32;\nalias gr_vec2 = vec2<f32>;\nalias gr_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL =
  'enable f16;\nalias gr_f = f16;\nalias gr_vec2 = vec2<f16>;\nalias gr_vec3 = vec3<f16>;';

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> | GPURenderPipeline {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

/** Full composed `f32` WGSL source for `GalacticRiftPass`. */
export const GALACTIC_RIFT_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  galacticRiftBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `GalacticRiftPass`. */
export const GALACTIC_RIFT_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  galacticRiftBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class GalacticRiftPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'galactic-rift';
  readonly order = GALACTIC_RIFT_PASS_ORDER;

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
  #override: GalacticRiftDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(GALACTIC_RIFT_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    GALACTIC_RIFT_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(GALACTIC_RIFT_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createGalacticRiftScratch();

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
    label: 'galactic-rift',
    colorAttachments: [this.#colorAttachment],
  };

  readonly #roPassDesc: GPURenderPassDescriptor = {
    label: 'galactic-rift',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: GalacticRiftSkipReason = 'uninitialized';
  lastMode: GalacticRiftMode | null = null;
  lastBandPairs = 0;
  lastAtmoClarity = 0;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: GalacticRiftOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: GalacticRiftDebugOverride | null): void {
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
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'galactic-rift',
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
      const targets: GPUColorTargetState[] = [
        {
          format: SCENE_COLOR_FORMAT,
          blend: {
            color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
            alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
          },
        },
      ];
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };
      const createPipe = async (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await createPipeline(device, desc);
          } catch (asyncErr) {
            if (this.#initToken !== token || this.#destroyed) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };
      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'galactic-rift-f16' : 'galactic-rift-f32',
          code: enableF16 ? GALACTIC_RIFT_SHADER_F16_WGSL : GALACTIC_RIFT_SHADER_WGSL,
        });
        const depthless = await createPipe({
          label: 'galactic-rift',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main' },
          fragment: { module, entryPoint: 'fs_main', targets },
          primitive,
        });
        if (this.#initToken !== token || this.#destroyed) {
          return null;
        }

        const readOnlyDepth = await createPipe({
          label: 'galactic-rift (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', constants: { GR_HW_DEPTH: 1 } },
          fragment: { module, entryPoint: 'fs_main', targets },
          primitive,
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

      let hasF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(hasF16);
      } catch (err) {
        if (!hasF16 || this.#initToken !== token || this.#destroyed) throw err;
        hasF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'galactic-rift-uniforms',
        size: GALACTIC_RIFT_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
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
    this.lastMode = null;
    this.lastBandPairs = 0;
    this.lastAtmoClarity = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const layout = this.#layout;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const hasShared = Boolean(shared?.encoder && sharedPipe);
    const hasStandalone = Boolean(
      ctx?.colorView && typeof ctx?.encoder?.beginRenderPass === 'function',
    );
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!hasShared && !hasStandalone)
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
    const packed = packGalacticRiftInto(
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
    this.lastAtmoClarity = packed.atmoClarity;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < GALACTIC_RIFT_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          dirty = true;
          break;
        }
      }
    }
    if (dirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        GALACTIC_RIFT_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = GALACTIC_RIFT_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'galactic-rift',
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

    if (hasShared && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    const roDepthPipe = this.#readOnlyDepthPipeline;
    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      if (roDepthPipe) {
        this.#depthAttachment.view = ctx.depthView;
      }
      rp = ctx.encoder.beginRenderPass(roDepthPipe ? this.#roPassDesc : this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(roDepthPipe ?? pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6, 1);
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
    this.lastUploadedBytes = 0;
  }
}

export function createGalacticRiftPass(opts: GalacticRiftOptions = {}): GalacticRiftPass {
  return new GalacticRiftPass(opts);
}

const factory: RenderPassFactory = () => createGalacticRiftPass();
export default factory;
