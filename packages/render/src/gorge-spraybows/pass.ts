// Auto-discovered sunlit gorge & cascade mist spray-bows pass
// (`?flags=gorge-spraybows`, unused order 396 = PASS_ORDER.clouds + 86).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// zero-alpha early return, warm-frame 0-probe concentric gorge cell cache, zero per-frame allocations, and strict 0-draw skips.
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
import gorgeSpraybowsBodyWgsl from './gorge-spraybows.wgsl?raw';
import {
  defaultGorgeSpraybowsHeightSampler,
  GORGE_SPRAYBOWS_CELL_SIZE_M,
  GORGE_SPRAYBOWS_FAR_FADE_M,
  GORGE_SPRAYBOWS_FLAG,
  GORGE_SPRAYBOWS_GRID_RADIUS,
  GORGE_SPRAYBOWS_HDR_CAP,
  GORGE_SPRAYBOWS_INSTANCE_BYTES,
  GORGE_SPRAYBOWS_INSTANCE_FLOATS,
  GORGE_SPRAYBOWS_LOW_INSTANCES,
  GORGE_SPRAYBOWS_MAX_ALT_M,
  GORGE_SPRAYBOWS_MAX_INSTANCES,
  GORGE_SPRAYBOWS_PASS_ORDER,
  GORGE_SPRAYBOWS_UNIFORM_BYTES,
  GORGE_SPRAYBOWS_UNIFORM_FLOATS,
  GORGE_SPRAYBOWS_VERTS_PER_INSTANCE,
  GorgeSpraybowsCellCache,
  type GorgeSpraybowsHeightSampler,
  type GorgeSpraybowsPassStats,
  type GorgeSpraybowsSkipReason,
  type PackGorgeSpraybowsOptions,
  packGorgeSpraybowsInto,
  wrapGorgeSpraybowsAbsS,
} from './placement.ts';

/** Feature flag gating sunlit gorge & cascade mist spray-bows (`?flags=gorge-spraybows`). */
export const flag = GORGE_SPRAYBOWS_FLAG;
export { GORGE_SPRAYBOWS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const GS_F32_ALIASES = 'alias gsf16 = f32;\nalias gsvec3 = vec3<f32>;\nalias gsvec4 = vec4<f32>;';
const GS_F16_ALIASES =
  'enable f16;\nalias gsf16 = f16;\nalias gsvec3 = vec3<f16>;\nalias gsvec4 = vec4<f16>;';

/** Composes WGSL for `GorgeSpraybowsPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildGorgeSpraybowsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? GS_F16_ALIASES : GS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    gorgeSpraybowsBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const GORGE_SPRAYBOWS_SHADER_WGSL = buildGorgeSpraybowsShaderWgsl(false);

/** Full composed `shader-f16` WGSL source exported for unit/static checks. */
export const GORGE_SPRAYBOWS_SHADER_F16_WGSL = buildGorgeSpraybowsShaderWgsl(true);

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

export interface GorgeSpraybowsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: GorgeSpraybowsHeightSampler;
  readonly packOptions?: PackGorgeSpraybowsOptions;
}

