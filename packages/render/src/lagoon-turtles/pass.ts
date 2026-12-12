// Sunlit Turquoise Reef & Atoll Gliding Sea Turtles render pass (`?flags=lagoon-turtles`,
// order 326 = PASS_ORDER.clouds + 16).
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import rawShaderWgsl from './lagoon-turtles.wgsl?raw';
import {
  createLagoonTurtlesScratch,
  defaultLagoonTurtlesHeightSampler,
  LAGOON_TURTLES_FLAG,
  LAGOON_TURTLES_FROZEN_TIME_S,
  LAGOON_TURTLES_HDR_CAP,
  LAGOON_TURTLES_INSTANCE_BYTES,
  LAGOON_TURTLES_INSTANCE_FLOATS,
  LAGOON_TURTLES_MAX_INSTANCES,
  LAGOON_TURTLES_MIN_SUN_ELEV_RAD,
  LAGOON_TURTLES_PASS_ORDER,
  type LagoonTurtlesHeightSampler,
  type LagoonTurtlesPassStats,
  type LagoonTurtlesScratch,
  lagoonTurtlesStaticSkipReason,
  packLagoonTurtlesInto,
  wrapLagoonTurtlesAbsS,
} from './placement.ts';

/** Feature flag auto-discovered by `discoverPasses()` (`?flags=lagoon-turtles`). */
export const flag = LAGOON_TURTLES_FLAG;

/** Params uniform size: `3 × vec4<f32>` = 48 B. */
const LT_PARAMS_FLOATS = 12;
const LT_PARAMS_BYTES = LT_PARAMS_FLOATS * 4;

const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_STORAGE = 0x0080;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_COPY_DST = 0x0008;

/** Composed WGSL (default `f32` precision) with `FrameUniforms` and `cylinderCamRelPos`. */
export const LAGOON_TURTLES_SHADER_WGSL = `${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${rawShaderWgsl}`;

/** Composes the lagoon sea-turtles WGSL with optional `enable f16;` hardware half-precision. */
export function buildLagoonTurtlesShaderWgsl(useF16: boolean): string {
  if (!useF16) return LAGOON_TURTLES_SHADER_WGSL;
  const f16Body = rawShaderWgsl
    .replace('alias ltf16 = f32;', 'alias ltf16 = f16;')
    .replace('alias ltvec2 = vec2<f32>;', 'alias ltvec2 = vec2<f16>;')
    .replace('alias ltvec3 = vec3<f32>;', 'alias ltvec3 = vec3<f16>;')
    .replace('alias ltvec4 = vec4<f32>;', 'alias ltvec4 = vec4<f16>;');
  return `enable f16;\n${FRAME_UNIFORMS_WGSL}\n${CYLINDER_MATH_WGSL}\n${f16Body}`;
}

/** Composed WGSL (`shader-f16` variant exported for unit/browser inspection). */
export const LAGOON_TURTLES_SHADER_F16_WGSL = buildLagoonTurtlesShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

export interface LagoonTurtlesDebugOverride {
  sunVisible?: number;
  sunDirLocal?: readonly [number, number, number];
}

export interface LagoonTurtlesPassOptions {
  /** Injectable bathymetry/terrain height sampler (defaults to `syntheticHeightRaw`). */
  heightSampler?: LagoonTurtlesHeightSampler;
  /** Override `shader-f16` usage (defaults to `device.features.has('shader-f16')`). */
  forceF16?: boolean;
}

