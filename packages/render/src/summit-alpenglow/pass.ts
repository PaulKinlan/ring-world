// High-Peak Sunset & Sunrise Rose-Coral Alpenglow Atmospheric Halo render pass
// (`?flags=summit-alpenglow`, order 384 = PASS_ORDER.clouds + 74).
// Auto-discovered by `packages/render/src/frame/passes.ts`.
// Coalesces cleanly into depth-attached or `hasReadOnlyDepth` `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, WCAG-calm additive blending (`one`, `one`),
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, automatic
// `shader-f16` + `f32` fallback, zero per-frame allocations, `0`-probe warm-frame cache,
// O'Neill Option B glass window-strip exclusion (`bands >= 2`, even & odd), and strict
// `0`-draw skips (`inactive`, `midday > 0.18`, `deep-night < -0.09`, `vacuum <= 0.02`,
// `wrecked`, `no-summits`, `zero-viewport`).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { syntheticHeightAt } from '../terrain/synthetic.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  createSummitAlpenglowScratch,
  packSummitAlpenglowInto,
  SUMMIT_ALPENGLOW_FLAG,
  SUMMIT_ALPENGLOW_INSTANCE_BYTES,
  SUMMIT_ALPENGLOW_PASS_ORDER,
  SUMMIT_ALPENGLOW_STORAGE_BYTES,
  SUMMIT_ALPENGLOW_UNIFORM_BYTES,
  type SummitAlpenglowDebugOverride,
  type SummitAlpenglowPackResult,
  type SummitAlpenglowSkipReason,
  type SummitHeightSampler,
} from './placement.ts';
import summitAlpenglowBodyWgsl from './summit-alpenglow.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SA_F32_ALIASES = 'alias saf16 = f32;\nalias savec4 = vec4<f32>;';
const SA_F16_ALIASES = 'enable f16;\nalias saf16 = f16;\nalias savec4 = vec4<f16>;';

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

/** Composes WGSL for `SummitAlpenglowPass`, enabling `shader-f16` packed varyings when supported. */
export function buildSummitAlpenglowShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SA_F16_ALIASES : SA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    summitAlpenglowBodyWgsl,
  );
}

/** Auto-discovery flag for `packages/render/src/frame/passes.ts`. */
export const flag = SUMMIT_ALPENGLOW_FLAG;
export { SUMMIT_ALPENGLOW_PASS_ORDER };
export const SUMMIT_ALPENGLOW_SHADER_WGSL = buildSummitAlpenglowShaderWgsl(false);

export interface SummitAlpenglowPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: SummitHeightSampler;
}

export class SummitAlpenglowPass implements RenderPass {
  readonly name = 'summit-alpenglow';
  readonly order = SUMMIT_ALPENGLOW_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #usedF16 = false;
  #heightSampler: SummitHeightSampler;
  #override: SummitAlpenglowDebugOverride | null = null;

