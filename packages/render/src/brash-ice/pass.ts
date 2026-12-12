// Auto-discovered proglacial lagoon & fjord floating brash-ice & ice-pancake floes pass
// (`?flags=brash-ice`, verified-free order 329 = PASS_ORDER.clouds + 19).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe floe cell cache + dedicated 0-probe AGL cache, zero per-frame allocations,
// and strict 0-draw skips.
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
import brashIceBodyWgsl from './brash-ice.wgsl?raw';
import {
  BRASH_ICE_CELL_SIZE_M,
  BRASH_ICE_FAR_FADE_M,
  BRASH_ICE_FLAG,
  BRASH_ICE_GRID_RADIUS,
  BRASH_ICE_HDR_CAP,
  BRASH_ICE_INSTANCE_BYTES,
  BRASH_ICE_INSTANCE_FLOATS,
  BRASH_ICE_LOW_INSTANCES,
  BRASH_ICE_MAX_AGL_M,
  BRASH_ICE_MAX_INSTANCES,
  BRASH_ICE_PASS_ORDER,
  BRASH_ICE_UNIFORM_BYTES,
  BRASH_ICE_UNIFORM_FLOATS,
  BRASH_ICE_VERTS_PER_INSTANCE,
  BrashIceCellCache,
  type BrashIceHeightSampler,
  type BrashIcePassStats,
  type BrashIceSkipReason,
  brashIceBiomeMode,
  defaultBrashIceHeightSampler,
  type PackBrashIceOptions,
  packBrashIceInto,
  wrapBrashIceAbsS,
} from './placement.ts';

/** Feature flag gating proglacial lagoon & fjord floating brash-ice (`?flags=brash-ice`). */
export const flag = BRASH_ICE_FLAG;
export { BRASH_ICE_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const BI_F32_ALIASES = 'alias bif16 = f32;\nalias bivec3 = vec3<f32>;\nalias bivec4 = vec4<f32>;';
const BI_F16_ALIASES =
  'enable f16;\nalias bif16 = f16;\nalias bivec3 = vec3<f16>;\nalias bivec4 = vec4<f16>;';

/** Composes WGSL for `BrashIcePass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildBrashIceShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? BI_F16_ALIASES : BI_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    brashIceBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const BRASH_ICE_SHADER_WGSL = buildBrashIceShaderWgsl(false);
/** Full composed `shader-f16` WGSL source exported for unit/static checks. */
export const BRASH_ICE_SHADER_F16_WGSL = buildBrashIceShaderWgsl(true);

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
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface BrashIcePassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: BrashIceHeightSampler;
  readonly packOptions?: PackBrashIceOptions;
}

