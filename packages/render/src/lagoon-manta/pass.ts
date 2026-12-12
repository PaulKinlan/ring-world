// Auto-discovered gliding subsurface shallow-lagoon manta rays & reef schools pass
// (`?flags=lagoon-manta`, order 368 = PASS_ORDER.clouds + 58).
// Coalesces directly into depth-attached or read-only-depth `ctx.sharedColorPass` with
// HiFi-TAA-safe `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'`
// (`depthWriteEnabled: false`, never sampling writable depth), `shader-f16` + `f32`, strict
// `0`-draw fast-skips on inactive, night, frozen-biome (`glacial-icecap-v1`), airless (`<= 0.02`),
// wrecked, high-altitude (`> 1200 m`), non-lagoon terrain, or O'Neill Option B glass window strips
// (including defaulted `oneill-banded-v1`), zero per-frame heap allocations, `0`-byte steady-state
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
import lagoonMantaBodyWgsl from './lagoon-manta.wgsl?raw';
import {
  computeLagoonDaylight,
  createLagoonMantaScratch,
  defaultLagoonMantaHeightSampler,
  LAGOON_MANTA_CAPS,
  LAGOON_MANTA_FLAG,
  LAGOON_MANTA_FROZEN_TIME_S,
  LAGOON_MANTA_HDR_CAP,
  LAGOON_MANTA_INSTANCE_BYTES,
  LAGOON_MANTA_INSTANCE_FLOATS,
  LAGOON_MANTA_MAX_INSTANCES,
  LAGOON_MANTA_PASS_ORDER,
  type LagoonMantaHeightSampler,
  type LagoonMantaPassStats,
  lagoonMantaSkipReason,
  packLagoonMantaInto,
} from './placement.ts';

export { LAGOON_MANTA_HDR_CAP, LAGOON_MANTA_PASS_ORDER };

/** Feature flag gating gliding subsurface shallow-lagoon manta rays & reef schools. */
export const flag = LAGOON_MANTA_FLAG;

const LM_F32_ALIASES = [
  'alias lmf16 = f32;',
  'alias lmvec2 = vec2<f32>;',
  'alias lmvec3 = vec3<f32>;',
  'alias lmvec4 = vec4<f32>;',
].join('\n');

