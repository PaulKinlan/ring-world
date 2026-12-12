// Auto-discovered Nocturnal Orbital Airglow Limb pass (`?flags=airglow-limb`, order 352).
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
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import airglowLimbBodyWgsl from './airglow-limb.wgsl?raw';
import { createAirglowLimbScratch, packAirglowLimbInto } from './model.ts';
import {
  AIRGLOW_LIMB_FLAG,
  AIRGLOW_LIMB_PASS_ORDER,
  AIRGLOW_LIMB_UNIFORM_BYTES,
  AIRGLOW_LIMB_UNIFORM_FLOATS,
  type AirglowLimbDebugOverride,
  type AirglowLimbOptions,
  type AirglowLimbSkipReason,
} from './types.ts';

// Numeric WebGPU bitflags so Node unit tests run cleanly without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;
const AIRGLOW_LIMB_VERTEX_COUNT = 6;

/** Feature flag gating this pass (`?flags=airglow-limb`). */
export const flag = AIRGLOW_LIMB_FLAG;
export { AIRGLOW_LIMB_PASS_ORDER };

const F32_ALIAS_WGSL = 'alias ag_f = f32;\nalias ag_vec3 = vec3<f32>;';
const F16_ALIAS_WGSL = 'enable f16;\nalias ag_f = f16;\nalias ag_vec3 = vec3<f16>;';

/** Full composed `f32` WGSL source for `AirglowLimbPass`. */
export const AIRGLOW_LIMB_SHADER_WGSL = composeWgsl(
  F32_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  airglowLimbBodyWgsl,
);

/** Full composed `shader-f16` WGSL source for `AirglowLimbPass`. */
export const AIRGLOW_LIMB_SHADER_F16_WGSL = composeWgsl(
  F16_ALIAS_WGSL,
  FRAME_UNIFORMS_WGSL,
  airglowLimbBodyWgsl,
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
  isStale: () => boolean,
): Promise<GPURenderPipeline> {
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
}

