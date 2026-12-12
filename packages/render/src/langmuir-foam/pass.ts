// Auto-discovered open-ocean wind-aligned Langmuir foam lanes & cresting whitecaps pass
// (`?flags=langmuir-foam`, unused order 391 = PASS_ORDER.clouds + 81).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe concentric open-ocean cell cache, zero per-frame allocations, and strict 0-draw skips.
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
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import langmuirFoamBodyWgsl from './langmuir-foam.wgsl?raw';
import {
  defaultLangmuirFoamHeightSampler,
  LANGMUIR_FOAM_CELL_SIZE_M,
  LANGMUIR_FOAM_FAR_FADE_M,
  LANGMUIR_FOAM_FLAG,
  LANGMUIR_FOAM_GRID_RADIUS,
  LANGMUIR_FOAM_HDR_CAP,
  LANGMUIR_FOAM_INSTANCE_BYTES,
  LANGMUIR_FOAM_INSTANCE_FLOATS,
  LANGMUIR_FOAM_LOW_INSTANCES,
  LANGMUIR_FOAM_MAX_ALT_M,
  LANGMUIR_FOAM_MAX_INSTANCES,
  LANGMUIR_FOAM_PASS_ORDER,
  LANGMUIR_FOAM_UNIFORM_BYTES,
  LANGMUIR_FOAM_UNIFORM_FLOATS,
  LANGMUIR_FOAM_VERTS_PER_INSTANCE,
  LangmuirFoamCellCache,
  type LangmuirFoamHeightSampler,
  type LangmuirFoamPassStats,
  type LangmuirFoamSkipReason,
  type PackLangmuirFoamOptions,
  packLangmuirFoamInto,
  resolveLangmuirWindInto,
} from './placement.ts';

