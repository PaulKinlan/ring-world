// Dawn/Dusk crepuscular valley sun-shafts pass (`?flags=sun-shafts`, order 343).
// Auto-discovered by `packages/render/src/frame/passes.ts` (`src/*/pass.ts`). Coalesces cleanly
// into `ctx.sharedColorPass` (both color-only and read-only-depth), reads `ctx.depthView` for
// 12-sample IGN-jittered radial occlusion, allocates zero objects in `encode()`, and fast-skips
// with 0 draws when behind camera, at night, on airless worlds, or at high noon.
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
  resolveSharedColorPipeline,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import {
  createSunShaftsScratch,
  packSunShaftsInto,
  SUN_SHAFTS_FLAG,
  SUN_SHAFTS_PASS_ORDER,
  SUN_SHAFTS_UNIFORM_BYTES,
  SUN_SHAFTS_UNIFORM_FLOATS,
  type SunShaftsDebugOverride,
  type SunShaftsSkipReason,
} from './model.ts';
import sunShaftsBodyWgsl from './sun-shafts.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x8;
const BUFFER_USAGE_UNIFORM = 0x40;

/** Feature flag gating this pass (`?flags=sun-shafts`). */
export const flag = SUN_SHAFTS_FLAG;

const SUN_SHAFTS_F32_ALIASES =
  'alias sf16 = f32;\nalias svec2 = vec2<f32>;\nalias svec3 = vec3<f32>;';
const SUN_SHAFTS_F16_ALIASES =
  'alias sf16 = f16;\nalias svec2 = vec2<f16>;\nalias svec3 = vec3<f16>;';

