// Auto-discovered wind-whipped coastal sea-cliff spray & surf spindrift plumes pass
// (`?flags=cliff-spray`, order 365 = PASS_ORDER.clouds + 55).
// Coalesces directly into depth-attached `ctx.sharedColorPass` with HiFi-TAA-safe
// `applySharedColorViewport`, reversed-Z `depthCompare: 'greater-equal'` (`depthWriteEnabled: false`,
// never sampling writable depth), `shader-f16` + `f32`, strict `0`-draw fast-skips on inactive,
// airless (`<= 0.02`), wrecked, high-altitude (`> 1400 m`), non-cliff terrain, or O'Neill Option B
// glass window strips, zero per-frame heap allocations, and exact `0`-px `prefers-reduced-motion` freeze.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RenderPassFactory,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL } from '../wgsl/cylinder.ts';
import { composeWgsl } from '../wgsl/index.ts';
import cliffSprayBodyWgsl from './cliff-spray.wgsl?raw';
import {
  CLIFF_SPRAY_CAPS,
  CLIFF_SPRAY_FLAG,
  CLIFF_SPRAY_FROZEN_TIME_S,
  CLIFF_SPRAY_INSTANCE_BYTES,
  CLIFF_SPRAY_INSTANCE_FLOATS,
  CLIFF_SPRAY_MAX_INSTANCES,
  CLIFF_SPRAY_PASS_ORDER,
  type CliffSprayHeightSampler,
  type CliffSprayPassStats,
  cliffSpraySkipReason,
  createCliffSprayScratch,
  defaultCliffSprayHeightSampler,
  packCliffSprayInto,
  wrapCliffSprayAbsS,
} from './placement.ts';

/** Feature flag gating wind-whipped coastal sea-cliff spray & surf spindrift plumes. */
export const flag = CLIFF_SPRAY_FLAG;

const CS_F32_ALIASES = [
  'alias csf16 = f32;',
  'alias csvec2 = vec2<f32>;',
  'alias csvec3 = vec3<f32>;',
  'alias csvec4 = vec4<f32>;',
].join('\n');

const CS_F16_ALIASES = [
  'enable f16;',
  'alias csf16 = f16;',
  'alias csvec2 = vec2<f16>;',
  'alias csvec3 = vec3<f16>;',
  'alias csvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `CliffSprayPass`, enabling `shader-f16` packed varyings when supported by
 * the adapter (`f32` fallback for SwiftShader / non-f16).
 */
export function buildCliffSprayShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CS_F16_ALIASES : CS_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    cliffSprayBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/browser inspection). */
export const CLIFF_SPRAY_SHADER_WGSL = buildCliffSprayShaderWgsl(false);
export const CLIFF_SPRAY_SHADER_F16_WGSL = buildCliffSprayShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

const CS_PARAMS_FLOATS = 12;
const CS_PARAMS_BYTES = CS_PARAMS_FLOATS * 4;
/** WCAG-calm HDR per-channel ceiling (`<= 0.36`). */
export const CLIFF_SPRAY_HDR_CAP = 0.36;

// Numeric WebGPU bitflag constants so Node mock-device tests need no WebGPU globals.
const SHADER_STAGE_VERTEX = 0x1;
const SHADER_STAGE_FRAGMENT = 0x2;
const BUFFER_USAGE_COPY_DST = 0x0008;
const BUFFER_USAGE_UNIFORM = 0x0040;
const BUFFER_USAGE_STORAGE = 0x0080;

export interface CliffSprayDebugOverride {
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

export class CliffSprayPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'cliff-spray';
  readonly order = CLIFF_SPRAY_PASS_ORDER;

  readonly stats: CliffSprayPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastUploadedBytes: 0,
    lastCoalesced: false,
    lastCacheHit: false,
    lastSkippedReason: 'no-sea-cliffs',
    lastBindGroupRebuilds: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #usedF16 = false;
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
  #heightSampler: CliffSprayHeightSampler = defaultCliffSprayHeightSampler;
  #debugOverride: CliffSprayDebugOverride | null = null;