/** Feature flag gating open-ocean Langmuir foam lanes & whitecaps (`?flags=langmuir-foam`). */
export const flag = LANGMUIR_FOAM_FLAG;
export { LANGMUIR_FOAM_HDR_CAP, LANGMUIR_FOAM_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const LF_F32_ALIASES = 'alias lff16 = f32;\nalias lfvec3 = vec3<f32>;\nalias lfvec4 = vec4<f32>;';
const LF_F16_ALIASES =
  'enable f16;\nalias lff16 = f16;\nalias lfvec3 = vec3<f16>;\nalias lfvec4 = vec4<f16>;';

/** Composes WGSL for `LangmuirFoamPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildLangmuirFoamShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? LF_F16_ALIASES : LF_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    langmuirFoamBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const LANGMUIR_FOAM_SHADER_WGSL = buildLangmuirFoamShaderWgsl(false);

/** Full composed WGSL source (`shader-f16` variant prebuilt at module load). */
export const LANGMUIR_FOAM_SHADER_F16_WGSL = buildLangmuirFoamShaderWgsl(true);

/** Returns true when the WebGPU device exposes `shader-f16`. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  return Boolean(
    device?.features &&
      typeof device.features.has === 'function' &&
      device.features.has('shader-f16'),
  );
}

function floatsEqual(a: Float32Array, b: Float32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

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

export interface LangmuirFoamPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: LangmuirFoamHeightSampler;
  readonly packOptions?: PackLangmuirFoamOptions;
}

export interface LangmuirFoamDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly windSpeedMps?: number | null;
  readonly windAngleRad?: number | null;
}

export class LangmuirFoamPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'langmuir-foam';
  readonly order = LANGMUIR_FOAM_PASS_ORDER;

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
  #heightSampler: LangmuirFoamHeightSampler;
  readonly #packOptsHigh: PackLangmuirFoamOptions;
  readonly #packOptsLow: PackLangmuirFoamOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #windSpeedOverride: number | null = null;
  #windAngleOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new LangmuirFoamCellCache();
  readonly #windScratch = { dirS: 1, dirU: 0, speedMps: 9 };
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(LANGMUIR_FOAM_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(LANGMUIR_FOAM_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS,
  );
  readonly #uploadedInstances = new Float32Array(
    LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_FLOATS,
  );
  #uploadedInstanceCount = -1;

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

  readonly #stats: LangmuirFoamPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: LangmuirFoamPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#heightSampler = options.heightSampler ?? defaultLangmuirFoamHeightSampler;
    const baseOpts = options.packOptions;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: baseOpts?.maxInstances ?? LANGMUIR_FOAM_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? LANGMUIR_FOAM_MAX_INSTANCES,
        LANGMUIR_FOAM_LOW_INSTANCES,
      ),
    };
    this.#passDesc = {
      label: 'langmuir-foam.standalone',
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

  setHeightSampler(sampler: LangmuirFoamHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.clear();
    }
  }

  setDebugOverride(override: LangmuirFoamDebugOverride): void {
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
    if ('windSpeedMps' in override) {
      const ws = override.windSpeedMps;
      this.#windSpeedOverride =
        ws !== null && ws !== undefined && Number.isFinite(ws) ? Math.max(0, ws) : null;
    }
    if ('windAngleRad' in override) {
      const wa = override.windAngleRad;
      this.#windAngleOverride = wa !== null && wa !== undefined && Number.isFinite(wa) ? wa : null;
    }
  }

  getStats(): Readonly<LangmuirFoamPassStats> {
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
      const useF16 = deviceHasShaderF16(device);
      const layout = device.createBindGroupLayout({
        label: 'langmuir-foam.bgl',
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
        label: 'langmuir-foam.layout',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({
        label: 'langmuir-foam.shader',
        code: useF16 ? LANGMUIR_FOAM_SHADER_F16_WGSL : LANGMUIR_FOAM_SHADER_WGSL,
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'langmuir-foam.pipeline',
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

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device
              .createRenderPipelineAsync(desc)
              .catch(() => device.createRenderPipeline(desc))
          : device.createRenderPipeline(desc);
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'langmuir-foam.uniforms',
        size: LANGMUIR_FOAM_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'langmuir-foam.instances',
        size: LANGMUIR_FOAM_MAX_INSTANCES * LANGMUIR_FOAM_INSTANCE_BYTES,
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
      this.#uploadedInstanceCount = -1;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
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
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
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

    const rawAbsS = absS(ctx.view);
    const camS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;

    resolveLangmuirWindInto(
      this.#windScratch,
      ring,
      camU,
      this.#windSpeedOverride,
      this.#windAngleOverride,
    );

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packLangmuirFoamInto(
      this.#instances,
      this.#cache,
      ring,
      camS,
      camU,
      camH,
      this.#windScratch,
      this.#heightSampler,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(packed.skipReason, packed.cacheHit, packed.probesThisFrame);
      return;
    }

    const safeViewTime = this.#reducedMotion
      ? 0
      : Number.isFinite(ctx.view.timeS)
        ? ctx.view.timeS
        : 0;
    frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0.08, 1.35);

    const sunXRaw = sunDir[0] ?? 0.65;
    const sunYRaw = sunDir[1] ?? 0.25;
    const sunZRaw = sunDir[2] ?? 0.45;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.7, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.7, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.7, 1.25) : 1;

    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);
    const altFade = 1 - smoothstep(LANGMUIR_FOAM_MAX_ALT_M * 0.72, LANGMUIR_FOAM_MAX_ALT_M, camH);
    const cellSizeM = packOpts.cellSizeM ?? LANGMUIR_FOAM_CELL_SIZE_M;
    const gridRadius = packOpts.gridRadius ?? LANGMUIR_FOAM_GRID_RADIUS;
    const farFadeM = Math.max(cellSizeM * gridRadius, LANGMUIR_FOAM_FAR_FADE_M);
    const atmDensity = clamp(ring.atmosphere?.density ?? 1, 0.02, 2.0);

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = this.#windScratch.speedMps;
    u[2] = altFade;
    u[3] = LANGMUIR_FOAM_HDR_CAP;
    u[4] = sunXRaw / sunLen;
    u[5] = sunYRaw / sunLen;
    u[6] = sunZRaw / sunLen;
    u[7] = clamp(sunVis, 0, 1);
    u[8] = clamp(skyLight, 0.08, 1.35);
    u[9] = starR;
    u[10] = starG;
    u[11] = starB;
    u[12] = camH;
    u[13] = ring.radiusM;
    u[14] = farFadeM;
    u[15] = atmDensity;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      !floatsEqual(u, this.#uploadedUniforms, LANGMUIR_FOAM_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuf, 0, u.buffer, u.byteOffset, LANGMUIR_FOAM_UNIFORM_BYTES);
      this.#uploadedUniforms.set(u);
      this.#hasUploadedUniforms = true;
      uploadedBytes += LANGMUIR_FOAM_UNIFORM_BYTES;
    }

    const instanceFloats = packed.visibleCount * LANGMUIR_FOAM_INSTANCE_FLOATS;
    if (
      this.#uploadedInstanceCount !== packed.visibleCount ||
      !floatsEqual(this.#instances, this.#uploadedInstances, instanceFloats)
    ) {
      const instanceBytes = packed.visibleCount * LANGMUIR_FOAM_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instanceBytes,
      );
      for (let i = 0; i < instanceFloats; i++) {
        this.#uploadedInstances[i] = this.#instances[i] ?? 0;
      }
      this.#uploadedInstanceCount = packed.visibleCount;
      uploadedBytes += instanceBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'langmuir-foam.bg',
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
      shared.encoder.draw(LANGMUIR_FOAM_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
      pass.draw(LANGMUIR_FOAM_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#uploadedInstanceCount = -1;
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: LangmuirFoamSkipReason, cacheHit: boolean, probes: number): void {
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

export function createLangmuirFoamPass(opts: LangmuirFoamPassOptions = {}): LangmuirFoamPass {
  return new LangmuirFoamPass(opts);
}

const factory: RenderPassFactory = () => createLangmuirFoamPass();
export default factory;
