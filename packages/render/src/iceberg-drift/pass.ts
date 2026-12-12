// Auto-discovered floating tabular icebergs, sea-ice floes & turquoise underwater ice shelves pass
// (`?flags=iceberg-drift`, order 287 = PASS_ORDER.water + 7).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe per-cell cache, zero per-frame allocations, and strict 0-draw fast-skips.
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
import icebergDriftBodyWgsl from './iceberg-drift.wgsl?raw';
import {
  defaultIcebergHeightSampler,
  ICEBERG_DRIFT_FLAG,
  ICEBERG_DRIFT_INSTANCE_BYTES,
  ICEBERG_DRIFT_INSTANCE_FLOATS,
  ICEBERG_DRIFT_MAX_COUNT,
  ICEBERG_DRIFT_PASS_ORDER,
  ICEBERG_DRIFT_UNIFORM_BYTES,
  ICEBERG_DRIFT_UNIFORM_FLOATS,
  ICEBERG_DRIFT_VERTS_PER_INSTANCE,
  IcebergDriftCellCache,
  type IcebergDriftPassStats,
  type IcebergDriftSkipReason,
  type IcebergHeightSampler,
  icebergDriftSkipReason,
  type PackIcebergDriftOptions,
  type PackIcebergDriftResult,
  packIcebergDriftInto,
  wrapIcebergDriftAbsS,
} from './placement.ts';

/** Feature flag gating floating tabular icebergs & sea-ice floes (`?flags=iceberg-drift`). */
export const flag = ICEBERG_DRIFT_FLAG;
export { ICEBERG_DRIFT_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const IB_F32_ALIASES = 'alias ibf16 = f32;\nalias ibvec4 = vec4<f32>;';
const IB_F16_ALIASES = 'enable f16;\nalias ibf16 = f16;\nalias ibvec4 = vec4<f16>;';

/** Composes WGSL for `IcebergDriftPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildIcebergDriftShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? IB_F16_ALIASES : IB_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    icebergDriftBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const ICEBERG_DRIFT_SHADER_WGSL = buildIcebergDriftShaderWgsl(false);
/** Full composed `shader-f16` WGSL source exported for unit/static checks. */
export const ICEBERG_DRIFT_SHADER_F16_WGSL = buildIcebergDriftShaderWgsl(true);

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

export interface IcebergDriftPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: IcebergHeightSampler;
  readonly packOptions?: PackIcebergDriftOptions;
}

