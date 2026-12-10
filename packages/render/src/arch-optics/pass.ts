// Additive overhead Ringworld Arch atmospheric & optical realism pass (`?flags=arch-optics`).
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
  ARCH_OPTICS_HDR_CAP,
  ARCH_OPTICS_PASS_ORDER,
  ARCH_OPTICS_UNIFORM_BYTES,
  ARCH_OPTICS_UNIFORM_FLOATS,
  type ArchOpticsDebugOverride,
  packArchOpticsUniforms,
  shouldSkipArchOptics,
} from './model.ts';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;

const AO_F32_ALIASES = 'alias aof16 = f32;\nalias aovec3 = vec3<f32>;';
const AO_F16_ALIASES = 'enable f16;\nalias aof16 = f16;\nalias aovec3 = vec3<f16>;';

/** Feature flag gating this pass (`?flags=arch-optics`). */
export const flag = ARCH_OPTICS_FLAG;
export { ARCH_OPTICS_HDR_CAP };

/** Composes WGSL for `ArchOpticsPass` (`shader-f16` color math or `f32` fallback). */
export function buildArchOpticsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? AO_F16_ALIASES : AO_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    lightWgsl,
    archOpticsBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for the overhead arch optics pass. */
export const ARCH_OPTICS_SHADER_WGSL = buildArchOpticsShaderWgsl(false);

/** Full composed `shader-f16` WGSL source for the overhead arch optics pass. */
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
  #destroyed = false;
  #usingF16 = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #skyCamScratch = new Float32Array(16);
  readonly #uniforms = new Float32Array(ARCH_OPTICS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    ARCH_OPTICS_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniformWords = new Uint32Array(ARCH_OPTICS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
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

  /** Whether the active pipeline was compiled with hardware `shader-f16` enabled. */
  lastUsedF16 = false;

  /** Uniform bytes written to GPU on the last frame (`0` when bit-exact unchanged). */
  lastUploadedBytes = 0;

  constructor(opts: ArchOpticsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usedF16(): boolean {
    return this.#usingF16;
  }

  get usingF16(): boolean {
    return this.#usingF16;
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
      const layout = device.createBindGroupLayout({
        label: 'arch-optics',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });
      const compile = async (enableF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'arch-optics-f16' : 'arch-optics-f32',
          code: buildArchOpticsShaderWgsl(enableF16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'arch-optics',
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
          primitive: { topology: 'triangle-list' },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'equal',
          },
        };
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (err) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw err;
          }
        }
        return device.createRenderPipeline(desc);
      };

      let useF16 = device.features?.has?.('shader-f16') === true;
      let pipeline: GPURenderPipeline;
      if (useF16) {
        try {
          pipeline = await compile(true);
        } catch {
          if (this.#initToken !== token || this.#destroyed) return;
          useF16 = false;
          pipeline = await compile(false);
        }
      } else {
        pipeline = await compile(false);
      }

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'arch-optics-uniforms',
        size: ARCH_OPTICS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(paramsBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUsedF16 = useF16;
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
    this.lastUploadedBytes = 0;
    if (!ctx?.view) return;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring ?? ctx.ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const timeS = ctx.timeS ?? ctx.view.timeS;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !paramsBuffer ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone) ||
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

    let uniformsChanged = !this.#hasUploadedUniforms;
    if (!uniformsChanged) {
      for (let i = 0; i < ARCH_OPTICS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformsChanged = true;
          break;
        }
      }
    }
    if (uniformsChanged) {
      device.queue.writeBuffer(
        paramsBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        ARCH_OPTICS_UNIFORM_BYTES,
      );
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      this.lastUploadedBytes = ARCH_OPTICS_UNIFORM_BYTES;
    }

    if (this.#boundFrameUniforms !== ctx.frameUniforms || !this.#bindGroup) {
      this.#bindGroup = device.createBindGroup({
        label: 'arch-optics',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: paramsBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const ownPass = !canCoalesce;
    let pass: GPURenderPassEncoder | null = null;
    try {
      if (ownPass) {
        this.#color.view = ctx.colorView;
        this.#depth.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      } else {
        pass = (shared as NonNullable<HifiFrameContext['sharedColorPass']>).encoder;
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
      if (ownPass) {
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
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#device = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastUsedF16 = false;
    this.lastUploadedBytes = 0;
  }
}

const create: RenderPassFactory = () => new ArchOpticsPass();
export default create;
