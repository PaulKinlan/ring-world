// Auto-discovered Arcward Acoustic-Wing Flycycle Glowing Ion-Glide Wingtip Contrail
// Ribbons pass (`?flags=flycycle-ribbons`, order 423 = PASS_ORDER.clouds + 113).
// Coalesces into depth-attached `ctx.sharedColorPass` via `applySharedColorViewport`, uses
// conditional `shader-f16` with pure-`f32` fallback, keeps all phase/trig in `f32` VS with
// bounded varyings, allocates 0 heap objects and calls 0 `performance.now()` in `encode()`.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import flycycleRibbonsBodyWgsl from './flycycle-ribbons.wgsl?raw';
import {
  FLYCYCLE_RIBBONS_FLAG,
  FLYCYCLE_RIBBONS_INSTANCE_BYTES,
  FLYCYCLE_RIBBONS_INSTANCE_FLOATS,
  FLYCYCLE_RIBBONS_MAX_ALPHA,
  FLYCYCLE_RIBBONS_MAX_COUNT,
  FLYCYCLE_RIBBONS_PASS_ORDER,
  FLYCYCLE_RIBBONS_UNIFORM_BYTES,
  FLYCYCLE_RIBBONS_UNIFORM_FLOATS,
  FLYCYCLE_RIBBONS_VERTS_PER_INSTANCE,
  type FlycycleRibbonsPassStats,
  type FlycycleRibbonsSkipReason,
  flycycleRibbonsSkipReason,
  type PackFlycycleRibbonsOptions,
  packFlycycleRibbonsInto,
} from './placement.ts';

/** Feature flag gating Arcward flycycle glowing ion-glide contrail ribbons. */
export const flag = FLYCYCLE_RIBBONS_FLAG;
export { FLYCYCLE_RIBBONS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const FR_F32_ALIASES = 'alias fr_f16 = f32;\nalias fr_vec4 = vec4<f32>;';
const FR_F16_ALIASES = 'enable f16;\nalias fr_f16 = f16;\nalias fr_vec4 = vec4<f16>;';

/**
 * Composes WGSL for `FlycycleRibbonsPass`, enabling `shader-f16` bounded varying registers
 * when supported by the WebGPU device (`f32` fallback otherwise).
 */
export function buildFlycycleRibbonsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? FR_F16_ALIASES : FR_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    flycycleRibbonsBodyWgsl,
  );
}

/** Full composed `f32` fallback WGSL source exported for inspection & compile smoke tests. */
export const FLYCYCLE_RIBBONS_SHADER_WGSL = buildFlycycleRibbonsShaderWgsl(false);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface FlycycleRibbonsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly glowScale?: number;
  readonly packOptions?: PackFlycycleRibbonsOptions;
}

export interface FlycycleRibbonsDebugOverride {
  readonly sunElevRad?: number | null;
  readonly sunVisible?: number | null;
}

export class FlycycleRibbonsPass implements RenderPass {
  readonly name = 'flycycle-ribbons';
  readonly order = FLYCYCLE_RIBBONS_PASS_ORDER;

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
  #glowScale: number;
  #packOptions: PackFlycycleRibbonsOptions;
  #sunElevOverride: number | null = null;
  #sunVisOverride: number | null = null;

  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(FLYCYCLE_RIBBONS_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(
    FLYCYCLE_RIBBONS_MAX_COUNT * FLYCYCLE_RIBBONS_INSTANCE_FLOATS,
  );
  readonly #stats: FlycycleRibbonsPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
  };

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

