// Auto-discovered twilight meadow fireflies & daytime sunlit butterflies/pollen render pass
// (`?flags=meadow-fireflies`, order 308 = PASS_ORDER.atmosphere + 8).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on airless / wrecked / high-altitude (> 140 m AGL) /
// non-meadow / O'Neill Option B window strips, zero per-frame heap allocations, and exact `0`-px
// `prefers-reduced-motion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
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
  updateSerenityPassState,
} from '../micro-ecology/ring-native-profile.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import meadowFirefliesBodyWgsl from './meadow-fireflies.wgsl?raw';
import {
  computeDayFloraGain,
  computeFireflyGain,
  computeMeadowDaylight,
  createMeadowFirefliesScratch,
  defaultMeadowHeightSampler,
  MEADOW_FIREFLIES_FLAG,
  MEADOW_FIREFLIES_FROZEN_TIME_S,
  MEADOW_FIREFLIES_HDR_CAP,
  MEADOW_FIREFLIES_INSTANCE_BYTES,
  MEADOW_FIREFLIES_INSTANCE_FLOATS,
  MEADOW_FIREFLIES_MAX_INSTANCES,
  MEADOW_FIREFLIES_PASS_ORDER,
  type MeadowFirefliesPassStats,
  type MeadowHeightSampler,
  meadowFirefliesSkipReason,
  packMeadowFirefliesInto,
} from './placement.ts';

/** Feature flag gating twilight fireflies & daytime sunlit meadow butterflies/pollen. */
export const flag = MEADOW_FIREFLIES_FLAG;
export { MEADOW_FIREFLIES_HDR_CAP, MEADOW_FIREFLIES_PASS_ORDER };

export const deviceHasShaderF16 = microEcologyDeviceHasF16;

/**
 * Composes WGSL for `MeadowFirefliesPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildMeadowFirefliesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    buildMicroEcologyF16Aliases('mf', useF16),
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    meadowFirefliesBodyWgsl,
  );
}

/** Full composed WGSL shader sources (`f32` fallback and `shader-f16` variant exported for unit/browser inspection). */
export const MEADOW_FIREFLIES_SHADER_WGSL = buildMeadowFirefliesShaderWgsl(false);
export const MEADOW_FIREFLIES_SHADER_F16_WGSL = buildMeadowFirefliesShaderWgsl(true);

const MF_PARAMS_FLOATS = 8 + RING_NICHE_UNIFORM_FLOATS;
const MF_PARAMS_BYTES = MF_PARAMS_FLOATS * 4;
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface MeadowFirefliesPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: MeadowHeightSampler | null;
}