export interface IcebergDriftDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class IcebergDriftPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'iceberg-drift';
  readonly order = ICEBERG_DRIFT_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: IcebergHeightSampler;
  #packOptions: PackIcebergDriftOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new IcebergDriftCellCache();
  readonly #packResult: PackIcebergDriftResult = { count: 0, cacheHit: false, probes: 0 };
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(ICEBERG_DRIFT_UNIFORM_FLOATS);
  readonly #uniformWords = new Uint32Array(this.#uniforms.buffer);
  readonly #lastUploadedUniformWords = new Uint32Array(ICEBERG_DRIFT_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storage = new Float32Array(ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS);
  readonly #storageWords = new Uint32Array(this.#storage.buffer);
  readonly #lastUploadedStorageWords = new Uint32Array(
    ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;
  readonly #stats: IcebergDriftPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    cacheHit: false,
    probesThisFrame: 0,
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

  constructor(opts: IcebergDriftPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#heightSampler = opts.heightSampler ?? defaultIcebergHeightSampler;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'iceberg-drift',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<IcebergDriftPassStats> {
    return this.#stats;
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

  setHeightSampler(sampler: IcebergHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.invalidate();
    }
  }

  setPackOptions(opts: PackIcebergDriftOptions): void {
    this.#packOptions = opts;
    this.#cache.invalidate();
  }

  setDebugOverride(override: IcebergDriftDebugOverride): void {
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
    this.#cache.invalidate();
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
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'iceberg-drift.bgl',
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
        label: 'iceberg-drift.layout',
        bindGroupLayouts: [layout],
      });
      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: 'iceberg-drift.shader',
          code: buildIcebergDriftShaderWgsl(f16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'iceberg-drift.pipeline',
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
                    srcFactor: 'zero',
                    dstFactor: 'one',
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
        label: 'iceberg-drift.uniforms',
        size: ICEBERG_DRIFT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'iceberg-drift.instances',
        size: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (isStale()) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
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
    if (this.#pipeline && this.#layout && this.#uniformBuffer && this.#storageBuffer) return true;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'iceberg-drift.bgl',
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
        label: 'iceberg-drift.layout',
        bindGroupLayouts: [layout],
      });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: 'iceberg-drift.shader',
          code: buildIcebergDriftShaderWgsl(f16),
        });
        return device.createRenderPipeline({
          label: 'iceberg-drift.pipeline',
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
                  alpha: { operation: 'add', srcFactor: 'zero', dstFactor: 'one' },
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
        label: 'iceberg-drift.uniforms',
        size: ICEBERG_DRIFT_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'iceberg-drift.instances',
        size: ICEBERG_DRIFT_MAX_COUNT * ICEBERG_DRIFT_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = usedF16;
      this.#stats.usedF16 = usedF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
      return true;
    } catch {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    if (!ring || typeof ring !== 'object') return;
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#cache.invalidate();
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
      this.#recordSkip('uninitialized');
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
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const skip = icebergDriftSkipReason(ring, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const visible = packIcebergDriftInto(
      ring,
      ctx.view,
      this.#heightSampler,
      this.#cache,
      this.#storage,
      this.#packResult,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-icebergs');
      this.#stats.cacheHit = this.#packResult.cacheHit;
      this.#stats.probesThisFrame = this.#packResult.probes;
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(device)) {
      this.#recordSkip('uninitialized');
      return;
    }
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const storageBuf = this.#storageBuffer;
    if (!pipeline || !uniformBuf || !storageBuf || !this.#layout) {
      this.#recordSkip('uninitialized');
      return;
    }

    let sunX = 0.6;
    let sunY = 0.25;
    let sunZ = 0.76;
    let sunVis = 0.9;
    let skyLight = 0.85;
    if (
      this.#sunDirOverride !== null &&
      this.#sunVisOverride !== null &&
      this.#skyLightOverride !== null
    ) {
      sunX = this.#sunDirOverride[0];
      sunY = this.#sunDirOverride[1];
      sunZ = this.#sunDirOverride[2];
      sunVis = this.#sunVisOverride;
      skyLight = this.#skyLightOverride;
    } else {
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      const safeAbsS = wrapIcebergDriftAbsS(ctx.view, ring.circumferenceM);
      const safeU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      frameLightAtInto(
        ring,
        safeAbsS,
        safeU,
        safeViewTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      if (this.#sunDirOverride !== null) {
        sunX = this.#sunDirOverride[0];
        sunY = this.#sunDirOverride[1];
        sunZ = this.#sunDirOverride[2];
      } else {
        const sx = Number.isFinite(this.#lightSample.sunDirLocal?.[0])
          ? (this.#lightSample.sunDirLocal[0] ?? 0.6)
          : 0.6;
        const sy = Number.isFinite(this.#lightSample.sunDirLocal?.[1])
          ? (this.#lightSample.sunDirLocal[1] ?? 0.25)
          : 0.25;
        const sz = Number.isFinite(this.#lightSample.sunDirLocal?.[2])
          ? (this.#lightSample.sunDirLocal[2] ?? 0.76)
          : 0.76;
        const len = Math.hypot(sx, sy, sz);
        if (len > 1e-5) {
          sunX = sx / len;
          sunY = sy / len;
          sunZ = sz / len;
        }
      }
      const rawSunVis =
        this.#sunVisOverride !== null ? this.#sunVisOverride : this.#lightSample.sunVisible;
      sunVis = Number.isFinite(rawSunVis) ? clamp(rawSunVis, 0, 1) : 0;
      const rawSkyLight =
        this.#skyLightOverride !== null ? this.#skyLightOverride : this.#lightSample.skyLight;
      skyLight = Number.isFinite(rawSkyLight) ? clamp(rawSkyLight, 0, 1) : 0.65;
    }

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const wrappedTimeS = this.#reducedMotion ? 0 : floorMod(rawTimeS, 3600);
    const animTimeS = wrappedTimeS === 0 ? 0 : wrappedTimeS;
    const motionScale = this.#reducedMotion ? 0 : 1;
    const sunGain = clamp(sunVis * clamp(0.15 + 0.85 * Math.max(sunZ, 0), 0, 1), 0, 1);
    const ambGain = clamp(0.22 + 0.78 * skyLight, 0.18, 1);

    const u = this.#uniforms;
    // params: animTimeS, sunIntensity, ambientIntensity, motionScale
    u[0] = animTimeS;
    u[1] = sunGain;
    u[2] = ambGain;
    u[3] = motionScale;
    // sunDir: (sx, sy, sz, 0)
    u[4] = sunX;
    u[5] = sunY;
    u[6] = sunZ;
    u[7] = 0;
    // snowColor: crisp sunlit snow-cap top
    u[8] = 0.94 * starR;
    u[9] = 0.97 * starG;
    u[10] = 1.0 * starB;
    u[11] = 0;
    // ceruleanColor: cool cerulean shaded glacial cliff flank
    u[12] = 0.22;
    u[13] = 0.48;
    u[14] = 0.76;
    u[15] = 0;
    // shelfColor: glowing turquoise-aquamarine submerged underwater ice shelf
    u[16] = 0.1;
    u[17] = 0.72;
    u[18] = 0.78;
    u[19] = 0;

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < ICEBERG_DRIFT_UNIFORM_FLOATS; i++) {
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
      uploadedBytes += ICEBERG_DRIFT_UNIFORM_BYTES;
    }

    const activeWords = visible * ICEBERG_DRIFT_INSTANCE_FLOATS;
    let storageChanged = this.#lastUploadedInstanceCount !== visible;
    if (!storageChanged) {
      for (let i = 0; i < activeWords; i++) {
        if (this.#storageWords[i] !== this.#lastUploadedStorageWords[i]) {
          storageChanged = true;
          break;
        }
      }
    }
    if (storageChanged) {
      const byteLen = visible * ICEBERG_DRIFT_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuf,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        byteLen,
      );
      for (let i = 0; i < activeWords; i++) {
        this.#lastUploadedStorageWords[i] = this.#storageWords[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = visible;
      uploadedBytes += byteLen;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'iceberg-drift.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: storageBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let coalesced = false;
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
      shared.encoder.draw(ICEBERG_DRIFT_VERTS_PER_INSTANCE, visible, 0, 0);
      coalesced = true;
    } else {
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
        pass.draw(ICEBERG_DRIFT_VERTS_PER_INSTANCE, visible, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#stats.visibleCount = visible;
    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usedF16 = this.#usedF16;
    this.#stats.cacheHit = this.#packResult.cacheHit;
    this.#stats.probesThisFrame = this.#packResult.probes;
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#cache.invalidate();
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: IcebergDriftSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

export function createIcebergDriftPass(opts: IcebergDriftPassOptions = {}): IcebergDriftPass {
  return new IcebergDriftPass(opts);
}

const factory: RenderPassFactory = () => createIcebergDriftPass();
export default factory;
