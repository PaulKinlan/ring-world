// Auto-discovered tidewater glacier ice-cliff calving mist & brash-ice plumes pass
// (`?flags=glacier-calving`, unused order 373 = PASS_ORDER.clouds + 63).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe per-cell cache, zero per-frame allocations, and strict 0-draw fast-skips.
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
import glacierCalvingBodyWgsl from './glacier-calving.wgsl?raw';
import {
  defaultGlacierCalvingHeightSampler,
  GLACIER_CALVING_FLAG,
  GLACIER_CALVING_HDR_CAP,
  GLACIER_CALVING_INSTANCE_BYTES,
  GLACIER_CALVING_INSTANCE_FLOATS,
  GLACIER_CALVING_LOW_INSTANCES,
  GLACIER_CALVING_MAX_INSTANCES,
  GLACIER_CALVING_PASS_ORDER,
  GLACIER_CALVING_UNIFORM_BYTES,
  GLACIER_CALVING_UNIFORM_FLOATS,
  GLACIER_CALVING_VERTS_PER_INSTANCE,
  GlacierCalvingCellCache,
  type GlacierCalvingHeightSampler,
  type GlacierCalvingPassStats,
  type GlacierCalvingSkipReason,
  type PackGlacierCalvingOptions,
  type PackGlacierCalvingResult,
  packGlacierCalvingInto,
} from './placement.ts';

