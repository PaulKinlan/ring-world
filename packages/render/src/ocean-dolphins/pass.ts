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
import oceanDolphinsBodyWgsl from './ocean-dolphins.wgsl?raw';
import {
  computeDolphinDaylight,
  createOceanDolphinsScratch,
  defaultOceanDolphinsHeightSampler,
  OCEAN_DOLPHINS_CAPS,
  OCEAN_DOLPHINS_FLAG,
  OCEAN_DOLPHINS_FROZEN_TIME_S,
  OCEAN_DOLPHINS_HDR_CAP,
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

export { OCEAN_DOLPHINS_HDR_CAP, OCEAN_DOLPHINS_PASS_ORDER };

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

/** Prebuilt `shader-f16` composed WGSL shader source (zero string allocation on init). */
export const OCEAN_DOLPHINS_SHADER_F16_WGSL = buildOceanDolphinsShaderWgsl(true);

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

const OD_PARAMS_FLOATS = 8;
const OD_PARAMS_BYTES = OD_PARAMS_FLOATS * 4;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface OceanDolphinsPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: OceanDolphinsHeightSampler | null;
}

export interface OceanDolphinsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirZ?: number;
}

export class OceanDolphinsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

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
  #heightSampler: OceanDolphinsHeightSampler = defaultOceanDolphinsHeightSampler;
  #debugOverride: OceanDolphinsDebugOverride | null = null;

  readonly #scratch = createOceanDolphinsScratch();
  readonly #packResult = { visibleCount: 0, cacheHit: false };
  readonly #paramsData = new Float32Array(OD_PARAMS_FLOATS);
  readonly #uploadedInstances = new Float32Array(
    OCEAN_DOLPHINS_MAX_INSTANCES * OCEAN_DOLPHINS_INSTANCE_FLOATS,
  );
  #uploadedCount = -1;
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

  constructor(opts?: OceanDolphinsPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultOceanDolphinsHeightSampler;
    }
    this.#paramsData.fill(Number.NaN);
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
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;

    try {
      const useF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'ocean-dolphins-wgsl',
        code: useF16 ? OCEAN_DOLPHINS_SHADER_F16_WGSL : OCEAN_DOLPHINS_SHADER_WGSL,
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

      const pipelineDesc: GPURenderPipelineDescriptor = {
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

      paramsBuffer = device.createBuffer({
        label: 'ocean-dolphins-params',
        size: OD_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      instanceBuffer = device.createBuffer({
        label: 'ocean-dolphins-instances',
        size: OCEAN_DOLPHINS_MAX_INSTANCES * OCEAN_DOLPHINS_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        paramsBuffer.destroy();
        instanceBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#paramsBuffer = paramsBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usingF16 = useF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#uploadedCount = -1;
      this.#paramsData.fill(Number.NaN);
    } catch (err) {
      try {
        paramsBuffer?.destroy();
      } catch {}
      try {
        instanceBuffer?.destroy();
      } catch {}
      throw err;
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
    this.stats.lastDaylight = 0;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;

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

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width <= 0 ||
      ctx.height <= 0
    ) {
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

    const p0 = Math.fround(
      this.#reducedMotion ? OCEAN_DOLPHINS_FROZEN_TIME_S : floorMod(safeTimeS, 8192),
    );
    const p1 = Math.fround(daylight);
    const p2 = Math.fround(OCEAN_DOLPHINS_HDR_CAP);
    const p3 = this.#reducedMotion ? 1.0 : 0.0;
    const p4 = Math.fround(sr);
    const p5 = Math.fround(sg);
    const p6 = Math.fround(sb);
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
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        this.#paramsData.buffer,
        this.#paramsData.byteOffset,
        OD_PARAMS_BYTES,
      );
      uploadedBytes += OD_PARAMS_BYTES;
    }

    const instanceFloats = packed.visibleCount * OCEAN_DOLPHINS_INSTANCE_FLOATS;
    const src = this.#scratch.packed;
    const dst = this.#uploadedInstances;
    let instancesChanged = packed.visibleCount !== this.#uploadedCount;
    if (!instancesChanged) {
      for (let i = 0; i < instanceFloats; i++) {
        if (src[i] !== dst[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      for (let i = 0; i < instanceFloats; i++) {
        dst[i] = src[i] ?? 0;
      }
      this.#uploadedCount = packed.visibleCount;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        src.buffer,
        src.byteOffset,
        instanceFloats * 4,
      );
      uploadedBytes += packed.visibleCount * OCEAN_DOLPHINS_INSTANCE_BYTES;
    }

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
      this.stats.lastSkippedReason = 'none';
      this.stats.lastVisibleCount = packed.visibleCount;
      this.stats.lastCoalesced = true;
      this.stats.lastDrawCalls = 1;
      this.stats.lastUsedF16 = this.#usingF16;
      this.stats.lastUploadedBytes = uploadedBytes;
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
    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;
    this.stats.lastCoalesced = false;
    this.stats.lastDrawCalls = 1;
    this.stats.lastUsedF16 = this.#usingF16;
    this.stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#usingF16 = false;
    this.#uploadedCount = -1;
    this.#paramsData.fill(Number.NaN);
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    try {
      this.#instanceBuffer?.destroy();
    } catch {}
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
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export function createOceanDolphinsPass(opts?: OceanDolphinsPassOptions): OceanDolphinsPass {
  return new OceanDolphinsPass(opts);
}

const factory: RenderPassFactory = () => createOceanDolphinsPass();
export default factory;
