// Auto-discovered Belt of Venus Antitwilight Arch & Zodiacal Light pass (`?flags=twilight-arch`, order 341).
// Coalesces cleanly into depthless & `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline`, with dynres-safe `internalWidth`/`internalHeight`,
// automatic `shader-f16` + `f32` fallback, strict open-sky reversed-Z depth gating, 0-draw fast-skips
// on cylinders/vacuum/wrecked/daylight, zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.

import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { featureLevelOf } from '../device/device.ts';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import {
  adaptSceneDepthWgsl,
  sceneDepthLayoutEntry,
  sceneDepthView,
} from '../frame/scene-depth.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import { createTwilightArchScratch, packTwilightArchInto } from './model.ts';
import twilightArchBodyWgsl from './twilight-arch.wgsl?raw';
import {
  TWILIGHT_ARCH_FLAG,
  TWILIGHT_ARCH_PASS_ORDER,
  TWILIGHT_ARCH_UNIFORM_BYTES,
  TWILIGHT_ARCH_UNIFORM_FLOATS,
  type TwilightArchDebugOverride,
  type TwilightArchOptions,
  type TwilightArchRegime,
  type TwilightArchSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=twilight-arch`). */
export const flag = TWILIGHT_ARCH_FLAG;
export { TWILIGHT_ARCH_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias ta_f = f32;\nalias ta_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias ta_f = f16;\nalias ta_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `TwilightArchPass`. */
export const TWILIGHT_ARCH_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  twilightArchBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `TwilightArchPass`. */
export const TWILIGHT_ARCH_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  twilightArchBodyWgsl,
);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export class TwilightArchPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'twilight-arch';
  readonly order = TWILIGHT_ARCH_PASS_ORDER;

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
  #override: TwilightArchDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(TWILIGHT_ARCH_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    TWILIGHT_ARCH_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(TWILIGHT_ARCH_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createTwilightArchScratch();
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
  lastSkipReason: TwilightArchSkipReason = 'uninitialized';
  /** Last active atmospheric regime (`'twilight' | 'zodiacal' | 'blend' | null`). */
  lastRegime: TwilightArchRegime | null = null;
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: TwilightArchOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'twilight-arch',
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

  setDebugOverride(override: TwilightArchDebugOverride | null): void {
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
        label: 'twilight-arch',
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
          sceneDepthLayoutEntry(device, 2, SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT),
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
            if (isStale()) throw asyncErr;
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
        const code = enableF16 ? TWILIGHT_ARCH_SHADER_F16_WGSL : TWILIGHT_ARCH_SHADER_WGSL;
        const module = device.createShaderModule({
          label: enableF16 ? 'twilight-arch.f16' : 'twilight-arch',
          code: adaptSceneDepthWgsl(code, featureLevelOf(device), ['depthTex']),
        });
        const [depthless, readOnlyDepth] = await Promise.all([
          createPipe({
            label: 'twilight-arch',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { TA_HW_DEPTH: 0 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { TA_HW_DEPTH: 0 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          createPipe({
            label: 'twilight-arch (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { TA_HW_DEPTH: 1 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { TA_HW_DEPTH: 1 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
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

      let hasF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline } | null;
      try {
        built = await buildPipelines(hasF16);
      } catch (err) {
        if (!hasF16 || isStale()) throw err;
        hasF16 = false;
        built = await buildPipelines(false);
      }
      if (!built || isStale()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'twilight-arch-uniforms',
        size: TWILIGHT_ARCH_UNIFORM_BYTES,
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
      this.#hasUploadedUniforms = false;
      this.#usingF16 = hasF16;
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
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const layout = device.createBindGroupLayout({
        label: 'twilight-arch',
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
          sceneDepthLayoutEntry(device, 2, SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT),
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
      const buildSync = (enableF16: boolean) => {
        const module = device.createShaderModule({
          label: enableF16 ? 'twilight-arch.f16' : 'twilight-arch',
          code: adaptSceneDepthWgsl(
            enableF16 ? TWILIGHT_ARCH_SHADER_F16_WGSL : TWILIGHT_ARCH_SHADER_WGSL,
            featureLevelOf(device),
            ['depthTex'],
          ),
        });
        return {
          depthless: device.createRenderPipeline({
            label: 'twilight-arch',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { TA_HW_DEPTH: 0 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { TA_HW_DEPTH: 0 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
          }),
          readOnlyDepth: device.createRenderPipeline({
            label: 'twilight-arch (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { TA_HW_DEPTH: 1 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { TA_HW_DEPTH: 1 },
              targets: additiveTargets,
            },
            primitive: { topology: 'triangle-list', cullMode: 'none' },
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        };
      };
      let hasF16 = wantsF16;
      let built: { depthless: GPURenderPipeline; readOnlyDepth: GPURenderPipeline };
      try {
        built = buildSync(hasF16);
      } catch {
        if (!hasF16) return false;
        hasF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'twilight-arch-uniforms',
        size: TWILIGHT_ARCH_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = built.depthless;
      this.#readOnlyDepthPipeline = built.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
      this.#hasUploadedUniforms = false;
      this.#usingF16 = hasF16;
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
    this.lastRegime = null;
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
    const packed = packTwilightArchInto(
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
    const layout = this.#layout;
    if (!pipeline || !paramsBuffer || !layout) {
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
    this.lastRegime = packed.regime;

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < TWILIGHT_ARCH_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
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
        TWILIGHT_ARCH_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = TWILIGHT_ARCH_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'twilight-arch',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
          { binding: 2, resource: sceneDepthView(device, ctx.depthView) },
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
  }
}

export function createTwilightArchPass(opts: TwilightArchOptions = {}): TwilightArchPass {
  return new TwilightArchPass(opts);
}

const factory: RenderPassFactory = () => createTwilightArchPass();
export default factory;
