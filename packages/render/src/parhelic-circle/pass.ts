// 360-degree Horizontal Ice-Crystal Parhelic Circle, ±120-degree Parhelia & 180-degree Anthelion
// Glow render pass (`?flags=parhelic-circle`, order 380 = PASS_ORDER.clouds + 70).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depthless and `hasReadOnlyDepth` `ctx.sharedColorPass` via
// `createSharedColorPipelines`/`resolveSharedColorPipeline` with HiFi-TAA dynres-safe
// `applySharedColorViewport`, enables `shader-f16` automatically with `f32` fallback,
// allocates zero objects in `encode()`, renders a tight horizontal elevation ribbon (`draw(6)`),
// and fast-skips `disabled`, `zero-viewport`, `cylinder`, `wrecked`, `vacuum`, `low-sun`,
// `high-sun`, and `away-from-parhelic-band` frames with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  type HifiFrameContext,
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createParhelicCirclePackScratch,
  PARHELIC_CIRCLE_FLAG,
  PARHELIC_CIRCLE_PASS_ORDER,
  PARHELIC_CIRCLE_UNIFORM_BYTES,
  PARHELIC_CIRCLE_UNIFORM_FLOATS,
  type ParhelicCircleDebugOverride,
  type ParhelicCirclePackResult,
  type ParhelicCircleSkipReason,
  packParhelicCircleUniformsInto,
} from './model.ts';
import parhelicCircleBodyWgsl from './parhelic-circle.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const PC_F32_ALIASES = 'alias pcf16 = f32;\nalias pcvec3 = vec3<f32>;';
const PC_F16_ALIASES = 'enable f16;\nalias pcf16 = f16;\nalias pcvec3 = vec3<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes `ParhelicCirclePass` WGSL, enabling `shader-f16` when supported by the adapter. */
export function buildParhelicCircleShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? PC_F16_ALIASES : PC_F32_ALIASES, parhelicCircleBodyWgsl);
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = PARHELIC_CIRCLE_FLAG;
export { PARHELIC_CIRCLE_PASS_ORDER };
export const PARHELIC_CIRCLE_SHADER_WGSL = buildParhelicCircleShaderWgsl(false);

export interface ParhelicCirclePassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
}

export class ParhelicCirclePass implements RenderPass {
  readonly name = 'parhelic-circle';
  readonly order = PARHELIC_CIRCLE_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #usedF16 = false;

  #active: boolean;
  #reducedMotion: boolean;
  #override: ParhelicCircleDebugOverride | null = null;

  readonly #packScratch = createParhelicCirclePackScratch();
  readonly #packResult: ParhelicCirclePackResult = {
    skip: true,
    reason: 'uninitialized',
    strength: 0,
    sunElevRad: 0,
    sinSunElev: 0,
  };
  readonly #uniforms = new Float32Array(PARHELIC_CIRCLE_UNIFORM_FLOATS);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastStrength = 0;
  lastSunElevRad = 0;
  lastSkipReason: ParhelicCircleSkipReason = 'uninitialized';

  constructor(opts: ParhelicCirclePassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'parhelic-circle',
      colorAttachments: [this.#color],
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: ParhelicCircleDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: useF16 ? 'parhelic-circle-f16' : 'parhelic-circle-f32',
      code: buildParhelicCircleShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'parhelic-circle',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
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

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'parhelic-circle',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: fragmentState,
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const depthless =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    if (this.#initToken !== token) return;

    const roDesc: GPURenderPipelineDescriptor = {
      ...pipelineDesc,
      label: 'parhelic-circle (ro-depth)',
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
      fragment: {
        ...fragmentState,
        constants: { PC_HW_DEPTH: 1 },
      },
    };
    const readOnlyDepth =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(roDesc)
        : device.createRenderPipeline(roDesc);
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'parhelic-circle-uniforms',
        size: PARHELIC_CIRCLE_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      this.destroy();
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#uniformBuffer = uniformBuffer;
    this.#pipeline = depthless;
    this.#readOnlyDepthPipeline = readOnlyDepth;
    this.#usedF16 = useF16;
    this.lastSkipReason = 'ok';
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const ring = (ctx as { ring?: RingSpec }).ring ?? this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const packed = packParhelicCircleUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#active,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
    );
    this.lastSunElevRad = packed.sunElevRad;
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    if (!this.#bindGroup || this.#boundDepthView !== ctx.depthView) {
      const layout = this.#layout;
      if (!layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'parhelic-circle',
        layout,
        entries: [
          { binding: 0, resource: { buffer: uniformBuffer } },
          { binding: 1, resource: ctx.depthView },
        ],
      });
      this.#boundDepthView = ctx.depthView;
    }

    const shared = hifi.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(shared, pipeline, this.#readOnlyDepthPipeline);
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastStrength = packed.strength;
      this.lastSkipReason = 'ok';
      return;
    }

    if (typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(6);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastStrength = packed.strength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#readOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundDepthView = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastStrength = 0;
    this.lastSunElevRad = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createParhelicCirclePass: RenderPassFactory = () => new ParhelicCirclePass();
export default createParhelicCirclePass;
