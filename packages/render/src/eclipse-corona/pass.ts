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
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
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

async function createRenderPipelineCompat(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  return typeof device.createRenderPipelineAsync === 'function'
    ? device.createRenderPipelineAsync(desc)
    : device.createRenderPipeline(desc);
}

export class EclipseCoronaPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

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
  readonly #lastUploadedUniforms = new Float32Array(ECLIPSE_CORONA_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createEclipseCoronaScratch();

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
    label: 'eclipse-corona',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: EclipseCoronaSkipReason = 'uninitialized';
  lastHabitatMode: EclipseCoronaHabitatMode | null = null;
  lastBandPairs = 0;
  lastDiamondWeight = 0;
  lastUploadedBytes = 0;
  lastUsedF16 = false;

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
    this.#hasUploadedUniforms = false;
    this.#usingF16 = false;
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 = device.features?.has('shader-f16') === true;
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

      const compilePipelines = async (
        useF16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: useF16 ? 'eclipse-corona-f16' : 'eclipse-corona-f32',
          code: useF16 ? ECLIPSE_CORONA_SHADER_F16_WGSL : ECLIPSE_CORONA_SHADER_WGSL,
        });
        const depthless = await createRenderPipelineCompat(device, {
          label: 'eclipse-corona',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', constants: { EC_HW_DEPTH: 0 } },
          fragment: { module, entryPoint: 'fs_main', constants: { EC_HW_DEPTH: 0 }, targets },
          primitive,
        });
        if (this.#initToken !== token || this.#destroyed) {
          return null;
        }
        const readOnlyDepth = await createRenderPipelineCompat(device, {
          label: 'eclipse-corona (ro-depth)',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs_main', constants: { EC_HW_DEPTH: 1 } },
          fragment: { module, entryPoint: 'fs_main', constants: { EC_HW_DEPTH: 1 }, targets },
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

      let usedF16 = hasF16;
      let compiled: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      if (hasF16) {
        try {
          compiled = await compilePipelines(true);
        } catch {
          if (this.#initToken !== token || this.#destroyed) {
            return;
          }
          usedF16 = false;
          compiled = await compilePipelines(false);
        }
      } else {
        compiled = await compilePipelines(false);
      }

      if (!compiled || this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'eclipse-corona-uniforms',
        size: ECLIPSE_CORONA_UNIFORM_BYTES,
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
      this.#usingF16 = usedF16;
      this.lastUsedF16 = usedF16;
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
      this.lastHabitatMode = null;
      this.lastBandPairs = 0;
      this.lastDiamondWeight = 0;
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
      this.#cylinderSources,
      this.#scratch.result,
    );
    this.lastHabitatMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;
    this.lastDiamondWeight = packed.diamondWeight;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    this.lastSkipReason = 'active';

    let dirty = !this.#hasUploadedUniforms;
    if (!dirty) {
      for (let i = 0; i < ECLIPSE_CORONA_UNIFORM_FLOATS; i++) {
        if (this.#uniforms[i] !== this.#lastUploadedUniforms[i]) {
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
        ECLIPSE_CORONA_UNIFORM_BYTES,
      );
      this.#lastUploadedUniforms.set(this.#uniforms);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ECLIPSE_CORONA_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'eclipse-corona',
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
    this.lastUploadedBytes = 0;
    this.lastUsedF16 = false;
  }
}

export function createEclipseCoronaPass(opts: EclipseCoronaOptions = {}): EclipseCoronaPass {
  return new EclipseCoronaPass(opts);
}

const factory: RenderPassFactory = () => createEclipseCoronaPass();
export default factory;
