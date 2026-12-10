// Auto-discovered deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes render pass
// (`?flags=ocean-spouts`, order 288 = PASS_ORDER.water + 8).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport(pass, hifiCtx.targets?.internalWidth, hifiCtx.targets?.internalHeight, ctx.width, ctx.height)`,
// reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`, never sampling writable depth),
// `shader-f16` + `f32`, strict `0`-draw fast-skips on inactive / airless / wrecked / dry-world /
// high-altitude (> 950 m) / no-deep-water / O'Neill Option B window strips, zero per-frame heap
// allocations, and exact `0`-px `prefers-reduced-motion` freeze.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import oceanSpoutsBodyWgsl from './ocean-spouts.wgsl?raw';
import {
  computeSpoutDaylight,
  createOceanSpoutsScratch,
  defaultOceanSpoutsHeightSampler,
  OCEAN_SPOUTS_FLAG,
  OCEAN_SPOUTS_FROZEN_TIME_S,
  OCEAN_SPOUTS_HDR_CAP,
  OCEAN_SPOUTS_INSTANCE_BYTES,
  OCEAN_SPOUTS_INSTANCE_FLOATS,
  OCEAN_SPOUTS_MAX_INSTANCES,
  OCEAN_SPOUTS_PASS_ORDER,
  type OceanSpoutsHeightSampler,
  type OceanSpoutsPassStats,
  oceanSpoutsSkipReason,
  packOceanSpoutsInto,
  wrapOceanSpoutsAbsS,
} from './placement.ts';

/** Feature flag gating deep-ocean surfacing whale flukes & sunlit blow-spout mist plumes. */
export const flag = OCEAN_SPOUTS_FLAG;
export { OCEAN_SPOUTS_HDR_CAP, OCEAN_SPOUTS_PASS_ORDER };

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

const OS_F32_ALIASES = [
  'alias osf16 = f32;',
  'alias osvec2 = vec2<f32>;',
  'alias osvec3 = vec3<f32>;',
  'alias osvec4 = vec4<f32>;',
].join('\n');

const OS_F16_ALIASES = [
  'enable f16;',
  'alias osf16 = f16;',
  'alias osvec2 = vec2<f16>;',
  'alias osvec3 = vec3<f16>;',
  'alias osvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `OceanSpoutsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildOceanSpoutsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? OS_F16_ALIASES : OS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    oceanSpoutsBodyWgsl,
  );
}

/** Full composed WGSL shader sources (`f32` fallback and `shader-f16` variant exported for unit/browser inspection). */
export const OCEAN_SPOUTS_SHADER_WGSL = buildOceanSpoutsShaderWgsl(false);
export const OCEAN_SPOUTS_SHADER_F16_WGSL = buildOceanSpoutsShaderWgsl(true);

const OS_PARAMS_FLOATS = 12;
const OS_PARAMS_BYTES = OS_PARAMS_FLOATS * 4;
// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface OceanSpoutsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

export interface OceanSpoutsPassOptions {
  enabled?: boolean;
  reducedMotion?: boolean;
  heightSampler?: OceanSpoutsHeightSampler | null;
}

export class OceanSpoutsPass implements RenderPass {
  readonly name = 'ocean-spouts';
  readonly order = OCEAN_SPOUTS_PASS_ORDER;
  lastUsedF16 = false;

