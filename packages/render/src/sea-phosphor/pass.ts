// Auto-discovered nocturnal bioluminescent shoreline & shallow-reef phosphorescence pass
// (`?flags=sea-phosphor`, order 309 = PASS_ORDER.atmosphere + 9).
// Coalesces directly into depth-attached or read-only-depth `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'`
// (`depthWriteEnabled: false`, never sampling writable depth), `shader-f16` + `f32`, strict
// `0`-draw fast-skips in bright daylight (`sunElev >= 0.08 rad`), airless, wrecked, high-altitude
// (`> 1400 m`), inland/open-deep-ocean, or O'Neill Option B glass window strips (including
// defaulted `oneill-banded-v1`), zero per-frame heap allocations, `0`-byte steady-state
// `reducedMotion` upload deduplication, and exact `0`-px `prefers-reduced-motion` freeze.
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
  computePhosphorNightGain,
  createSeaPhosphorScratch,
  defaultSeaPhosphorHeightSampler,
  packSeaPhosphorInto,
  SEA_PHOSPHOR_CAPS,
  SEA_PHOSPHOR_FLAG,
  SEA_PHOSPHOR_FROZEN_TIME_S,
  SEA_PHOSPHOR_HDR_CAP,
  SEA_PHOSPHOR_INSTANCE_BYTES,
  SEA_PHOSPHOR_INSTANCE_FLOATS,
  SEA_PHOSPHOR_MAX_INSTANCES,
  SEA_PHOSPHOR_PASS_ORDER,
  type SeaPhosphorHeightSampler,
  type SeaPhosphorPassStats,
  seaPhosphorSkipReason,
} from './placement.ts';
import seaPhosphorBodyWgsl from './sea-phosphor.wgsl?raw';

export { SEA_PHOSPHOR_HDR_CAP, SEA_PHOSPHOR_PASS_ORDER };

/** Feature flag gating nocturnal bioluminescent shoreline & shallow-reef phosphorescence. */
export const flag = SEA_PHOSPHOR_FLAG;

const SP_F32_ALIASES = [
  'alias spf16 = f32;',
  'alias spvec2 = vec2<f32>;',
  'alias spvec3 = vec3<f32>;',
  'alias spvec4 = vec4<f32>;',
].join('\n');

