// Auto-discovered translucent shallow-lagoon moon-jellyfish blooms pass
// (`?flags=reef-jellyfish`, order 397 = PASS_ORDER.clouds + 87).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, active both day (pale lavender-ivory)
// and dusk/night (soft cyan-violet bioluminescence), strict `0`-draw / `0`-`writeBuffer`
// fast-skips on inactive, arid-biome (`desert-dunes-v1`, `salt-flats-v1`, `mesa-buttes-v1`,
// `volcanic-caldera-v1`), wrecked, high-altitude (`AGL > 140 m`), no-shallows, or zero-viewport,
// strict O'Neill Option B glass window-strip exclusion (`±driftSpanM`), zero per-frame heap
// allocations, and exact `0`-px `prefers-reduced-motion` freeze.
import {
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
  createReefJellyfishScratch,
  defaultReefJellyfishHeightSampler,
  packReefJellyfishInto,
  REEF_JELLYFISH_CAPS,
  REEF_JELLYFISH_FLAG,
  REEF_JELLYFISH_FROZEN_TIME_S,
  REEF_JELLYFISH_INSTANCE_BYTES,
  REEF_JELLYFISH_INSTANCE_FLOATS,
  REEF_JELLYFISH_MAX_INSTANCES,
  REEF_JELLYFISH_PASS_ORDER,
  type ReefJellyfishHeightSampler,
  type ReefJellyfishPassStats,
  reefJellyfishStaticSkipReason,
  wrapReefJellyfishAbsS,
} from './placement.ts';
import reefJellyfishBodyWgsl from './reef-jellyfish.wgsl?raw';

/** Feature flag gating translucent shallow-lagoon moon-jellyfish blooms. */
export const flag = REEF_JELLYFISH_FLAG;

const RJ_F32_ALIASES = [
  'alias rjf16 = f32;',
  'alias rjvec2 = vec2<f32>;',
  'alias rjvec3 = vec3<f32>;',
  'alias rjvec4 = vec4<f32>;',
].join('\n');

