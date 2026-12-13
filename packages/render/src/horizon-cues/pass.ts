// Auto-discovered diegetic Horizon Pull render pass (`?flags=horizon-cues`, order 393 = PASS_ORDER.clouds + 83).
// Projects subtle atmospheric long-range cues for Signature World Experiences (`#5674`, `#5678`) —
// monolith light shafts, twilight bloom-valley glow, tidal mirror shimmer, geothermal vapour plumes
// with circling soarers, and distant migration ribbons — with zero HUD waypoint spam, zero per-frame
// heap allocations, `shader-f16` + `f32`, reversed-Z depth testing, and `0`-draw early skips.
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
import type { MicroEcologyPassControl } from '../frame/micro-ecology-director.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import horizonCuesBodyWgsl from './horizon-cues.wgsl?raw';
import {
  computeHorizonCueDaylight,
  computeHorizonCueTwilightGain,
  createHorizonCuesScratch,
  horizonCuesSkipReason,
  packHorizonCuesInto,
} from './placement.ts';
import {
  HORIZON_CUES_FLAG,
  HORIZON_CUES_FROZEN_TIME_S,
  HORIZON_CUES_HDR_CAP,
  HORIZON_CUES_INSTANCE_BYTES,
  HORIZON_CUES_INSTANCE_FLOATS,
  HORIZON_CUES_MAX_INSTANCES,
  HORIZON_CUES_PASS_ORDER,
  type HorizonCueSiteInput,
  type HorizonCuesDebugOverride,
  type HorizonCuesPassOptions,
  type HorizonCuesPassStats,
} from './types.ts';

/** Feature flag gating diegetic Horizon Pull cues (`?flags=horizon-cues`). */
export const flag = HORIZON_CUES_FLAG;
export { HORIZON_CUES_HDR_CAP, HORIZON_CUES_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

const HC_F32_ALIASES = [
  'alias hcf16 = f32;',
  'alias hcvec2 = vec2<f32>;',
  'alias hcvec3 = vec3<f32>;',
  'alias hcvec4 = vec4<f32>;',
].join('\n');

const HC_F16_ALIASES = [
  'enable f16;',
  'alias hcf16 = f16;',
  'alias hcvec2 = vec2<f16>;',
  'alias hcvec3 = vec3<f16>;',
  'alias hcvec4 = vec4<f16>;',
].join('\n');

/** Composes WGSL for `HorizonCuesPass` (`shader-f16` when supported, automatic `f32` fallback). */
export function buildHorizonCuesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? HC_F16_ALIASES : HC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    horizonCuesBodyWgsl,
  );
}

/** Full composed WGSL shader sources exported for unit and browser inspection. */
export const HORIZON_CUES_SHADER_WGSL = buildHorizonCuesShaderWgsl(false);
export const HORIZON_CUES_SHADER_F16_WGSL = buildHorizonCuesShaderWgsl(true);

