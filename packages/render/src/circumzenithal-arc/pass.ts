// Auto-discovered High-Altitude Prismatic Circumzenithal Overhead Ice-Crystal Arc pass
// (`?flags=circumzenithal-arc`, unused order 364 = PASS_ORDER.clouds + 54).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, strictly open-sky reversed-Z depth gating, 0-draw fast-skips
// outside sunElev [0.08, 0.56] / cylinders / vacuum / wrecked / away-from-zenith / disabled,
// zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.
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
import circumzenithalArcBodyWgsl from './circumzenithal-arc.wgsl?raw';
import { createCircumzenithalArcScratch, packCircumzenithalArcInto } from './model.ts';
import {
  CIRCUMZENITHAL_ARC_FLAG,
  CIRCUMZENITHAL_ARC_PASS_ORDER,
  CIRCUMZENITHAL_ARC_UNIFORM_BYTES,
  CIRCUMZENITHAL_ARC_UNIFORM_FLOATS,
  type CircumzenithalArcDebugOverride,
  type CircumzenithalArcOptions,
  type CircumzenithalArcSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=circumzenithal-arc`). */
export const flag = CIRCUMZENITHAL_ARC_FLAG;
/** Tight 16x1 curved sky-ribbon vertex count matching `circumzenithal-arc.wgsl`. */
export const CIRCUMZENITHAL_ARC_VERTEX_COUNT = 96;
export { CIRCUMZENITHAL_ARC_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias cza_f = f32;\nalias cza_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias cza_f = f16;\nalias cza_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `CircumzenithalArcPass`. */
export const CIRCUMZENITHAL_ARC_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  circumzenithalArcBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `CircumzenithalArcPass`. */
export const CIRCUMZENITHAL_ARC_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  circumzenithalArcBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class CircumzenithalArcPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'circumzenithal-arc';
  readonly order = CIRCUMZENITHAL_ARC_PASS_ORDER;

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
  #override: CircumzenithalArcDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    CIRCUMZENITHAL_ARC_UNIFORM_FLOATS,
  );
  readonly #uploadedUniforms = new Uint32Array(CIRCUMZENITHAL_ARC_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createCircumzenithalArcScratch();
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
  lastSkipReason: CircumzenithalArcSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Last CPU encode duration in milliseconds. */
  lastEncodeCpuMs = 0;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` when deduplicated/skipped). */
  lastUploadedBytes = 0;

  constructor(opts: CircumzenithalArcOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'circumzenithal-arc',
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

  setDebugOverride(override: CircumzenithalArcDebugOverride | null): void {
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
        label: 'circumzenithal-arc',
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
          label: useF16 ? 'circumzenithal-arc.f16' : 'circumzenithal-arc',
          code: useF16 ? CIRCUMZENITHAL_ARC_SHADER_F16_WGSL : CIRCUMZENITHAL_ARC_SHADER_WGSL,
        });
        const depthless = await createPipe({
          label: 'circumzenithal-arc',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { CZA_HW_DEPTH: 0 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { CZA_HW_DEPTH: 0 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
        });
        if (this.#initToken !== token || this.#destroyed) return null;

        const readOnlyDepth = await createPipe({
          label: 'circumzenithal-arc (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs', constants: { CZA_HW_DEPTH: 1 } },
          fragment: {
            module,
            entryPoint: 'fs',
            constants: { CZA_HW_DEPTH: 1 },
            targets: additiveTargets,
          },
          primitive: { topology: 'triangle-list', cullMode: 'none' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
        });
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
        label: 'circumzenithal-arc-uniforms',
        size: CIRCUMZENITHAL_ARC_UNIFORM_BYTES,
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
    const t0 = performance.now();
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;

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
      !this.#layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!sharedPipe &&
        (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.lastSkipReason = 'uninitialized';
      this.lastEncodeCpuMs = performance.now() - t0;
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
    const packed = packCircumzenithalArcInto(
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
      this.lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    this.lastSkipReason = 'active';

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < CIRCUMZENITHAL_ARC_UNIFORM_FLOATS; i++) {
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
        CIRCUMZENITHAL_ARC_UNIFORM_BYTES,
      );
      this.#uploadedUniforms.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = CIRCUMZENITHAL_ARC_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'circumzenithal-arc',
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
      shared.encoder.draw(CIRCUMZENITHAL_ARC_VERTEX_COUNT, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastEncodeCpuMs = performance.now() - t0;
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
      rp.draw(CIRCUMZENITHAL_ARC_VERTEX_COUNT, 1);
      this.lastDrawCalls = 1;
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.lastEncodeCpuMs = performance.now() - t0;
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
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
  }
}

export function createCircumzenithalArcPass(
  opts: CircumzenithalArcOptions = {},
): CircumzenithalArcPass {
  return new CircumzenithalArcPass(opts);
}

const factory: RenderPassFactory = () => createCircumzenithalArcPass();
export default factory;
