// Physical 22-degree atmospheric ice-crystal halo & twin sundogs (parhelia) render pass
// (`?flags=ice-halo`, order 267). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware early-Z (`depthCompare: 'equal'` on 0.0 reversed-Z sky, `depthReadOnly: true`)
// and coalesces directly into `ctx.sharedColorPass` with zero extra passes, textures, or
// per-frame heap allocations. Fast-skips airless worlds, deep night, behind-camera, below-horizon,
// and enclosed O'Neill cylinders with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import iceHaloWgsl from './ice-halo.wgsl?raw';
import {
  createIceHaloPackScratch,
  ICE_HALO_FLAG,
  ICE_HALO_PASS_ORDER,
  ICE_HALO_UNIFORM_BYTES,
  ICE_HALO_UNIFORM_FLOATS,
  ICE_HALO_VERTEX_COUNT,
  type IceHaloDebugOverride,
  type IceHaloSkipReason,
  packIceHaloUniformsInto,
} from './model.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const IH_F32_ALIASES = [
  'alias ihf16 = f32;',
  'alias ihv2 = vec2<f32>;',
  'alias ihv3 = vec3<f32>;',
  'alias ihv4 = vec4<f32>;',
].join('\n');

const IH_F16_ALIASES = [
  'enable f16;',
  'alias ihf16 = f16;',
  'alias ihv2 = vec2<f16>;',
  'alias ihv3 = vec3<f16>;',
  'alias ihv4 = vec4<f16>;',
].join('\n');

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/**
 * Composes `IceHaloPass` WGSL with conditional `shader-f16` color/modulation math when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16 devices).
 */
export function buildIceHaloShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? IH_F16_ALIASES : IH_F32_ALIASES, iceHaloWgsl);
}

export const flag = ICE_HALO_FLAG;
export { ICE_HALO_PASS_ORDER, ICE_HALO_VERTEX_COUNT };
export const ICE_HALO_SHADER_WGSL = buildIceHaloShaderWgsl(false);

export interface IceHaloPassOptions {
  readonly reducedMotion?: boolean;
}

export class IceHaloPass implements RenderPass {
  readonly name = 'ice-halo';
  readonly order = ICE_HALO_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #ring: RingSpec | null = null;
  #usesF16 = false;

  #active = true;
  #reducedMotion: boolean;
  #override: IceHaloDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createIceHaloPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as IceHaloSkipReason,
    haloStrength: 0,
    sundogStrength: 0,
    sunVisible: 0,
    dotFwd: 0,
  };
  readonly #uniforms = new Float32Array(ICE_HALO_UNIFORM_FLOATS);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastHaloStrength = 0;
  lastSundogStrength = 0;
  lastSkipReason: IceHaloSkipReason = 'uninitialized';

  constructor(opts: IceHaloPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'ice-halo',
      colorAttachments: [this.#color],
      depthStencilAttachment: this.#depth,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Whether the initialized render pipeline uses `shader-f16` fragment color math. */
  get usesF16(): boolean {
    return this.#usesF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: IceHaloDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const module = device.createShaderModule({
      label: 'ice-halo',
      code: hasF16 ? buildIceHaloShaderWgsl(true) : ICE_HALO_SHADER_WGSL,
    });
    const layout = device.createBindGroupLayout({
      label: 'ice-halo',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipeline = await device.createRenderPipelineAsync({
      label: 'ice-halo',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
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
      primitive: { topology: 'triangle-strip', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      },
    });
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'ice-halo-uniforms',
        size: ICE_HALO_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        label: 'ice-halo',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });
      if (this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        return;
      }
      this.#device = device;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
      this.#usesF16 = hasF16;
    } catch (err) {
      safeDestroy(uniformBuffer);
      this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastHaloStrength = 0;
    this.lastSundogStrength = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const bindGroup = this.#bindGroup;
    const ring = this.#ring;
    if (
      !device ||
      !pipeline ||
      !uniformBuffer ||
      !bindGroup ||
      !ring ||
      !ctx?.view ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    if (!this.#active) {
      this.lastSkipReason = 'inactive';
      return;
    }

    const targets = (ctx as HifiFrameContext).targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packIceHaloUniformsInto(
      this.#uniforms,
      ring,
      ctx.view,
      w,
      h,
      ctx.timeS,
      this.#reducedMotion,
      this.#packScratch,
      this.#override,
      this.#packResult,
    );
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    if (shared?.hasDepth) {
      applySharedColorViewport(shared.encoder, w, h);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(ICE_HALO_VERTEX_COUNT);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastHaloStrength = packed.haloStrength;
      this.lastSundogStrength = packed.sundogStrength;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, w, h);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(ICE_HALO_VERTEX_COUNT);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastHaloStrength = packed.haloStrength;
    this.lastSundogStrength = packed.sundogStrength;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#bindGroup = null;
    this.#usesF16 = false;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastHaloStrength = 0;
    this.lastSundogStrength = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createIceHaloPass: RenderPassFactory = () => new IceHaloPass();
export default createIceHaloPass;