/** Feature flag gating tidewater glacier calving mist & brash-ice plumes (`?flags=glacier-calving`). */
export const flag = GLACIER_CALVING_FLAG;
export { GLACIER_CALVING_HDR_CAP, GLACIER_CALVING_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const GC_F32_ALIASES = 'alias gcf16 = f32;\nalias gcvec3 = vec3<f32>;\nalias gcvec4 = vec4<f32>;';
const GC_F16_ALIASES =
  'enable f16;\nalias gcf16 = f16;\nalias gcvec3 = vec3<f16>;\nalias gcvec4 = vec4<f16>;';

/** Composes WGSL for `GlacierCalvingPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildGlacierCalvingShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? GC_F16_ALIASES : GC_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    glacierCalvingBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const GLACIER_CALVING_SHADER_WGSL = buildGlacierCalvingShaderWgsl(false);

/** Prebuilt `shader-f16` composed WGSL source (zero string allocation on init). */
export const GLACIER_CALVING_SHADER_F16_WGSL = buildGlacierCalvingShaderWgsl(true);

/** Returns true when a WebGPU device exposes `shader-f16`. */
export function deviceHasShaderF16(
  device: Pick<GPUDevice, 'features'> | null | undefined,
): boolean {
  try {
    return typeof device?.features?.has === 'function' && device.features.has('shader-f16');
  } catch {
    return false;
  }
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

export interface GlacierCalvingPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: GlacierCalvingHeightSampler;
  readonly packOptions?: PackGlacierCalvingOptions;
}

export interface GlacierCalvingDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class GlacierCalvingPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'glacier-calving';
  readonly order = GLACIER_CALVING_PASS_ORDER;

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
  #heightSampler: GlacierCalvingHeightSampler;
  readonly #packOptsHigh: PackGlacierCalvingOptions;
  readonly #packOptsLow: PackGlacierCalvingOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new GlacierCalvingCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(GLACIER_CALVING_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(GLACIER_CALVING_UNIFORM_FLOATS);
  readonly #instances = new Float32Array(
    GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS,
  );
  readonly #uploadedInstances = new Float32Array(
    GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_FLOATS,
  );
  #uploadedInstanceCount = -1;
  readonly #packResult: PackGlacierCalvingResult = {
    skipReason: 'uninitialized',
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
  };
  readonly #stats: GlacierCalvingPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUsedF16: false,
    lastUploadedBytes: 0,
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

  constructor(opts: GlacierCalvingPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#heightSampler = opts.heightSampler ?? defaultGlacierCalvingHeightSampler;
    const baseOpts = opts.packOptions ?? {};
    const requestedMax = baseOpts.maxInstances ?? GLACIER_CALVING_MAX_INSTANCES;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: Math.min(requestedMax, GLACIER_CALVING_MAX_INSTANCES),
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(requestedMax, GLACIER_CALVING_LOW_INSTANCES),
    };
    this.#passDesc = {
      label: 'glacier-calving',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
    this.#uploadedUniforms.fill(Number.NaN);
  }

  get stats(): Readonly<GlacierCalvingPassStats> {
    return this.#stats;
  }

  get active(): boolean {
    return this.#active;
  }

  get usingF16(): boolean {
    return this.#usedF16;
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

  setHeightSampler(sampler: GlacierCalvingHeightSampler): void {
    this.#heightSampler = sampler;
    this.#cache.clear();
  }

  setDebugOverride(override: GlacierCalvingDebugOverride): void {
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
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0, 1) : null;
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    ++this.#initToken;
    this.#ring = ring;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = device;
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
      let useF16 = deviceHasShaderF16(device);
      const layout = device.createBindGroupLayout({
        label: 'glacier-calving.bgl',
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
        label: 'glacier-calving.layout',
        bindGroupLayouts: [layout],
      });
      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: 'glacier-calving.shader',
          code: f16 ? GLACIER_CALVING_SHADER_F16_WGSL : GLACIER_CALVING_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'glacier-calving.pipeline',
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
          ? await device
              .createRenderPipelineAsync(desc)
              .catch(() => device.createRenderPipeline(desc))
          : device.createRenderPipeline(desc);
      };

      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compileVariant(useF16);
      } catch (err) {
        if (!useF16 || isStale()) throw err;
        useF16 = false;
        pipeline = await compileVariant(false);
      }
      if (isStale()) return;

      uniformBuffer = device.createBuffer({
        label: 'glacier-calving.uniforms',
        size: GLACIER_CALVING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'glacier-calving.instances',
        size: GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_BYTES,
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
      this.#usedF16 = useF16;
      this.#uploadedInstanceCount = -1;
      this.#uploadedUniforms.fill(Number.NaN);
      this.#stats.usedF16 = useF16;
      this.#stats.lastUsedF16 = false;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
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
        label: 'glacier-calving.bgl',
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
        label: 'glacier-calving.layout',
        bindGroupLayouts: [layout],
      });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: 'glacier-calving.shader',
          code: f16 ? GLACIER_CALVING_SHADER_F16_WGSL : GLACIER_CALVING_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: 'glacier-calving.pipeline',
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
      let useF16 = deviceHasShaderF16(device);
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        pipeline = buildSync(false);
      }
      uniformBuffer = device.createBuffer({
        label: 'glacier-calving.uniforms',
        size: GLACIER_CALVING_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'glacier-calving.instances',
        size: GLACIER_CALVING_MAX_INSTANCES * GLACIER_CALVING_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usedF16 = useF16;
      this.#uploadedInstanceCount = -1;
      this.#uploadedUniforms.fill(Number.NaN);
      this.#stats.usedF16 = useF16;
      this.#stats.lastUsedF16 = false;
      this.#stats.lastUploadedBytes = 0;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      return false;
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
    const shared = ctx?.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const colorView = ctx?.colorView;
    const depthView = ctx?.depthView;
    if (
      !device ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      !ctx.encoder ||
      (!useShared &&
        (!colorView || !depthView || typeof ctx.encoder.beginRenderPass !== 'function'))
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
    const rawAbsS = absS(ctx.view);
    const camS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const isLow = ctx.quality === 'low';

    const packed = packGlacierCalvingInto(
      ring,
      camS,
      camU,
      camH,
      this.#active,
      this.#heightSampler,
      this.#cache,
      this.#instances,
      isLow ? this.#packOptsLow : this.#packOptsHigh,
      this.#packResult,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0 || !ring) {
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
    if (
      this.#sunDirOverride === null ||
      this.#sunVisOverride === null ||
      this.#skyLightOverride === null
    ) {
      frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    }
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0, 1);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.7, 1.3) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.7, 1.3) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.7, 1.3) : 1;
    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);

    // vec4[0]: animTimeS, sunIntensity, skyLight, hdrCap
    this.#uniforms[0] = Math.fround(animTimeS);
    this.#uniforms[1] = Math.fround(sunVis);
    this.#uniforms[2] = Math.fround(skyLight);
    this.#uniforms[3] = Math.fround(GLACIER_CALVING_HDR_CAP);
    // vec4[1]: sunlit luminous frost-white mist highlight
    this.#uniforms[4] = Math.fround(0.44 * starR);
    this.#uniforms[5] = Math.fround(0.48 * starG);
    this.#uniforms[6] = Math.fround(0.52 * starB);
    this.#uniforms[7] = 0;
    // vec4[2]: deep glacier-cyan mist core & shadow tint (B > G > R)
    this.#uniforms[8] = Math.fround(0.16);
    this.#uniforms[9] = Math.fround(0.34);
    this.#uniforms[10] = Math.fround(0.46);
    this.#uniforms[11] = 0;
    // vec4[3]: unit sunDir
    this.#uniforms[12] = Math.fround(sunDir[0] ?? 1);
    this.#uniforms[13] = Math.fround(sunDir[1] ?? 0);
    this.#uniforms[14] = Math.fround(sunDir[2] ?? 0.35);
    this.#uniforms[15] = 0;

    let uploadedBytes = 0;
    let uniformsChanged = false;
    for (let i = 0; i < GLACIER_CALVING_UNIFORM_FLOATS; i++) {
      if (this.#uniforms[i] !== this.#uploadedUniforms[i]) {
        uniformsChanged = true;
        break;
      }
    }
    if (uniformsChanged) {
      for (let i = 0; i < GLACIER_CALVING_UNIFORM_FLOATS; i++) {
        this.#uploadedUniforms[i] = this.#uniforms[i] ?? 0;
      }
      device.queue.writeBuffer(uniformBuf, 0, this.#uniforms);
      uploadedBytes += GLACIER_CALVING_UNIFORM_BYTES;
    }

    const floatCount = packed.visibleCount * GLACIER_CALVING_INSTANCE_FLOATS;
    let instancesChanged = packed.visibleCount !== this.#uploadedInstanceCount;
    if (!instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#instances[i] !== this.#uploadedInstances[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        this.#uploadedInstances[i] = this.#instances[i] ?? 0;
      }
      this.#uploadedInstanceCount = packed.visibleCount;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        packed.visibleCount * GLACIER_CALVING_INSTANCE_BYTES,
      );
      uploadedBytes += packed.visibleCount * GLACIER_CALVING_INSTANCE_BYTES;
    }

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'glacier-calving.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (shared && useShared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(GLACIER_CALVING_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.visibleCount = packed.visibleCount;
      this.#stats.cacheHit = packed.cacheHit;
      this.#stats.probesThisFrame = packed.probesThisFrame;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.usedF16 = this.#usedF16;
      this.#stats.lastUsedF16 = this.#usedF16;
      this.#stats.lastUploadedBytes = uploadedBytes;
      return;
    }

    if (!colorView || !depthView) {
      this.#recordSkip('uninitialized', false, 0);
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = colorView;
      this.#depthAttachment.view = depthView;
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
      pass.draw(GLACIER_CALVING_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
    this.#stats.lastUsedF16 = this.#usedF16;
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#uploadedInstanceCount = -1;
    this.#uploadedUniforms.fill(Number.NaN);
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.lastUsedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: GlacierCalvingSkipReason, cacheHit: boolean, probes: number): void {
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = cacheHit;
    this.#stats.probesThisFrame = probes;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastUsedF16 = false;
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
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createGlacierCalvingPass(opts: GlacierCalvingPassOptions = {}): GlacierCalvingPass {
  return new GlacierCalvingPass(opts);
}

const factory: RenderPassFactory = () => createGlacierCalvingPass();
export default factory;
