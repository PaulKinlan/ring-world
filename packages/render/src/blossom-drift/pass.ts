// Auto-discovered wind-swept forest blossom petals & golden leaf drift render pass
// (`?flags=blossom-drift`, order 319 = PASS_ORDER.clouds + 9).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on inactive / airless / wrecked / high-altitude
// (> 110 m AGL) / no-woodland / O'Neill Option B window strips, zero per-frame heap allocations,
// and exact `0`-px `prefers-reduced-motion` freeze.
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
import blossomDriftBodyWgsl from './blossom-drift.wgsl?raw';
import {
  BLOSSOM_DRIFT_FLAG,
  BLOSSOM_DRIFT_FROZEN_TIME_S,
  BLOSSOM_DRIFT_HDR_CAP,
  BLOSSOM_DRIFT_INSTANCE_BYTES,
  BLOSSOM_DRIFT_INSTANCE_FLOATS,
  BLOSSOM_DRIFT_MAX_INSTANCES,
  BLOSSOM_DRIFT_PASS_ORDER,
  type BlossomDriftPassStats,
  type BlossomHeightSampler,
  blossomDriftSkipReason,
  computeBlossomDaylight,
  createBlossomDriftScratch,
  defaultBlossomHeightSampler,
  packBlossomDriftInto,
} from './placement.ts';

/** Feature flag gating wind-swept forest blossom petals & golden leaf drift. */
export const flag = BLOSSOM_DRIFT_FLAG;

const BD_F32_ALIASES = [
  'alias bdf16 = f32;',
  'alias bdvec2 = vec2<f32>;',
  'alias bdvec3 = vec3<f32>;',
  'alias bdvec4 = vec4<f32>;',
].join('\n');

