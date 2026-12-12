// Auto-discovered Ice-Crystal Vertical Sun Pillars, Circumzenithal Arc & Aviation Subsun (`?flags=sun-pillars`, order 363).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, strict 0-draw fast-skips, zero per-frame allocations,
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
  READ_ONLY_DEPTH_STENCIL,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { createSunPillarsScratch, packSunPillarsInto } from './model.ts';
import sunPillarsBodyWgsl from './sun-pillars.wgsl?raw';
import {
  SUN_PILLARS_FLAG,
  SUN_PILLARS_PASS_ORDER,
  SUN_PILLARS_UNIFORM_BYTES,
  SUN_PILLARS_UNIFORM_FLOATS,
  type SunPillarsDebugOverride,
  type SunPillarsOptions,
  type SunPillarsSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=sun-pillars`). */
export const flag = SUN_PILLARS_FLAG;
export { SUN_PILLARS_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias sp_f = f32;\nalias sp_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias sp_f = f16;\nalias sp_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `SunPillarsPass`. */
export const SUN_PILLARS_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  sunPillarsBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `SunPillarsPass`. */
export const SUN_PILLARS_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  sunPillarsBodyWgsl,
);

function createPipeline(
  device: GPUDevice,
  desc: GPURenderPipelineDescriptor,
): Promise<GPURenderPipeline> {
  if (typeof device.createRenderPipelineAsync === 'function') {
    return device.createRenderPipelineAsync(desc).catch((err) => {
      if (typeof device.createRenderPipeline === 'function') {
        return device.createRenderPipeline(desc);
      }
      throw err;
    });
  }
  return Promise.resolve(device.createRenderPipeline(desc));
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class SunPillarsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sun-pillars';
  readonly order = SUN_PILLARS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #readOnlyHwDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: SunPillarsDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(SUN_PILLARS_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    SUN_PILLARS_UNIFORM_FLOATS,
  );
  readonly #uploadedUniforms = new Uint32Array(SUN_PILLARS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createSunPillarsScratch();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: SunPillarsSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` when deduplicated/skipped). */
  lastUploadedBytes = 0;

  constructor(opts: SunPillarsOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'sun-pillars',
      colorAttachments: [this.#colorAttachment],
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

  setDebugOverride(override: SunPillarsDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#device = device;
    this.#ring = ring;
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'sun-pillars',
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const buildAll = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'sun-pillars.f16' : 'sun-pillars',
          code: useF16 ? SUN_PILLARS_SHADER_F16_WGSL : SUN_PILLARS_SHADER_WGSL,
        });
        const baseDesc: GPURenderPipelineDescriptor = {
          label: 'sun-pillars',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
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
        const [pipelines, readOnlyHwDepth] = await Promise.all([
          createSharedColorPipelines(device, baseDesc, isStale),
          createPipeline(device, {
            ...baseDesc,
            label: 'sun-pillars (ro-depth hw-z)',
            fragment: baseDesc.fragment
              ? { ...baseDesc.fragment, constants: { SP_HW_DEPTH: 1 } }
              : undefined,
            depthStencil: { ...READ_ONLY_DEPTH_STENCIL, depthCompare: 'greater-equal' },
          }),
        ]);
        if (!pipelines || isStale()) {
          return null;
        }
        return {
          depthless: pipelines.depthless,
          readOnlyDepth: pipelines.readOnlyDepth,
          readOnlyHwDepth,
        };
      };

      let usedF16 = wantsF16;
      let built: {
        depthless: GPURenderPipeline;
        readOnlyDepth: GPURenderPipeline;
        readOnlyHwDepth: GPURenderPipeline;
      } | null;
      if (wantsF16) {
        try {
          built = await buildAll(true);
        } catch {
          if (isStale()) return;
          usedF16 = false;
          built = await buildAll(false);
        }
      } else {
        built = await buildAll(false);
      }
      if (!built || isStale()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'sun-pillars-uniforms',
        size: SUN_PILLARS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#readOnlyHwDepthPipeline = built.readOnlyHwDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = usedF16;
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
      const layout = device.createBindGroupLayout({
        label: 'sun-pillars',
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const buildSync = (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'sun-pillars.f16' : 'sun-pillars',
          code: useF16 ? SUN_PILLARS_SHADER_F16_WGSL : SUN_PILLARS_SHADER_WGSL,
        });
        const baseDesc: GPURenderPipelineDescriptor = {
          label: 'sun-pillars',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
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
        return {
          depthless: device.createRenderPipeline(baseDesc),
          readOnlyDepth: device.createRenderPipeline({
            ...baseDesc,
            label: 'sun-pillars (ro-depth)',
            depthStencil: READ_ONLY_DEPTH_STENCIL,
          }),
          readOnlyHwDepth: device.createRenderPipeline({
            ...baseDesc,
            label: 'sun-pillars (ro-depth hw-z)',
            fragment: baseDesc.fragment
              ? { ...baseDesc.fragment, constants: { SP_HW_DEPTH: 1 } }
              : undefined,
            depthStencil: { ...READ_ONLY_DEPTH_STENCIL, depthCompare: 'greater-equal' },
          }),
        };
      };
      let usedF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let built: {
        depthless: GPURenderPipeline;
        readOnlyDepth: GPURenderPipeline;
        readOnlyHwDepth: GPURenderPipeline;
      };
      try {
        built = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'sun-pillars-uniforms',
        size: SUN_PILLARS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#readOnlyHwDepthPipeline = built.readOnlyHwDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = usedF16;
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
    const packed = packSunPillarsInto(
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

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    if (!pipeline || !paramsBuffer || !this.#layout) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const roPipe =
      packed.subsunWeight <= 1e-4 && this.#readOnlyHwDepthPipeline
        ? this.#readOnlyHwDepthPipeline
        : this.#readOnlyDepthPipeline;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, roPipe);
    if (
      !(shared && sharedPipe) &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.lastSkipReason = 'active';

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < SUN_PILLARS_UNIFORM_FLOATS; i++) {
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
        SUN_PILLARS_UNIFORM_BYTES,
      );
      this.#uploadedUniforms.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = SUN_PILLARS_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'sun-pillars',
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
      shared.encoder.draw(6, 1);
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
      rp.draw(6, 1);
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
    this.#readOnlyHwDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
  }
}

export function createSunPillarsPass(opts: SunPillarsOptions = {}): SunPillarsPass {
  return new SunPillarsPass(opts);
}

const factory: RenderPassFactory = () => createSunPillarsPass();
export default factory;