  readonly #scratch = createCliffSprayScratch();
  readonly #paramsData = new Float32Array(CS_PARAMS_FLOATS);
  readonly #paramsU32 = new Uint32Array(
    this.#paramsData.buffer,
    this.#paramsData.byteOffset,
    this.#paramsData.length,
  );
  readonly #lastParamsU32 = new Uint32Array(CS_PARAMS_FLOATS);
  #hasUploadedParams = false;
  readonly #instancesU32 = new Uint32Array(
    this.#scratch.packed.buffer,
    this.#scratch.packed.byteOffset,
    this.#scratch.packed.length,
  );
  readonly #lastInstancesU32 = new Uint32Array(this.#scratch.packed.length);
  #lastUploadedInstanceCount = -1;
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
    label: 'cliff-spray-pass',
    colorAttachments: [this.#colorAttachment],
    depthStencilAttachment: this.#depthAttachment,
  };

  get usingF16(): boolean {
    return this.#usedF16;
  }

  setEnabled(enabled: boolean): void {
    this.#enabled = Boolean(enabled);
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  setHeightSampler(sampler: CliffSprayHeightSampler | null): void {
    this.#heightSampler = sampler ?? defaultCliffSprayHeightSampler;
    this.#scratch.cacheValid = false;
  }

  setDebugOverride(override: CliffSprayDebugOverride | null): void {
    this.#debugOverride = override;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    this.#destroyed = false;
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#scratch.cacheValid = false;

    const layout = device.createBindGroupLayout({
      label: 'cliff-spray-bgl',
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
      label: 'cliff-spray-pl',
      bindGroupLayouts: [layout],
    });

    const compilePipeline = async (wantF16: boolean): Promise<GPURenderPipeline> => {
      const module = device.createShaderModule({
        label: wantF16 ? 'cliff-spray-wgsl-f16' : 'cliff-spray-wgsl-f32',
        code: buildCliffSprayShaderWgsl(wantF16),
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'cliff-spray-pipeline',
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
      if (typeof device.createRenderPipelineAsync === 'function') {
        try {
          return await device.createRenderPipelineAsync(desc);
        } catch (asyncErr) {
          if (typeof device.createRenderPipeline === 'function') {
            return device.createRenderPipeline(desc);
          }
          throw asyncErr;
        }
      }
      return device.createRenderPipeline(desc);
    };

    let activeF16 = Boolean(device.features?.has?.('shader-f16'));
    let pipeline: GPURenderPipeline;
    try {
      pipeline = await compilePipeline(activeF16);
    } catch (err) {
      if (!activeF16 || this.#destroyed || token !== this.#initToken) {
        if (token === this.#initToken) this.destroy();
        throw err;
      }
      activeF16 = false;
      try {
        pipeline = await compilePipeline(false);
      } catch (fallbackErr) {
        if (token === this.#initToken) this.destroy();
        throw fallbackErr;
      }
    }

    if (this.#destroyed || token !== this.#initToken) {
      return;
    }

    let paramsBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      paramsBuffer = device.createBuffer({
        label: 'cliff-spray-params',
        size: CS_PARAMS_BYTES,
        usage: BUFFER_USAGE_UNIFORM | BUFFER_USAGE_COPY_DST,
      });

      instanceBuffer = device.createBuffer({
        label: 'cliff-spray-instances',
        size: CLIFF_SPRAY_MAX_INSTANCES * CLIFF_SPRAY_INSTANCE_BYTES,
        usage: BUFFER_USAGE_STORAGE | BUFFER_USAGE_COPY_DST,
      });
    } catch (err) {
      safeDestroy(paramsBuffer);
      safeDestroy(instanceBuffer);
      if (token === this.#initToken) this.destroy();
      throw err;
    }

    if (this.#destroyed || token !== this.#initToken) {
      safeDestroy(paramsBuffer);
      safeDestroy(instanceBuffer);
      return;
    }

    this.#device = device;
    this.#layout = layout;
    this.#pipeline = pipeline;
    this.#paramsBuffer = paramsBuffer;
    this.#instanceBuffer = instanceBuffer;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#usedF16 = activeF16;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceCount = -1;
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#scratch.cacheValid = false;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;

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

    const camAbsS = wrapCliffSprayAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const safeTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;

    const skip = cliffSpraySkipReason(ring, camH, this.#enabled);
    if (skip !== 'none') {
      this.stats.lastSkippedReason = skip;
      return;
    }

    const maxInstances = ctx.quality === 'low' ? CLIFF_SPRAY_CAPS.low : CLIFF_SPRAY_CAPS.high;
    const packed = packCliffSprayInto(
      ring,
      camAbsS,
      camU,
      maxInstances,
      this.#heightSampler,
      this.#scratch,
    );
    this.stats.lastCacheHit = packed.cacheHit;

    if (packed.visibleCount <= 0) {
      this.stats.lastSkippedReason = 'no-sea-cliffs';
      return;
    }

    let sunVis: number;
    let sx: number;
    let sy: number;
    let sz: number;

    if (
      this.#debugOverride?.sunVisible !== undefined &&
      this.#debugOverride?.sunDirLocal !== undefined
    ) {
      sunVis = clamp01(this.#debugOverride.sunVisible);
      sx = this.#debugOverride.sunDirLocal[0];
      sy = this.#debugOverride.sunDirLocal[1];
      sz = this.#debugOverride.sunDirLocal[2];
    } else {
      frameLightAtInto(ring, camAbsS, camU, safeTimeS, this.#lightSample, this.#cylinderSources);
      sunVis = clamp01(this.#debugOverride?.sunVisible ?? this.#lightSample.sunVisible);
      const sd = this.#debugOverride?.sunDirLocal ?? this.#lightSample.sunDirLocal;
      sx = sd[0];
      sy = sd[1];
      sz = sd[2];
    }
    const slen = Math.hypot(sx, sy, sz);
    if (slen > 1e-5) {
      sx /= slen;
      sy /= slen;
      sz /= slen;
    } else {
      sx = 0.7;
      sy = 0.2;
      sz = 0.68;
    }

    const daylight = clamp01(sunVis * smoothstep(-0.08, 0.26, sz));
    // Golden-hour factor peaks cleanly when the sun is low above the horizon (`sz in [0.02, 0.34]`).
    const goldenHour = sunVis * smoothstep(-0.04, 0.1, sz) * (1.0 - smoothstep(0.18, 0.48, sz));

    const starRgb = ring.star?.colorRGB;
    const sr = Number.isFinite(starRgb?.[0]) ? (starRgb?.[0] ?? 1.0) : 1.0;
    const sg = Number.isFinite(starRgb?.[1]) ? (starRgb?.[1] ?? 0.96) : 0.96;
    const sb = Number.isFinite(starRgb?.[2]) ? (starRgb?.[2] ?? 0.9) : 0.9;

    const wrappedTimeS = floorMod(safeTimeS, 3600);
    const simT = this.#reducedMotion
      ? CLIFF_SPRAY_FROZEN_TIME_S
      : wrappedTimeS === 0
        ? 0
        : wrappedTimeS;

    this.#paramsData[0] = simT;
    this.#paramsData[1] = sunVis;
    this.#paramsData[2] = CLIFF_SPRAY_HDR_CAP;
    this.#paramsData[3] = daylight;

    this.#paramsData[4] = sx;
    this.#paramsData[5] = sy;
    this.#paramsData[6] = sz;
    this.#paramsData[7] = goldenHour;

    this.#paramsData[8] = sr;
    this.#paramsData[9] = sg;
    this.#paramsData[10] = sb;
    this.#paramsData[11] = 0;

    this.stats.lastSkippedReason = 'none';
    this.stats.lastVisibleCount = packed.visibleCount;

    let uploadedBytes = 0;
    let paramsDirty = !this.#hasUploadedParams;
    if (!paramsDirty) {
      for (let i = 0; i < this.#paramsU32.length; i++) {
        if (this.#paramsU32[i] !== this.#lastParamsU32[i]) {
          paramsDirty = true;
          break;
        }
      }
    }
    if (paramsDirty) {
      this.#device.queue.writeBuffer(
        this.#paramsBuffer,
        0,
        this.#paramsData.buffer,
        this.#paramsData.byteOffset,
        CS_PARAMS_BYTES,
      );
      for (let i = 0; i < this.#paramsU32.length; i++) {
        this.#lastParamsU32[i] = this.#paramsU32[i] ?? 0;
      }
      this.#hasUploadedParams = true;
      uploadedBytes += CS_PARAMS_BYTES;
    }

    const instanceFloats = packed.visibleCount * CLIFF_SPRAY_INSTANCE_FLOATS;
    let instancesDirty = this.#lastUploadedInstanceCount !== packed.visibleCount;
    if (!instancesDirty) {
      for (let i = 0; i < instanceFloats; i++) {
        if (this.#instancesU32[i] !== this.#lastInstancesU32[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instanceBytes = instanceFloats * 4;
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.packed.buffer,
        this.#scratch.packed.byteOffset,
        instanceBytes,
      );
      for (let i = 0; i < instanceFloats; i++) {
        this.#lastInstancesU32[i] = this.#instancesU32[i] ?? 0;
      }
      this.#lastUploadedInstanceCount = packed.visibleCount;
      uploadedBytes += instanceBytes;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'cliff-spray-bg',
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
    safeDestroy(this.#paramsBuffer);
    safeDestroy(this.#instanceBuffer);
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
    this.#usedF16 = false;
    this.#hasUploadedParams = false;
    this.#lastUploadedInstanceCount = -1;
    this.#scratch.cacheValid = false;
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastUploadedBytes = 0;
    this.stats.lastCoalesced = false;
    this.stats.lastCacheHit = false;
  }
}

export const createCliffSprayPass: RenderPassFactory = () => new CliffSprayPass();

export default createCliffSprayPass;