export interface BrashIceDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class BrashIcePass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'brash-ice';
  readonly order = BRASH_ICE_PASS_ORDER;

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
  #heightSampler: BrashIceHeightSampler;
  readonly #packOptsHigh: PackBrashIceOptions;
  readonly #packOptsLow: PackBrashIceOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new BrashIceCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(BRASH_ICE_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(this.#uniforms.buffer);
  readonly #lastUploadedUniformWords = new Uint32Array(BRASH_ICE_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS);
  readonly #instanceWords = new Uint32Array(this.#instances.buffer);
  readonly #lastUploadedInstanceWords = new Uint32Array(
    BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_FLOATS,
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
  readonly #passDesc: GPURenderPassDescriptor;

  readonly #stats: BrashIcePassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: BrashIcePassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#heightSampler = options.heightSampler ?? defaultBrashIceHeightSampler;
    const baseOpts = options.packOptions;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: baseOpts?.maxInstances ?? BRASH_ICE_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? BRASH_ICE_MAX_INSTANCES,
        BRASH_ICE_LOW_INSTANCES,
      ),
    };
    this.#passDesc = {
      label: 'brash-ice.standalone',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = !!active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = !!reduced;
  }

  setHeightSampler(sampler: BrashIceHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.clear();
    }
  }

  setDebugOverride(override: BrashIceDebugOverride): void {
    if ('sunDir' in override) {
      const sd = override.sunDir;
      if (sd && sd.length === 3 && sd.every((n) => Number.isFinite(n))) {
        const len = Math.hypot(sd[0], sd[1], sd[2]);
        this.#sunDirOverride = len > 1e-5 ? [sd[0] / len, sd[1] / len, sd[2] / len] : null;
      } else {
        this.#sunDirOverride = null;
      }
    }
    if ('sunVisible' in override) {
      const sv = override.sunVisible;
      this.#sunVisOverride =
        sv !== null && sv !== undefined && Number.isFinite(sv) ? clamp(sv, 0, 1) : null;
    }
    if ('skyLight' in override) {
      const sl = override.skyLight;
      this.#skyLightOverride =
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0, 1.5) : null;
    }
  }

  getStats(): Readonly<BrashIcePassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    ++this.#initToken;
    this.#ring = ring;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = device;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#stats.lastSkipReason = 'ok';
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (!this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => token !== this.#initToken || this.#pipeline !== null;
    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'brash-ice.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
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
        label: 'brash-ice.layout',
        bindGroupLayouts: [layout],
      });
      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: 'brash-ice.shader',
          code: buildBrashIceShaderWgsl(f16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'brash-ice.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsMain' },
          fragment: {
            module,
            entryPoint: 'fsMain',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                  },
                  alpha: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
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
            if (isStale()) throw asyncErr;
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
        if (!wantsF16 || isStale()) throw err;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'brash-ice.uniforms',
        size: BRASH_ICE_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'brash-ice.instances',
        size: BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (isStale()) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      if (token === this.#initToken && !this.#pipeline) {
        this.#destroyResources();
        this.#device = null;
        this.#usedF16 = false;
        this.#stats.usedF16 = false;
        this.#stats.lastSkipReason = 'uninitialized';
        this.#stats.lastUploadedBytes = 0;
      }
      throw err;
    }
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#uniformBuffer && this.#instanceBuffer) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'brash-ice.bgl',
        entries: [
          { binding: 0, visibility: GPU_STAGE_VERTEX, buffer: { type: 'uniform' } },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          { binding: 2, visibility: GPU_STAGE_VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'brash-ice.layout',
        bindGroupLayouts: [layout],
      });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: 'brash-ice.shader',
          code: buildBrashIceShaderWgsl(f16),
        });
        return device.createRenderPipeline({
          label: 'brash-ice.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsMain' },
          fragment: {
            module,
            entryPoint: 'fsMain',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                  },
                  alpha: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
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
      };
      let usedF16 = device.features?.has('shader-f16') === true;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(usedF16);
      } catch {
        if (!usedF16) return false;
        usedF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'brash-ice.uniforms',
        size: BRASH_ICE_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'brash-ice.instances',
        size: BRASH_ICE_MAX_INSTANCES * BRASH_ICE_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') return;
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#cache.clear();
    }
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const shared = ctx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const device = this.#device;
    if (!device || !ctx?.view || !ctx.frameUniforms || (!canCoalesce && !hasStandalone)) {
      this.#recordSkip('uninitialized', false, 0);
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
      this.#recordSkip('zero-viewport', false, 0);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!this.#active || !ring) {
      this.#recordSkip('disabled', false, 0);
      return;
    }

    const camS = wrapBrashIceAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packBrashIceInto(
      this.#instances,
      this.#cache,
      ring,
      camS,
      camU,
      camH,
      this.#heightSampler,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(packed.skipReason, packed.cacheHit, packed.probesThisFrame);
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.#recordSkip('uninitialized', packed.cacheHit, packed.probesThisFrame);
      return;
    }
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const instanceBuf = this.#instanceBuffer;
    if (!pipeline || !uniformBuf || !instanceBuf || !this.#layout) {
      this.#recordSkip('uninitialized', packed.cacheHit, packed.probesThisFrame);
      return;
    }

    const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
    frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVisRaw =
      this.#sunVisOverride !== null ? this.#sunVisOverride : this.#lightSample.sunVisible;
    const sunVis = Number.isFinite(sunVisRaw) ? clamp(sunVisRaw, 0, 1) : 0;
    const skyLightRaw =
      this.#skyLightOverride !== null ? this.#skyLightOverride : this.#lightSample.skyLight;
    const skyLight = Number.isFinite(skyLightRaw) ? clamp(skyLightRaw, 0.12, 1.35) : 0.65;

    const sunXRaw = Number.isFinite(sunDir?.[0]) ? (sunDir?.[0] ?? 0.65) : 0.65;
    const sunYRaw = Number.isFinite(sunDir?.[1]) ? (sunDir?.[1] ?? 0.25) : 0.25;
    const sunZRaw = Number.isFinite(sunDir?.[2]) ? (sunDir?.[2] ?? 0.42) : 0.42;
    const rawSunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw);
    const sunX = rawSunLen > 1e-5 ? sunXRaw / rawSunLen : 0.65;
    const sunY = rawSunLen > 1e-5 ? sunYRaw / rawSunLen : 0.25;
    const sunZ = rawSunLen > 1e-5 ? sunZRaw / rawSunLen : 0.42;

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

    const wrappedTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);
    const animTimeS = wrappedTimeS === 0 ? 0 : wrappedTimeS;
    const altFade = 1 - smoothstep(BRASH_ICE_MAX_AGL_M * 0.72, BRASH_ICE_MAX_AGL_M, camH);
    const glacialRich = brashIceBiomeMode(ring) === 'glacial-rich' ? 1 : 0;
    const cellSizeM = packOpts.cellSizeM ?? BRASH_ICE_CELL_SIZE_M;
    const gridRadius = packOpts.gridRadius ?? BRASH_ICE_GRID_RADIUS;
    const farFadeM = Math.max(cellSizeM * gridRadius, BRASH_ICE_FAR_FADE_M);
    const safeRadiusM =
      Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1_000_000;

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = altFade;
    u[2] = BRASH_ICE_HDR_CAP;
    u[3] = glacialRich;
    u[4] = sunX;
    u[5] = sunY;
    u[6] = sunZ;
    u[7] = sunVis;
    u[8] = skyLight;
    u[9] = starR;
    u[10] = starG;
    u[11] = starB;
    u[12] = camH;
    u[13] = safeRadiusM;
    u[14] = farFadeM;
    u[15] = 0;

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < BRASH_ICE_UNIFORM_FLOATS; i++) {
        if (this.#uniformWords[i] !== this.#lastUploadedUniformWords[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      this.#lastUploadedUniformWords.set(this.#uniformWords);
      this.#hasUploadedUniforms = true;
      uploadedBytes += BRASH_ICE_UNIFORM_BYTES;
    }

    const activeWords = packed.visibleCount * BRASH_ICE_INSTANCE_FLOATS;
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
      const byteLen = packed.visibleCount * BRASH_ICE_INSTANCE_BYTES;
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
        label: 'brash-ice.bg',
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
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(BRASH_ICE_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(BRASH_ICE_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
    } finally {
      try {
        pass?.end();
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

  #recordSkip(reason: BrashIceSkipReason, cacheHit: boolean, probes: number): void {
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

export function createBrashIcePass(opts: BrashIcePassOptions = {}): BrashIcePass {
  return new BrashIcePass(opts);
}

const factory: RenderPassFactory = () => createBrashIcePass();
export default factory;
