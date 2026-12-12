// Auto-discovered Summit Lee-Side Orographic Banner Cloud Plumes pass
// (`?flags=banner-clouds`, unused order 387 = PASS_ORDER.clouds + 77).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`,
// standalone `depthReadOnly: true` fallback (`try/finally`), `shader-f16` + `f32` fallback,
// warm-frame 0-probe per-cell cache, zero per-frame allocations, stale `#initToken` guard,
// exact 0-byte `reducedMotion` freeze, and strict 0-draw fast-skips.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import bannerCloudsBodyWgsl from './banner-clouds.wgsl?raw';
import {
  BannerCloudsCellCache,
  defaultBannerCloudsHeightSampler,
  packBannerCloudsInto,
  wrapBannerCloudsAbsS,
} from './placement.ts';
import {
  BANNER_CLOUDS_FLAG,
  BANNER_CLOUDS_HDR_CAP,
  BANNER_CLOUDS_INSTANCE_BYTES,
  BANNER_CLOUDS_INSTANCE_FLOATS,
  BANNER_CLOUDS_LOW_INSTANCES,
  BANNER_CLOUDS_MAX_INSTANCES,
  BANNER_CLOUDS_PASS_ORDER,
  BANNER_CLOUDS_UNIFORM_BYTES,
  BANNER_CLOUDS_UNIFORM_FLOATS,
  BANNER_CLOUDS_VERTS_PER_INSTANCE,
  type BannerCloudsDebugOverride,
  type BannerCloudsHeightSampler,
  type BannerCloudsPackOptions,
  type BannerCloudsPassOptions,
  type BannerCloudsPassStats,
  type BannerCloudsSkipReason,
} from './types.ts';