const HC_PARAMS_FLOATS = 8;
const HC_PARAMS_BYTES = HC_PARAMS_FLOATS * 4;
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export class HorizonCuesPass implements RenderPass, MicroEcologyPassControl {
  #cylinderSources = false;

  readonly name = 'horizon-cues';
  readonly order = HORIZON_CUES_PASS_ORDER;

  readonly stats: HorizonCuesPassStats = {
    lastVisibleCount: 0,
    lastActiveSiteCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastDaylight: 0,
    lastTwilightGain: 0,
    lastSerenityGain: 1,
    lastSkippedReason: 'no-sites',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #enabled = true;
  #reducedMotion = false;
  #usingF16 = false;
  #serenityGain = 1;
  #densityScale = 1;
  #sites: readonly HorizonCueSiteInput[] = [];
  #debugOverride: HorizonCuesDebugOverride | null = null;

  lastUsedF16 = false;

  // Pre-allocated CPU scratch for strict zero-allocation warm frames in encode().
  readonly #scratch = createHorizonCuesScratch(HORIZON_CUES_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(HC_PARAMS_FLOATS);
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

  constructor(opts: HorizonCuesPassOptions = {}) {
    if (opts.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts.initialSites) this.#sites = opts.initialSites;
    this.#passDesc = {
      label: 'horizon-cues',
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

  get siteCount(): number {
    return this.#sites.length;
  }

  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /**
   * Serenity Director hook (`#5672`): sets atmospheric cue opacity gain and density scale.
   * Values `<= 0.005` (e.g. `Life Density: Minimal`) execute a strict `0`-draw early skip.
   */
  setSerenityGain(gain: number, densityScale = 1): void {
    this.#serenityGain = Number.isFinite(gain) ? Math.max(0, Math.min(1, gain)) : 0;
    this.#densityScale = Number.isFinite(densityScale) ? Math.max(0, Math.min(1, densityScale)) : 1;
  }

  /** Sets the current regional Signature World Experience sites to project on the horizon. */
  setSites(sites: readonly HorizonCueSiteInput[]): void {
    this.#sites = Array.isArray(sites) ? sites : [];
  }

  setDebugOverride(override: HorizonCuesDebugOverride | null): void {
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
      const hasF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: hasF16 ? 'horizon-cues-f16' : 'horizon-cues',
        code: hasF16 ? HORIZON_CUES_SHADER_F16_WGSL : HORIZON_CUES_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'horizon-cues',
        entries: [
          { binding: 0, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: SHADER_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });

      const pipelineLayout = device.createPipelineLayout({
        label: 'horizon-cues',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'horizon-cues',
        layout: pipelineLayout,
        vertex: { module, entryPoint: 'vsHorizonCue' },
        fragment: {
          module,
          entryPoint: 'fsHorizonCue',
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
        primitive: { topology: 'triangle-list', cullMode: 'none' },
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
        label: 'horizon-cues-instances',
        size: HORIZON_CUES_MAX_INSTANCES * HORIZON_CUES_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'horizon-cues-params',
        size: HC_PARAMS_BYTES,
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
    this.stats.lastActiveSiteCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastSerenityGain = this.#serenityGain;
    this.lastUsedF16 = false;

    const ring = ctx?.ring ?? this.#ring;
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));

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
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1 ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'unready';
      return;
    }

    const skip = horizonCuesSkipReason(ring, this.#sites.length, this.#enabled, this.#serenityGain);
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

    const daylight = computeHorizonCueDaylight(sunVis, sunDirZ);
    const twilightGain = computeHorizonCueTwilightGain(sunVis, sunDirZ);
    this.stats.lastDaylight = daylight;
    this.stats.lastTwilightGain = twilightGain;

    const visible = packHorizonCuesInto(
      ring,
      camAbsS,
      camU,
      sunVis,
      sunDirZ,
      this.#serenityGain,
      this.#densityScale,
      this.#sites,
      this.#scratch,
    );
    this.stats.lastActiveSiteCount = this.#scratch.lastActiveSites;
    if (visible <= 0) {
      this.stats.lastSkippedReason = this.#scratch.lastSkippedBioOnly
        ? 'airless-or-wrecked'
        : 'out-of-range';
      return;
    }

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.88) : 0.88;
    const tintScale = 0.65 + 0.35 * daylight;

    const p0 = Math.fround(this.#reducedMotion ? HORIZON_CUES_FROZEN_TIME_S : safeTimeS % 4096);
    const p1 = this.#reducedMotion ? 0 : 1;
    const p2 = Math.fround(daylight);
    const p3 = Math.fround(twilightGain);
    const p4 = Math.fround(Math.min(1.2, Math.max(0.35, sunR * tintScale)));
    const p5 = Math.fround(Math.min(1.2, Math.max(0.35, sunG * tintScale)));
    const p6 = Math.fround(Math.min(1.2, Math.max(0.35, sunB * tintScale)));
    const p7 = Math.fround(this.#serenityGain);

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

    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.instances,
      0,
      visible * HORIZON_CUES_INSTANCE_FLOATS,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'horizon-cues',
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

export function createHorizonCuesPass(opts?: HorizonCuesPassOptions): HorizonCuesPass {
  return new HorizonCuesPass(opts);
}

const _factoryCheck: RenderPassFactory = createHorizonCuesPass;
void _factoryCheck;
export default createHorizonCuesPass;
