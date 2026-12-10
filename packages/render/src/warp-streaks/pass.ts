// Auto-discovered pulse-drive peripheral velocity speed-lines & relativistic star-streaks pass
// (`?flags=warp-streaks`, order 358, Refs #736).
// Coalesces directly into `ctx.sharedColorPass` (both depthless and depth-attached hosts via
// `createSharedColorPipelines`), enables conditional `shader-f16` with pure-`f32` fallback,
// enforces strict central viewport exclusion (`r < 0.42 -> 0.0`), fast-skips with 0 draws when
// walking/slow/underground/disabled/`prefers-reduced-motion: reduce`, and allocates zero heap
// objects in `encode()`.
import type { FrameContext, RenderPass, RenderPassFactory, RingSpec } from '@arcward/core';
import {
  applySharedColorViewport,
  createSharedColorPipelines,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT } from '../frame/targets.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  packWarpStreaksUniformsInto,
  WARP_STREAKS_FLAG,
  WARP_STREAKS_PASS_ORDER,
  WARP_STREAKS_UNIFORM_BYTES,
  WARP_STREAKS_UNIFORM_FLOATS,
  type WarpStreaksMotionState,
  type WarpStreaksSkipReason,
} from './model.ts';
import warpStreaksBodyWgsl from './warp-streaks.wgsl?raw';

// Standard WebGPU bitflags so Node unit tests run without DOM/WebGPU globals.
const GPU_STAGE_VERTEX = 0x1;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const WARP_STREAKS_INSTANCE_COUNT = 96;

const WS_F32_ALIASES = [
  'alias wsf16 = f32;',
  'alias wsvec2 = vec2<f32>;',
  'alias wsvec3 = vec3<f32>;',
  'alias wsvec4 = vec4<f32>;',
].join('\n');

const WS_F16_ALIASES = [
  'enable f16;',
  'alias wsf16 = f16;',
  'alias wsvec2 = vec2<f16>;',
  'alias wsvec3 = vec3<f16>;',
  'alias wsvec4 = vec4<f16>;',
].join('\n');

/** Feature flag gating `WarpStreaksPass` (`?flags=warp-streaks`). */
export const flag = WARP_STREAKS_FLAG;
export { WARP_STREAKS_PASS_ORDER };

/**
 * Composes WGSL for `WarpStreaksPass`, enabling `shader-f16` shading registers when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16 devices).
 */
export function buildWarpStreaksShaderWgsl(useF16 = false): string {
  return composeWgsl(useF16 ? WS_F16_ALIASES : WS_F32_ALIASES, warpStreaksBodyWgsl);
}

