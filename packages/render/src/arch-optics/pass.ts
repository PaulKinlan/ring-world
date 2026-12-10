// Additive overhead ring arch atmospheric & optical realism pass (`?flags=arch-optics`).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Runs at order 262
// right after `SkyPass`/`HifiSkyPass` (260) and before `SkyDelightersPass` (265), `scene-copy`
// (270), and `atmosphere` (300). Uses hardware early-Z (`depthCompare: 'equal'`, `depthReadOnly:
// true`) and coalesces into `ctx.sharedColorPass` with zero extra render passes or textures.
// Fast-skips O'Neill Cylinders (`ends === 'caps'`), dry airless rings, and invalid states.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { lightWgsl } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { clampSkyBasinHeightM, writeSkyCameraUniforms } from '../sky/geometry.ts';
import { composeWgsl } from '../wgsl/index.ts';
import archOpticsBodyWgsl from './arch-optics.wgsl?raw';
import {
  ARCH_OPTICS_FLAG,
  ARCH_OPTICS_PASS_ORDER,
  ARCH_OPTICS_UNIFORM_BYTES,
  ARCH_OPTICS_UNIFORM_FLOATS,
  type ArchOpticsDebugOverride,
  packArchOpticsUniforms,
  shouldSkipArchOptics,
} from './model.ts';

/** Feature flag gating this pass (`?flags=arch-optics`). */
export const flag = ARCH_OPTICS_FLAG;

const ARCH_OPTICS_F16_PRELUDE = `enable f16;
alias ao_f = f16;
alias ao_v3 = vec3<f16>;`;

const ARCH_OPTICS_F32_PRELUDE = `alias ao_f = f32;
alias ao_v3 = vec3<f32>;`;

/** Builds the composed WGSL source for `ArchOpticsPass` (`shader-f16` or pure-`f32` fallback). */
export function buildArchOpticsShaderWgsl(useF16: boolean): string {
  const prefix = useF16
    ? `${ARCH_OPTICS_F16_PRELUDE}\n${FRAME_UNIFORMS_WGSL}\n${lightWgsl}`
    : `${ARCH_OPTICS_F32_PRELUDE}\n${FRAME_UNIFORMS_WGSL}\n${lightWgsl}`;
  return composeWgsl(prefix, archOpticsBodyWgsl);
}

/** Pure-`f32` composed WGSL source for the overhead arch optics pass. */
export const ARCH_OPTICS_SHADER_WGSL = buildArchOpticsShaderWgsl(false);

/** Half-precision `shader-f16` variant used automatically when supported by the adapter. */
export const ARCH_OPTICS_SHADER_F16_WGSL = buildArchOpticsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export interface ArchOpticsPassOptions {
  /** Freeze planetary cloud/swell drift for `prefers-reduced-motion` accessibility. */
  readonly reducedMotion?: boolean;
}

export class ArchOpticsPass implements RenderPass {
  readonly name = 'arch-optics';
  readonly order = ARCH_OPTICS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: ArchOpticsDebugOverride | null = null;
  #usingF16 = false;
  #destroyed = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(ARCH_OPTICS_UNIFORM_FLOATS);
  readonly #lightView = this.#uniforms.subarray(20, 36);
  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'arch-optics',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };

  /** Last frame's encoded draw count (`0` on O'Neill cylinders or skipped states). */
  lastDrawCalls = 0;

  /** Whether the active pipeline was compiled with `shader-f16` enabled. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  constructor(opts: ArchOpticsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** Toggles reduced-motion mode (freezes planetary cloud and ocean swell drift). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: ArchOpticsDebugOverride | null): void {
    this.#override = override;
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
      const module = device.createShaderModule({
        label: hasF16 ? 'arch-optics.f16' : 'arch-optics',
        code: hasF16 ? ARCH_OPTICS_SHADER_F16_WGSL : ARCH_OPTICS_SHADER_WGSL,
      });
      const layout = device.createBindGroupLayout({
        label: 'arch-optics',
        entries: [
          {
            binding: 0,
            visibility: GPUShaderStage.VERTEX | GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPUShaderStage.FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'arch-optics',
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
        primitive: { topology: 'triangle-list' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'equal',
        },
      };
      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'arch-optics-uniforms',
        size: ARCH_OPTICS_UNIFORM_BYTES,
        usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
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

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    if (!ctx?.view || !ctx.frameUniforms || !ctx.encoder) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    const timeS = ctx.timeS ?? ctx.view.timeS;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      shouldSkipArchOptics(ring, this.#override) ||
      !ring ||
      !Number.isFinite(timeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch) ||
      !Number.isFinite(ctx.view.fovRad) ||
      !(ctx.view.fovRad > 0) ||
      !(ctx.width >= 1) ||
      !Number.isFinite(ctx.width) ||
      !(ctx.height >= 1) ||
      !Number.isFinite(ctx.height)
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const useShared = Boolean(shared?.hasDepth && shared.encoder);
    if (
      !useShared &&
      (!ctx.colorView || !ctx.depthView || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      return;
    }
    const rawW =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalWidth) &&
      hifiCtx.targets.internalWidth >= 1
        ? hifiCtx.targets.internalWidth
        : ctx.width;
    const rawH =
      hifiCtx.targets &&
      Number.isFinite(hifiCtx.targets.internalHeight) &&
      hifiCtx.targets.internalHeight >= 1
        ? hifiCtx.targets.internalHeight
        : ctx.height;
    const fbW = Math.floor(rawW);
    const fbH = Math.floor(rawH);
    if (fbW <= 0 || fbH <= 0) return;

    const skyH = clampSkyBasinHeightM(ring, ctx.view.u, ctx.view.h);
    writeSkyCameraUniforms(
      ring,
      ctx.view.ts0,
      ctx.view.s,
      ctx.view.u,
      skyH,
      timeS,
      0,
      this.#skyCamScratch,
      0,
    );
    if (
      !packArchOpticsUniforms(
        ring,
        this.#skyCamScratch,
        timeS,
        this.#reducedMotion,
        this.#override,
        this.#uniforms,
        this.#lightView,
      )
    ) {
      return;
    }

    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      ARCH_OPTICS_UNIFORM_BYTES,
    );

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      if (!this.#layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'arch-optics',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (useShared && shared) {
        pass = shared.encoder;
      } else {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(3);
      this.lastDrawCalls = 1;
    } finally {
      if (!useShared) {
        try {
          pass?.end();
        } finally {
          this.#color.view = undefined as unknown as GPUTextureView;
          this.#depth.view = undefined as unknown as GPUTextureView;
        }
      }
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    safeDestroy(this.#paramsBuffer);
    this.#paramsBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = false;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#device = null;
  }
}

const create: RenderPassFactory = () => new ArchOpticsPass();
export default create;
