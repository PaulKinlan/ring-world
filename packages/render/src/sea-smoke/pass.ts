// Auto-discovered Arctic fjord evaporation sea-smoke steam tendrils pass
// (`?flags=sea-smoke`, unused order 385 = PASS_ORDER.clouds + 75).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe concentric cold-water cell cache, zero per-frame allocations, and strict 0-draw skips.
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
import {
  defaultSeaSmokeHeightSampler,
  isSeaSmokeCoolStar,
  type PackSeaSmokeOptions,
  packSeaSmokeInto,
  SEA_SMOKE_CELL_SIZE_M,
  SEA_SMOKE_FAR_FADE_M,
  SEA_SMOKE_FLAG,
  SEA_SMOKE_GRID_RADIUS,
  SEA_SMOKE_HDR_CAP,
  SEA_SMOKE_INSTANCE_BYTES,
  SEA_SMOKE_INSTANCE_FLOATS,
  SEA_SMOKE_LOW_INSTANCES,
  SEA_SMOKE_MAX_ALT_M,
  SEA_SMOKE_MAX_INSTANCES,
  SEA_SMOKE_PASS_ORDER,
  SEA_SMOKE_UNIFORM_BYTES,
  SEA_SMOKE_UNIFORM_FLOATS,
  SEA_SMOKE_VERTS_PER_INSTANCE,
  SeaSmokeCellCache,
  type SeaSmokeHeightSampler,
  type SeaSmokePassStats,
  type SeaSmokeSkipReason,
  seaSmokeBiomeMode,
} from './placement.ts';
import seaSmokeBodyWgsl from './sea-smoke.wgsl?raw';

/** Feature flag gating Arctic fjord evaporation sea-smoke steam tendrils (`?flags=sea-smoke`). */
export const flag = SEA_SMOKE_FLAG;
export { SEA_SMOKE_HDR_CAP, SEA_SMOKE_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SS_F32_ALIASES = 'alias ssf16 = f32;\nalias ssvec3 = vec3<f32>;\nalias ssvec4 = vec4<f32>;';
const SS_F16_ALIASES =
  'enable f16;\nalias ssf16 = f16;\nalias ssvec3 = vec3<f16>;\nalias ssvec4 = vec4<f16>;';

/** Composes WGSL for `SeaSmokePass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildSeaSmokeShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SS_F16_ALIASES : SS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    seaSmokeBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const SEA_SMOKE_SHADER_WGSL = buildSeaSmokeShaderWgsl(false);

/** Full composed WGSL source (`shader-f16` variant prebuilt at module load). */
export const SEA_SMOKE_SHADER_F16_WGSL = buildSeaSmokeShaderWgsl(true);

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

export interface SeaSmokePassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: SeaSmokeHeightSampler;
  readonly packOptions?: PackSeaSmokeOptions;
}