/** Composed `f32` fallback WGSL source exported for inspection & testing. */
export const WARP_STREAKS_SHADER_WGSL = buildWarpStreaksShaderWgsl(false);
/** Composed `shader-f16` WGSL source exported for inspection & testing. */
export const WARP_STREAKS_SHADER_F16_WGSL = buildWarpStreaksShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export class WarpStreaksPass implements RenderPass {
  readonly name = 'warp-streaks';
  readonly order = WARP_STREAKS_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #depthAwarePipeline: GPURenderPipeline | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #usingF16 = false;

  #enabled = true;
  #reducedMotion = false;
  #motion: WarpStreaksMotionState = {
    speedMps: 0,
    boost: 0,
    underground: false,
  };

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #uniforms = new Float32Array(WARP_STREAKS_UNIFORM_FLOATS);
  readonly #uniformBits = new Uint32Array(this.#uniforms.buffer);
  readonly #uploadedUniformBits = new Uint32Array(WARP_STREAKS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #packResult = {
    active: false,
    reason: 'uninitialized' as WarpStreaksSkipReason,
    intensity: 0,
    overdriveMix: 0,
  };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  lastDrawCalls = 0;
  lastCoalesced = false;
  lastSkipReason: WarpStreaksSkipReason = 'uninitialized';
  lastIntensity = 0;
  lastUploadedBytes = 0;
  lastUsedF16 = false;

  constructor() {
    this.#passDesc = {
      label: 'warp-streaks',
      colorAttachments: [this.#colorAttachment],
    };
  }

  get isInitialized(): boolean {
    return this.#pipeline !== null && this.#device !== null && !this.#destroyed;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  setMotionState(state: Readonly<WarpStreaksMotionState> | null | undefined): void {
    if (!state || typeof state !== 'object') {
      this.#motion = { speedMps: 0, boost: 0, underground: false };
      return;
    }
    this.#motion = {
      speedMps: state.speedMps,
      boost: state.boost,
      underground: Boolean(state.underground),
      mode: state.mode,
      focusOffsetX: state.focusOffsetX,
      focusOffsetY: state.focusOffsetY,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    try {
      let useF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');

      const layout = device.createBindGroupLayout({
        label: 'warp-streaks',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'warp-streaks',
        bindGroupLayouts: [layout],
      });

      const buildPipelines = async (f16: boolean) => {
        const module = device.createShaderModule({
          label: f16 ? 'warp-streaks-f16' : 'warp-streaks',
          code: f16 ? WARP_STREAKS_SHADER_F16_WGSL : WARP_STREAKS_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'warp-streaks',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsWarpStreaks' },
          fragment: {
            module,
            entryPoint: 'fsWarpStreaks',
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
        };
        return createSharedColorPipelines(
          device,
          pipelineDesc,
          () => this.#destroyed || this.#initToken !== token,
        );
      };

      let pipes: Awaited<ReturnType<typeof createSharedColorPipelines>>;
      try {
        pipes = await buildPipelines(useF16);
      } catch (err) {
        if (!useF16 || this.#destroyed || this.#initToken !== token) {
          throw err;
        }
        useF16 = false;
        pipes = await buildPipelines(false);
      }
      if (!pipes || this.#destroyed || this.#initToken !== token) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'warp-streaks-uniforms',
        size: WARP_STREAKS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });

      if (this.#destroyed || this.#initToken !== token) {
        safeDestroy(uniformBuffer);
        return;
      }

      const bindGroup = device.createBindGroup({
        label: 'warp-streaks',
        layout,
        entries: [{ binding: 0, resource: { buffer: uniformBuffer } }],
      });

      this.#device = device;
      this.#pipeline = pipes.depthless;
      this.#depthAwarePipeline = pipes.readOnlyDepth;
      this.#uniformBuffer = uniformBuffer;
      this.#bindGroup = bindGroup;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastIntensity = 0;
    this.lastUploadedBytes = 0;

    if (!this.#enabled) {
      this.lastSkipReason = 'disabled';
      return;
    }

    if (this.#reducedMotion) {
      this.lastSkipReason = 'reduced-motion';
      return;
    }

    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuffer = this.#uniformBuffer;
    const bindGroup = this.#bindGroup;
    if (this.#destroyed || !device || !pipeline || !uniformBuffer || !bindGroup || !ctx?.view) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    // Because depthWriteEnabled is false and depthTex is not sampled, `depthAwarePipeline`
    // coalesces safely into depth-attached shared passes while `pipeline` handles depthless ones.
    const needsDepthPipe = Boolean(shared?.hasDepth || shared?.hasReadOnlyDepth);
    const sharedPipe = shared?.encoder
      ? needsDepthPipe
        ? this.#depthAwarePipeline
        : pipeline
      : null;
    const coalesced = Boolean(shared && sharedPipe);
    if (
      !coalesced &&
      (!ctx.colorView || !ctx.encoder || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.lastSkipReason = 'uninitialized';
      return;
    }

    const targets = hifiCtx.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;
    if (w <= 0 || h <= 0) {
      this.lastSkipReason = 'zero-viewport';
      return;
    }

    const packed = packWarpStreaksUniformsInto(
      this.#uniforms,
      this.#motion,
      this.#ring,
      ctx.view.h,
      ctx.timeS,
      w / h,
      this.#reducedMotion,
      this.#packResult,
    );
    if (!packed.active) {
      this.lastSkipReason = packed.reason;
      return;
    }

    let changed = !this.#hasUploadedUniforms;
    if (!changed) {
      for (let i = 0; i < WARP_STREAKS_UNIFORM_FLOATS; i++) {
        if (this.#uniformBits[i] !== this.#uploadedUniformBits[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      this.#uploadedUniformBits.set(this.#uniformBits);
      this.#hasUploadedUniforms = true;
      device.queue.writeBuffer(
        uniformBuffer,
        0,
        this.#uniforms.buffer,
        this.#uniforms.byteOffset,
        WARP_STREAKS_UNIFORM_BYTES,
      );
      this.lastUploadedBytes = WARP_STREAKS_UNIFORM_BYTES;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared && sharedPipe) {
        rp = shared.encoder;
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        rp.setPipeline(sharedPipe);
      } else {
        this.#colorAttachment.view = ctx.colorView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        rp.setPipeline(pipeline);
      }

      rp.setBindGroup(0, bindGroup);
      rp.draw(4, WARP_STREAKS_INSTANCE_COUNT, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          rp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.lastDrawCalls = 1;
    this.lastCoalesced = coalesced;
    this.lastIntensity = packed.intensity;
    this.lastSkipReason = 'ok';
  }

  destroy(): void {
    const uniformBuffer = this.#uniformBuffer;
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#depthAwarePipeline = null;
    this.#uniformBuffer = null;
    this.#bindGroup = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#hasUploadedUniforms = false;
    this.lastDrawCalls = 0;
    this.lastCoalesced = false;
    this.lastIntensity = 0;
    this.lastUploadedBytes = 0;
    this.lastSkipReason = 'uninitialized';
    safeDestroy(uniformBuffer);
  }
}

export const createWarpStreaksPass: RenderPassFactory = () => new WarpStreaksPass();
export default createWarpStreaksPass;