  readonly stats: OceanSpoutsPassStats = {
    lastVisibleCount: 0,
    lastActivePods: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-deep-water',
    lastBindGroupRebuilds: 0,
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
  #heightSampler: OceanSpoutsHeightSampler = defaultOceanSpoutsHeightSampler;
  #debugOverride: OceanSpoutsDebugOverride | null = null;

  // Pre-allocated CPU scratch (zero per-frame heap allocations in encode()).
  readonly #scratch = createOceanSpoutsScratch(OCEAN_SPOUTS_MAX_INSTANCES);
  readonly #paramsData = new Float32Array(OS_PARAMS_FLOATS);
  readonly #paramsBits = new Uint32Array(this.#paramsData.buffer);
  readonly #uploadedParamsBits = new Uint32Array(OS_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #instanceBits = new Uint32Array(this.#scratch.instances.buffer);
  readonly #uploadedInstanceBits = new Uint32Array(this.#scratch.instances.length);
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

  constructor(opts?: OceanSpoutsPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) this.setHeightSampler(opts.heightSampler);
    this.#passDesc = {
      label: 'ocean-spouts',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Enables or disables deep-ocean whale spouts (`0`-draw fast-skip when disabled). */
  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  /** Freezes surfacing cycles & mist motion cleanly (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Overrides signed raw bathymetry sampling (pluggable worldgen or deterministic tests). */
  setHeightSampler(sampler: OceanSpoutsHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultOceanSpoutsHeightSampler;
  }

  /** Optional deterministic lighting override for tests and workbenches (`null` clears). */
  setDebugOverride(override: OceanSpoutsDebugOverride | null): void {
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
        label: 'ocean-spouts',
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
        label: 'ocean-spouts',
        bindGroupLayouts: [layout],
      });

