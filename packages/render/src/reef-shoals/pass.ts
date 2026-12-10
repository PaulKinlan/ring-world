// Auto-discovered coastal shallow-lagoon fish shoals & gliding manta silhouettes render pass
// (`?flags=reef-shoals`, order 285 = PASS_ORDER.water + 5).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(pass, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on airless / wrecked / high-altitude (> 350 m) /
// non-shallow / O'Neill Option B window strips, zero per-frame heap allocations, and exact `0`-px
// `prefers-reduced-motion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeReefDaylight,
  createReefShoalsScratch,
  defaultReefHeightSampler,
  packReefShoalsInto,
  REEF_SHOALS_FLAG,
  REEF_SHOALS_FROZEN_TIME_S,
  REEF_SHOALS_INSTANCE_BYTES,
  REEF_SHOALS_INSTANCE_FLOATS,
  REEF_SHOALS_MAX_INSTANCES,
  REEF_SHOALS_PASS_ORDER,
  type ReefHeightSampler,
  type ReefShoalsPassStats,
  reefShoalsSkipReason,
} from './placement.ts';
import reefShoalsBodyWgsl from './reef-shoals.wgsl?raw';

/** Feature flag gating coastal shallow-lagoon fish shoals & gliding manta silhouettes. */
export const flag = REEF_SHOALS_FLAG;

const RS_F32_ALIASES = [
  'alias rsf16 = f32;',
  'alias rsvec2 = vec2<f32>;',
  'alias rsvec3 = vec3<f32>;',
  'alias rsvec4 = vec4<f32>;',
].join('\n');