const BD_F16_ALIASES = [
  'enable f16;',
  'alias bdf16 = f16;',
  'alias bdvec2 = vec2<f16>;',
  'alias bdvec3 = vec3<f16>;',
  'alias bdvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `BlossomDriftPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildBlossomDriftShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? BD_F16_ALIASES : BD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    blossomDriftBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const BLOSSOM_DRIFT_SHADER_WGSL = buildBlossomDriftShaderWgsl(false);

/** Prebuilt `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const BLOSSOM_DRIFT_SHADER_F16_WGSL = buildBlossomDriftShaderWgsl(true);

/** Returns true when `device` advertises `shader-f16` support without throwing on mocks. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
  }
}

const BD_PARAMS_FLOATS = 8;
const BD_PARAMS_BYTES = BD_PARAMS_FLOATS * 4;
const BD_TIME_WRAP_S = 4096;
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface BlossomDriftDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export interface BlossomDriftPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: BlossomHeightSampler | null;
  readonly debugOverride?: BlossomDriftDebugOverride | null;
}

export class BlossomDriftPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'blossom-drift';
  readonly order = BLOSSOM_DRIFT_PASS_ORDER;

  readonly stats: BlossomDriftPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-woodland',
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
  #heightSampler: BlossomHeightSampler = defaultBlossomHeightSampler;
  #debugOverride: BlossomDriftDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createBlossomDriftScratch(BLOSSOM_DRIFT_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(BD_PARAMS_FLOATS);
  readonly #uploadedInstances = new Float32Array(
    BLOSSOM_DRIFT_MAX_INSTANCES * BLOSSOM_DRIFT_INSTANCE_FLOATS,
  );
  #uploadedInstancesCount = -1;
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

  constructor(opts?: BlossomDriftPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultBlossomHeightSampler;
    }
    if (opts?.debugOverride !== undefined) {
      this.#debugOverride = opts.debugOverride ?? null;
    }
    this.#passDesc = {
      label: 'blossom-drift',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** Enables or disables blossom petal & leaf drift (`0`-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes tumbling & breeze drift cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides terrain height sampling (pluggable worldgen or deterministic tests). */
  setHeightSampler(sampler: BlossomHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultBlossomHeightSampler;
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: BlossomDriftDebugOverride | null): void {
    this.#debugOverride = override;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const layout = device.createBindGroupLayout({
        label: 'blossom-drift',
        entries: [
          {
            binding: 0,
            visibility: SHADER_STAGE_VERTEX,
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
        label: 'blossom-drift',
        bindGroupLayouts: [layout],
      });

      const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'blossom-drift-f16' : 'blossom-drift',
          code: useF16 ? BLOSSOM_DRIFT_SHADER_F16_WGSL : BLOSSOM_DRIFT_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: 'blossom-drift',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsBlossomDrift',
          },
          fragment: {
            module,
            entryPoint: 'fsBlossomDrift',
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
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
          },
        };
        if (typeof device.createRenderPipelineAsync === 'function') {
          return device.createRenderPipelineAsync(pipelineDesc).catch((err) => {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(pipelineDesc);
            }
            throw err;
          });
        }
        return device.createRenderPipeline(pipelineDesc);
      };

      let usingF16 = deviceHasShaderF16(device);
      let pipeline: GPURenderPipeline;
      if (usingF16) {
        try {
          pipeline = await buildPipeline(true);
        } catch {
          usingF16 = false;
          pipeline = await buildPipeline(false);
        }
      } else {
        pipeline = await buildPipeline(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'blossom-drift-instances',
        size: BLOSSOM_DRIFT_MAX_INSTANCES * BLOSSOM_DRIFT_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'blossom-drift-params',
        size: BD_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        try {
          instanceBuffer.destroy();
        } catch {}
        try {
          paramsBuffer.destroy();
        } catch {}
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#usingF16 = usingF16;
      this.stats.lastUsedF16 = usingF16;
      this.#paramsData.fill(Number.NaN);
      this.#uploadedInstancesCount = -1;
    } catch (err) {
      try {
        instanceBuffer?.destroy();
      } catch {}
      try {
        paramsBuffer?.destroy();
      } catch {}
      throw err;
    }
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usingF16;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const ring = this.#ring ?? ctx?.ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ring ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!coalesced &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'no-woodland';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'no-woodland';
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camU = halfW > 0 ? Math.min(halfW, Math.max(-halfW, rawU)) : rawU;
    const rawAbsS = absS(ctx.view);
    const camAbsS = Number.isFinite(rawAbsS)
      ? rawAbsS
      : (Number.isFinite(ctx.view.ts0) ? ctx.view.ts0 : 0) * TILE_BASE_M +
        (Number.isFinite(ctx.view.s) ? ctx.view.s : 0);
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const groundAtCam = this.#heightSampler(ring, camAbsS, camU);
    const camAglM = camH - (Number.isFinite(groundAtCam) ? Math.max(0, groundAtCam) : 0);

    const skip = blossomDriftSkipReason(ring, camAglM, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const visible = packBlossomDriftInto(ring, camAbsS, camU, this.#heightSampler, this.#scratch);
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-woodland';
      return;
    }

    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion ? BLOSSOM_DRIFT_FROZEN_TIME_S : safeTimeS;
    let sunVis: number;
    let sunDirZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirZ !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunDirZ = this.#debugOverride.sunDirZ;
    } else {
      frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeBlossomDaylight(sunVis, sunDirZ);
    this.stats.lastDaylight = daylight;

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p0 = Math.fround(
      this.#reducedMotion ? BLOSSOM_DRIFT_FROZEN_TIME_S : floorMod(safeTimeS, BD_TIME_WRAP_S),
    );
    const p1 = this.#reducedMotion ? 0 : 1;
    const p2 = Math.fround(daylight);
    const p3 = Math.fround(BLOSSOM_DRIFT_HDR_CAP);
    const p4 = Math.fround(Math.min(1.2, Math.max(0.4, sunR)));
    const p5 = Math.fround(Math.min(1.2, Math.max(0.4, sunG)));
    const p6 = Math.fround(Math.min(1.2, Math.max(0.4, sunB)));
    const p7 = 0;

    let uploadedBytes = 0;

    if (
      this.#paramsData[0] !== p0 ||
      this.#paramsData[1] !== p1 ||
      this.#paramsData[2] !== p2 ||
      this.#paramsData[3] !== p3 ||
      this.#paramsData[4] !== p4 ||
      this.#paramsData[5] !== p5 ||
      this.#paramsData[6] !== p6 ||
      this.#paramsData[7] !== p7
    ) {
      this.#paramsData[0] = p0;
      this.#paramsData[1] = p1;
      this.#paramsData[2] = p2;
      this.#paramsData[3] = p3;
      this.#paramsData[4] = p4;
      this.#paramsData[5] = p5;
      this.#paramsData[6] = p6;
      this.#paramsData[7] = p7;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      uploadedBytes += BD_PARAMS_BYTES;
    }

    const floatCount = visible * BLOSSOM_DRIFT_INSTANCE_FLOATS;
    let instancesDirty = this.#uploadedInstancesCount !== visible;
    if (!instancesDirty) {
      const src = this.#scratch.instances;
      const dst = this.#uploadedInstances;
      for (let i = 0; i < floatCount; i++) {
        if (dst[i] !== src[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances,
        0,
        floatCount,
      );
      this.#uploadedInstances.set(this.#scratch.instances.subarray(0, floatCount), 0);
      this.#uploadedInstancesCount = visible;
      uploadedBytes += visible * BLOSSOM_DRIFT_INSTANCE_BYTES;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'blossom-drift',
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

    let pass: GPURenderPassEncoder | null = null;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
      } else {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
      }
      applySharedColorViewport(
        pass,
        hifiCtx?.targets?.internalWidth,
        hifiCtx?.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(this.#pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(6, visible, 0, 0);
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = 1;
    this.stats.lastCoalesced = coalesced;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#device = null;
    this.#ring = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = false;
    this.#paramsData.fill(Number.NaN);
    this.#uploadedInstancesCount = -1;
    this.#scratch.cachedRing = null;

    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#paramsBuffer = null;

    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export const createBlossomDriftPass: RenderPassFactory = (opts?: BlossomDriftPassOptions) =>
  new BlossomDriftPass(opts);

export default createBlossomDriftPass;
export { BLOSSOM_DRIFT_HDR_CAP, BLOSSOM_DRIFT_PASS_ORDER, TILE_BASE_M };
