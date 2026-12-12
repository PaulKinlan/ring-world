// Auto-discovered Solar Upper Tangent Arc & Circumscribed Ice Halo pass
// (`?flags=tangent-halo`, unused order 394 = PASS_ORDER.clouds + 84).
// Dual habitat support: Open rings sky dome AND O'Neill Option B 60-deg glass window strips.
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, fast solar-cone & habitat early-outs before depth load,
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
import { createTangentHaloScratch, packTangentHaloInto } from './model.ts';
import tangentHaloBodyWgsl from './tangent-halo.wgsl?raw';
import {
  TANGENT_HALO_FLAG,
  TANGENT_HALO_PASS_ORDER,
  TANGENT_HALO_UNIFORM_BYTES,
  TANGENT_HALO_UNIFORM_FLOATS,
  type TangentHaloDebugOverride,
  type TangentHaloMode,
  type TangentHaloOptions,
  type TangentHaloSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=tangent-halo`). */
export const flag = TANGENT_HALO_FLAG;
export { TANGENT_HALO_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias th_f = f32;\nalias th_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias th_f = f16;\nalias th_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `TangentHaloPass`. */
export const TANGENT_HALO_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  tangentHaloBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `TangentHaloPass`. */
export const TANGENT_HALO_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  tangentHaloBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class TangentHaloPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'tangent-halo';
  readonly order = TANGENT_HALO_PASS_ORDER;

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
  #override: TangentHaloDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(TANGENT_HALO_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    TANGENT_HALO_UNIFORM_FLOATS,
  );
  readonly #uploadedUniforms = new Uint32Array(TANGENT_HALO_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createTangentHaloScratch();

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'tangent-halo',
    colorAttachments: [this.#colorAttachment],
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: TangentHaloSkipReason = 'uninitialized';
  lastMode: TangentHaloMode | null = null;
  lastBandPairs = 0;
  lastCircumMorph = 0;
  lastUploadedBytes = 0;

  constructor(opts: TangentHaloOptions = {}) {
    this.#reducedMotion = opts.reducedMotion === true;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setDebugOverride(override: TangentHaloDebugOverride | null): void {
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'tangent-halo',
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
      const createPipe = (desc: GPURenderPipelineDescriptor) => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          return device.createRenderPipelineAsync(desc).catch((err) => {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw err;
          });
        }
        return Promise.resolve(device.createRenderPipeline(desc));
      };
      const buildPair = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'tangent-halo-f16' : 'tangent-halo-f32',
          code: useF16 ? TANGENT_HALO_SHADER_F16_WGSL : TANGENT_HALO_SHADER_WGSL,
        });
        const fragmentState: GPUFragmentState = {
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
        };
        const baseDesc: GPURenderPipelineDescriptor = {
          label: 'tangent-halo',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main' },
          fragment: fragmentState,
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        };
        const depthless = await createPipe(baseDesc);
        if (this.#initToken !== token || this.#destroyed) return null;

        const roDesc: GPURenderPipelineDescriptor = {
          ...baseDesc,
          label: 'tangent-halo (ro-depth)',
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
          fragment: {
            ...fragmentState,
            constants: { TH_HW_DEPTH: 1 },
          },
        };
        const readOnlyDepth = await createPipe(roDesc);
        if (this.#initToken !== token || this.#destroyed) return null;
        return { depthless, readOnlyDepth };
      };

      let usedF16 = wantsF16;
      let pair: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      if (wantsF16) {
        try {
          pair = await buildPair(true);
        } catch {
          if (this.#initToken !== token || this.#destroyed) return;
          usedF16 = false;
          pair = await buildPair(false);
        }
      } else {
        pair = await buildPair(false);
      }
      if (!pair || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'tangent-halo-uniforms',
        size: TANGENT_HALO_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pair.depthless;
      this.#readOnlyDepthPipeline = pair.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = usedF16;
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
    this.lastMode = null;
    this.lastBandPairs = 0;
    this.lastCircumMorph = 0;
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const sharedPipe = pipeline
      ? resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline)
      : null;
    const canCoalesce = Boolean(shared && sharedPipe);
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !this.#layout ||
      !ring ||
      !ctx?.view ||
      !ctx.depthView ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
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

    const lightTimeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packTangentHaloInto(
      ring,
      ctx.view,
      lightTimeS,
      w,
      h,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
      this.#cylinderSources,
    );
    this.lastCircumMorph = packed.circumMorph;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';
    this.lastMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < TANGENT_HALO_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#uploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        TANGENT_HALO_UNIFORM_BYTES,
      );
      this.#uploadedUniforms.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = TANGENT_HALO_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'tangent-halo',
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

    if (canCoalesce && shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3, 1);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#hasUploadedUniforms = false;
    this.lastUploadedBytes = 0;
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

export function createTangentHaloPass(opts: TangentHaloOptions = {}): TangentHaloPass {
  return new TangentHaloPass(opts);
}

const factory: RenderPassFactory = () => createTangentHaloPass();
export default factory;
