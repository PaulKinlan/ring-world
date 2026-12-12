// Auto-discovered sunlit wetland & riverbank iridescent dragonfly darters pass
// (`?flags=river-dragonflies`, order 386 = PASS_ORDER.clouds + 76).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night (`sunElevRad < 0.08`), barren-biome (`glacial-icecap-v1`,
// `desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, or
// `luminositySun < 0.25`), airless (`<= 0.02`), wrecked, high-altitude (`AGL > 38 m`),
// no-riverbanks, or zero-viewport, strict O'Neill Option B glass window-strip exclusion,
// zero per-frame heap allocations, and exact `0`-px `prefers-reduced-motion` freeze.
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
  createRiverDragonfliesScratch,
  defaultRiverDragonfliesHeightSampler,
  packRiverDragonfliesInto,
  RIVER_DRAGONFLIES_CAPS,
  RIVER_DRAGONFLIES_FLAG,
  RIVER_DRAGONFLIES_FROZEN_TIME_S,
  RIVER_DRAGONFLIES_HDR_CAP,
  RIVER_DRAGONFLIES_INSTANCE_BYTES,
  RIVER_DRAGONFLIES_INSTANCE_FLOATS,
  RIVER_DRAGONFLIES_MAX_INSTANCES,
  RIVER_DRAGONFLIES_PASS_ORDER,
  type RiverDragonfliesHeightSampler,
  type RiverDragonfliesPassStats,
  riverDragonfliesStaticSkipReason,
} from './placement.ts';
import riverDragonfliesBodyWgsl from './river-dragonflies.wgsl?raw';

/** Feature flag gating sunlit wetland & riverbank iridescent dragonfly darters. */
export const flag = RIVER_DRAGONFLIES_FLAG;

const RD_F32_ALIASES = [
  'alias rdf16 = f32;',
  'alias rdvec2 = vec2<f32>;',
  'alias rdvec3 = vec3<f32>;',
  'alias rdvec4 = vec4<f32>;',
].join('\n');

