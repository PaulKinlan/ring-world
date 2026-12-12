// Auto-discovered wheeling cliff, karst-spire & canyon swift flocks pass
// (`?flags=canyon-swifts`, order 376 = PASS_ORDER.clouds + 66).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night, frozen-biome (`glacial-icecap-v1` or `luminositySun < 0.25`),
// airless (`<= 0.02`), wrecked, high-altitude (`AGL > 260 m`), no-cliffs, or zero-viewport,
// strict O'Neill Option B glass window-strip exclusion, zero per-frame heap allocations,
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
import canyonSwiftsBodyWgsl from './canyon-swifts.wgsl?raw';
import {
  CANYON_SWIFTS_CAPS,
  CANYON_SWIFTS_FLAG,
  CANYON_SWIFTS_FROZEN_TIME_S,
  CANYON_SWIFTS_HDR_CAP,
  CANYON_SWIFTS_INSTANCE_BYTES,
  CANYON_SWIFTS_INSTANCE_FLOATS,
  CANYON_SWIFTS_MAX_INSTANCES,
  CANYON_SWIFTS_PASS_ORDER,
  type CanyonSwiftsHeightSampler,
  type CanyonSwiftsPassStats,
  canyonSwiftsStaticSkipReason,
  createCanyonSwiftsScratch,
  defaultCanyonSwiftsHeightSampler,
  packCanyonSwiftsInto,
} from './placement.ts';

/** Feature flag gating wheeling cliff, karst-spire & canyon swift flocks. */
export const flag = CANYON_SWIFTS_FLAG;

const SW_F32_ALIASES = [
  'alias swf16 = f32;',
  'alias swvec2 = vec2<f32>;',
  'alias swvec3 = vec3<f32>;',
  'alias swvec4 = vec4<f32>;',
].join('\n');