      const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'ocean-spouts-f16' : 'ocean-spouts',
          code: useF16 ? OCEAN_SPOUTS_SHADER_F16_WGSL : OCEAN_SPOUTS_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'ocean-spouts-f16' : 'ocean-spouts',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsOceanSpout',
          },
          fragment: {
            module,
            entryPoint: 'fsOceanSpout',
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
          try {
            return await device.createRenderPipelineAsync(pipelineDesc);
          } catch {
            return device.createRenderPipeline(pipelineDesc);
          }
        }
        return device.createRenderPipeline(pipelineDesc);
      };

      const wantF16 = deviceHasShaderF16(device);
      let usedF16 = wantF16;
      let pipeline: GPURenderPipeline;
      if (wantF16) {
        try {
          pipeline = await buildPipeline(true);
        } catch {
          if (this.#destroyed || token !== this.#initToken) {
            return;
          }
          usedF16 = false;
          pipeline = await buildPipeline(false);
        }
      } else {
        pipeline = await buildPipeline(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'ocean-spouts-instances',
        size: OCEAN_SPOUTS_MAX_INSTANCES * OCEAN_SPOUTS_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'ocean-spouts-params',
        size: OS_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#pipeline = pipeline;
      this.#layout = layout;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = usedF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#hasUploadedParams = false;
      this.#uploadedInstanceCount = -1;
      this.stats.lastUploadedBytes = 0;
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
    this.stats.lastActivePods = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUploadedBytes = 0;
    this.lastUsedF16 = false;

    if (!this.#enabled) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const shared = hifiCtx?.sharedColorPass;
    const coalesced = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const ring = this.#ring ?? ctx?.ring ?? null;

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
      this.stats.lastSkippedReason = 'no-deep-water';
      return;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      this.stats.lastSkippedReason = 'no-deep-water';
      return;
    }

    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const skip = oceanSpoutsSkipReason(ring, camH, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const halfW = Number.isFinite(ring.widthM) && ring.widthM > 0 ? 0.5 * ring.widthM : 0;
    const rawU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camU = halfW > 0 ? Math.min(halfW, Math.max(-halfW, rawU)) : rawU;
    const camAbsS = wrapOceanSpoutsAbsS(ctx.view, ring.circumferenceM);
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const simTimeS = this.#reducedMotion ? OCEAN_SPOUTS_FROZEN_TIME_S : safeTimeS;

    const visible = packOceanSpoutsInto(
      ring,
      camAbsS,
      camU,
      simTimeS,
      this.#heightSampler,
      this.#scratch,
    );
    this.stats.lastCacheHit = this.#scratch.lastCacheHit;
    this.stats.lastActivePods = this.#scratch.lastActivePods;
    if (visible <= 0) {
      this.stats.lastSkippedReason = 'no-deep-water';
      return;
    }

    let sunVis: number;
    let sunX: number;
    let sunY: number;
    let sunZ: number;
    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirLocal !== undefined
    ) {
      sunVis = this.#debugOverride.sunVisible;
      sunX = this.#debugOverride.sunDirLocal[0];
      sunY = this.#debugOverride.sunDirLocal[1];
      sunZ = this.#debugOverride.sunDirLocal[2];
    } else {
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVis = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunX = this.#debugOverride?.sunDirLocal?.[0] ?? this.#lightSample.sunDirLocal[0];
      sunY = this.#debugOverride?.sunDirLocal?.[1] ?? this.#lightSample.sunDirLocal[1];
      sunZ = this.#debugOverride?.sunDirLocal?.[2] ?? this.#lightSample.sunDirLocal[2];
    }

    const daylight = computeSpoutDaylight(sunVis, sunZ);
    this.stats.lastDaylight = daylight;

    const starRgb = ring.star?.colorRGB;
    const sunR = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sunG = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sunB = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const sunLen = Math.hypot(sunX, sunY, sunZ) || 1;
    // Exact 200 * (10*PI / 2.1) s period preserves f32 phase precision with zero trig seam at wrap.
    const trigPeriodS = (200 * 10 * Math.PI) / 2.1;
    const wrappedTimeS = floorMod(safeTimeS, trigPeriodS);
    this.#paramsData[0] = Math.fround(
      this.#reducedMotion ? OCEAN_SPOUTS_FROZEN_TIME_S : wrappedTimeS,
    );
    this.#paramsData[1] = this.#reducedMotion ? 0 : 1;
    this.#paramsData[2] = Math.fround(daylight);
    this.#paramsData[3] = Math.fround(OCEAN_SPOUTS_HDR_CAP);
    this.#paramsData[4] = Math.fround(sunX / sunLen);
    this.#paramsData[5] = Math.fround(sunY / sunLen);
    this.#paramsData[6] = Math.fround(sunZ / sunLen);
    this.#paramsData[7] = 0;
    this.#paramsData[8] = Math.fround(Math.min(1.2, Math.max(0.4, sunR)));
    this.#paramsData[9] = Math.fround(Math.min(1.2, Math.max(0.4, sunG)));
    this.#paramsData[10] = Math.fround(Math.min(1.2, Math.max(0.4, sunB)));
    this.#paramsData[11] = 0;

    let uploadedBytes = 0;
    let paramsDirty = !this.#hasUploadedParams;
    if (!paramsDirty) {
      for (let i = 0; i < OS_PARAMS_FLOATS; i++) {
        if (this.#paramsBits[i] !== this.#uploadedParamsBits[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      this.#uploadedParamsBits.set(this.#paramsBits);
      this.#hasUploadedParams = true;
      uploadedBytes += OS_PARAMS_BYTES;
    }

    const instFloats = visible * OCEAN_SPOUTS_INSTANCE_FLOATS;
    let instDirty = this.#uploadedInstanceCount !== visible;
    if (!instDirty) {
      for (let i = 0; i < instFloats; i++) {
        if (this.#instanceBits[i] !== this.#uploadedInstanceBits[i]) {
          instDirty = true;
          break;
        }
      }
    }
    if (instDirty) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.instances,
        0,
        instFloats,
      );
      for (let i = 0; i < instFloats; i++) {
        this.#uploadedInstanceBits[i] = this.#instanceBits[i] ?? 0;
      }
      this.#uploadedInstanceCount = visible;
      uploadedBytes += instFloats * 4;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'ocean-spouts',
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
        applySharedColorViewport(
          pass,
          hifiCtx.targets?.internalWidth,
          hifiCtx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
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
      }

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
    this.lastUsedF16 = this.#usingF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#device = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#uploadedInstanceCount = -1;
    this.stats.lastUploadedBytes = 0;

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
  }
}

export function createOceanSpoutsPass(opts?: OceanSpoutsPassOptions): OceanSpoutsPass {
  return new OceanSpoutsPass(opts);
}

const _factoryCheck: RenderPassFactory = createOceanSpoutsPass;
void _factoryCheck;
export default createOceanSpoutsPass;