const RD_F16_ALIASES = [
  'enable f16;',
  'alias rdf16 = f16;',
  'alias rdvec2 = vec2<f16>;',
  'alias rdvec3 = vec3<f16>;',
  'alias rdvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `RiverDragonfliesPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildRiverDragonfliesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RD_F16_ALIASES : RD_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    riverDragonfliesBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const RIVER_DRAGONFLIES_SHADER_WGSL = buildRiverDragonfliesShaderWgsl(false);

/** Prebuilt `shader-f16` WGSL shader source exported for unit/browser inspection. */
export const RIVER_DRAGONFLIES_SHADER_F16_WGSL = buildRiverDragonfliesShaderWgsl(true);

/** Returns true when `device` advertises `shader-f16` support without throwing on mocks. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
  }
}

const RD_PARAMS_FLOATS = 12;
const RD_PARAMS_BYTES = RD_PARAMS_FLOATS * 4;
const RD_TIME_WRAP_S = 8192;
/** Minimum sun visibility / elevation (`0.08 rad`) for sunlit daytime dragonfly darters. */
export const RIVER_DRAGONFLIES_MIN_SUN_VISIBLE = 0.06;
export const RIVER_DRAGONFLIES_MIN_SUN_ELEV_RAD = 0.08;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface RiverDragonfliesDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

export interface RiverDragonfliesPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: RiverDragonfliesHeightSampler | null;
  readonly debugOverride?: RiverDragonfliesDebugOverride | null;
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class RiverDragonfliesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'river-dragonflies';
  readonly order = RIVER_DRAGONFLIES_PASS_ORDER;

  readonly stats: RiverDragonfliesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-riverbanks',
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
  #heightSampler: RiverDragonfliesHeightSampler = defaultRiverDragonfliesHeightSampler;
  #debugOverride: RiverDragonfliesDebugOverride | null = null;

  readonly #scratch = createRiverDragonfliesScratch();
  readonly #paramsData = new Float32Array(RD_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(RD_PARAMS_FLOATS);
  #uploadedParamsValid = false;
  readonly #uploadedInstances = new Float32Array(
    RIVER_DRAGONFLIES_MAX_INSTANCES * RIVER_DRAGONFLIES_INSTANCE_FLOATS,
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
    label: 'river-dragonflies-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts?: RiverDragonfliesPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultRiverDragonfliesHeightSampler;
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

  setHeightSampler(sampler: RiverDragonfliesHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultRiverDragonfliesHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: RiverDragonfliesDebugOverride | null): void {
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
      label: 'river-dragonflies-bgl',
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
      label: 'river-dragonflies-pl',
      bindGroupLayouts: [layout],
    });

    const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'river-dragonflies-wgsl-f16' : 'river-dragonflies-wgsl',
        code: useF16 ? RIVER_DRAGONFLIES_SHADER_F16_WGSL : RIVER_DRAGONFLIES_SHADER_WGSL,
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'river-dragonflies-pipeline',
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
      label: 'river-dragonflies-instances',
      size: RIVER_DRAGONFLIES_MAX_INSTANCES * RIVER_DRAGONFLIES_INSTANCE_BYTES,
      usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
    });
    const paramsBuffer = device.createBuffer({
      label: 'river-dragonflies-params',
      size: RD_PARAMS_BYTES,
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

    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !ctx?.view ||
      !ctx.frameUniforms
    ) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }

    if (ctx.width <= 0 || ctx.height <= 0) {
      this.stats.lastSkippedReason = 'zero-viewport';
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

    const ring = this.#ring ?? ctx.ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    const staticSkip = riverDragonfliesStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = absS(ctx.view);
    const camU = ctx.view.u;
    const camH = ctx.view.h;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const lightTimeS = this.#reducedMotion ? RIVER_DRAGONFLIES_FROZEN_TIME_S : safeTimeS;

    // Resolve local sunlight before terrain probes so night / pre-dawn frames skip with 0 probes/draws.
    let sunVisible = 1;
    let sunDx = 0.34;
    let sunDy = 0.22;
    let sunDz = 0.91;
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

    const sunElevRad = Math.asin(Math.max(-1, Math.min(1, sunDz)));
    if (
      sunVisible <= RIVER_DRAGONFLIES_MIN_SUN_VISIBLE ||
      sunElevRad < RIVER_DRAGONFLIES_MIN_SUN_ELEV_RAD
    ) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packRiverDragonfliesInto(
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
      ? RIVER_DRAGONFLIES_FROZEN_TIME_S
      : floorMod(safeTimeS, RD_TIME_WRAP_S);
    const daylight = smoothstep(0.08, 0.32, sunElevRad) * smoothstep(0.06, 0.28, sunVisible);
    const goldenFactor =
      (1 - smoothstep(0.1, 0.4, sunElevRad)) * smoothstep(0.08, 0.16, sunElevRad);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? Math.max(0, Math.min(64, starRgb?.[0] ?? 1.0)) : 1.0;
    const sg = Number.isFinite(starRgb?.[1])
      ? Math.max(0, Math.min(64, starRgb?.[1] ?? 0.96))
      : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? Math.max(0, Math.min(64, starRgb?.[2] ?? 0.9)) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = RIVER_DRAGONFLIES_HDR_CAP;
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

    // Deduplicate 48 B params uniform upload across steady-state / reducedMotion frames.
    let paramsDirty = !this.#uploadedParamsValid;
    if (!paramsDirty) {
      for (let i = 0; i < RD_PARAMS_FLOATS; i++) {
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
        RD_PARAMS_BYTES,
      );
      this.#uploadedParams.set(p);
      this.#uploadedParamsValid = true;
      uploadedBytes += RD_PARAMS_BYTES;
    }

    // Deduplicate packed instance buffer upload when camera & visible records are unchanged.
    const floatCount = packed.visibleCount * RIVER_DRAGONFLIES_INSTANCE_FLOATS;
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
      const uploadBytes = packed.visibleCount * RIVER_DRAGONFLIES_INSTANCE_BYTES;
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
        label: 'river-dragonflies-bg',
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
        hifiCtx.targets?.internalWidth,
        hifiCtx.targets?.internalHeight,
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
        try {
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
          pass.end();
        }
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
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

export const createRiverDragonfliesPass: RenderPassFactory = (opts?: RiverDragonfliesPassOptions) =>
  new RiverDragonfliesPass(opts);

export default createRiverDragonfliesPass;
export {
  RIVER_DRAGONFLIES_CAPS,
  RIVER_DRAGONFLIES_HDR_CAP,
  RIVER_DRAGONFLIES_PASS_ORDER,
  TILE_BASE_M,
};