export interface SeaSmokeDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class SeaSmokePass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sea-smoke';
  readonly order = SEA_SMOKE_PASS_ORDER;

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
  #heightSampler: SeaSmokeHeightSampler;
  readonly #packOptsHigh: PackSeaSmokeOptions;
  readonly #packOptsLow: PackSeaSmokeOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new SeaSmokeCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(SEA_SMOKE_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(SEA_SMOKE_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS);
  readonly #uploadedInstances = new Float32Array(
    SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_FLOATS,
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

  readonly #stats: SeaSmokePassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: SeaSmokePassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#heightSampler = options.heightSampler ?? defaultSeaSmokeHeightSampler;
    const baseOpts = options.packOptions;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: baseOpts?.maxInstances ?? SEA_SMOKE_MAX_INSTANCES,
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? SEA_SMOKE_MAX_INSTANCES,
        SEA_SMOKE_LOW_INSTANCES,
      ),
    };
    this.#passDesc = {
      label: 'sea-smoke.standalone',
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

  setHeightSampler(sampler: SeaSmokeHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.clear();
    }
  }

  setDebugOverride(override: SeaSmokeDebugOverride): void {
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

  getStats(): Readonly<SeaSmokePassStats> {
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
        label: 'sea-smoke.bgl',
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
        label: 'sea-smoke.layout',
        bindGroupLayouts: [layout],
      });
      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: 'sea-smoke.shader',
          code: f16 ? SEA_SMOKE_SHADER_F16_WGSL : SEA_SMOKE_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'sea-smoke.pipeline',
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
        label: 'sea-smoke.uniforms',
        size: SEA_SMOKE_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'sea-smoke.instances',
        size: SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_BYTES,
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
        label: 'sea-smoke.bgl',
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
        label: 'sea-smoke.layout',
        bindGroupLayouts: [layout],
      });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: 'sea-smoke.shader',
          code: f16 ? SEA_SMOKE_SHADER_F16_WGSL : SEA_SMOKE_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: 'sea-smoke.pipeline',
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
        label: 'sea-smoke.uniforms',
        size: SEA_SMOKE_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'sea-smoke.instances',
        size: SEA_SMOKE_MAX_INSTANCES * SEA_SMOKE_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#hasUploadedUniforms = false;
      this.#uploadedInstanceCount = -1;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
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
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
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
    const rawAbsS = absS(ctx.view);
    const camS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;

    const packed = packSeaSmokeInto(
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
        : clamp(this.#lightSample.skyLight, 0.05, 1.5);

    const sunXRaw = sunDir[0] ?? 0.65;
    const sunYRaw = sunDir[1] ?? 0.25;
    const sunZRaw = sunDir[2] ?? 0.22;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;

    // Exact left-handed camera horizontal right axis: camRight = (-sin(yaw), cos(yaw), 0).
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const camRightS = -Math.sin(yaw);
    const camRightU = Math.cos(yaw);

    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);
    const altFade = 1 - smoothstep(SEA_SMOKE_MAX_ALT_M * 0.72, SEA_SMOKE_MAX_ALT_M, camH);
    const atmDensity = ring.atmosphere?.density ?? 1;
    const starColdness = isSeaSmokeCoolStar(ring) ? 1 : 0.45;
    const polarRich = seaSmokeBiomeMode(ring) === 'polar-rich' ? 1 : 0;
    const cellSizeM = packOpts.cellSizeM ?? SEA_SMOKE_CELL_SIZE_M;
    const gridRadius = packOpts.gridRadius ?? SEA_SMOKE_GRID_RADIUS;
    const farFadeM = Math.max(cellSizeM * gridRadius, SEA_SMOKE_FAR_FADE_M);

    const u = this.#uniforms;
    u[0] = camRightS;
    u[1] = camRightU;
    u[2] = animTimeS;
    u[3] = SEA_SMOKE_HDR_CAP;
    u[4] = sunXRaw / sunLen;
    u[5] = sunYRaw / sunLen;
    u[6] = sunZRaw / sunLen;
    u[7] = clamp(sunVis, 0, 1);
    u[8] = clamp(skyLight, 0.05, 1.5);
    u[9] = clamp(atmDensity, 0.02, 2.0);
    u[10] = starColdness;
    u[11] = altFade;
    u[12] = camH;
    u[13] = ring.radiusM;
    u[14] = farFadeM;
    u[15] = polarRich;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      !floatsEqual(u, this.#uploadedUniforms, SEA_SMOKE_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuf, 0, u.buffer, u.byteOffset, SEA_SMOKE_UNIFORM_BYTES);
      this.#uploadedUniforms.set(u);
      this.#hasUploadedUniforms = true;
      uploadedBytes += SEA_SMOKE_UNIFORM_BYTES;
    }

    const instanceFloats = packed.visibleCount * SEA_SMOKE_INSTANCE_FLOATS;
    if (
      this.#uploadedInstanceCount !== packed.visibleCount ||
      !floatsEqual(this.#instances, this.#uploadedInstances, instanceFloats)
    ) {
      const instanceBytes = packed.visibleCount * SEA_SMOKE_INSTANCE_BYTES;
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
        label: 'sea-smoke.bg',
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
      shared.encoder.draw(SEA_SMOKE_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
      pass.draw(SEA_SMOKE_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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

  #recordSkip(reason: SeaSmokeSkipReason, cacheHit: boolean, probes: number): void {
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

export function createSeaSmokePass(opts: SeaSmokePassOptions = {}): SeaSmokePass {
  return new SeaSmokePass(opts);
}

const factory: RenderPassFactory = () => createSeaSmokePass();
export default factory;