  constructor(opts: FlycycleRibbonsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#glowScale = Number.isFinite(opts.glowScale) ? clamp(opts.glowScale ?? 1, 0, 1.5) : 1.05;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'flycycle-ribbons',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<FlycycleRibbonsPassStats> {
    return this.#stats;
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

  setGlowScale(scale: number): void {
    if (!Number.isFinite(scale)) return;
    this.#glowScale = clamp(scale, 0, 1.5);
  }

  setPackOptions(opts: PackFlycycleRibbonsOptions): void {
    this.#packOptions = opts;
  }

  setDebugOverride(override: FlycycleRibbonsDebugOverride): void {
    if ('sunElevRad' in override) {
      const se = override.sunElevRad;
      this.#sunElevOverride = se !== null && se !== undefined && Number.isFinite(se) ? se : null;
    }
    if ('sunVisible' in override) {
      const sv = override.sunVisible;
      this.#sunVisOverride = sv !== null && sv !== undefined && Number.isFinite(sv) ? sv : null;
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const useF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: useF16 ? 'flycycle-ribbons-f16' : 'flycycle-ribbons-f32',
        code: buildFlycycleRibbonsShaderWgsl(useF16),
      });

      const layout = device.createBindGroupLayout({
        label: 'flycycle-ribbons',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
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

      const pipelineLayout = device.createPipelineLayout({
        label: 'flycycle-ribbons',
        bindGroupLayouts: [layout],
      });

      const pipeline = await device.createRenderPipelineAsync({
        label: 'flycycle-ribbons',
        layout: pipelineLayout,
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
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'one',
                  dstFactor: 'one-minus-src-alpha',
                  operation: 'add',
                },
              },
            },
          ],
        },
        primitive: { topology: 'triangle-list', cullMode: 'none' },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      });

      uniformBuffer = device.createBuffer({
        label: 'flycycle-ribbons.uniforms',
        size: FLYCYCLE_RIBBONS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'flycycle-ribbons.instances',
        size: FLYCYCLE_RIBBONS_MAX_COUNT * FLYCYCLE_RIBBONS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const storageBuf = this.#storageBuffer;
    const layout = this.#layout;
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !storageBuf ||
      !layout ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.#recordSkip('uninitialized');
      return;
    }

    const targets = ctx.targets;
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
    if (!(rawW > 0) || !(rawH > 0)) {
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const skip = flycycleRibbonsSkipReason(ring, this.#active, ctx.view.h);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const animTimeS = this.#reducedMotion ? 0 : rawTimeS;

    const visible = packFlycycleRibbonsInto(
      ring,
      ctx.view,
      animTimeS,
      this.#storage,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-ribbons');
      return;
    }

    let sunElevRad: number;
    let sunVis: number;
    if (this.#sunElevOverride !== null && this.#sunVisOverride !== null) {
      sunElevRad = this.#sunElevOverride;
      sunVis = this.#sunVisOverride;
    } else {
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      lightAtInto(ring, absS(ctx.view), ctx.view.u, safeViewTime, this.#lightSample);
      const sz = clamp(this.#lightSample.sunDirLocal[2] ?? 0, -1, 1);
      sunElevRad = this.#sunElevOverride !== null ? this.#sunElevOverride : Math.asin(sz);
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : clamp(this.#lightSample.sunVisible, 0, 1);
    }

    const twilightRise = smoothstep(-0.14, 0.04, sunElevRad);
    const twilightFall = 1 - smoothstep(0.1, 0.34, sunElevRad);
    const twilightWeight = clamp(twilightRise * twilightFall, 0, 1);
    const sunGain = clamp(sunVis * smoothstep(-0.12, 0.1, sunElevRad), 0, 1);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

    const u = this.#uniforms;
    // params: animTimeS, maxAlpha, twilightWeight, sunGain
    u[0] = animTimeS;
    u[1] = FLYCYCLE_RIBBONS_MAX_ALPHA;
    u[2] = twilightWeight;
    u[3] = sunGain;
    // cyanTint: cerulean-cyan ion plasma ribbon + glowScale
    u[4] = 0.24 * starR;
    u[5] = 0.88 * starG;
    u[6] = 1.18 * starB;
    u[7] = this.#glowScale;
    // amberTint: warm solar-gold ion plasma ribbon
    u[8] = 1.12 * starR;
    u[9] = 0.72 * starG;
    u[10] = 0.24 * starB;
    u[11] = 0;
    // nightTint: deep luminous sapphire-cyan ambient night core
    u[12] = 0.22;
    u[13] = 0.56;
    u[14] = 0.92;
    u[15] = 0;
    u[16] = 0;
    u[17] = 0;
    u[18] = 0;
    u[19] = 0;

    device.queue.writeBuffer(uniformBuf, 0, u);
    device.queue.writeBuffer(
      storageBuf,
      0,
      this.#storage.buffer,
      this.#storage.byteOffset,
      visible * FLYCYCLE_RIBBONS_INSTANCE_BYTES,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'flycycle-ribbons',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: storageBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    const shared = ctx.sharedColorPass;
    const coalesced = Boolean(shared?.hasDepth && shared.encoder);
    if (!coalesced && (!ctx.encoder || !ctx.colorView || !ctx.depthView)) {
      this.#recordSkip('uninitialized');
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared?.encoder) {
        rp = shared.encoder;
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        rp = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          rp,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(FLYCYCLE_RIBBONS_VERTS_PER_INSTANCE, visible, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          rp?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#stats.visibleCount = visible;
    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
  }

  #recordSkip(reason: FlycycleRibbonsSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
  }

  destroy(): void {
    this.#initToken++;
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
  }
}

export function createFlycycleRibbonsPass(
  opts: FlycycleRibbonsPassOptions = {},
): FlycycleRibbonsPass {
  return new FlycycleRibbonsPass(opts);
}
export default createFlycycleRibbonsPass;