const SW_F16_ALIASES = [
  'enable f16;',
  'alias swf16 = f16;',
  'alias swvec2 = vec2<f16>;',
  'alias swvec3 = vec3<f16>;',
  'alias swvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `CanyonSwiftsPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildCanyonSwiftsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SW_F16_ALIASES : SW_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    canyonSwiftsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const CANYON_SWIFTS_SHADER_WGSL = buildCanyonSwiftsShaderWgsl(false);

/** Prebuilt `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const CANYON_SWIFTS_SHADER_F16_WGSL = buildCanyonSwiftsShaderWgsl(true);

/** Returns true when `device` advertises `shader-f16` support without throwing on mocks. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
  }
}

const SW_PARAMS_FLOATS = 12;
const SW_PARAMS_BYTES = SW_PARAMS_FLOATS * 4;
const SW_TIME_WRAP_S = 8192;
/** Minimum sun visibility / elevation thresholds for active daytime swift flights. */
export const CANYON_SWIFTS_MIN_SUN_VISIBLE = 0.04;
export const CANYON_SWIFTS_MIN_SUN_ELEV = 0.03;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface CanyonSwiftsDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

export interface CanyonSwiftsPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: CanyonSwiftsHeightSampler | null;
  readonly debugOverride?: CanyonSwiftsDebugOverride | null;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class CanyonSwiftsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'canyon-swifts';
  readonly order = CANYON_SWIFTS_PASS_ORDER;

  readonly stats: CanyonSwiftsPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-cliffs',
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
  #heightSampler: CanyonSwiftsHeightSampler = defaultCanyonSwiftsHeightSampler;
  #debugOverride: CanyonSwiftsDebugOverride | null = null;

  readonly #scratch = createCanyonSwiftsScratch();
  readonly #paramsData = new Float32Array(SW_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(SW_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  readonly #uploadedInstances = new Float32Array(
    CANYON_SWIFTS_MAX_INSTANCES * CANYON_SWIFTS_INSTANCE_FLOATS,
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
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'canyon-swifts-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts?: CanyonSwiftsPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultCanyonSwiftsHeightSampler;
    }
    if (opts?.debugOverride !== undefined) {
      this.#debugOverride = opts.debugOverride ?? null;
    }
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: CanyonSwiftsHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultCanyonSwiftsHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: CanyonSwiftsDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
    this.#uploadedParamsValid = false;
    this.#uploadedInstancesCount = -1;

    const layout = device.createBindGroupLayout({
      label: 'canyon-swifts-bgl',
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
      label: 'canyon-swifts-pl',
      bindGroupLayouts: [layout],
    });

    const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'canyon-swifts-wgsl-f16' : 'canyon-swifts-wgsl',
        code: useF16 ? CANYON_SWIFTS_SHADER_F16_WGSL : CANYON_SWIFTS_SHADER_WGSL,
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'canyon-swifts-pipeline',
        layout: pipelineLayout,
        vertex: {
          module,
          entryPoint: 'vsMain',
        },
        fragment: {
          module,
          entryPoint: 'fsMain',
          targets: [
            {
              format: SCENE_COLOR_FORMAT,
              blend: {
                // Premultiplied alpha composite onto scene color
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
        primitive: {
          topology: 'triangle-list',
          cullMode: 'none',
        },
        depthStencil: {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'greater-equal',
        },
      };
      if (typeof device.createRenderPipelineAsync === 'function') {
        return device.createRenderPipelineAsync(desc).catch((err) => {
          if (typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(desc);
          }
          throw err;
        });
      }
      return device.createRenderPipeline(desc);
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

    const instanceBuffer = device.createBuffer({
      label: 'canyon-swifts-instances',
      size: CANYON_SWIFTS_MAX_INSTANCES * CANYON_SWIFTS_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: 'canyon-swifts-params',
      size: SW_PARAMS_BYTES,
      usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
    });

    if (this.#destroyed || token !== this.#initToken) {
      try {
        instanceBuffer.destroy();
      } catch {
        // ignore mock teardown errors
      }
      try {
        paramsBuffer.destroy();
      } catch {
        // ignore mock teardown errors
      }
      return;
    }

    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#instanceBuffer = instanceBuffer;
    this.#paramsBuffer = paramsBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usingF16 = usingF16;
    this.stats.lastUsedF16 = usingF16;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastUsedF16 = this.#usingF16;

    const hifiCtx = ctx as HifiFrameContext | undefined;
    const shared = hifiCtx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'zero-viewport';
      return;
    }

    const ring = this.#ring ?? ctx.ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    const staticSkip = canyonSwiftsStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = absS(ctx.view);
    const camU = ctx.view.u;
    const camH = ctx.view.h;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion ? CANYON_SWIFTS_FROZEN_TIME_S : safeTimeS;

    // Resolve local solar illumination before terrain packing so night frames skip with 0 probes/draws.
    let sunVisible = 1;
    let sunDx = 0.36;
    let sunDy = 0.24;
    let sunDz = 0.9;
    if (this.#debugOverride) {
      if (this.#debugOverride.sunVisible !== undefined) {
        sunVisible = clamp01(this.#debugOverride.sunVisible);
      }
      if (this.#debugOverride.sunDirLocal) {
        [sunDx, sunDy, sunDz] = this.#debugOverride.sunDirLocal;
      }
    } else {
      frameLightAtInto(ring, camAbsS, camU, lightTimeS, this.#lightSample, this.#cylinderSources);
      sunVisible = clamp01(this.#lightSample.sunVisible);
      sunDx = this.#lightSample.sunDirLocal[0];
      sunDy = this.#lightSample.sunDirLocal[1];
      sunDz = this.#lightSample.sunDirLocal[2];
    }

    const sLen = Math.hypot(sunDx, sunDy, sunDz);
    if (sLen > 1e-5) {
      sunDx /= sLen;
      sunDy /= sLen;
      sunDz /= sLen;
    }

    if (sunVisible <= CANYON_SWIFTS_MIN_SUN_VISIBLE || sunDz <= CANYON_SWIFTS_MIN_SUN_ELEV) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packCanyonSwiftsInto(
      ring,
      camAbsS,
      camU,
      camH,
      quality,
      this.#enabled,
      this.#scratch,
      this.#heightSampler,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = packed.skipReason;
      return;
    }

    const simTimeS = this.#reducedMotion
      ? CANYON_SWIFTS_FROZEN_TIME_S
      : floorMod(safeTimeS, SW_TIME_WRAP_S);
    const daylight = smoothstep(0.03, 0.28, sunDz) * smoothstep(0.04, 0.25, sunVisible);
    const goldenFactor = (1 - smoothstep(0.05, 0.36, sunDz)) * smoothstep(0.03, 0.14, sunDz);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? Math.max(0, Math.min(64, starRgb?.[0] ?? 1.0)) : 1.0;
    const sg = Number.isFinite(starRgb?.[1])
      ? Math.max(0, Math.min(64, starRgb?.[1] ?? 0.96))
      : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? Math.max(0, Math.min(64, starRgb?.[2] ?? 0.9)) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = CANYON_SWIFTS_HDR_CAP;
    p[3] = daylight;
    p[4] = sunDx;
    p[5] = sunDy;
    p[6] = sunDz;
    p[7] = goldenFactor;
    p[8] = sr;
    p[9] = sg;
    p[10] = sb;
    p[11] = 0;

    let uploadedBytes = 0;

    let paramsDirty = !this.#uploadedParamsValid;
    if (!paramsDirty) {
      for (let i = 0; i < SW_PARAMS_FLOATS; i++) {
        if (this.#uploadedParams[i] !== p[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        p.buffer,
        p.byteOffset,
        SW_PARAMS_BYTES,
      );
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      uploadedBytes += SW_PARAMS_BYTES;
    }

    const floatCount = packed.visibleCount * CANYON_SWIFTS_INSTANCE_FLOATS;
    let instancesDirty = this.#uploadedInstancesCount !== packed.visibleCount;
    if (!instancesDirty) {
      const src = this.#scratch.packed;
      const dst = this.#uploadedInstances;
      for (let i = 0; i < floatCount; i++) {
        if (dst[i] !== src[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const uploadBytes = packed.visibleCount * CANYON_SWIFTS_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.packed.buffer,
        this.#scratch.packed.byteOffset,
        uploadBytes,
      );
      this.#uploadedInstances.set(this.#scratch.packed.subarray(0, floatCount), 0);
      this.#uploadedInstancesCount = packed.visibleCount;
      uploadedBytes += uploadBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'canyon-swifts-bg',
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

    if (canCoalesce && shared?.encoder) {
      applySharedColorViewport(
        shared.encoder,
        hifiCtx?.targets?.internalWidth,
        hifiCtx?.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(this.#pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, packed.visibleCount, 0, 0);
      this.stats.lastCoalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          hifiCtx?.targets?.internalWidth,
          hifiCtx?.targets?.internalHeight,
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
    }

    this.stats.lastVisibleCount = packed.visibleCount;
    this.stats.lastDrawCalls = 1;
    this.stats.lastSkippedReason = 'none';
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    try {
      this.#instanceBuffer?.destroy();
    } catch {
      // ignore teardown errors on mock devices
    }
    try {
      this.#paramsBuffer?.destroy();
    } catch {
      // ignore teardown errors on mock devices
    }
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#ring = null;
    this.#usingF16 = false;
    this.#uploadedParamsValid = false;
    this.#uploadedInstancesCount = -1;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export const createCanyonSwiftsPass: RenderPassFactory = (opts?: CanyonSwiftsPassOptions) =>
  new CanyonSwiftsPass(opts);

export default createCanyonSwiftsPass;
export { CANYON_SWIFTS_CAPS, CANYON_SWIFTS_HDR_CAP, CANYON_SWIFTS_PASS_ORDER, TILE_BASE_M };