/** Full composed WGSL source (pure-`f32` default) for the dawn/dusk crepuscular sun-shafts pass. */
export const SUN_SHAFTS_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${sunShaftsBodyWgsl}`;

/** Builds the sun-shafts shader WGSL, enabling `shader-f16` when supported by the GPU device. */
export function buildSunShaftsShaderWgsl(useF16: boolean): string {
  if (!useF16) return SUN_SHAFTS_SHADER_WGSL;
  return `enable f16;\n${SUN_SHAFTS_SHADER_WGSL.replace(SUN_SHAFTS_F32_ALIASES, SUN_SHAFTS_F16_ALIASES)}`;
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  if (!resource) return;
  try {
    resource.destroy();
  } catch {
    // Ignore lost-device cleanup errors during teardown.
  }
}

export interface SunShaftsPassOptions {
  /** Freeze temporal IGN dither phase for `prefers-reduced-motion` accessibility. */
  readonly reducedMotion?: boolean;
}

export class SunShaftsPass implements RenderPass {
  readonly name = 'sun-shafts';
  readonly order = SUN_SHAFTS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #readOnlyDepthPipeline: GPURenderPipeline | null = null;
  #inBoundsPipeline: GPURenderPipeline | null = null;
  #inBoundsReadOnlyDepthPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #boundDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;
  #reducedMotion: boolean;
  #override: SunShaftsDebugOverride | null = null;
  #frameCounter = 0;
  #destroyed = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations).
  readonly #uniforms = new Float32Array(SUN_SHAFTS_UNIFORM_FLOATS);
  readonly #scratch = createSunShaftsScratch();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'sun-shafts',
    colorAttachments: [this.#colorAttachment],
  };

  /** Last frame's encoded draw count (`0` when fast-skipped). */
  lastDrawCalls = 0;
  /** Last frame's skip/status reason for tests & diagnostics. */
  lastSkipReason: SunShaftsSkipReason = 'uninitialized';
  /** Whether the last active draw coalesced into `ctx.sharedColorPass`. */
  lastCoalesced = false;
  /** Whether the last active draw used the `SS_SUN_IN_BOUNDS` specialized pipeline. */
  lastSunInBounds = false;

  constructor(opts: SunShaftsPassOptions = {}) {
    this.#reducedMotion = Boolean(opts.reducedMotion);
  }

  /** Freezes temporal IGN dither phase when `true` (`0`-byte diff across frames). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Sets optional test/workbench overrides (`null` clears). */
  setDebugOverride(override: SunShaftsDebugOverride | null): void {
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
      const useF16 = device.features?.has('shader-f16') ?? false;
      const module = device.createShaderModule({
        label: 'sun-shafts',
        code: buildSunShaftsShaderWgsl(useF16),
      });
      const layout = device.createBindGroupLayout({
        label: 'sun-shafts',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_FRAGMENT,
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
      const colorTarget: GPUColorTargetState = {
        format: SCENE_COLOR_FORMAT,
        blend: {
          color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
          alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
        },
      };
      const generalDesc: GPURenderPipelineDescriptor = {
        label: 'sun-shafts',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { SS_SUN_IN_BOUNDS: 0 },
          targets: [colorTarget],
        },
        primitive: { topology: 'triangle-list' },
      };
      const inBoundsDesc: GPURenderPipelineDescriptor = {
        label: 'sun-shafts-in-bounds',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vs' },
        fragment: {
          module,
          entryPoint: 'fs',
          constants: { SS_SUN_IN_BOUNDS: 1 },
          targets: [colorTarget],
        },
        primitive: { topology: 'triangle-list' },
      };
      const isCancelled = () => this.#initToken !== token || this.#destroyed;
      const [pipelines, inBoundsPipelines] = await Promise.all([
        createSharedColorPipelines(device, generalDesc, isCancelled),
        createSharedColorPipelines(device, inBoundsDesc, isCancelled),
      ]);
      if (!pipelines || !inBoundsPipelines || isCancelled()) {
        return;
      }

      paramsBuffer = device.createBuffer({
        label: 'sun-shafts-uniforms',
        size: SUN_SHAFTS_UNIFORM_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipelines.depthless;
      this.#readOnlyDepthPipeline = pipelines.readOnlyDepth;
      this.#inBoundsPipeline = inBoundsPipelines.depthless;
      this.#inBoundsReadOnlyDepthPipeline = inBoundsPipelines.readOnlyDepth;
      this.#paramsBuffer = paramsBuffer;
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
    this.lastCoalesced = false;
    this.lastSunInBounds = false;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const paramsBuffer = this.#paramsBuffer;
    const ring = this.#ring;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.colorView ||
      !ctx.depthView ||
      !ctx.encoder
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const timeS = ctx.timeS ?? ctx.view.timeS;
    if (
      !Number.isFinite(timeS) ||
      !Number.isFinite(ctx.view.ts0) ||
      !Number.isFinite(ctx.view.s) ||
      !Number.isFinite(ctx.view.u) ||
      !Number.isFinite(ctx.view.h) ||
      !Number.isFinite(ctx.view.yaw) ||
      !Number.isFinite(ctx.view.pitch) ||
      !Number.isFinite(ctx.view.fovRad) ||
      !(ctx.view.fovRad > 0) ||
      !(ring.radiusM > 0) ||
      !Number.isFinite(ring.radiusM) ||
      !(ring.widthM > 0) ||
      !Number.isFinite(ring.widthM) ||
      !(ring.circumferenceM > 0) ||
      !Number.isFinite(ring.circumferenceM)
    ) {
      this.lastSkipReason = 'invalid-view';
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
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const ctxFrameIdx = (ctx as { frameIndex?: number }).frameIndex;
    const frameIndex =
      typeof ctxFrameIdx === 'number' && Number.isFinite(ctxFrameIdx)
        ? ctxFrameIdx
        : this.#frameCounter++;

    const packed = packSunShaftsInto(
      ring,
      ctx.view,
      timeS,
      w,
      h,
      frameIndex,
      this.#reducedMotion,
      this.#override,
      this.#scratch,
      this.#uniforms,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    device.queue.writeBuffer(
      paramsBuffer,
      0,
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      SUN_SHAFTS_UNIFORM_BYTES,
    );

    if (
      !this.#bindGroup ||
      this.#boundFrameUniforms !== ctx.frameUniforms ||
      this.#boundDepthView !== ctx.depthView
    ) {
      if (!this.#layout) return;
      this.#bindGroup = device.createBindGroup({
        label: 'sun-shafts',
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

    const useInBounds = packed.sunInBounds && this.#inBoundsPipeline !== null;
    const activePipeline = useInBounds ? (this.#inBoundsPipeline as GPURenderPipeline) : pipeline;
    const activeReadOnlyDepthPipeline =
      useInBounds && this.#inBoundsReadOnlyDepthPipeline
        ? this.#inBoundsReadOnlyDepthPipeline
        : this.#readOnlyDepthPipeline;
    this.lastSunInBounds = useInBounds;

    const shared = hifiCtx.sharedColorPass;
    const sharedPipe = resolveSharedColorPipeline(
      shared,
      activePipeline,
      activeReadOnlyDepthPipeline,
    );
    if (shared && sharedPipe) {
      applySharedColorViewport(shared.encoder, targetW, targetH, ctx.width, ctx.height);
      shared.encoder.setPipeline(sharedPipe);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(3);
      this.lastDrawCalls = 1;
      this.lastCoalesced = true;
      this.lastSkipReason = 'ok';
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(rp, targetW, targetH, ctx.width, ctx.height);
      rp.setPipeline(activePipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(3);
      this.lastDrawCalls = 1;
      this.lastSkipReason = 'ok';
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
    this.#inBoundsPipeline = null;
    this.#inBoundsReadOnlyDepthPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#boundDepthView = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#ring = null;
    this.#device = null;
  }
}

const create: RenderPassFactory = () => new SunShaftsPass();
export default create;
