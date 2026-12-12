// Auto-discovered dynamic-soaring pelagic albatross pass
// (`?flags=ocean-albatross`, order 393 = PASS_ORDER.clouds + 83).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, night (`sunElevRad < 0.08`), arid-biome (`desert-dunes-v1`,
// `salt-flats-v1`, `mesa-buttes-v1`, `volcanic-caldera-v1`, or `luminositySun < 0.25`),
// airless (`<= 0.02`), wrecked, high-altitude (`AGL > 320 m`), no-ocean, or zero-viewport,
// strict O'Neill Option B glass window-strip exclusion (`±glideSpanM`), zero per-frame heap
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
import oceanAlbatrossBodyWgsl from './ocean-albatross.wgsl?raw';
import {
  createOceanAlbatrossScratch,
  defaultOceanAlbatrossHeightSampler,
  OCEAN_ALBATROSS_CAPS,
  OCEAN_ALBATROSS_FLAG,
  OCEAN_ALBATROSS_FROZEN_TIME_S,
  OCEAN_ALBATROSS_HDR_CAP,
  OCEAN_ALBATROSS_INSTANCE_BYTES,
  OCEAN_ALBATROSS_INSTANCE_FLOATS,
  OCEAN_ALBATROSS_MAX_INSTANCES,
  OCEAN_ALBATROSS_PASS_ORDER,
  type OceanAlbatrossHeightSampler,
  type OceanAlbatrossPassStats,
  oceanAlbatrossStaticSkipReason,
  packOceanAlbatrossInto,
} from './placement.ts';

/** Feature flag gating dynamic-soaring pelagic albatross. */
export const flag = OCEAN_ALBATROSS_FLAG;

export { OCEAN_ALBATROSS_HDR_CAP, OCEAN_ALBATROSS_PASS_ORDER };

const OA_F32_ALIASES = [
  'alias oaf16 = f32;',
  'alias oavec2 = vec2<f32>;',
  'alias oavec3 = vec3<f32>;',
  'alias oavec4 = vec4<f32>;',
].join('\n');