const RJ_F16_ALIASES = [
  'enable f16;',
  'alias rjf16 = f16;',
  'alias rjvec2 = vec2<f16>;',
  'alias rjvec3 = vec3<f16>;',
  'alias rjvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `ReefJellyfishPass`, enabling `shader-f16` packed varyings when supported
 * by the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildReefJellyfishShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RJ_F16_ALIASES : RJ_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    reefJellyfishBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const REEF_JELLYFISH_SHADER_WGSL = buildReefJellyfishShaderWgsl(false);

/** Full composed WGSL shader source (`shader-f16` variant exported for unit/browser inspection). */
export const REEF_JELLYFISH_SHADER_F16_WGSL = buildReefJellyfishShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

const RJ_PARAMS_FLOATS = 12;
const RJ_PARAMS_BYTES = RJ_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.44`). */
export const REEF_JELLYFISH_HDR_CAP = 0.44;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface ReefJellyfishDebugOverride {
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

export class ReefJellyfishPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'reef-jellyfish';
  readonly order = REEF_JELLYFISH_PASS_ORDER;

  readonly stats: ReefJellyfishPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-shallows',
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
  #heightSampler: ReefJellyfishHeightSampler = defaultReefJellyfishHeightSampler;
  #debugOverride: ReefJellyfishDebugOverride | null = null;

  readonly #scratch = createReefJellyfishScratch();
  readonly #paramsData = new Float32Array(RJ_PARAMS_FLOATS);
  readonly #paramsU32 = new Uint32Array(
    this.#paramsData.buffer,
    this.#paramsData.byteOffset,
    RJ_PARAMS_FLOATS,
  );
  readonly #lastUploadedParams = new Uint32Array(RJ_PARAMS_FLOATS);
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
    label: 'reef-jellyfish-standalone',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: ReefJellyfishHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultReefJellyfishHeightSampler;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
  }

  setDebugOverride(override: ReefJellyfishDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#device = device;
    this.#ring = ring;
    this.#scratch.cacheValid = false;
    this.#scratch.cacheCamGroundValid = false;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceWords = -1;

    const layout = device.createBindGroupLayout({
      label: 'reef-jellyfish-bgl',
      entries: [
        {
          binding: 0,
          visibility: SHADER_STAGE_VERTEX,
          buffer: { type: 'uniform' },
        },
        {
          binding: 1,
          visibility: SHADER_STAGE_VERTEX,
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
      label: 'reef-jellyfish-pl',
      bindGroupLayouts: [layout],
    });

    const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: useF16 ? 'reef-jellyfish-wgsl-f16' : 'reef-jellyfish-wgsl',
        code: buildReefJellyfishShaderWgsl(useF16),
      });
      const pipelineDesc: GPURenderPipelineDescriptor = {
        label: 'reef-jellyfish-pipeline',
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
      return typeof device.createRenderPipelineAsync === 'function'
        ? await device.createRenderPipelineAsync(pipelineDesc)
        : device.createRenderPipeline(pipelineDesc);
    };

    const wantsF16 = device.features?.has('shader-f16') === true;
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
        label: 'reef-jellyfish-instances',
        size: REEF_JELLYFISH_MAX_INSTANCES * REEF_JELLYFISH_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
      paramsBuffer = device.createBuffer({
        label: 'reef-jellyfish-params',
        size: RJ_PARAMS_BYTES,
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
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#instanceBuffer = instanceBuffer;
    this.#paramsBuffer = paramsBuffer;
    this.#usingF16 = usedF16;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceWords = -1;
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
    const staticSkip = reefJellyfishStaticSkipReason(ring, this.#enabled);
    if (staticSkip !== 'none') {
      this.stats.lastSkippedReason = staticSkip;
      return;
    }

    const camAbsS = wrapReefJellyfishAbsS(ctx.view.ts0, ctx.view.s, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    const quality: 'low' | 'high' = ctx.quality === 'low' ? 'low' : 'high';
    const packed = packReefJellyfishInto(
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

    // Resolve sun illumination for smooth daytime opalescence <-> dusk/night bioluminescence shift.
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
    const daylight = smoothstep(-0.04, 0.26, sunElevRad) * smoothstep(0.05, 0.3, sunVisible);
    const biolumFactor = clamp01(1.0 - daylight);
    const simTimeS = this.#reducedMotion ? REEF_JELLYFISH_FROZEN_TIME_S : floorMod(safeTimeS, 3600);

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const p = this.#paramsData;
    p[0] = simTimeS;
    p[1] = sunVisible;
    p[2] = REEF_JELLYFISH_HDR_CAP;
    p[3] = daylight;
    p[4] = sunDx;
    p[5] = sunDy;
    p[6] = sunDz;
    p[7] = biolumFactor;
    p[8] = sr;
    p[9] = sg;
    p[10] = sb;
    p[11] = 0;

    // Upload only changed params uniform / packed visible instances (bit-exact dedup).
    let uploadedBytes = 0;
    let paramsDirty = !this.#hasUploadedParams;
    if (!paramsDirty) {
      for (let i = 0; i < RJ_PARAMS_FLOATS; i++) {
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
        RJ_PARAMS_BYTES,
      );
      for (let i = 0; i < RJ_PARAMS_FLOATS; i++) {
        this.#lastUploadedParams[i] = this.#paramsU32[i] ?? 0;
      }
      this.#hasUploadedParams = true;
      uploadedBytes += RJ_PARAMS_BYTES;
    }

    const instanceWords = packed.visibleCount * REEF_JELLYFISH_INSTANCE_FLOATS;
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
      const uploadBytes = packed.visibleCount * REEF_JELLYFISH_INSTANCE_BYTES;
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
        label: 'reef-jellyfish-bg',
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
        const pass = ctx.encoder.beginRenderPass(this.#passDesc);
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
    this.#usingF16 = false;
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
    this.stats.lastUploadedBytes = 0;
  }
}

const createReefJellyfishPass: RenderPassFactory = () => new ReefJellyfishPass();

export default createReefJellyfishPass;
export { REEF_JELLYFISH_CAPS, TILE_BASE_M };
