// Auto-discovered sunlit coral-atoll & lagoon underwater light shafts pass
// (`?flags=lagoon-shafts`, unused order 321 = PASS_ORDER.clouds + 11).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe concentric shallow-water cell cache, zero per-frame allocations, and strict 0-draw skips.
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
import lagoonShaftsBodyWgsl from './lagoon-shafts.wgsl?raw';
import {
  defaultLagoonShaftsHeightSampler,
  LAGOON_SHAFTS_CELL_SIZE_M,
  LAGOON_SHAFTS_FAR_FADE_M,
  LAGOON_SHAFTS_FLAG,
  LAGOON_SHAFTS_GRID_RADIUS,
  LAGOON_SHAFTS_HDR_CAP,
  LAGOON_SHAFTS_INSTANCE_BYTES,
  LAGOON_SHAFTS_INSTANCE_FLOATS,
  LAGOON_SHAFTS_LOW_INSTANCES,
  LAGOON_SHAFTS_MAX_ALT_M,
  LAGOON_SHAFTS_MAX_INSTANCES,
  LAGOON_SHAFTS_PASS_ORDER,
  LAGOON_SHAFTS_UNIFORM_BYTES,
  LAGOON_SHAFTS_UNIFORM_FLOATS,
  LAGOON_SHAFTS_VERTS_PER_INSTANCE,
  LagoonShaftsCellCache,
  type LagoonShaftsHeightSampler,
  type LagoonShaftsPassStats,
  type LagoonShaftsSkipReason,
  lagoonShaftsBiomeMode,
  type PackLagoonShaftsOptions,
  packLagoonShaftsInto,
  wrapLagoonShaftsAbsS,
} from './placement.ts';

/** Feature flag gating sunlit coral-atoll & lagoon underwater light shafts (`?flags=lagoon-shafts`). */
export const flag = LAGOON_SHAFTS_FLAG;
export { LAGOON_SHAFTS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const LS_F32_ALIASES = 'alias lsf16 = f32;\nalias lsvec3 = vec3<f32>;\nalias lsvec4 = vec4<f32>;';
const LS_F16_ALIASES =
  'enable f16;\nalias lsf16 = f16;\nalias lsvec3 = vec3<f16>;\nalias lsvec4 = vec4<f16>;';

/** Composes WGSL for `LagoonShaftsPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildLagoonShaftsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? LS_F16_ALIASES : LS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    lagoonShaftsBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const LAGOON_SHAFTS_SHADER_WGSL = buildLagoonShaftsShaderWgsl(false);

/** Full composed WGSL source (`shader-f16` variant exported for unit/static checks). */
export const LAGOON_SHAFTS_SHADER_F16_WGSL = buildLagoonShaftsShaderWgsl(true);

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

export interface LagoonShaftsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: LagoonShaftsHeightSampler;
  readonly packOptions?: PackLagoonShaftsOptions;
}

