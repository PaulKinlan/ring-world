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
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { MicroEcologyPassControl } from '../frame/micro-ecology-director.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import {
  buildMicroEcologyF16Aliases,
  DEFAULT_BIOLUM_RGB,
  DEFAULT_NICHE_PALETTE,
  microEcologyDeviceHasF16,
  RING_NICHE_UNIFORM_FLOATS,
  writeRingNicheUniforms,
} from '../micro-ecology/pass-helpers.ts';
import {
  createSerenityPassState,
  deriveRingMicroEcologyProfile,
  type RingMicroEcologyProfile,
  type SerenityPassState,
  updateSerenityPassState,
} from '../micro-ecology/ring-native-profile.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import {
  computeReefDaylight,
  createReefShoalsScratch,
  defaultReefHeightSampler,
  packReefShoalsInto,
  REEF_SHOALS_FLAG,
  REEF_SHOALS_FROZEN_TIME_S,
  REEF_SHOALS_HDR_CAP,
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

export { REEF_SHOALS_HDR_CAP, REEF_SHOALS_PASS_ORDER };

export const deviceHasShaderF16 = microEcologyDeviceHasF16;

/** Composes WGSL for `ReefShoalsPass`, enabling `shader-f16` when supported (`f32` fallback). */
export function buildReefShoalsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    buildMicroEcologyF16Aliases('rs', useF16),
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    reefShoalsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback and `shader-f16` variant). */
export const REEF_SHOALS_SHADER_WGSL = buildReefShoalsShaderWgsl(false);
export const REEF_SHOALS_SHADER_F16_WGSL = buildReefShoalsShaderWgsl(true);

const RS_PARAMS_FLOATS = 8 + RING_NICHE_UNIFORM_FLOATS;
const RS_PARAMS_BYTES = RS_PARAMS_FLOATS * 4;
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface ReefShoalsPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: ReefHeightSampler | null;
}

export interface ReefShoalsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class ReefShoalsPass implements RenderPass, MicroEcologyPassControl {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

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
    lastUsedF16: false,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #profile: RingMicroEcologyProfile | null = null;
  readonly #serenity: SerenityPassState = createSerenityPassState(REEF_SHOALS_MAX_INSTANCES);
  readonly #uploadedParams = new Float32Array(RS_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  #pipeline: GPURenderPipeline | null = null;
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
  readonly #uploadedInstances = new Float32Array(
    REEF_SHOALS_MAX_INSTANCES * REEF_SHOALS_INSTANCE_FLOATS,
  );
  #uploadedCount = -1;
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

  constructor(opts?: ReefShoalsPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultReefHeightSampler;
    }
    this.#passDesc = {
      label: 'reef-shoals',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }
  get usingF16(): boolean {
    return this.#usingF16;
  }
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }
  setHeightSampler(sampler: ReefHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultReefHeightSampler;
  }
  setDebugOverride(override: ReefShoalsDebugOverride | null): void {
    this.#debugOverride = override;
  }
  setSerenityGain(gain: number, densityScale: number): void {
    updateSerenityPassState(this.#serenity, gain, densityScale, REEF_SHOALS_MAX_INSTANCES);
  }
  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#profile = deriveRingMicroEcologyProfile(ring);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#profile = deriveRingMicroEcologyProfile(ring);
    this.#uploadedParamsValid = false;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const hasF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'reef-shoals',
        code: hasF16 ? REEF_SHOALS_SHADER_F16_WGSL : REEF_SHOALS_SHADER_WGSL,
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
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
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

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'reef-shoals',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsReefShoal',
        },
        fragment: {
          module,
          entryPoint: 'fsReefShoal',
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
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
        },
      };

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device
              .createRenderPipelineAsync(pipelineDesc)
              .catch(() => device.createRenderPipeline(pipelineDesc))
          : device.createRenderPipeline(pipelineDesc);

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
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = hasF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#uploadedCount = -1;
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
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;

    if (!this.#enabled || !this.#serenity.active) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const ring = this.#ring ?? ctx?.ring ?? null;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms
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

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const skip = reefShoalsSkipReason(ring, camH, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !coalesced &&
      (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function')
    ) {
      this.stats.lastSkippedReason = 'no-shallows';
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

    const visible = Math.min(
      this.#serenity.effectiveMax,
      packReefShoalsInto(ring, camAbsS, camU, this.#heightSampler, this.#scratch),
    );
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
      frameLightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample, this.#cylinderSources);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeReefDaylight(sunVis, sunDirZ);
    this.stats.lastDaylight = daylight;

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const prof = this.#profile ?? deriveRingMicroEcologyProfile(ring);
    const p = this.#paramsData;
    p[0] = Math.fround(this.#reducedMotion ? REEF_SHOALS_FROZEN_TIME_S : floorMod(safeTimeS, 4096));
    p[1] = this.#reducedMotion ? 0 : 1;
    p[2] = Math.fround(daylight);
    p[3] = Math.fround(REEF_SHOALS_HDR_CAP);
    p[4] = Math.fround(Math.min(1.2, Math.max(0.35, sunR)));
    p[5] = Math.fround(Math.min(1.2, Math.max(0.35, sunG)));
    p[6] = Math.fround(Math.min(1.2, Math.max(0.35, sunB)));
    p[7] = 0;
    writeRingNicheUniforms(
      p,
      8,
      prof.palettes.aquaticShoal ?? DEFAULT_NICHE_PALETTE,
      prof.biolumRgb ?? DEFAULT_BIOLUM_RGB,
      prof.wingAspectMul,
      prof.tailForkFactor,
      this.#serenity.alpha,
      prof.biolumGain,
    );

    let uploadedBytes = 0;
    let paramsDirty = !this.#uploadedParamsValid;
    for (let i = 0; !paramsDirty && i < RS_PARAMS_FLOATS; i++) {
      if (p[i] !== this.#uploadedParams[i]) paramsDirty = true;
    }
    if (paramsDirty) {
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p);
      uploadedBytes += RS_PARAMS_BYTES;
    }

    const floatCount = visible * REEF_SHOALS_INSTANCE_FLOATS;
    const src = this.#scratch.instances;
    const dst = this.#uploadedInstances;
    let instancesChanged = visible !== this.#uploadedCount;
    if (!instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        if (src[i] !== dst[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        dst[i] = src[i] ?? 0;
      }
      this.#uploadedCount = visible;
      this.#device.queue.writeBuffer(this.#instanceBuffer, 0, src, 0, floatCount);
      uploadedBytes += visible * REEF_SHOALS_INSTANCE_BYTES;
    }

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
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }

      applySharedColorViewport(
        pass,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );

      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, visible, 0, 0);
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
    this.stats.lastDrawCalls = 1;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
    this.stats.lastUsedF16 = this.#usingF16;
    this.stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#profile = null;
    this.#uploadedParamsValid = false;
    this.#uploadedCount = -1;
    this.#paramsData.fill(Number.NaN);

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

    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export function createReefShoalsPass(opts?: ReefShoalsPassOptions): ReefShoalsPass {
  return new ReefShoalsPass(opts);
}

const factory: RenderPassFactory = () => createReefShoalsPass();
export default factory;