const SP_F16_ALIASES = [
  'enable f16;',
  'alias spf16 = f16;',
  'alias spvec2 = vec2<f16>;',
  'alias spvec3 = vec3<f16>;',
  'alias spvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `SeaPhosphorPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildSeaPhosphorShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SP_F16_ALIASES : SP_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    seaPhosphorBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const SEA_PHOSPHOR_SHADER_WGSL = buildSeaPhosphorShaderWgsl(false);

/** Full composed WGSL shader source (`shader-f16` variant prebuilt at module load). */
export const SEA_PHOSPHOR_SHADER_F16_WGSL = buildSeaPhosphorShaderWgsl(true);

/** Returns true when the WebGPU device exposes `shader-f16`. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  return Boolean(
    device?.features &&
      typeof device.features.has === 'function' &&
      device.features.has('shader-f16'),
  );
}

const SP_PARAMS_FLOATS = 8;
const SP_PARAMS_BYTES = SP_PARAMS_FLOATS * 4;
const SP_SIM_TIME_WRAP_S = 8192;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface SeaPhosphorDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
  readonly archlight?: number;
}

export interface SeaPhosphorPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: SeaPhosphorHeightSampler | null;
  readonly debugOverride?: SeaPhosphorDebugOverride | null;
}

function floatsEqual(a: Float32Array, b: Float32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class SeaPhosphorPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'sea-phosphor';
  readonly order = SEA_PHOSPHOR_PASS_ORDER;

  readonly stats: SeaPhosphorPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastNightGain: 0,
    lastSkippedReason: 'no-shoreline',
    lastBindGroupRebuilds: 0,
    lastUsedF16: false,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #usingF16 = false;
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
  #heightSampler: SeaPhosphorHeightSampler = defaultSeaPhosphorHeightSampler;
  #debugOverride: SeaPhosphorDebugOverride | null = null;

  readonly #scratch = createSeaPhosphorScratch();
  readonly #paramsData = new Float32Array(SP_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(SP_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #uploadedInstances = new Float32Array(
    SEA_PHOSPHOR_MAX_INSTANCES * SEA_PHOSPHOR_INSTANCE_FLOATS,
  );
  #uploadedInstanceCount = -1;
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

  constructor(opts?: SeaPhosphorPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultSeaPhosphorHeightSampler;
    }
    if (opts?.debugOverride !== undefined) this.#debugOverride = opts.debugOverride;
    this.#passDesc = {
      label: 'sea-phosphor-pass',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: SeaPhosphorHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultSeaPhosphorHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: SeaPhosphorDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  /** Lazily pre-compiles GPU pipelines asynchronously (no-op if already compiled or destroyed). */
  warmupGpu(): Promise<void> {
    if (this.#destroyed || !this.#device || this.#pipeline !== null) {
      return Promise.resolve();
    }
    return this.#compileGpuResources(this.#device, this.#initToken);
  }

  async #compileGpuResources(device: GPUDevice, token: number): Promise<void> {
    const isStale = () => this.#destroyed || token !== this.#initToken || this.#pipeline !== null;
    let useF16 = deviceHasShaderF16(device);
    const layout = device.createBindGroupLayout({
      label: 'sea-phosphor-bgl',
      entries: [
        {
          binding: 0,
          visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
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
      label: 'sea-phosphor-pl',
      bindGroupLayouts: [layout],
    });

    const buildDesc = (f16: boolean): GPURenderPipelineDescriptor => {
      const module = device.createShaderModule({
        label: 'sea-phosphor-wgsl',
        code: f16 ? SEA_PHOSPHOR_SHADER_F16_WGSL : SEA_PHOSPHOR_SHADER_WGSL,
      });
      return {
        label: 'sea-phosphor-pipeline',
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
                  srcFactor: 'one',
                  dstFactor: 'one',
                  operation: 'add',
                },
                alpha: {
                  srcFactor: 'zero',
                  dstFactor: 'one',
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
    };

    const compileVariant = async (f16: boolean): Promise<GPURenderPipeline> => {
      const pipelineDesc = buildDesc(f16);
      return typeof device.createRenderPipelineAsync === 'function'
        ? await device
            .createRenderPipelineAsync(pipelineDesc)
            .catch(() => device.createRenderPipeline(pipelineDesc))
        : device.createRenderPipeline(pipelineDesc);
    };

    let pipeline: GPURenderPipeline;
    try {
      pipeline = await compileVariant(useF16);
    } catch (err) {
      if (!useF16 || isStale()) throw err;
      useF16 = false;
      pipeline = await compileVariant(false);
    }

    if (isStale()) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'sea-phosphor-params',
        size: SP_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      instanceBuffer = device.createBuffer({
        label: 'sea-phosphor-instances',
        size: SEA_PHOSPHOR_MAX_INSTANCES * SEA_PHOSPHOR_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      if (isStale()) {
        paramsBuffer.destroy();
        instanceBuffer.destroy();
        return;
      }
    } catch (err) {
      paramsBuffer?.destroy();
      instanceBuffer?.destroy();
      throw err;
    }

    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#paramsBuffer = paramsBuffer;
    this.#instanceBuffer = instanceBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#uploadedInstanceCount = -1;
    this.#usingF16 = useF16;
    this.stats.lastUsedF16 = useF16;
  }

  #compileGpuResourcesSync(device: GPUDevice): boolean {
    if (this.#pipeline && this.#layout && this.#paramsBuffer && this.#instanceBuffer) return true;
    if (this.#destroyed) return false;
    if (typeof device.createRenderPipeline !== 'function') {
      void this.#compileGpuResources(device, this.#initToken).catch(() => {});
      return false;
    }
    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      let useF16 = deviceHasShaderF16(device);
      const layout = device.createBindGroupLayout({
        label: 'sea-phosphor-bgl',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX | SHADER_STAGE_FRAGMENT,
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
        label: 'sea-phosphor-pl',
        bindGroupLayouts: [layout],
      });
      const buildSync = (f16: boolean) => {
        const module = device.createShaderModule({
          label: 'sea-phosphor-wgsl',
          code: f16 ? SEA_PHOSPHOR_SHADER_F16_WGSL : SEA_PHOSPHOR_SHADER_WGSL,
        });
        return device.createRenderPipeline({
          label: 'sea-phosphor-pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vsMain' },
          fragment: {
            module,
            entryPoint: 'fsMain',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: { srcFactor: 'one', dstFactor: 'one', operation: 'add' },
                  alpha: { srcFactor: 'zero', dstFactor: 'one', operation: 'add' },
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
      let pipeline: GPURenderPipeline;
      try {
        pipeline = buildSync(useF16);
      } catch {
        if (!useF16) return false;
        useF16 = false;
        pipeline = buildSync(false);
      }
      paramsBuffer = device.createBuffer({
        label: 'sea-phosphor-params',
        size: SP_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'sea-phosphor-instances',
        size: SEA_PHOSPHOR_MAX_INSTANCES * SEA_PHOSPHOR_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#hasUploadedParams = false;
      this.#uploadedInstanceCount = -1;
      this.#usingF16 = useF16;
      this.stats.lastUsedF16 = useF16;
      return true;
    } catch {
      paramsBuffer?.destroy();
      instanceBuffer?.destroy();
      return false;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastNightGain = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usingF16;

    if (this.#destroyed || !this.#device || !ctx?.view || !ctx.frameUniforms) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !canCoalesce &&
      (!ctx.colorView ||
        !ctx.depthView ||
        !ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function')
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    let sunVisible: number;
    let sunDirZ: number;
    let archlight: number;

    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVisible = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
      archlight = this.#debugOverride.archlight ?? (ring.ends === 'caps' ? 0.12 : 0.22);
    } else {
      frameLightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample, this.#cylinderSources);
      sunVisible = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
      archlight = this.#debugOverride?.archlight ?? (ring.ends === 'caps' ? 0.12 : 0.22);
    }

    const clampedZ = Math.min(1, Math.max(-1, sunDirZ));
    const sunElevRad = Math.asin(clampedZ);
    const skip = seaPhosphorSkipReason(ring, camH, sunElevRad, sunVisible, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const nightGain = computePhosphorNightGain(sunElevRad, sunVisible);
    this.stats.lastNightGain = nightGain;

    const maxInstances = ctx.quality === 'low' ? SEA_PHOSPHOR_CAPS.low : SEA_PHOSPHOR_CAPS.high;

    const packed = packSeaPhosphorInto(
      ring,
      camAbsS,
      camU,
      camH,
      maxInstances,
      this.#heightSampler,
      this.#scratch,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = 'no-shoreline';
      return;
    }

    if (!this.#pipeline && !this.#compileGpuResourcesSync(this.#device)) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    if (!this.#pipeline || !this.#layout || !this.#paramsBuffer || !this.#instanceBuffer) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    this.stats.lastUsedF16 = this.#usingF16;

    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;

    const simT = this.#reducedMotion
      ? SEA_PHOSPHOR_FROZEN_TIME_S
      : floorMod(safeTimeS, SP_SIM_TIME_WRAP_S);
    const archBoost = Math.min(
      0.25,
      Math.max(0, Number.isFinite(archlight) ? archlight : 0) * 0.25,
    );

    this.#paramsData[0] = simT;
    this.#paramsData[1] = nightGain;
    this.#paramsData[2] = this.#reducedMotion ? 1.0 : 0.0;
    this.#paramsData[3] = SEA_PHOSPHOR_HDR_CAP;
    this.#paramsData[4] = archBoost;
    this.#paramsData[5] = 0;
    this.#paramsData[6] = 0;
    this.#paramsData[7] = 0;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedParams ||
      !floatsEqual(this.#paramsData, this.#uploadedParams, SP_PARAMS_FLOATS)
    ) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        this.#paramsData.buffer,
        this.#paramsData.byteOffset,
        SP_PARAMS_BYTES,
      );
      this.#uploadedParams.set(this.#paramsData);
      this.#hasUploadedParams = true;
      uploadedBytes += SP_PARAMS_BYTES;
    }

    const instanceFloats = packed.visibleCount * SEA_PHOSPHOR_INSTANCE_FLOATS;
    if (
      this.#uploadedInstanceCount !== packed.visibleCount ||
      !floatsEqual(this.#scratch.packed, this.#uploadedInstances, instanceFloats)
    ) {
      const instanceBytes = instanceFloats * 4;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.packed.buffer,
        this.#scratch.packed.byteOffset,
        instanceBytes,
      );
      for (let i = 0; i < instanceFloats; i++) {
        this.#uploadedInstances[i] = this.#scratch.packed[i] ?? 0;
      }
      this.#uploadedInstanceCount = packed.visibleCount;
      uploadedBytes += instanceBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'sea-phosphor-bg',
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

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.visibleCount, 0, 0);
      this.stats.lastCoalesced = true;
      this.stats.lastDrawCalls = 1;
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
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
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, packed.visibleCount, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }
    this.stats.lastCoalesced = false;
    this.stats.lastDrawCalls = 1;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#initToken++;
    this.#paramsBuffer?.destroy();
    this.#instanceBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#uploadedInstanceCount = -1;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export function createSeaPhosphorPass(opts?: SeaPhosphorPassOptions): SeaPhosphorPass {
  return new SeaPhosphorPass(opts);
}

const seaPhosphorPassFactory: RenderPassFactory = () => createSeaPhosphorPass();

export default seaPhosphorPassFactory;
