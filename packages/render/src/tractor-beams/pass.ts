// Auto-discovered No Man's Sky Starship Landing-Pad Holographic Tractor-Beams & Docking
// Guidance Rings pass (`?flags=tractor-beams`, order 411 = PASS_ORDER.clouds + 101).
// Uses conditional `shader-f16` with pure-`f32` fallback, keeps all phase/trig in `f32` VS with
// bounded varyings, allocates 0 heap objects / calls 0 `performance.now()` in `encode()`,
// coalesces into depth-attached `ctx.sharedColorPass` via `applySharedColorViewport`, and wraps
// standalone fallback render passes in nested `try/finally`.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  defaultTractorBeamsGroundSampler,
  type PackTractorBeamsOptions,
  type PackTractorBeamsResult,
  packTractorBeamsInto,
  TRACTOR_BEAMS_FLAG,
  TRACTOR_BEAMS_INSTANCE_BYTES,
  TRACTOR_BEAMS_INSTANCE_FLOATS,
  TRACTOR_BEAMS_MAX_ALPHA,
  TRACTOR_BEAMS_MAX_COUNT,
  TRACTOR_BEAMS_PASS_ORDER,
  TRACTOR_BEAMS_UNIFORM_BYTES,
  TRACTOR_BEAMS_UNIFORM_FLOATS,
  TRACTOR_BEAMS_VERTS_PER_INSTANCE,
  TractorBeamsCellCache,
  type TractorBeamsGroundSampler,
  type TractorBeamsPassStats,
  type TractorBeamsSkipReason,
  tractorBeamsSkipReason,
} from './placement.ts';
import tractorBeamsBodyWgsl from './tractor-beams.wgsl?raw';

/** Feature flag gating starship landing-pad tractor beams (`?flags=tractor-beams`). */
export const flag = TRACTOR_BEAMS_FLAG;
export { TRACTOR_BEAMS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const TB_F32_ALIASES = 'alias tb_f16 = f32;\nalias tb_vec4 = vec4<f32>;';
const TB_F16_ALIASES = 'enable f16;\nalias tb_f16 = f16;\nalias tb_vec4 = vec4<f16>;';

/**
 * Composes WGSL for `TractorBeamsPass`, enabling `shader-f16` bounded varying registers when
 * supported (`f32` fallback otherwise).
 */
export function buildTractorBeamsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? TB_F16_ALIASES : TB_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    tractorBeamsBodyWgsl,
  );
}

/** Composed `f32` fallback WGSL source exported for compile smoke tests. */
export const TRACTOR_BEAMS_SHADER_WGSL = buildTractorBeamsShaderWgsl(false);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors.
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

export interface TractorBeamsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly groundSampler?: TractorBeamsGroundSampler;
  readonly packOptions?: PackTractorBeamsOptions;
}

export interface TractorBeamsDebugOverride {
  readonly sunElevRad?: number | null;
  readonly sunVisible?: number | null;
}

export class TractorBeamsPass implements RenderPass {
  readonly name = 'tractor-beams';
  readonly order = TRACTOR_BEAMS_PASS_ORDER;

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
  #groundSampler: TractorBeamsGroundSampler;
  #packOptions: PackTractorBeamsOptions;
  #sunElevOverride: number | null = null;
  #sunVisOverride: number | null = null;

  readonly #cache = new TractorBeamsCellCache();
  readonly #packResult: PackTractorBeamsResult = { count: 0, cacheHit: false, probes: 0 };
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(TRACTOR_BEAMS_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(TRACTOR_BEAMS_MAX_COUNT * TRACTOR_BEAMS_INSTANCE_FLOATS);
  readonly #stats: TractorBeamsPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    cacheHit: false,
    probesThisFrame: 0,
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

  constructor(opts: TractorBeamsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#groundSampler = opts.groundSampler ?? defaultTractorBeamsGroundSampler;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'tractor-beams',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<TractorBeamsPassStats> {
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

  setPackOptions(opts: PackTractorBeamsOptions): void {
    this.#packOptions = opts;
    this.#cache.invalidate();
  }

  setDebugOverride(override: TractorBeamsDebugOverride): void {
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
    this.#cache.invalidate();

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const useF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: useF16 ? 'tractor-beams-f16' : 'tractor-beams-f32',
        code: buildTractorBeamsShaderWgsl(useF16),
      });

      const layout = device.createBindGroupLayout({
        label: 'tractor-beams',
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
        label: 'tractor-beams',
        bindGroupLayouts: [layout],
      });

      const pipeline = await device.createRenderPipelineAsync({
        label: 'tractor-beams',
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
        label: 'tractor-beams.uniforms',
        size: TRACTOR_BEAMS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'tractor-beams.instances',
        size: TRACTOR_BEAMS_MAX_COUNT * TRACTOR_BEAMS_INSTANCE_BYTES,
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
    const skip = tractorBeamsSkipReason(ring, this.#active, ctx.view.h);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const visible = packTractorBeamsInto(
      ring,
      ctx.view,
      this.#groundSampler,
      this.#cache,
      this.#storage,
      this.#packResult,
      this.#packOptions,
    );
    this.#stats.cacheHit = this.#packResult.cacheHit;
    this.#stats.probesThisFrame = this.#packResult.probes;

    if (visible <= 0) {
      this.#recordSkip('no-beams');
      return;
    }

    const rawTimeS = Number.isFinite(ctx.timeS) ? floorMod(ctx.timeS, 4096) : 0;
    const animTimeS = this.#reducedMotion ? 0 : rawTimeS;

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

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = TRACTOR_BEAMS_MAX_ALPHA;
    u[2] = twilightWeight;
    u[3] = sunGain;
    // lockColor: holographic emerald-cyan docking beam + curtain glow scale
    u[4] = 0.18;
    u[5] = 0.94;
    u[6] = 0.78;
    u[7] = 1.05;
    // amberColor: warm guidance approach amber + ring brightness boost
    u[8] = 1.08;
    u[9] = 0.72;
    u[10] = 0.22;
    u[11] = 1.28;
    u[12] = 0;
    u[13] = 0;
    u[14] = 0;
    u[15] = 0;

    device.queue.writeBuffer(uniformBuf, 0, u);
    device.queue.writeBuffer(
      storageBuf,
      0,
      this.#storage.buffer,
      this.#storage.byteOffset,
      visible * TRACTOR_BEAMS_INSTANCE_BYTES,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'tractor-beams',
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
      rp.draw(TRACTOR_BEAMS_VERTS_PER_INSTANCE, visible, 0, 0);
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

  #recordSkip(reason: TractorBeamsSkipReason): void {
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
    this.#cache.invalidate();
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
  }
}

export function createTractorBeamsPass(opts: TractorBeamsPassOptions = {}): TractorBeamsPass {
  return new TractorBeamsPass(opts);
}
export default createTractorBeamsPass;
