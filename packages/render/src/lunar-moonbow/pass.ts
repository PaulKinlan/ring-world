// Auto-discovered Archlight & Nocturnal Moonbow render pass (`?flags=lunar-moonbow`,
// order 388 = PASS_ORDER.clouds + 78). Coalesces cleanly into depthless & `hasReadOnlyDepth`
// `ctx.sharedColorPass` via `createSharedColorPipelines`/`resolveSharedColorPipeline` with
// HiFi-TAA dynres-safe `applySharedColorViewport`, automatic `shader-f16` + `f32` fallback,
// reversed-Z depth-aware sky/mist fade (0 RGB on crisp nearby terrain <= 110 m), dual open-ring
// & O'Neill Option B support, strict 0-draw skips, zero per-frame allocations, and exact 0-byte
// `reducedMotion` freeze.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import lunarMoonbowBodyWgsl from './lunar-moonbow.wgsl?raw';
import { createLunarMoonbowScratch, packLunarMoonbowInto } from './model.ts';
import {
  LUNAR_MOONBOW_FLAG,
  LUNAR_MOONBOW_PASS_ORDER,
  LUNAR_MOONBOW_UNIFORM_BYTES,
  LUNAR_MOONBOW_UNIFORM_FLOATS,
  type LunarMoonbowDebugOverride,
  type LunarMoonbowHabitatMode,
  type LunarMoonbowPassOptions,
  type LunarMoonbowSkipReason,
} from './types.ts';

// Standard numeric WebGPU bitflags so Node unit tests run without WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

const LM_F32_ALIASES = 'alias lmf16 = f32;\nalias lmvec3 = vec3<f32>;';
const LM_F16_ALIASES = 'enable f16;\nalias lmf16 = f16;\nalias lmvec3 = vec3<f16>;';

/** Feature flag gating this pass (`?flags=lunar-moonbow`). */
export const flag = LUNAR_MOONBOW_FLAG;
export { LUNAR_MOONBOW_PASS_ORDER };

/** Builds `LunarMoonbowPass` WGSL source with optional `shader-f16` precision aliases. */
export function buildLunarMoonbowShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? LM_F16_ALIASES : LM_F32_ALIASES, lunarMoonbowBodyWgsl);
}

/** Composed `f32` WGSL source for `LunarMoonbowPass`. */
export const LUNAR_MOONBOW_SHADER_WGSL = buildLunarMoonbowShaderWgsl(false);

/** Composed `shader-f16` WGSL source for `LunarMoonbowPass`. */
export const LUNAR_MOONBOW_SHADER_F16_WGSL = buildLunarMoonbowShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore device-lost / double-destroy teardown errors.
  }
}

export class LunarMoonbowPass implements RenderPass {
  readonly name = 'lunar-moonbow';
  readonly order = LUNAR_MOONBOW_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usingF16 = false;
  #active: boolean;
  #reducedMotion: boolean;
  #override: LunarMoonbowDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(LUNAR_MOONBOW_UNIFORM_FLOATS);
  readonly #scratch = createLunarMoonbowScratch();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  /** Last frame's encoded draw call count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's skip/active reason. */
  lastSkipReason: LunarMoonbowSkipReason = 'uninitialized';
  /** True when the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Last resolved habitat mode (`open-ring` or `oneill-option-b`). */
  lastHabitatMode: LunarMoonbowHabitatMode = 'open-ring';
  /** Last resolved O'Neill Option B strip pairs (`0` on open rings). */
  lastBandPairs = 0;
  /** Last packed moonbow strength `[0, 1]`. */
  lastStrength = 0;
  /** Last estimated nocturnal humidity `[0, 1]`. */
  lastHumidity = 0;

  constructor(opts: LunarMoonbowPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#active = opts.active !== false;
    this.#passDesc = {
      label: 'lunar-moonbow',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setDebugOverride(override: LunarMoonbowDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    if (!ring || typeof ring !== 'object') return;
    this.#ring = ring;

    let paramsBuffer: GPUBuffer | null = null;
    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const code = hasF16 ? LUNAR_MOONBOW_SHADER_F16_WGSL : LUNAR_MOONBOW_SHADER_WGSL;
      const module = device.createShaderModule({
        label: hasF16 ? 'lunar-moonbow.f16' : 'lunar-moonbow',
        code,
      });
      const layout = device.createBindGroupLayout({
        label: 'lunar-moonbow',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const fragmentState: GPUFragmentState = {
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
      };
      const baseDesc: GPURenderPipelineDescriptor = {
        label: 'lunar-moonbow',
        layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
        vertex: { module, entryPoint: 'vs' },
        fragment: fragmentState,
        primitive: { topology: 'triangle-list', cullMode: 'none' },
      };

      const depthless =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(baseDesc)
          : device.createRenderPipeline(baseDesc);
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      const roDesc: GPURenderPipelineDescriptor = {
        ...baseDesc,
        label: 'lunar-moonbow (ro-depth)',
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      const readOnlyDepth =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(roDesc)
          : device.createRenderPipeline(roDesc);
      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'lunar-moonbow-uniforms',
        size: LUNAR_MOONBOW_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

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

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastHumidity = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = ctx?.ring ?? this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const timeS = ctx.timeS ?? ctx.view.timeS;
    const packed = packLunarMoonbowInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      this.#active,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
    );
    this.lastHabitatMode = packed.habitatMode;
    this.lastBandPairs = packed.bandPairs;
    this.lastStrength = packed.strength;
    this.lastHumidity = packed.humidity;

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
      LUNAR_MOONBOW_UNIFORM_BYTES,
    );

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      if (!this.#layout) {
        return;
      }
      this.#bindGroup = device.createBindGroup({
        label: 'lunar-moonbow',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: paramsBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    const shared = hifiCtx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3, 1);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      return;
    }

    if (typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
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
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
  }
}

export function createLunarMoonbowPass(opts: LunarMoonbowPassOptions = {}): LunarMoonbowPass {
  return new LunarMoonbowPass(opts);
}

const factory: RenderPassFactory = () => createLunarMoonbowPass();
export default factory;