/** Feature flag gating summit lee-side banner cloud plumes (`?flags=banner-clouds`). */
export const flag = BANNER_CLOUDS_FLAG;
export { BANNER_CLOUDS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const BC_F32_ALIASES = 'alias bcf16 = f32;\nalias bcvec3 = vec3<f32>;\nalias bcvec4 = vec4<f32>;';
const BC_F16_ALIASES =
  'enable f16;\nalias bcf16 = f16;\nalias bcvec3 = vec3<f16>;\nalias bcvec4 = vec4<f16>;';

/** Composes WGSL for `BannerCloudsPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildBannerCloudsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? BC_F16_ALIASES : BC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    bannerCloudsBodyWgsl,
  );
}

/** Full composed `f32` WGSL source for `BannerCloudsPass`. */
export const BANNER_CLOUDS_SHADER_WGSL = buildBannerCloudsShaderWgsl(false);
/** Full composed `shader-f16` WGSL source for `BannerCloudsPass`. */
export const BANNER_CLOUDS_SHADER_F16_WGSL = buildBannerCloudsShaderWgsl(true);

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

export class BannerCloudsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'banner-clouds';
  readonly order = BANNER_CLOUDS_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameBuffer: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: BannerCloudsHeightSampler;
  readonly #packOptsHigh: BannerCloudsPackOptions;
  readonly #packOptsLow: BannerCloudsPackOptions;
  #override: BannerCloudsDebugOverride | null = null;
  #usedF16 = false;
  #destroyed = false;

  readonly #cache = new BannerCloudsCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(BANNER_CLOUDS_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(this.#uniforms.buffer);
  readonly #lastUploadedUniformWords = new Uint32Array(BANNER_CLOUDS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS,
  );
  readonly #instanceWords = new Uint32Array(this.#instances.buffer);
  readonly #lastUploadedInstanceWords = new Uint32Array(
    BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;

  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };

  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };

  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'banner-clouds',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  readonly #stats: BannerCloudsPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(opts: BannerCloudsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion === true;
    this.#heightSampler = opts.heightSampler ?? defaultBannerCloudsHeightSampler;
    const basePack = opts.packOptions ?? {};
    this.#packOptsHigh = {
      ...basePack,
      maxInstances: basePack.maxInstances ?? BANNER_CLOUDS_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...basePack,
      maxInstances: Math.min(
        basePack.maxInstances ?? BANNER_CLOUDS_LOW_INSTANCES,
        BANNER_CLOUDS_LOW_INSTANCES,
      ),
    };
  }

  get usingF16(): boolean {
    return this.#usedF16;
  }

  get lastStats(): Readonly<BannerCloudsPassStats> {
    return this.#stats;
  }

  setActive(active: boolean): void {
    this.#active = active === true;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced === true;
  }

  setHeightSampler(sampler: BannerCloudsHeightSampler): void {
    this.#heightSampler = sampler;
    this.#cache.clear();
  }

  setDebugOverride(override: BannerCloudsDebugOverride | null): void {
    this.#override = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring && typeof ring === 'object' ? ring : null;
  }

  async init(device: GPUDevice): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#destroyResources();
    this.#device = null;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;

    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;

    try {
      const wantsF16 = device.features?.has('shader-f16') === true;

      const layout = device.createBindGroupLayout({
        label: 'banner-clouds.bgl',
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
      const pipelineLayout = device.createPipelineLayout({ bindGroupLayouts: [layout] });

      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'banner-clouds.f16' : 'banner-clouds.f32',
          code: f16 ? BANNER_CLOUDS_SHADER_F16_WGSL : BANNER_CLOUDS_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'banner-clouds.pipeline',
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
        };
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || this.#initToken !== token || this.#destroyed) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }

      if (this.#initToken !== token || this.#destroyed) {
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'banner-clouds.uniforms',
        size: BANNER_CLOUDS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'banner-clouds.instances',
        size: BANNER_CLOUDS_MAX_INSTANCES * BANNER_CLOUDS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (this.#initToken !== token || this.#destroyed) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      if (this.#initToken === token) {
        this.destroy();
      }
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const instanceBuf = this.#instanceBuffer;
    const ring = ctx?.ring ?? this.#ring;

    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !uniformBuf ||
      !instanceBuf ||
      !this.#layout ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.#recordSkip('uninitialized', false, 0);
      return;
    }

    const targetW = hifiCtx.targets?.internalWidth;
    const targetH = hifiCtx.targets?.internalHeight;
    const rawW =
      targetW !== undefined && Number.isFinite(targetW) && targetW >= 1 ? targetW : ctx.width;
    const rawH =
      targetH !== undefined && Number.isFinite(targetH) && targetH >= 1 ? targetH : ctx.height;
    const w = Number.isFinite(rawW) && rawW >= 1 ? Math.floor(rawW) : 0;
    const h = Number.isFinite(rawH) && rawH >= 1 ? Math.floor(rawH) : 0;

    const override = this.#override;
    const strength =
      override?.strength !== undefined && Number.isFinite(override.strength)
        ? clamp(override.strength, 0, 1)
        : 1;
    const camAbsS = wrapBannerCloudsAbsS(ctx.view, ring.circumferenceM);
    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;

    const packed = packBannerCloudsInto(
      ring,
      camAbsS,
      ctx.view.u,
      ctx.view.h,
      w,
      h,
      this.#active,
      strength,
      override?.windSpeedMps,
      override?.windDirRad,
      this.#heightSampler,
      this.#cache,
      this.#instances,
      packOpts,
    );

    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(packed.skipReason, packed.cacheHit, packed.probesThisFrame);
      return;
    }

    const rawLightTime = ctx.view.timeS ?? ctx.timeS;
    const lightTimeS = Number.isFinite(rawLightTime) ? rawLightTime : 0;
    const rawAnimClock = ctx.timeS ?? ctx.view.timeS;
    const rawAnimTimeS =
      override?.timeS !== undefined && Number.isFinite(override.timeS)
        ? override.timeS
        : Number.isFinite(rawAnimClock)
          ? rawAnimClock
          : 0;
    const reduced = override?.reducedMotion ?? this.#reducedMotion;
    const wrappedTimeS = reduced ? 0 : floorMod(rawAnimTimeS, 3_600);
    const animTimeS = wrappedTimeS === 0 ? 0 : wrappedTimeS;

    frameLightAtInto(
      ring,
      camAbsS,
      ctx.view.u,
      lightTimeS,
      this.#lightSample,
      this.#cylinderSources,
    );
    const rawSunVis =
      override?.sunVisible !== undefined && Number.isFinite(override.sunVisible)
        ? override.sunVisible
        : this.#lightSample.sunVisible;
    const sunVis = Number.isFinite(rawSunVis) ? clamp(rawSunVis, 0, 1) : 0;
    const rawSkyLight =
      override?.skyLight !== undefined && Number.isFinite(override.skyLight)
        ? override.skyLight
        : this.#lightSample.skyLight;
    const skyLight = Number.isFinite(rawSkyLight) ? clamp(rawSkyLight, 0, 1) : 0.65;
    const sunDir = this.#lightSample.sunDirLocal;
    const sunXRaw = Number.isFinite(sunDir?.[0]) ? (sunDir?.[0] ?? 1) : 1;
    const sunYRaw = Number.isFinite(sunDir?.[1]) ? (sunDir?.[1] ?? 0) : 0;
    const sunZRaw = Number.isFinite(sunDir?.[2]) ? (sunDir?.[2] ?? 0.35) : 0.35;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw);
    const sunX = sunLen > 1e-5 ? sunXRaw / sunLen : 1;
    const sunY = sunLen > 1e-5 ? sunYRaw / sunLen : 0;
    const sunZ = sunLen > 1e-5 ? sunZRaw / sunLen : 0.35;
    const sunElevRad =
      override?.sunElevRad !== undefined && Number.isFinite(override.sunElevRad)
        ? override.sunElevRad
        : Math.asin(clamp(sunZ, -1, 1));

    // Smooth twilight/golden-hour alpenglow warmth on summit banner plumes when the star is low.
    const twilight = clamp(1 - (sunElevRad + 0.04) / 0.28, 0, 1);
    // Sunlit crest: crisp snow-white at noon -> warm peach-gold at twilight.
    const sunR = 0.96 + 0.04 * twilight;
    const sunG = 0.97 - 0.26 * twilight;
    const sunB = 1.0 - 0.52 * twilight;
    // Cool underside shadow: glacier-slate blue -> deeper twilight indigo.
    const shadeR = 0.48 - 0.14 * twilight;
    const shadeG = 0.58 - 0.18 * twilight;
    const shadeB = 0.76 - 0.12 * twilight;

    // vec4[0]: animTimeS, sunIntensity, skyLight, hdrCap
    this.#uniforms[0] = animTimeS;
    this.#uniforms[1] = sunVis;
    this.#uniforms[2] = skyLight;
    this.#uniforms[3] = BANNER_CLOUDS_HDR_CAP;
    // vec4[1]: sunColor.rgb, twilight
    this.#uniforms[4] = sunR;
    this.#uniforms[5] = sunG;
    this.#uniforms[6] = sunB;
    this.#uniforms[7] = twilight;
    // vec4[2]: shadeColor.rgb, reserved
    this.#uniforms[8] = shadeR;
    this.#uniforms[9] = shadeG;
    this.#uniforms[10] = shadeB;
    this.#uniforms[11] = 0;
    // vec4[3]: unit sunDir.xyz, reserved
    this.#uniforms[12] = sunX;
    this.#uniforms[13] = sunY;
    this.#uniforms[14] = sunZ;
    this.#uniforms[15] = 0;

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < BANNER_CLOUDS_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(uniformBuf, 0, this.#uniforms);
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      uploadedBytes += BANNER_CLOUDS_UNIFORM_BYTES;
    }

    const activeWords = packed.visibleCount * BANNER_CLOUDS_INSTANCE_FLOATS;
    let instancesChanged = this.#lastUploadedInstanceCount !== packed.visibleCount;
    if (!instancesChanged) {
      for (let i = 0; i < activeWords; i++) {
        if (this.#instanceWords[i] !== this.#lastUploadedInstanceWords[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      const byteLen = packed.visibleCount * BANNER_CLOUDS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        byteLen,
      );
      for (let i = 0; i < activeWords; i++) {
        this.#lastUploadedInstanceWords[i] = this.#instanceWords[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = packed.visibleCount;
      uploadedBytes += byteLen;
    }

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'banner-clouds.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(BANNER_CLOUDS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.visibleCount = packed.visibleCount;
      this.#stats.cacheHit = packed.cacheHit;
      this.#stats.probesThisFrame = packed.probesThisFrame;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.usedF16 = this.#usedF16;
      this.#stats.lastUploadedBytes = uploadedBytes;
      return;
    }

    let rp: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      rp = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        rp,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      rp.setPipeline(pipeline);
      rp.setBindGroup(0, this.#bindGroup);
      rp.draw(BANNER_CLOUDS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
    } finally {
      try {
        rp?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.#stats.drawCalls = 1;
    this.#stats.visibleCount = packed.visibleCount;
    this.#stats.cacheHit = packed.cacheHit;
    this.#stats.probesThisFrame = packed.probesThisFrame;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usedF16 = this.#usedF16;
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: BannerCloudsSkipReason, cacheHit: boolean, probes: number): void {
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = cacheHit;
    this.#stats.probesThisFrame = probes;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#instanceBuffer);
    this.#uniformBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
  }
}

export function createBannerCloudsPass(opts: BannerCloudsPassOptions = {}): BannerCloudsPass {
  return new BannerCloudsPass(opts);
}

const factory: RenderPassFactory = () => createBannerCloudsPass();
export default factory;