const RS_F16_ALIASES = [
  'enable f16;',
  'alias rsf16 = f16;',
  'alias rsvec2 = vec2<f16>;',
  'alias rsvec3 = vec3<f16>;',
  'alias rsvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `ReefShoalsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildReefShoalsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RS_F16_ALIASES : RS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    reefShoalsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const REEF_SHOALS_SHADER_WGSL = buildReefShoalsShaderWgsl(false);

const RS_PARAMS_FLOATS = 8;
const RS_PARAMS_BYTES = RS_PARAMS_FLOATS * 4;
const RS_KIND_OFFSET = 8; // style.x (0 = fish shoal, 1 = manta ray)
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

/**
 * Partitions `[0, count)` of `instances` in-place (zero heap allocations) so schooling fish
 * shoals (`style.x < 0.5`) occupy `[0, fishCount)` and gliding manta rays (`style.x >= 0.5`)
 * occupy `[fishCount, count)`. Returns `fishCount`.
 */
export function partitionReefShoalsByKindInPlace(instances: Float32Array, count: number): number {
  const stride = REEF_SHOALS_INSTANCE_FLOATS;
  let lo = 0;
  let hi = count - 1;
  while (lo <= hi) {
    if ((instances[lo * stride + RS_KIND_OFFSET] ?? 0) < 0.5) {
      lo++;
      continue;
    }
    if ((instances[hi * stride + RS_KIND_OFFSET] ?? 0) >= 0.5) {
      hi--;
      continue;
    }
    const offA = lo * stride;
    const offB = hi * stride;
    for (let k = 0; k < stride; k++) {
      const tmp = instances[offA + k] ?? 0;
      instances[offA + k] = instances[offB + k] ?? 0;
      instances[offB + k] = tmp;
    }
    lo++;
    hi--;
  }
  return lo;
}

export interface ReefShoalsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class ReefShoalsPass implements RenderPass {
  readonly name = 'reef-shoals';
  readonly order = REEF_SHOALS_PASS_ORDER;

  readonly stats: ReefShoalsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-shallows',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #fishPipeline: GPURenderPipeline | null = null;
  #mantaPipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #heightSampler: ReefHeightSampler = defaultReefHeightSampler;
  #debugOverride: ReefShoalsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createReefShoalsScratch(REEF_SHOALS_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(RS_PARAMS_FLOATS);
  readonly #lightSample = createLightSample();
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

  constructor() {
    this.#passDesc = {
      label: 'reef-shoals',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Enables or disables shallow-lagoon fish shoals & mantas (`0`-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes swimming patrols & wing undulation cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides signed raw bathymetry sampling (pluggable worldgen or deterministic tests). */
  setHeightSampler(sampler: ReefHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultReefHeightSampler;
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: ReefShoalsDebugOverride | null): void {
    this.#debugOverride = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const module = device.createShaderModule({
        label: 'reef-shoals',
        code: hasF16 ? buildReefShoalsShaderWgsl(true) : REEF_SHOALS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'reef-shoals',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: SHADER_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'reef-shoals',
        bindGroupLayouts: [layout],
      });

      const blend: GPUBlendState = {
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
      };
      const targets: GPUColorTargetState[] = [{ format: SCENE_COLOR_FORMAT, blend }];
      const depthStencil: GPUDepthStencilState = {
        format: SCENE_DEPTH_FORMAT,
        depthWriteEnabled: false,
        depthCompare: 'greater-equal',
      };
      const primitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        cullMode: 'none',
      };

      const fishDesc: GPURenderPipelineDescriptor = {
        label: 'reef-shoals-fish',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsReefShoal' },
        fragment: { module, entryPoint: 'fsReefFish', targets },
        depthStencil,
        primitive,
      };
      const mantaDesc: GPURenderPipelineDescriptor = {
        label: 'reef-shoals-manta',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsReefShoal' },
        fragment: { module, entryPoint: 'fsReefManta', targets },
        depthStencil,
        primitive,
      };

      const fishPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(fishDesc)
          : device.createRenderPipeline(fishDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      const mantaPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(mantaDesc)
          : device.createRenderPipeline(mantaDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'reef-shoals-instances',
        size: REEF_SHOALS_MAX_INSTANCES * REEF_SHOALS_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'reef-shoals-params',
        size: RS_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#fishPipeline = fishPipeline;
      this.#mantaPipeline = mantaPipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#fishPipeline ||
      !this.#mantaPipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.encoder
    ) {
      this.stats.lastSkippedReason = 'no-shallows';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'no-shallows';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.hasDepth);
    if (
      !coalesced &&
      (!ctx.colorView || !ctx.depthView || typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.stats.lastSkippedReason = 'no-shallows';
      return;
    }

    const ring = this.#ring;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const skip = reefShoalsSkipReason(ring, camH, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camU = halfW > 0 ? Math.min(halfW, Math.max(-halfW, rawU)) : rawU;
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);

    const visible = packReefShoalsInto(ring, camAbsS, camU, this.#heightSampler, this.#scratch);
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-shallows';
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    let sunVis: number;
    let sunDirZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
    } else {
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeReefDaylight(sunVis, sunDirZ);
    this.stats.lastDaylight = daylight;

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p0 = Math.fround(
      this.#reducedMotion ? REEF_SHOALS_FROZEN_TIME_S : floorMod(safeTimeS, 4096),
    );
    const p1 = this.#reducedMotion ? 0 : 1;
    const p2 = Math.fround(daylight);
    const p3 = 0;
    const p4 = Math.fround(Math.min(1.2, Math.max(0.35, sunR)));
    const p5 = Math.fround(Math.min(1.2, Math.max(0.35, sunG)));
    const p6 = Math.fround(Math.min(1.2, Math.max(0.35, sunB)));
    const p7 = 0;

    if (
      this.#paramsData[0] !== p0 ||
      this.#paramsData[1] !== p1 ||
      this.#paramsData[2] !== p2 ||
      this.#paramsData[3] !== p3 ||
      this.#paramsData[4] !== p4 ||
      this.#paramsData[5] !== p5 ||
      this.#paramsData[6] !== p6 ||
      this.#paramsData[7] !== p7
    ) {
      this.#paramsData[0] = p0;
      this.#paramsData[1] = p1;
      this.#paramsData[2] = p2;
      this.#paramsData[3] = p3;
      this.#paramsData[4] = p4;
      this.#paramsData[5] = p5;
      this.#paramsData[6] = p6;
      this.#paramsData[7] = p7;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
    }

    // Partition in-place into schooling fish shoals [0..fishCount) and gliding manta rays
    // [fishCount..visible) so specialized fragment entry points run with zero dynamic branch.
    const fishCount = partitionReefShoalsByKindInPlace(this.#scratch.instances, visible);
    const mantaCount = visible - fishCount;

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * REEF_SHOALS_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'reef-shoals',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: this.#paramsBuffer } },
          { binding: 2, resource: { buffer: this.#instanceBuffer } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
      this.stats.lastBindGroupRebuilds++;
    }

    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      }

      pass.setBindGroup(0, this.#bindGroup);
      if (fishCount > 0) {
        pass.setPipeline(this.#fishPipeline);
        pass.draw(6, fishCount, 0, 0);
        draws++;
      }
      if (mantaCount > 0) {
        pass.setPipeline(this.#mantaPipeline);
        pass.draw(6, mantaCount, 0, fishCount);
        draws++;
      }
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = draws;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#fishPipeline = null;
    this.#mantaPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;

    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new ReefShoalsPass();
export default factory;