  readonly #scratch = createSummitAlpenglowScratch();
  readonly #packResult: SummitAlpenglowPackResult = {
    skip: true,
    reason: 'uninitialized',
    summitCount: 0,
    cacheHit: false,
    probes: 0,
    sunElevRad: 0,
    twilightWeight: 0,
  };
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
  lastSummitCount = 0;
  lastCoalesced = false;
  lastCacheHit = false;
  lastProbes = 0;
  lastSunElevRad = 0;
  lastTwilightWeight = 0;
  lastSkipReason: SummitAlpenglowSkipReason = 'uninitialized';

  constructor(opts: SummitAlpenglowPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = Boolean(opts.reducedMotion);
    this.#heightSampler = opts.heightSampler ?? syntheticHeightAt;
    this.#passDesc = {
      label: 'summit-alpenglow',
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

  get usedF16(): boolean {
    return this.#usedF16;
  }

  setActive(active: boolean): void {
    this.#active = Boolean(active);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: SummitHeightSampler | null | undefined): void {
    this.#heightSampler = sampler ?? syntheticHeightAt;
    this.#scratch.hasCache = false;
  }

  setDebugOverride(override: SummitAlpenglowDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.hasCache = false;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.hasCache = false;

    const useF16 = Boolean(device.features?.has?.('shader-f16'));
    const module = device.createShaderModule({
      label: useF16 ? 'summit-alpenglow-f16' : 'summit-alpenglow-f32',
      code: buildSummitAlpenglowShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'summit-alpenglow',
      entries: [
        {
          binding: 0,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
          buffer: { type: 'uniform' },
        },
        {
          binding: 2,
          visibility: GPU_STAGE_VERTEX,
          buffer: { type: 'read-only-storage' },
        },
      ],
    });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'summit-alpenglow',
      layout: device.createPipelineLayout({ bindGroupLayouts: [layout] }),
      vertex: { module, entryPoint: 'vs' },
      fragment: {
        module,
        entryPoint: 'fs',
        targets: [
          {
            format: SCENE_COLOR_FORMAT,
            blend: {
              color: {
                srcFactor: 'one',
                dstFactor: 'one',
                operation: 'add',
              },
              alpha: {
                srcFactor: 'zero',
                dstFactor: 'one',
                operation: 'add',
              },
            },
          },
        ],
      },
      depthStencil: {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      },
      primitive: { topology: 'triangle-list', cullMode: 'none' },
    };

    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : (
            device as unknown as {
              createRenderPipeline(desc: GPURenderPipelineDescriptor): GPURenderPipeline;
            }
          ).createRenderPipeline(pipelineDesc);

    if (this.#initToken !== token) return;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      uniformBuffer = device.createBuffer({
        label: 'summit-alpenglow-uniforms',
        size: SUMMIT_ALPENGLOW_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'summit-alpenglow-summits',
        size: SUMMIT_ALPENGLOW_STORAGE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }

    if (this.#initToken !== token) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#uniformBuffer = uniformBuffer;
    this.#storageBuffer = storageBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = useF16;
    this.lastSkipReason = 'ok';
  }

  #ensureBindGroup(frameUniforms: GPUBuffer): GPUBindGroup | null {
    if (!this.#device || !this.#layout || !this.#uniformBuffer || !this.#storageBuffer) {
      return null;
    }
    if (this.#bindGroup && this.#boundFrameUniforms === frameUniforms) {
      return this.#bindGroup;
    }
    this.#bindGroup = this.#device.createBindGroup({
      label: 'summit-alpenglow',
      layout: this.#layout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#uniformBuffer } },
        { binding: 2, resource: { buffer: this.#storageBuffer } },
      ],
    });
    this.#boundFrameUniforms = frameUniforms;
    return this.#bindGroup;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastSummitCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastSunElevRad = 0;
    this.lastTwilightWeight = 0;

    if (
      !this.#device ||
      !this.#pipeline ||
      !this.#uniformBuffer ||
      !this.#storageBuffer ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifi = ctx as HifiFrameContext;
    const shared = hifi.sharedColorPass;
    const canCoalesce = Boolean(
      shared && (shared.hasDepth || shared.hasReadOnlyDepth) && shared.encoder,
    );
    if (
      !canCoalesce &&
      (!ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }
    const targets = hifi.targets;
    const targetW = targets?.internalWidth;
    const targetH = targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const drawW = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const drawH = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const pack = packSummitAlpenglowInto(
      this.#scratch,
      this.#ring,
      ctx.view,
      ctx.timeS,
      drawW,
      drawH,
      this.#active,
      this.#reducedMotion,
      ctx.quality,
      this.#heightSampler,
      this.#override,
      this.#packResult,
    );

    this.lastCacheHit = pack.cacheHit;
    this.lastProbes = pack.probes;
    this.lastSunElevRad = pack.sunElevRad;
    this.lastTwilightWeight = pack.twilightWeight;
    this.lastSkipReason = pack.reason;

    if (pack.skip || pack.summitCount <= 0) {
      return;
    }

    const bindGroup = this.#ensureBindGroup(ctx.frameUniforms);
    if (!bindGroup) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    this.#device.queue.writeBuffer(
      this.#uniformBuffer,
      0,
      this.#scratch.uniforms.buffer,
      this.#scratch.uniforms.byteOffset,
      SUMMIT_ALPENGLOW_UNIFORM_BYTES,
    );
    this.#device.queue.writeBuffer(
      this.#storageBuffer,
      0,
      this.#scratch.instances.buffer,
      this.#scratch.instances.byteOffset,
      pack.summitCount * SUMMIT_ALPENGLOW_INSTANCE_BYTES,
    );

    if (canCoalesce && shared) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, bindGroup);
      shared.encoder.draw(6, pack.summitCount, 0, 0);
      this.lastCoalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(pass, targetW, targetH, ctx.width, ctx.height);
        pass.setPipeline(this.#pipeline);
        pass.setBindGroup(0, bindGroup);
        pass.draw(6, pack.summitCount, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
      this.lastCoalesced = false;
    }

    this.lastDrawCalls = 1;
    this.lastSummitCount = pack.summitCount;
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#usedF16 = false;
    this.#scratch.hasCache = false;
    this.lastDrawCalls = 0;
    this.lastSummitCount = 0;
    this.lastCoalesced = false;
    this.lastCacheHit = false;
    this.lastProbes = 0;
    this.lastSunElevRad = 0;
    this.lastTwilightWeight = 0;
    this.lastSkipReason = 'uninitialized';
  }
}

const createSummitAlpenglowPass: RenderPassFactory = () => new SummitAlpenglowPass();
export default createSummitAlpenglowPass;