export interface GorgeSpraybowsDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class GorgeSpraybowsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'gorge-spraybows';
  readonly order = GORGE_SPRAYBOWS_PASS_ORDER;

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
  #heightSampler: GorgeSpraybowsHeightSampler;
  readonly #packOptsHigh: PackGorgeSpraybowsOptions;
  readonly #packOptsLow: PackGorgeSpraybowsOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new GorgeSpraybowsCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(GORGE_SPRAYBOWS_UNIFORM_FLOATS);
  readonly #uniformU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    GORGE_SPRAYBOWS_UNIFORM_FLOATS,
  );
  readonly #lastUniformU32 = new Uint32Array(GORGE_SPRAYBOWS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
  );
  readonly #instanceU32 = new Uint32Array(
    this.#instances.buffer,
    this.#instances.byteOffset,
    GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
  );
  readonly #lastInstanceU32 = new Uint32Array(
    GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_FLOATS,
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

  readonly #stats: GorgeSpraybowsPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: GorgeSpraybowsPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#heightSampler = options.heightSampler ?? defaultGorgeSpraybowsHeightSampler;
    const baseOpts = options.packOptions;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: baseOpts?.maxInstances ?? GORGE_SPRAYBOWS_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? GORGE_SPRAYBOWS_MAX_INSTANCES,
        GORGE_SPRAYBOWS_LOW_INSTANCES,
      ),
    };
    this.#passDesc = {
      label: 'gorge-spraybows.standalone',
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

  setHeightSampler(sampler: GorgeSpraybowsHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.clear();
    }
  }

  setDebugOverride(override: GorgeSpraybowsDebugOverride): void {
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

  getStats(): Readonly<GorgeSpraybowsPassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'gorge-spraybows.bgl',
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
        label: 'gorge-spraybows.layout',
        bindGroupLayouts: [layout],
      });

      const createPipeline = async (
        desc: GPURenderPipelineDescriptor,
      ): Promise<GPURenderPipeline> => {
        if (typeof device.createRenderPipelineAsync === 'function') {
          try {
            return await device.createRenderPipelineAsync(desc);
          } catch (asyncErr) {
            if (token !== this.#initToken) throw asyncErr;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        return device.createRenderPipeline(desc);
      };

      const buildPipeline = async (enableF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: enableF16 ? 'gorge-spraybows.shader.f16' : 'gorge-spraybows.shader',
          code: buildGorgeSpraybowsShaderWgsl(enableF16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'gorge-spraybows.pipeline',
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
        return createPipeline(desc);
      };

      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await buildPipeline(useF16);
      } catch (err) {
        if (!useF16 || token !== this.#initToken) throw err;
        useF16 = false;
        pipeline = await buildPipeline(false);
      }
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'gorge-spraybows.uniforms',
        size: GORGE_SPRAYBOWS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'gorge-spraybows.instances',
        size: GORGE_SPRAYBOWS_MAX_INSTANCES * GORGE_SPRAYBOWS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#cache.clear();
    }
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const instanceBuf = this.#instanceBuffer;
    const shared = ctx?.sharedColorPass;
    const isCoalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !instanceBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!isCoalesced &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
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

    const camS = wrapGorgeSpraybowsAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
    const lightTimeS = this.#reducedMotion ? 0 : safeViewTime;
    frameLightAtInto(ring, camS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0.12, 1.35);

    const sunXRaw = sunDir[0] ?? 0.65;
    const sunYRaw = sunDir[1] ?? 0.25;
    const sunZRaw = sunDir[2] ?? 0.42;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;
    const sunX = sunXRaw / sunLen;
    const sunY = sunYRaw / sunLen;
    const sunZ = sunZRaw / sunLen;
    const sunElevRad = Math.asin(clamp(sunZ, -1, 1));

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packGorgeSpraybowsInto(
      this.#instances,
      this.#cache,
      ring,
      camS,
      camU,
      camH,
      sunElevRad,
      sunVis,
      this.#heightSampler,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(packed.skipReason, packed.cacheHit, packed.probesThisFrame);
      return;
    }

    // Exact left-handed camera horizontal right axis: camRight = (-sin(yaw), cos(yaw), 0).
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const camRightS = -Math.sin(yaw);
    const camRightU = Math.cos(yaw);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);
    const altFade =
      1 - smoothstep(GORGE_SPRAYBOWS_MAX_ALT_M * 0.72, GORGE_SPRAYBOWS_MAX_ALT_M, camH);
    const cellSizeM = packOpts.cellSizeM ?? GORGE_SPRAYBOWS_CELL_SIZE_M;
    const gridRadius = packOpts.gridRadius ?? GORGE_SPRAYBOWS_GRID_RADIUS;
    const farFadeM = Math.max(cellSizeM * gridRadius, GORGE_SPRAYBOWS_FAR_FADE_M);

    const u = this.#uniforms;
    u[0] = camRightS;
    u[1] = camRightU;
    u[2] = animTimeS;
    u[3] = GORGE_SPRAYBOWS_HDR_CAP;
    u[4] = sunX;
    u[5] = sunY;
    u[6] = sunZ;
    u[7] = clamp(sunVis, 0, 1);
    u[8] = clamp(skyLight, 0.12, 1.35);
    u[9] = starR;
    u[10] = starG;
    u[11] = starB;
    u[12] = camH;
    u[13] = ring.radiusM;
    u[14] = farFadeM;
    u[15] = altFade;

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < GORGE_SPRAYBOWS_UNIFORM_FLOATS; i++) {
        if (this.#uniformU32[i] !== this.#lastUniformU32[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(
        uniformBuf,
        0,
        u.buffer,
        u.byteOffset,
        GORGE_SPRAYBOWS_UNIFORM_BYTES,
      );
      this.#lastUniformU32.set(this.#uniformU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes += GORGE_SPRAYBOWS_UNIFORM_BYTES;
    }

    const activeFloats = packed.visibleCount * GORGE_SPRAYBOWS_INSTANCE_FLOATS;
    let instancesDirty = this.#lastUploadedInstanceCount !== packed.visibleCount;
    if (!instancesDirty) {
      for (let i = 0; i < activeFloats; i++) {
        if (this.#instanceU32[i] !== this.#lastInstanceU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instanceBytes = packed.visibleCount * GORGE_SPRAYBOWS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instanceBytes,
      );
      for (let i = 0; i < activeFloats; i++) {
        this.#lastInstanceU32[i] = this.#instanceU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = packed.visibleCount;
      uploadedBytes += instanceBytes;
    }

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'gorge-spraybows.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (isCoalesced && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(GORGE_SPRAYBOWS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
      pass.draw(GORGE_SPRAYBOWS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: GorgeSpraybowsSkipReason, cacheHit: boolean, probes: number): void {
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
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
  }
}

export function createGorgeSpraybowsPass(opts: GorgeSpraybowsPassOptions = {}): GorgeSpraybowsPass {
  return new GorgeSpraybowsPass(opts);
}

const factory: RenderPassFactory = () => createGorgeSpraybowsPass();
export default factory;