export class AirglowLimbPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'airglow-limb';
  readonly order = AIRGLOW_LIMB_PASS_ORDER;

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
  #override: AirglowLimbDebugOverride | null = null;
  #destroyed = false;
  #usingF16 = false;

  readonly #uniforms = new Float32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    AIRGLOW_LIMB_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(AIRGLOW_LIMB_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #scratch = createAirglowLimbScratch();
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
  lastSkipReason: AirglowLimbSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Uniform bytes uploaded via `writeBuffer` on the last frame (`0` on skip or steady-state dedup). */
  lastUploadedBytes = 0;

  constructor(opts: AirglowLimbOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'airglow-limb',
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

  setDebugOverride(override: AirglowLimbDebugOverride | null): void {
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
        label: 'airglow-limb',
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
      const colorTarget: GPUColorTargetState = {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      };
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };

      const buildPipelines = async (
        enableF16: boolean,
      ): Promise<{
        depthlessPipeline: GPURenderPipeline;
        roDepthPipeline: GPURenderPipeline;
      } | null> => {
        const code = enableF16 ? AIRGLOW_LIMB_SHADER_F16_WGSL : AIRGLOW_LIMB_SHADER_WGSL;
        const module = device.createShaderModule({
          label: enableF16 ? 'airglow-limb.f16' : 'airglow-limb',
          code,
        });
        const [depthlessPipeline, roDepthPipeline] = await Promise.all([
          createRenderPipelineCompat(
            device,
            {
              label: 'airglow-limb',
              layout: pipelineLayout,
              vertex: { module, entryPoint: 'vs', constants: { AG_HW_DEPTH: 0 } },
              fragment: {
                module,
                entryPoint: 'fs',
                constants: { AG_HW_DEPTH: 0 },
                targets: [colorTarget],
              },
              primitive,
            },
            isStale,
          ),
          createRenderPipelineCompat(
            device,
            {
              label: 'airglow-limb (ro-depth)',
              layout: pipelineLayout,
              vertex: { module, entryPoint: 'vs', constants: { AG_HW_DEPTH: 1 } },
              fragment: {
                module,
                entryPoint: 'fs',
                constants: { AG_HW_DEPTH: 1 },
                targets: [colorTarget],
              },
              primitive,
              depthStencil: {
                format: SCENE_DEPTH_FORMAT,
                depthWriteEnabled: false,
                depthCompare: 'greater-equal',
              },
            },
            isStale,
          ),
        ]);
        if (isStale()) return null;
        return { depthlessPipeline, roDepthPipeline };
      };

      let hasF16 = wantsF16;
      let built: {
        depthlessPipeline: GPURenderPipeline;
        roDepthPipeline: GPURenderPipeline;
      } | null;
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
        label: 'airglow-limb-uniforms',
        size: AIRGLOW_LIMB_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (isStale()) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = built.depthlessPipeline;
      this.#readOnlyDepthPipeline = built.roDepthPipeline;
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
        label: 'airglow-limb',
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
      const colorTarget: GPUColorTargetState = {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      };
      const primitive: GPUPrimitiveState = { topology: 'triangle-list', cullMode: 'none' };
      const buildSync = (enableF16: boolean) => {
        const module = device.createShaderModule({
          label: enableF16 ? 'airglow-limb.f16' : 'airglow-limb',
          code: enableF16 ? AIRGLOW_LIMB_SHADER_F16_WGSL : AIRGLOW_LIMB_SHADER_WGSL,
        });
        return {
          depthlessPipeline: device.createRenderPipeline({
            label: 'airglow-limb',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { AG_HW_DEPTH: 0 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { AG_HW_DEPTH: 0 },
              targets: [colorTarget],
            },
            primitive,
          }),
          roDepthPipeline: device.createRenderPipeline({
            label: 'airglow-limb (ro-depth)',
            layout: pipelineLayout,
            vertex: { module, entryPoint: 'vs', constants: { AG_HW_DEPTH: 1 } },
            fragment: {
              module,
              entryPoint: 'fs',
              constants: { AG_HW_DEPTH: 1 },
              targets: [colorTarget],
            },
            primitive,
            depthStencil: {
              format: SCENE_DEPTH_FORMAT,
              depthWriteEnabled: false,
              depthCompare: 'greater-equal',
            },
          }),
        };
      };
      let hasF16 = wantsF16;
      let built: { depthlessPipeline: GPURenderPipeline; roDepthPipeline: GPURenderPipeline };
      try {
        built = buildSync(hasF16);
      } catch {
        if (!hasF16) return false;
        hasF16 = false;
        built = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'airglow-limb-uniforms',
        size: AIRGLOW_LIMB_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = built.depthlessPipeline;
      this.#readOnlyDepthPipeline = built.roDepthPipeline;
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
    this.lastUploadedBytes = 0;

    const device = this.#device;
    const ring = ctx?.ring ?? this.#ring;
    if (this.#destroyed || !device || !ring || !ctx?.view || !ctx.frameUniforms || !ctx.depthView) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (!shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !canCoalesce &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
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
    const packed = packAirglowLimbInto(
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

    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < AIRGLOW_LIMB_UNIFORM_FLOATS; i++) {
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
        AIRGLOW_LIMB_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = AIRGLOW_LIMB_UNIFORM_BYTES;
    }

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      this.#bindGroup = device.createBindGroup({
        label: 'airglow-limb',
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
      shared.encoder.draw(AIRGLOW_LIMB_VERTEX_COUNT, 1);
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
      rp.draw(AIRGLOW_LIMB_VERTEX_COUNT, 1);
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

export function createAirglowLimbPass(opts: AirglowLimbOptions = {}): AirglowLimbPass {
  return new AirglowLimbPass(opts);
}

const factory: RenderPassFactory = () => createAirglowLimbPass();
export default factory;