const LM_F16_ALIASES = [
  'enable f16;',
  'alias lmf16 = f16;',
  'alias lmvec2 = vec2<f16>;',
  'alias lmvec3 = vec3<f16>;',
  'alias lmvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `LagoonMantaPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildLagoonMantaShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? LM_F16_ALIASES : LM_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    lagoonMantaBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const LAGOON_MANTA_SHADER_WGSL = buildLagoonMantaShaderWgsl(false);

/** Full composed WGSL shader source (`shader-f16` variant prebuilt at module load). */
export const LAGOON_MANTA_SHADER_F16_WGSL = buildLagoonMantaShaderWgsl(true);

/** Returns true when the WebGPU device exposes `shader-f16`. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  return Boolean(
    device?.features &&
      typeof device.features.has === 'function' &&
      device.features.has('shader-f16'),
  );
}

const LM_PARAMS_FLOATS = 8;
const LM_PARAMS_BYTES = LM_PARAMS_FLOATS * 4;
const LM_SIM_TIME_WRAP_S = 8192;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface LagoonMantaDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export interface LagoonMantaPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: LagoonMantaHeightSampler | null;
  readonly debugOverride?: LagoonMantaDebugOverride | null;
}

function floatsEqual(a: Float32Array, b: Float32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

export class LagoonMantaPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'lagoon-manta';
  readonly order = LAGOON_MANTA_PASS_ORDER;

  readonly stats: LagoonMantaPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-lagoon',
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
  #heightSampler: LagoonMantaHeightSampler = defaultLagoonMantaHeightSampler;
  #debugOverride: LagoonMantaDebugOverride | null = null;

  readonly #scratch = createLagoonMantaScratch();
  readonly #paramsData = new Float32Array(LM_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(LM_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #uploadedInstances = new Float32Array(
    LAGOON_MANTA_MAX_INSTANCES * LAGOON_MANTA_INSTANCE_FLOATS,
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
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'lagoon-manta-pass',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts?: LagoonMantaPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultLagoonMantaHeightSampler;
    }
    if (opts?.debugOverride !== undefined) this.#debugOverride = opts.debugOverride;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: LagoonMantaHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultLagoonMantaHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: LagoonMantaDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    const useF16 = deviceHasShaderF16(device);
    const module = device.createShaderModule({
      label: 'lagoon-manta-wgsl',
      code: useF16 ? LAGOON_MANTA_SHADER_F16_WGSL : LAGOON_MANTA_SHADER_WGSL,
    });

    const layout = device.createBindGroupLayout({
      label: 'lagoon-manta-bgl',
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
      label: 'lagoon-manta-pl',
      bindGroupLayouts: [layout],
    });

    const pipelineDesc: GPURenderPipelineDescriptor = {
      label: 'lagoon-manta-pipeline',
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

    const pipeline =
      typeof device.createRenderPipelineAsync === 'function'
        ? await device
            .createRenderPipelineAsync(pipelineDesc)
            .catch(() => device.createRenderPipeline(pipelineDesc))
        : device.createRenderPipeline(pipelineDesc);

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'lagoon-manta-params',
        size: LM_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      instanceBuffer = device.createBuffer({
        label: 'lagoon-manta-instances',
        size: LAGOON_MANTA_MAX_INSTANCES * LAGOON_MANTA_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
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

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastDaylight = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usingF16;

    if (
      this.#destroyed ||
      !this.#pipeline ||
      !this.#device ||
      !this.#layout ||
      !this.#paramsBuffer ||
      !this.#instanceBuffer ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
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

    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVisible = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
    } else {
      frameLightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample, this.#cylinderSources);
      sunVisible = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const clampedZ = Math.min(1, Math.max(-1, sunDirZ));
    const sunElevRad = Math.asin(clampedZ);
    const skip = lagoonMantaSkipReason(ring, camH, sunElevRad, sunVisible, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const daylight = computeLagoonDaylight(sunElevRad, sunVisible);
    this.stats.lastDaylight = daylight;

    const maxInstances = ctx.quality === 'low' ? LAGOON_MANTA_CAPS.low : LAGOON_MANTA_CAPS.high;
    const packed = packLagoonMantaInto(
      ring,
      camAbsS,
      camU,
      camH,
      maxInstances,
      this.#heightSampler,
      this.#scratch,
      this.#scratch.result,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = 'no-lagoon';
      return;
    }

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const simT = this.#reducedMotion
      ? LAGOON_MANTA_FROZEN_TIME_S
      : floorMod(safeTimeS, LM_SIM_TIME_WRAP_S);

    this.#paramsData[0] = simT;
    this.#paramsData[1] = daylight;
    this.#paramsData[2] = this.#reducedMotion ? 1.0 : 0.0;
    this.#paramsData[3] = LAGOON_MANTA_HDR_CAP;

    this.#paramsData[4] = sr;
    this.#paramsData[5] = sg;
    this.#paramsData[6] = sb;
    this.#paramsData[7] = 0;

    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedParams ||
      !floatsEqual(this.#paramsData, this.#uploadedParams, LM_PARAMS_FLOATS)
    ) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        this.#paramsData.buffer,
        this.#paramsData.byteOffset,
        LM_PARAMS_BYTES,
      );
      this.#uploadedParams.set(this.#paramsData);
      this.#hasUploadedParams = true;
      uploadedBytes += LM_PARAMS_BYTES;
    }

    const instanceFloats = packed.visibleCount * LAGOON_MANTA_INSTANCE_FLOATS;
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
        label: 'lagoon-manta-bg',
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

export function createLagoonMantaPass(opts?: LagoonMantaPassOptions): LagoonMantaPass {
  return new LagoonMantaPass(opts);
}

const lagoonMantaPassFactory: RenderPassFactory = () => createLagoonMantaPass();

export default lagoonMantaPassFactory;