function clamp01(v: number): number {
  return v <= 0 ? 0 : Math.min(v, 1);
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * WebGPU render pass for sunlit shallow-reef gliding sea turtles (`?flags=lagoon-turtles`,
 * order 326 = `PASS_ORDER.clouds + 16`). Coalesces into depth-attached `SharedColorPassContext`
 * (`depthWriteEnabled: false`, reversed-Z `greater-equal`) with exact `0`-draw CPU skips and
 * zero per-frame allocations.
 */
export class LagoonTurtlesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'lagoon-turtles';
  readonly order = LAGOON_TURTLES_PASS_ORDER;

  readonly stats: LagoonTurtlesPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'inactive',
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #enabled = true;
  #reducedMotion = false;
  #useF16 = false;
  #destroyed = false;
  #initToken = 0;

  readonly #heightSampler: LagoonTurtlesHeightSampler;
  readonly #forceF16: boolean | undefined;
  readonly #scratch: LagoonTurtlesScratch = createLagoonTurtlesScratch();
  readonly #paramsData = new Float32Array(LT_PARAMS_FLOATS);
  readonly #paramsU32 = new Uint32Array(
    this.#paramsData.buffer,
    this.#paramsData.byteOffset,
    LT_PARAMS_FLOATS,
  );
  readonly #lastUploadedParams = new Uint32Array(LT_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #packedU32 = new Uint32Array(
    this.#scratch.packed.buffer,
    this.#scratch.packed.byteOffset,
    this.#scratch.packed.length,
  );
  readonly #lastUploadedInstances = new Uint32Array(this.#scratch.packed.length);
  #lastUploadedInstanceWords = -1;
  readonly #lightSample = createLightSample();
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: null as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: null as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'lagoon-turtles-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  #debugOverride: LagoonTurtlesDebugOverride | null = null;

  constructor(options: LagoonTurtlesPassOptions = {}) {
    this.#heightSampler = options.heightSampler ?? defaultLagoonTurtlesHeightSampler;
    this.#forceF16 = options.forceF16;
  }

  get useF16(): boolean {
    return this.#useF16;
  }

  get usingF16(): boolean {
    return this.#useF16;
  }

  get enabled(): boolean {
    return this.#enabled;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setDebugOverride(override: LagoonTurtlesDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice): Promise<void> {
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceWords = -1;

    const layout = device.createBindGroupLayout({
      label: 'lagoon-turtles-bgl',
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
      label: 'lagoon-turtles-pl',
      bindGroupLayouts: [layout],
    });

    const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'lagoon-turtles-wgsl-f16' : 'lagoon-turtles-wgsl-f32',
        code: buildLagoonTurtlesShaderWgsl(useF16),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'lagoon-turtles-pipeline',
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
      return typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    };

    const deviceHasF16 =
      typeof device.features?.has === 'function' && device.features.has('shader-f16');
    const wantsF16 = this.#forceF16 !== undefined ? this.#forceF16 && deviceHasF16 : deviceHasF16;
    let usedF16 = wantsF16;
    let pipeline: GPURenderPipeline;
    try {
      pipeline = await compilePipeline(wantsF16);
    } catch (err) {
      if (!wantsF16) throw err;
      if (this.#destroyed || token !== this.#initToken) return;
      usedF16 = false;
      pipeline = await compilePipeline(false);
    }

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    try {
      instanceBuffer = device.createBuffer({
        label: 'lagoon-turtles-instances',
        size: LAGOON_TURTLES_MAX_INSTANCES * LAGOON_TURTLES_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      paramsBuffer = device.createBuffer({
        label: 'lagoon-turtles-params',
        size: LT_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });
      if (this.#destroyed || token !== this.#initToken) {
        safeDestroy(instanceBuffer);
        safeDestroy(paramsBuffer);
        return;
      }
    } catch (err) {
      safeDestroy(instanceBuffer);
      safeDestroy(paramsBuffer);
      throw err;
    }

    safeDestroy(this.#instanceBuffer);
    safeDestroy(this.#paramsBuffer);
    this.#useF16 = usedF16;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#instanceBuffer = instanceBuffer;
    this.#paramsBuffer = paramsBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceWords = -1;
    this.stats.lastUploadedBytes = 0;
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
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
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
    const staticSkip = lagoonTurtlesStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = wrapLagoonTurtlesAbsS(ctx.view.ts0, ctx.view.s, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    // Daytime solar gate before bathymetry probing: sunElevRad < 0.08 rad -> exact 0 draws / 0 probes.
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
    if (sunElevRad < LAGOON_TURTLES_MIN_SUN_ELEV_RAD || sunVisible <= 0.02) {
      this.stats.lastSkippedReason = 'night';
      return;
    }

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packLagoonTurtlesInto(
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

    const daylight =
      smoothstep(LAGOON_TURTLES_MIN_SUN_ELEV_RAD, 0.32, sunElevRad) *
      smoothstep(0.02, 0.28, sunVisible);
    const simTimeS = this.#reducedMotion ? LAGOON_TURTLES_FROZEN_TIME_S : floorMod(safeTimeS, 3600);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = LAGOON_TURTLES_HDR_CAP;
    p[3] = Math.max(0.18, daylight);
    p[4] = sunDx;
    p[5] = sunDy;
    p[6] = sunDz;
    p[7] = simTimeS;
    p[8] = sr;
    p[9] = sg;
    p[10] = sb;
    p[11] = 0;

    // Upload only changed params uniform / packed visible instances (bit-exact dedup).
    let uploadedBytes = 0;
    let paramsDirty = !this.#hasUploadedParams;
    if (!paramsDirty) {
      for (let i = 0; i < LT_PARAMS_FLOATS; i++) {
        if (this.#paramsU32[i] !== this.#lastUploadedParams[i]) {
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
        LT_PARAMS_BYTES,
      );
      for (let i = 0; i < LT_PARAMS_FLOATS; i++) {
        this.#lastUploadedParams[i] = this.#paramsU32[i] ?? 0;
      }
      this.#hasUploadedParams = true;
      uploadedBytes += LT_PARAMS_BYTES;
    }

    const instanceWords = packed.visibleCount * LAGOON_TURTLES_INSTANCE_FLOATS;
    let instancesDirty = instanceWords !== this.#lastUploadedInstanceWords;
    if (!instancesDirty) {
      for (let i = 0; i < instanceWords; i++) {
        if (this.#packedU32[i] !== this.#lastUploadedInstances[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const uploadBytes = packed.visibleCount * LAGOON_TURTLES_INSTANCE_BYTES;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.packed.buffer,
        this.#scratch.packed.byteOffset,
        uploadBytes,
      );
      for (let i = 0; i < instanceWords; i++) {
        this.#lastUploadedInstances[i] = this.#packedU32[i] ?? 0;
      }
      this.#lastUploadedInstanceWords = instanceWords;
      uploadedBytes += uploadBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'lagoon-turtles-bg',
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
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      try {
        const passEnc = ctx.encoder.beginRenderPass(this.#passDesc);
        try {
          applySharedColorViewport(
            passEnc,
            hifiCtx.targets?.internalWidth,
            hifiCtx.targets?.internalHeight,
            ctx.width,
            ctx.height,
          );
          passEnc.setPipeline(this.#pipeline);
          passEnc.setBindGroup(0, this.#bindGroup);
          passEnc.draw(6, packed.visibleCount, 0, 0);
        } finally {
          passEnc.end();
        }
      } finally {
        this.#colorAttachment.view = null as unknown as GPUTextureView;
        this.#depthAttachment.view = null as unknown as GPUTextureView;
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
    this.#useF16 = false;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceWords = -1;
    safeDestroy(this.#instanceBuffer);
    safeDestroy(this.#paramsBuffer);
    this.#instanceBuffer = null;
    this.#paramsBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#device = null;
    this.#colorAttachment.view = null as unknown as GPUTextureView;
    this.#depthAttachment.view = null as unknown as GPUTextureView;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
    this.#scratch.recordCount = 0;
    this.stats.lastUploadedBytes = 0;
  }
}

export default function createLagoonTurtlesPass(
  options?: LagoonTurtlesPassOptions,
): LagoonTurtlesPass {
  return new LagoonTurtlesPass(options);
}