const OA_F16_ALIASES = [
  'enable f16;',
  'alias oaf16 = f16;',
  'alias oavec2 = vec2<f16>;',
  'alias oavec3 = vec3<f16>;',
  'alias oavec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `OceanAlbatrossPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildOceanAlbatrossShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? OA_F16_ALIASES : OA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    oceanAlbatrossBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const OCEAN_ALBATROSS_SHADER_WGSL = buildOceanAlbatrossShaderWgsl(false);

/** Prebuilt `shader-f16` composed WGSL shader source (zero string allocation on init). */
export const OCEAN_ALBATROSS_SHADER_F16_WGSL = buildOceanAlbatrossShaderWgsl(true);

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

const OA_PARAMS_FLOATS = 12;
const OA_PARAMS_BYTES = OA_PARAMS_FLOATS * 4;
/** Minimum sun visibility / elevation (`0.08 rad`) for daytime pelagic dynamic-soaring. */
export const OCEAN_ALBATROSS_MIN_SUN_VISIBLE = 0.06;
export const OCEAN_ALBATROSS_MIN_SUN_ELEV_RAD = 0.08;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface OceanAlbatrossPassOptions {
  readonly enabled?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: OceanAlbatrossHeightSampler | null;
}

export interface OceanAlbatrossDebugOverride {
  readonly sunVisible?: number;
  readonly sunDirLocal?: readonly [number, number, number];
}

function clamp01(v: number): number {
  return Math.min(1, Math.max(0, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

export class OceanAlbatrossPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'ocean-albatross';
  readonly order = OCEAN_ALBATROSS_PASS_ORDER;

  readonly stats: OceanAlbatrossPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-ocean',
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
  #heightSampler: OceanAlbatrossHeightSampler = defaultOceanAlbatrossHeightSampler;
  #debugOverride: OceanAlbatrossDebugOverride | null = null;

  readonly #scratch = createOceanAlbatrossScratch();
  readonly #paramsData = new Float32Array(OA_PARAMS_FLOATS);
  readonly #uploadedParams = new Float32Array(OA_PARAMS_FLOATS);
  readonly #uploadedInstances = new Float32Array(
    OCEAN_ALBATROSS_MAX_INSTANCES * OCEAN_ALBATROSS_INSTANCE_FLOATS,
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
    label: 'ocean-albatross-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  constructor(opts?: OceanAlbatrossPassOptions) {
    if (opts?.enabled !== undefined) this.#enabled = Boolean(opts.enabled);
    if (opts?.reducedMotion !== undefined) this.#reducedMotion = Boolean(opts.reducedMotion);
    if (opts?.heightSampler !== undefined) {
      this.#heightSampler = opts.heightSampler ?? defaultOceanAlbatrossHeightSampler;
    }
    this.#uploadedParams.fill(Number.NaN);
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

  setHeightSampler(sampler: OceanAlbatrossHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultOceanAlbatrossHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: OceanAlbatrossDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;

    try {
      const useF16 = deviceHasShaderF16(device);
      const module = device.createShaderModule({
        label: 'ocean-albatross-wgsl',
        code: useF16 ? OCEAN_ALBATROSS_SHADER_F16_WGSL : OCEAN_ALBATROSS_SHADER_WGSL,
      });

      const layout = device.createBindGroupLayout({
        label: 'ocean-albatross-bgl',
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
        label: 'ocean-albatross-pl',
        bindGroupLayouts: [layout],
      });

      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'ocean-albatross-pipeline',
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

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device
              .createRenderPipelineAsync(pipelineDesc)
              .catch(() => device.createRenderPipeline(pipelineDesc))
          : device.createRenderPipeline(pipelineDesc);

      if (this.#destroyed || token !== this.#initToken) {
        return;
      }

      instanceBuffer = device.createBuffer({
        label: 'ocean-albatross-instances',
        size: OCEAN_ALBATROSS_MAX_INSTANCES * OCEAN_ALBATROSS_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      paramsBuffer = device.createBuffer({
        label: 'ocean-albatross-params',
        size: OA_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#usingF16 = useF16;
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#uploadedCount = -1;
      this.#uploadedParams.fill(Number.NaN);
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
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;

    const hifiCtx = ctx as HifiFrameContext;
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

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width <= 0 ||
      ctx.height <= 0
    ) {
      this.stats.lastSkippedReason = 'zero-viewport';
      return;
    }

    const ring = this.#ring ?? ctx.ring;
    if (!ring) {
      this.stats.lastSkippedReason = 'inactive';
      return;
    }
    const staticSkip = oceanAlbatrossStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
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

    // Resolve local sunlight before ocean probes so night frames skip with 0 probes/draws.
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
      frameLightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample, this.#cylinderSources);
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
      sunVisible <= OCEAN_ALBATROSS_MIN_SUN_VISIBLE ||
      sunElevRad < OCEAN_ALBATROSS_MIN_SUN_ELEV_RAD
    ) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packOceanAlbatrossInto(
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
      ? OCEAN_ALBATROSS_FROZEN_TIME_S
      : floorMod(safeTimeS, 8192);
    const daylight = smoothstep(0.08, 0.32, sunElevRad) * smoothstep(0.06, 0.28, sunVisible);
    const goldenFactor =
      (1 - smoothstep(0.1, 0.4, sunElevRad)) * smoothstep(0.08, 0.16, sunElevRad);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p = this.#paramsData;
    p[0] = Math.fround(simTimeS);
    p[1] = Math.fround(sunVisible);
    p[2] = Math.fround(OCEAN_ALBATROSS_HDR_CAP);
    p[3] = Math.fround(daylight);
    p[4] = Math.fround(sunDx);
    p[5] = Math.fround(sunDy);
    p[6] = Math.fround(sunDz);
    p[7] = Math.fround(goldenFactor);
    p[8] = Math.fround(sr);
    p[9] = Math.fround(sg);
    p[10] = Math.fround(sb);
    p[11] = 0;

    let uploadedBytes = 0;
    let paramsChanged = false;
    for (let i = 0; i < OA_PARAMS_FLOATS; i++) {
      if (p[i] !== this.#uploadedParams[i]) {
        paramsChanged = true;
        break;
      }
    }
    if (paramsChanged) {
      for (let i = 0; i < OA_PARAMS_FLOATS; i++) {
        this.#uploadedParams[i] = p[i] ?? 0;
      }
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        p.buffer,
        p.byteOffset,
        OA_PARAMS_BYTES,
      );
      uploadedBytes += OA_PARAMS_BYTES;
    }

    const floatCount = packed.visibleCount * OCEAN_ALBATROSS_INSTANCE_FLOATS;
    const src = this.#scratch.packed;
    const dst = this.#uploadedInstances;
    let instancesChanged = packed.visibleCount !== this.#uploadedCount;
    if (!instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        if (src[i] !== dst[i]) {
          instancesChanged = true;
          break;
        }
      }
    }
    if (instancesChanged) {
      for (let i = 0; i < floatCount; i++) {
        dst[i] = src[i] ?? 0;
      }
      this.#uploadedCount = packed.visibleCount;
      const uploadBytes = packed.visibleCount * OCEAN_ALBATROSS_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        src.buffer,
        src.byteOffset,
        uploadBytes,
      );
      uploadedBytes += uploadBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'ocean-albatross-bg',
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
    } else {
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
    }

    this.stats.lastVisibleCount = packed.visibleCount;
    this.stats.lastDrawCalls = 1;
    this.stats.lastSkippedReason = 'none';
    this.stats.lastUsedF16 = this.#usingF16;
    this.stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#destroyed = true;
    this.#initToken++;
    this.#usingF16 = false;
    this.#uploadedCount = -1;
    this.#uploadedParams.fill(Number.NaN);
    try {
      this.#instanceBuffer?.destroy();
    } catch {}
    try {
      this.#paramsBuffer?.destroy();
    } catch {}
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#layout = null;
    this.#ring = null;
    this.#device = null;
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
    this.stats.lastUsedF16 = false;
    this.stats.lastUploadedBytes = 0;
  }
}

export function createOceanAlbatrossPass(opts?: OceanAlbatrossPassOptions): OceanAlbatrossPass {
  return new OceanAlbatrossPass(opts);
}

const factory: RenderPassFactory = () => createOceanAlbatrossPass();

export default factory;
export { OCEAN_ALBATROSS_CAPS, TILE_BASE_M };
