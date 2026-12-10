// Auto-discovered breaching coastal dolphin pods & sunlit silver splash arcs pass
// (`?flags=ocean-dolphins`, order 372 = PASS_ORDER.clouds + 62).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-writeBuffer fast-skips
// on inactive, night, frozen-biome (`glacial-icecap-v1`), airless (`<= 0.02`), wrecked, high-altitude
// (`> 900 m`), non-bay terrain, or O'Neill Option B glass window strips, zero per-frame heap
// allocations, and exact `0`-px `prefers-reduced-motion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { createLightSample, lightAtInto } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import oceanDolphinsBodyWgsl from './ocean-dolphins.wgsl?raw';
import {
  computeDolphinDaylight,
  createOceanDolphinsScratch,
  defaultOceanDolphinsHeightSampler,
  OCEAN_DOLPHINS_CAPS,
  OCEAN_DOLPHINS_FLAG,
  OCEAN_DOLPHINS_FROZEN_TIME_S,
  OCEAN_DOLPHINS_INSTANCE_BYTES,
  OCEAN_DOLPHINS_INSTANCE_FLOATS,
  OCEAN_DOLPHINS_MAX_INSTANCES,
  OCEAN_DOLPHINS_PASS_ORDER,
  type OceanDolphinsHeightSampler,
  type OceanDolphinsPassStats,
  oceanDolphinsSkipReason,
  packOceanDolphinsInto,
} from './placement.ts';

/** Feature flag gating breaching coastal dolphin pods & sunlit silver splash arcs. */
export const flag = OCEAN_DOLPHINS_FLAG;

const OD_F32_ALIASES = [
  'alias odf16 = f32;',
  'alias odvec2 = vec2<f32>;',
  'alias odvec3 = vec3<f32>;',
  'alias odvec4 = vec4<f32>;',
].join('\n');

const OD_F16_ALIASES = [
  'enable f16;',
  'alias odf16 = f16;',
  'alias odvec2 = vec2<f16>;',
  'alias odvec3 = vec3<f16>;',
  'alias odvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `OceanDolphinsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildOceanDolphinsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? OD_F16_ALIASES : OD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    oceanDolphinsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const OCEAN_DOLPHINS_SHADER_WGSL = buildOceanDolphinsShaderWgsl(false);

const OD_PARAMS_FLOATS = 8;
const OD_PARAMS_BYTES = OD_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.42`). */
export const OCEAN_DOLPHINS_HDR_CAP = 0.42;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface OceanDolphinsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class OceanDolphinsPass implements RenderPass {
  readonly name = 'ocean-dolphins';
  readonly order = OCEAN_DOLPHINS_PASS_ORDER;

  readonly stats: OceanDolphinsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastDaylight: 0,
    lastSkippedReason: 'no-bays',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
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
  #heightSampler: OceanDolphinsHeightSampler = defaultOceanDolphinsHeightSampler;
  #debugOverride: OceanDolphinsDebugOverride | null = null;

  readonly #scratch = createOceanDolphinsScratch();
  readonly #packResult = { visibleCount: 0, cacheHit: false };
  readonly #paramsData = new Float32Array(OD_PARAMS_FLOATS);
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
    label: 'ocean-dolphins-pass',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: OceanDolphinsHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultOceanDolphinsHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: OceanDolphinsDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    const useF16 = device.features?.has('shader-f16') ?? false;
    const module = device.createShaderModule({
      label: 'ocean-dolphins-wgsl',
      code: buildOceanDolphinsShaderWgsl(useF16),
    });

    const layout = device.createBindGroupLayout({
      label: 'ocean-dolphins-bgl',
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
      label: 'ocean-dolphins-pl',
      bindGroupLayouts: [layout],
    });

    const pipeline = await device.createRenderPipelineAsync({
      label: 'ocean-dolphins-pipeline',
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
    });

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    const paramsBuffer = device.createBuffer({
      label: 'ocean-dolphins-params',
      size: OD_PARAMS_BYTES,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });

    const instanceBuffer = device.createBuffer({
      label: 'ocean-dolphins-instances',
      size: OCEAN_DOLPHINS_MAX_INSTANCES * OCEAN_DOLPHINS_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });

    this.#paramsBuffer?.destroy();
    this.#instanceBuffer?.destroy();

    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#paramsBuffer = paramsBuffer;
    this.#instanceBuffer = instanceBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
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
    const canCoalesce = Boolean(shared?.hasDepth);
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
      lightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample);
      sunVisible = this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible;
      sunDirZ = this.#debugOverride?.sunDirZ ?? this.#lightSample.sunDirLocal[2];
    }

    const clampedZ = Math.min(1, Math.max(-1, sunDirZ));
    const sunElevRad = Math.asin(clampedZ);
    const skip = oceanDolphinsSkipReason(ring, camH, sunElevRad, sunVisible, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const daylight = computeDolphinDaylight(sunElevRad, sunVisible);
    this.stats.lastDaylight = daylight;

    const maxInstances = ctx.quality === 'low' ? OCEAN_DOLPHINS_CAPS.low : OCEAN_DOLPHINS_CAPS.high;
    const packed = packOceanDolphinsInto(
      ring,
      camAbsS,
      camU,
      maxInstances,
      this.#heightSampler,
      this.#scratch,
      this.#packResult,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = 'no-bays';
      return;
    }

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const simT = this.#reducedMotion ? OCEAN_DOLPHINS_FROZEN_TIME_S : safeTimeS;

    this.#paramsData[0] = simT;
    this.#paramsData[1] = daylight;
    this.#paramsData[2] = OCEAN_DOLPHINS_HDR_CAP;
    this.#paramsData[3] = this.#reducedMotion ? 1.0 : 0.0;

    this.#paramsData[4] = sr;
    this.#paramsData[5] = sg;
    this.#paramsData[6] = sb;
    this.#paramsData[7] = 0;

    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;

    this.#device.queue.writeBuffer(
      this.#paramsBuffer,
      0,
      this.#paramsData.buffer,
      this.#paramsData.byteOffset,
      OD_PARAMS_BYTES,
    );

    const instanceFloats = packed.visibleCount * OCEAN_DOLPHINS_INSTANCE_FLOATS;
    this.#device.queue.writeBuffer(
      this.#instanceBuffer,
      0,
      this.#scratch.packed.buffer,
      this.#scratch.packed.byteOffset,
      instanceFloats * 4,
    );

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'ocean-dolphins-bg',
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
    this.#initToken++;
    this.#paramsBuffer?.destroy();
    this.#instanceBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
  }
}

export const createOceanDolphinsPass: RenderPassFactory = () => new OceanDolphinsPass();

export default createOceanDolphinsPass;