export interface LagoonShaftsDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class LagoonShaftsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'lagoon-shafts';
  readonly order = LAGOON_SHAFTS_PASS_ORDER;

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
  #heightSampler: LagoonShaftsHeightSampler;
  readonly #packOptsHigh: PackLagoonShaftsOptions;
  readonly #packOptsLow: PackLagoonShaftsOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new LagoonShaftsCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(LAGOON_SHAFTS_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    LAGOON_SHAFTS_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(LAGOON_SHAFTS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_FLOATS,
  );
  readonly #instancesU32 = new Uint32Array(
    this.#instances.buffer,
    this.#instances.byteOffset,
    this.#instances.length,
  );
  readonly #lastUploadedInstances = new Uint32Array(this.#instances.length);
  #lastUploadedInstanceWords = -1;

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

  readonly #stats: LagoonShaftsPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: LagoonShaftsPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#heightSampler = options.heightSampler ?? defaultLagoonShaftsHeightSampler;
    const baseOpts = options.packOptions;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: baseOpts?.maxInstances ?? LAGOON_SHAFTS_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? LAGOON_SHAFTS_MAX_INSTANCES,
        LAGOON_SHAFTS_LOW_INSTANCES,
      ),
    };
    this.#passDesc = {
      label: 'lagoon-shafts.standalone',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get usingF16(): boolean {
    return this.#usedF16;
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

  setHeightSampler(sampler: LagoonShaftsHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.clear();
    }
  }

  setDebugOverride(override: LagoonShaftsDebugOverride): void {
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

  getStats(): Readonly<LagoonShaftsPassStats> {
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
        label: 'lagoon-shafts.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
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
        label: 'lagoon-shafts.layout',
        bindGroupLayouts: [layout],
      });
      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'lagoon-shafts.shader.f16' : 'lagoon-shafts.shader',
          code: buildLagoonShaftsShaderWgsl(useF16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'lagoon-shafts.pipeline',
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
        return typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);
      };

      let usedF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(wantsF16);
      } catch (err) {
        if (!wantsF16) throw err;
        if (token !== this.#initToken) return;
        usedF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'lagoon-shafts.uniforms',
        size: LAGOON_SHAFTS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'lagoon-shafts.instances',
        size: LAGOON_SHAFTS_MAX_INSTANCES * LAGOON_SHAFTS_INSTANCE_BYTES,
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
      this.#usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceWords = -1;
      this.#stats.usedF16 = usedF16;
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
    const shared = ctx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const instanceBuf = this.#instanceBuffer;
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !instanceBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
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
    if (typeof ring.condition === 'string' && ring.condition.trim().toLowerCase() === 'wrecked') {
      this.#recordSkip('wrecked', false, 0);
      return;
    }
    if (lagoonShaftsBiomeMode(ring) === 'excluded-biome') {
      this.#recordSkip('excluded-biome', false, 0);
      return;
    }

    const camS = wrapLagoonShaftsAbsS(ctx.view.ts0, ctx.view.s, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
    frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0.15, 1.35);

    const sunXRaw = sunDir[0] ?? 0.55;
    const sunYRaw = sunDir[1] ?? 0.25;
    const sunZRaw = sunDir[2] ?? 0.72;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;
    const sunX = sunXRaw / sunLen;
    const sunY = sunYRaw / sunLen;
    const sunZ = sunZRaw / sunLen;
    const sunElevRad = Math.asin(clamp(sunZ, -1, 1));

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packLagoonShaftsInto(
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
    const altFade = 1 - smoothstep(LAGOON_SHAFTS_MAX_ALT_M * 0.68, LAGOON_SHAFTS_MAX_ALT_M, camH);
    const cellSizeM = packOpts.cellSizeM ?? LAGOON_SHAFTS_CELL_SIZE_M;
    const gridRadius = packOpts.gridRadius ?? LAGOON_SHAFTS_GRID_RADIUS;
    const farFadeM = Math.max(cellSizeM * gridRadius, LAGOON_SHAFTS_FAR_FADE_M);

    const u = this.#uniforms;
    u[0] = camRightS;
    u[1] = camRightU;
    u[2] = animTimeS;
    u[3] = LAGOON_SHAFTS_HDR_CAP;
    u[4] = sunX;
    u[5] = sunY;
    u[6] = sunZ;
    u[7] = clamp(sunVis, 0, 1);
    u[8] = clamp(skyLight, 0.15, 1.35);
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
      for (let i = 0; i < LAGOON_SHAFTS_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      for (let i = 0; i < LAGOON_SHAFTS_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = this.#uniformsU32[i] ?? 0;
      }
      this.#hasUploadedUniforms = true;
      uploadedBytes += LAGOON_SHAFTS_UNIFORM_BYTES;
    }

    const instanceWords = packed.visibleCount * LAGOON_SHAFTS_INSTANCE_FLOATS;
    let instancesDirty = instanceWords !== this.#lastUploadedInstanceWords;
    if (!instancesDirty) {
      for (let i = 0; i < instanceWords; i++) {
        if (this.#instancesU32[i] !== this.#lastUploadedInstances[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instanceBytes = packed.visibleCount * LAGOON_SHAFTS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instanceBytes,
      );
      for (let i = 0; i < instanceWords; i++) {
        this.#lastUploadedInstances[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceWords = instanceWords;
      uploadedBytes += instanceBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'lagoon-shafts.bg',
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
      shared.encoder.draw(LAGOON_SHAFTS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.visibleCount = packed.visibleCount;
      this.#stats.cacheHit = packed.cacheHit;
      this.#stats.probesThisFrame = packed.probesThisFrame;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.usedF16 = this.#usedF16;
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
      pass.draw(LAGOON_SHAFTS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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

  #recordSkip(reason: LagoonShaftsSkipReason, cacheHit: boolean, probes: number): void {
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
    this.#lastUploadedInstanceWords = -1;
  }
}

export function createLagoonShaftsPass(opts: LagoonShaftsPassOptions = {}): LagoonShaftsPass {
  return new LagoonShaftsPass(opts);
}

const factory: RenderPassFactory = () => createLagoonShaftsPass();
export default factory;
