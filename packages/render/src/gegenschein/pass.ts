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
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import gegenscheinBodyWgsl from './gegenschein.wgsl?raw';
import {
  createGegenscheinScratch,
  type MutableGegenscheinPackResult,
  packGegenscheinInto,
} from './model.ts';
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
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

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
  readonly #uniformBits = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformBits = new Uint32Array(GEGENSCHEIN_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createGegenscheinScratch();
  readonly #packResult: MutableGegenscheinPackResult = {
    active: false,
    reason: 'uninitialized',
    mode: null,
    bandPairs: 0,
    sunElevRad: 0,
    clarity: 0,
    strength: 0,
  };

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
  lastUploadedBytes = 0;
  lastUsedF16 = false;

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
    ++this.#initToken;
    this.#destroyed = false;
    this.#device = device;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#hasUploadedUniforms = false;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (this.#destroyed || !this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => this.#initToken !== token || this.#destroyed || this.#pipeline !== null;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      let useF16 = device.features?.has('shader-f16') === true;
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

      const buildPipelines = async (
        f16: boolean,
      ): Promise<{ depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null> => {
        const module = device.createShaderModule({
          label: f16 ? 'gegenschein-f16' : 'gegenschein-f32',
          code: f16 ? GEGENSCHEIN_SHADER_F16_WGSL : GEGENSCHEIN_SHADER_WGSL,
        });
        const [depthless, readOnlyDepth] = await Promise.all([
          createRenderPipelineCompat(device, {
            label: 'gegenschein',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GG_HW_DEPTH: 0 } },
            fragment: { module, entryPoint: 'fs_main', constants: { GG_HW_DEPTH: 0 }, targets },
            primitive,
          }),
          createRenderPipelineCompat(device, {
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
          }),
        ]);
        if (isStale()) {
          return null;
        }
        return { depthless, readOnlyDepth };
      };

      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || isStale()) {
          throw err;
        }
        useF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || isStale()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'gegenschein-uniforms',
        size: GEGENSCHEIN_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(paramsBuffer);
      if (this.#initToken === token && !this.#destroyed && !this.#pipeline) {
        this.destroy();
      }
      throw err;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#paramsBuffer && this.#layout) return true;
    if (this.#destroyed) return false;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let paramsBuffer: GPUBuffer | null = null;
    try {
      let useF16 = device.features?.has('shader-f16') === true;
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
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'gegenschein-f16' : 'gegenschein-f32',
          code: f16 ? GEGENSCHEIN_SHADER_F16_WGSL : GEGENSCHEIN_SHADER_WGSL,
        });
        return {
          depthless: device.createRenderPipeline({
            label: 'gegenschein',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs_main', constants: { GG_HW_DEPTH: 0 } },
            fragment: { module, entryPoint: 'fs_main', constants: { GG_HW_DEPTH: 0 }, targets },
            primitive,
          }),
          readOnlyDepth: device.createRenderPipeline({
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
          }),
        };
      };
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        built = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'gegenschein-uniforms',
        size: GEGENSCHEIN_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
      return true;
    } catch {
      safeDestroy(paramsBuffer);
      return false;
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
    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !device ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.depthView ||
      (!canCoalesce &&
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
      this.#cylinderSources,
      this.#packResult,
    );
    this.lastHabitatMode = packed.mode;
    this.lastBandPairs = packed.bandPairs;
    this.lastClarity = packed.clarity;
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !layout || !paramsBuffer) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (
      !sharedPipe &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.lastSkipReason = 'active';

    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < GEGENSCHEIN_UNIFORM_FLOATS; i++) {
        if (this.#uniformBits[i] !== this.#uploadedUniformBits[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#uploadedUniformBits.set(this.#uniformBits);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        GEGENSCHEIN_UNIFORM_BYTES,
      );
      this.lastUploadedBytes = GEGENSCHEIN_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'gegenschein',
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
    this.lastUsedF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

export function createGegenscheinPass(opts: GegenscheinOptions = {}): GegenscheinPass {
  return new GegenscheinPass(opts);
}

const factory: RenderPassFactory = () => createGegenscheinPass();
export default factory;