export interface MeadowFirefliesDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class MeadowFirefliesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'meadow-fireflies';
  readonly order = MEADOW_FIREFLIES_PASS_ORDER;

  readonly stats: MeadowFirefliesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastFireflyGain: 0,
    lastDayFloraGain: 0,
    lastSkippedReason: 'no-meadow',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #profile: RingMicroEcologyProfile | null = null;
  readonly #serenity = createSerenityPassState(MEADOW_FIREFLIES_MAX_INSTANCES);
  readonly #uploadedParams = new Float32Array(MF_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #usingF16 = false;
  #heightSampler: MeadowHeightSampler = defaultMeadowHeightSampler;
  #debugOverride: MeadowFirefliesDebugOverride | null = null;

  lastUsedF16 = false;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createMeadowFirefliesScratch(MEADOW_FIREFLIES_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(MF_PARAMS_FLOATS);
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

  constructor(opts: MeadowFirefliesPassOptions = {}) {
    if (opts.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts.heightSampler) this.#heightSampler = opts.heightSampler;
    this.#passDesc = {
      label: 'meadow-fireflies',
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

  /** Enables or disables meadow fireflies & butterflies (`0`-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes hover drift, wingbeat, and firefly pulsing cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides terrain height sampling (e.g., pluggable worldgen or deterministic tests). */
  setHeightSampler(sampler: MeadowHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultMeadowHeightSampler;
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: MeadowFirefliesDebugOverride | null): void {
    this.#debugOverride = override;
  }

  /** Wires `MicroEcologySerenityDirector` fade gain and density scalar (`0`-draw skip at `<= 0.005`). */
  setSerenityGain(gain: number, densityScale: number): void {
    updateSerenityPassState(this.#serenity, gain, densityScale, MEADOW_FIREFLIES_MAX_INSTANCES);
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
        label: hasF16 ? 'meadow-fireflies-f16' : 'meadow-fireflies',
        code: hasF16 ? MEADOW_FIREFLIES_SHADER_F16_WGSL : MEADOW_FIREFLIES_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'meadow-fireflies',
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
        label: 'meadow-fireflies',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'meadow-fireflies',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsMeadowFirefly',
        },
        fragment: {
          module,
          entryPoint: 'fsMeadowFirefly',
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
        label: 'meadow-fireflies-instances',
        size: MEADOW_FIREFLIES_MAX_INSTANCES * MEADOW_FIREFLIES_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'meadow-fireflies-params',
        size: MF_PARAMS_BYTES,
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
    this.lastUsedF16 = false;

    if (!this.#enabled || !this.#serenity.active) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const ring = ctx?.ring ?? this.#ring;

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'no-meadow';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'no-meadow';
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
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const groundAtCam = this.#heightSampler(ring, camAbsS, camU);
    const camAglM = camH - (Number.isFinite(groundAtCam) ? Math.max(0, groundAtCam) : 0);

    const skip = meadowFirefliesSkipReason(ring, camAglM, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    let sunVis: number;
    let sunDirZ: number;
    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.88) : 0.88;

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

    const daylight = computeMeadowDaylight(sunVis, sunDirZ);
    const fireflyGain = computeFireflyGain(daylight);
    const dayFloraGain = computeDayFloraGain(daylight);
    this.stats.lastDaylight = daylight;
    this.stats.lastFireflyGain = fireflyGain;
    this.stats.lastDayFloraGain = dayFloraGain;

    const visible = Math.min(
      this.#serenity.effectiveMax,
      packMeadowFirefliesInto(ring, camAbsS, camU, daylight, this.#heightSampler, this.#scratch),
    );
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-meadow';
      return;
    }

    const prof = this.#profile ?? deriveRingMicroEcologyProfile(ring);
    const tintScale = 0.65 + 0.35 * daylight;
    const p = this.#paramsData;
    p[0] = Math.fround(this.#reducedMotion ? MEADOW_FIREFLIES_FROZEN_TIME_S : safeTimeS % 2048);
    p[1] = this.#reducedMotion ? 0 : 1;
    p[2] = Math.fround(fireflyGain);
    p[3] = Math.fround(dayFloraGain);
    p[4] = Math.fround(Math.min(1.2, Math.max(0.35, sunR * tintScale)));
    p[5] = Math.fround(Math.min(1.2, Math.max(0.35, sunG * tintScale)));
    p[6] = Math.fround(Math.min(1.2, Math.max(0.35, sunB * tintScale)));
    p[7] = Math.fround(daylight);
    writeRingNicheUniforms(
      p,
      8,
      prof.palettes.duskLantern ?? DEFAULT_NICHE_PALETTE,
      prof.biolumRgb ?? DEFAULT_BIOLUM_RGB,
      prof.splitWingFactor,
      prof.biolumPulseHz,
      this.#serenity.alpha,
      prof.biolumGain,
    );

    let paramsDirty = !this.#uploadedParamsValid;
    for (let i = 0; !paramsDirty && i < MF_PARAMS_FLOATS; i++) {
      if (p[i] !== this.#uploadedParams[i]) paramsDirty = true;
    }
    if (paramsDirty) {
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, p);
    }

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * MEADOW_FIREFLIES_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'meadow-fireflies',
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
    this.lastUsedF16 = this.#usingF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;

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

export function createMeadowFirefliesPass(opts?: MeadowFirefliesPassOptions): MeadowFirefliesPass {
  return new MeadowFirefliesPass(opts);
}

const _factoryCheck: RenderPassFactory = createMeadowFirefliesPass;
void _factoryCheck;
export default createMeadowFirefliesPass;
