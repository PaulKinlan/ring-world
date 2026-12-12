// Electric-blue twilight noctilucent mesospheric clouds render pass
// (`?flags=noctilucent`, order 266). Auto-discovered by `packages/render/src/frame/passes.ts`.
// Uses hardware early-Z (`depthCompare: 'equal'` on 0.0 reversed-Z sky, `depthReadOnly: true`)
// and coalesces directly into `ctx.sharedColorPass` with zero extra passes, textures, or
// per-frame heap allocations. Fast-skips bright daylight, deep night, airless worlds, and
// enclosed Option A O'Neill cylinders with 0 GPU writes/draws.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  createNoctilucentPackScratch,
  NOCTILUCENT_FLAG,
  NOCTILUCENT_MAX_HDR_CAP,
  NOCTILUCENT_PASS_ORDER,
  NOCTILUCENT_UNIFORM_BYTES,
  NOCTILUCENT_UNIFORM_FLOATS,
  type NoctilucentDebugOverride,
  type NoctilucentSkipReason,
  packNoctilucentUniformsInto,
} from './model.ts';
import noctilucentWgsl from './noctilucent.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const NLC_F32_ALIASES = 'alias nlcf16 = f32;\nalias nlcvec3 = vec3<f32>;';
const NLC_F16_ALIASES = 'enable f16;\nalias nlcf16 = f16;\nalias nlcvec3 = vec3<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export const flag = NOCTILUCENT_FLAG;
export { NOCTILUCENT_MAX_HDR_CAP, NOCTILUCENT_PASS_ORDER };

/** Composes WGSL for `NoctilucentPass` (`shader-f16` color math or `f32` fallback). */
export function buildNoctilucentShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? NLC_F16_ALIASES : NLC_F32_ALIASES, noctilucentWgsl);
}

export const NOCTILUCENT_SHADER_WGSL = buildNoctilucentShaderWgsl(false);
export const NOCTILUCENT_SHADER_F16_WGSL = buildNoctilucentShaderWgsl(true);

export interface NoctilucentPassOptions {
  readonly reducedMotion?: boolean;
}

export class NoctilucentPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'noctilucent';
  readonly order = NOCTILUCENT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #ring: RingSpec | null = null;

  #active = true;
  #reducedMotion: boolean;
  #usingF16 = false;
  #override: NoctilucentDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #packScratch = createNoctilucentPackScratch();
  readonly #packResult = {
    skip: true,
    reason: 'uninitialized' as NoctilucentSkipReason,
    intensity: 0,
    sunZ: 0,
  };
  readonly #uniforms = new Float32Array(NOCTILUCENT_UNIFORM_FLOATS);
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
  lastIntensity = 0;
  lastUsedF16 = false;
  lastSkipReason: NoctilucentSkipReason = 'uninitialized';

  constructor(opts: NoctilucentPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#passDesc = {
      label: 'noctilucent',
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

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: NoctilucentDebugOverride | null): void {
    this.#override = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;

    const useF16 = device.features?.has('shader-f16') === true;
    const module = device.createShaderModule({
      label: useF16 ? 'noctilucent-f16' : 'noctilucent-f32',
      code: buildNoctilucentShaderWgsl(useF16),
    });
    const layout = device.createBindGroupLayout({
      label: 'noctilucent',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
      ],
    });
    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'noctilucent',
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
      primitive: { topology: 'triangle-list', cullMode: 'none' },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'equal',
      },
    };
    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'noctilucent-uniforms',
        size: NOCTILUCENT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      const bindGroup = device.createBindGroup({
        label: 'noctilucent',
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
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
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
    this.lastIntensity = 0;

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const bindGroup = this.#bindGroup;
    const ring = this.#ring ?? ctx?.ring;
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

    const packed = packNoctilucentUniformsInto(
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
      this.#cylinderSources,
    );
    if (packed.skip) {
      this.lastSkipReason = packed.reason;
      return;
    }

    const shared = (ctx as HifiFrameContext).sharedColorPass;
    const hasShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (!hasShared && typeof ctx.encoder.beginRenderPass !== 'function') {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    device.queue.writeBuffer(uniformBuffer, 0, this.#uniforms);

    if (hasShared && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(3);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastIntensity = packed.intensity;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      this.#depth.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, bindGroup);
      rp.draw(3);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#color.view = undefined as unknown as GPUTextureView;
        this.#depth.view = undefined as unknown as GPUTextureView;
      }
    }

    this.lastDrawCalls = 1;
    this.lastIntensity = packed.intensity;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#uniformBuffer = null;
    this.#pipeline = null;
    this.#bindGroup = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#usingF16 = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastIntensity = 0;
    this.lastUsedF16 = false;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

const createNoctilucentPass: RenderPassFactory = () => new NoctilucentPass();
export default createNoctilucentPass;
