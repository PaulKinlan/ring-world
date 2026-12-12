// Auto-discovered dawn & dusk mountain-valley radiation fog sea pass
// (`?flags=valley-inversion`, unused order 378 = PASS_ORDER.clouds + 68).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe per-cell cache, zero per-frame allocations, and strict 0-draw fast-skips.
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
import { composeWgsl } from '../wgsl/index.ts';
import {
  defaultValleyInversionHeightSampler,
  type PackValleyInversionOptions,
  packValleyInversionInto,
  VALLEY_INVERSION_FLAG,
  VALLEY_INVERSION_HDR_CAP,
  VALLEY_INVERSION_INSTANCE_BYTES,
  VALLEY_INVERSION_INSTANCE_FLOATS,
  VALLEY_INVERSION_LOW_INSTANCES,
  VALLEY_INVERSION_MAX_INSTANCES,
  VALLEY_INVERSION_PASS_ORDER,
  VALLEY_INVERSION_UNIFORM_BYTES,
  VALLEY_INVERSION_UNIFORM_FLOATS,
  VALLEY_INVERSION_VERTS_PER_INSTANCE,
  ValleyInversionCellCache,
  type ValleyInversionHeightSampler,
  type ValleyInversionPassStats,
  type ValleyInversionSkipReason,
  wrapValleyInversionAbsS,
} from './placement.ts';
import valleyInversionBodyWgsl from './valley-inversion.wgsl?raw';

/** Feature flag gating dawn & dusk mountain-valley radiation fog sea (`?flags=valley-inversion`). */
export const flag = VALLEY_INVERSION_FLAG;
export { VALLEY_INVERSION_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const VI_F32_ALIASES = 'alias vif16 = f32;\nalias vivec3 = vec3<f32>;\nalias vivec4 = vec4<f32>;';
const VI_F16_ALIASES =
  'enable f16;\nalias vif16 = f16;\nalias vivec3 = vec3<f16>;\nalias vivec4 = vec4<f16>;';

/** Composes WGSL for `ValleyInversionPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildValleyInversionShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? VI_F16_ALIASES : VI_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    valleyInversionBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const VALLEY_INVERSION_SHADER_WGSL = buildValleyInversionShaderWgsl(false);
export const VALLEY_INVERSION_SHADER_F16_WGSL = buildValleyInversionShaderWgsl(true);

function hasBitChanges(src: Uint32Array, cached: Uint32Array, len: number): boolean {
  for (let i = 0; i < len; i++) {
    if (src[i] !== cached[i]) return true;
  }
  return false;
}

function copyBits(src: Uint32Array, dst: Uint32Array, len: number): void {
  for (let i = 0; i < len; i++) {
    dst[i] = src[i] ?? 0;
  }
}

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export interface ValleyInversionPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: ValleyInversionHeightSampler;
  readonly packOptions?: PackValleyInversionOptions;
}

export interface ValleyInversionDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class ValleyInversionPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'valley-inversion';
  readonly order = VALLEY_INVERSION_PASS_ORDER;

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameBuffer: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: ValleyInversionHeightSampler;
  readonly #packOptsHigh: PackValleyInversionOptions;
  readonly #packOptsLow: PackValleyInversionOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new ValleyInversionCellCache();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(VALLEY_INVERSION_UNIFORM_FLOATS);
  readonly #uniformBits: Uint32Array;
  readonly #uploadedUniforms = new Uint32Array(VALLEY_INVERSION_UNIFORM_FLOATS);
  readonly #instances = new Float32Array(
    VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
  );
  readonly #instanceBits: Uint32Array;
  readonly #uploadedInstances = new Uint32Array(
    VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
  );
  #hasUploadedUniforms = false;
  #hasUploadedInstances = false;
  #lastUploadedInstanceFloats = 0;
  readonly #stats: ValleyInversionPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    cacheHit: false,
    probesThisFrame: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    lastTwilightStrength: 0,
    usedF16: false,
    lastUploadedBytes: 0,
  };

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

  constructor(opts: ValleyInversionPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#heightSampler = opts.heightSampler ?? defaultValleyInversionHeightSampler;
    this.#uniformBits = new Uint32Array(
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      VALLEY_INVERSION_UNIFORM_FLOATS,
    );
    this.#instanceBits = new Uint32Array(
      this.#instances.buffer,
      this.#instances.byteOffset,
      VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_FLOATS,
    );
    const baseOpts = opts.packOptions ?? {};
    const requestedMax = baseOpts.maxInstances ?? VALLEY_INVERSION_MAX_INSTANCES;
    this.#packOptsHigh = {
      ...baseOpts,
      maxInstances: Math.min(requestedMax, VALLEY_INVERSION_MAX_INSTANCES),
    };
    this.#packOptsLow = {
      ...baseOpts,
      maxInstances: Math.min(requestedMax, VALLEY_INVERSION_LOW_INSTANCES),
    };
    this.#passDesc = {
      label: 'valley-inversion',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<ValleyInversionPassStats> {
    return this.#stats;
  }

  get active(): boolean {
    return this.#active;
  }

  setActive(active: boolean): void {
    this.#active = !!active;
  }

  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = !!reduced;
  }

  setHeightSampler(sampler: ValleyInversionHeightSampler): void {
    this.#heightSampler = sampler;
    this.#cache.clear();
  }

  setDebugOverride(override: ValleyInversionDebugOverride): void {
    if ('sunDir' in override) {
      const sd = override.sunDir;
      if (sd && sd.length === 3 && sd.every((n) => Number.isFinite(n))) {
        const len = Math.hypot(sd[0], sd[1], sd[2]);
        this.#sunDirOverride = len > 1e-5 ? [sd[0] / len, sd[1] / len, sd[2] / len] : null;
      } else {
        this.#sunDirOverride = null;
      }
    }
    if ('sunVisible' in override) {
      const sv = override.sunVisible;
      this.#sunVisOverride =
        sv !== null && sv !== undefined && Number.isFinite(sv) ? clamp(sv, 0, 1) : null;
    }
    if ('skyLight' in override) {
      const sl = override.skyLight;
      this.#skyLightOverride =
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0, 1) : null;
    }
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'valley-inversion.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      const pipelineLayout = device.createPipelineLayout({
        label: 'valley-inversion.layout',
        bindGroupLayouts: [layout],
      });
      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'valley-inversion.shader.f16' : 'valley-inversion.shader.f32',
          code: f16 ? VALLEY_INVERSION_SHADER_F16_WGSL : VALLEY_INVERSION_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'valley-inversion.pipeline',
          layout: pipelineLayout,
          vertex: { module, entryPoint: 'vs' },
          fragment: {
            module,
            entryPoint: 'fs',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
                  },
                  alpha: {
                    operation: 'add',
                    srcFactor: 'one',
                    dstFactor: 'one-minus-src-alpha',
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
          } catch (err) {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw err;
          }
        }
        return device.createRenderPipeline(desc);
      };

      let useF16 = Boolean(device.features?.has?.('shader-f16'));
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compilePipeline(useF16);
      } catch (err) {
        if (!useF16) throw err;
        if (token !== this.#initToken || this.#destroyed) return;
        useF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (token !== this.#initToken || this.#destroyed) return;

      uniformBuffer = device.createBuffer({
        label: 'valley-inversion.uniforms',
        size: VALLEY_INVERSION_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'valley-inversion.instances',
        size: VALLEY_INVERSION_MAX_INSTANCES * VALLEY_INVERSION_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken || this.#destroyed) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#hasUploadedInstances = false;
      this.#lastUploadedInstanceFloats = 0;
      this.#stats.usedF16 = useF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#cache.clear();
    }
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    const shared = ctx?.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const device = this.#device;
    const pipeline = this.#pipeline;
    const layout = this.#layout;
    const uniformBuf = this.#uniformBuffer;
    const instanceBuf = this.#instanceBuffer;
    if (
      this.#destroyed ||
      !device ||
      !pipeline ||
      !layout ||
      !uniformBuf ||
      !instanceBuf ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!useShared &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized', false, 0);
      return;
    }

    const targets = ctx.targets;
    const rawW =
      targets?.internalWidth !== undefined &&
      Number.isFinite(targets.internalWidth) &&
      targets.internalWidth >= 1
        ? targets.internalWidth
        : ctx.width;
    const rawH =
      targets?.internalHeight !== undefined &&
      Number.isFinite(targets.internalHeight) &&
      targets.internalHeight >= 1
        ? targets.internalHeight
        : ctx.height;
    if (!(rawW > 0) || !(rawH > 0)) {
      this.#recordSkip('zero-viewport', false, 0);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!ring) {
      this.#recordSkip('inactive', false, 0);
      return;
    }

    const camS = wrapValleyInversionAbsS(ctx.view, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    if (!Number.isFinite(camS)) {
      this.#recordSkip('no-basins', false, 0);
      return;
    }

    const safeViewTime = this.#reducedMotion
      ? 0
      : Number.isFinite(ctx.view.timeS)
        ? floorMod(ctx.view.timeS, 86_400)
        : 0;
    frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sx = sunDir[0] ?? 1;
    const sy = sunDir[1] ?? 0;
    const sz = sunDir[2] ?? 0.12;
    const sLen = Math.hypot(sx, sy, sz);
    const sunElevRad = sLen > 1e-5 ? Math.asin(clamp(sz / sLen, -1, 1)) : -1;

    const isLow = ctx.quality === 'low';
    const packed = packValleyInversionInto(
      ring,
      camS,
      camU,
      camH,
      sunElevRad,
      this.#active,
      this.#heightSampler,
      this.#cache,
      this.#instances,
      isLow ? this.#packOptsLow : this.#packOptsHigh,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(packed.skipReason, packed.cacheHit, packed.probesThisFrame);
      return;
    }

    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0, 1);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.7, 1.3) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.7, 1.3) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.7, 1.3) : 1;
    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);

    // vec4[0]: animTimeS, sunIntensity, skyLight, hdrCap
    this.#uniforms[0] = animTimeS;
    this.#uniforms[1] = sunVis;
    this.#uniforms[2] = skyLight;
    this.#uniforms[3] = VALLEY_INVERSION_HDR_CAP;
    // vec4[1]: golden-hour sunlit warm amber-peach radiation mist glow
    this.#uniforms[4] = 0.54 * starR;
    this.#uniforms[5] = 0.43 * starG;
    this.#uniforms[6] = 0.3 * starB;
    this.#uniforms[7] = 0;
    // vec4[2]: cool silver-blue twilight valley mist base
    this.#uniforms[8] = 0.24;
    this.#uniforms[9] = 0.31;
    this.#uniforms[10] = 0.42;
    this.#uniforms[11] = 0;
    // vec4[3]: unit sunDir, twilightStrength
    this.#uniforms[12] = sLen > 1e-5 ? sx / sLen : 1;
    this.#uniforms[13] = sLen > 1e-5 ? sy / sLen : 0;
    this.#uniforms[14] = sLen > 1e-5 ? sz / sLen : 0.12;
    this.#uniforms[15] = packed.twilightStrength;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      hasBitChanges(this.#uniformBits, this.#uploadedUniforms, VALLEY_INVERSION_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuf, 0, this.#uniforms);
      copyBits(this.#uniformBits, this.#uploadedUniforms, VALLEY_INVERSION_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      uploadedBytes += VALLEY_INVERSION_UNIFORM_BYTES;
    }

    const instFloats = packed.visibleCount * VALLEY_INVERSION_INSTANCE_FLOATS;
    if (
      !this.#hasUploadedInstances ||
      this.#lastUploadedInstanceFloats !== instFloats ||
      hasBitChanges(this.#instanceBits, this.#uploadedInstances, instFloats)
    ) {
      const instBytes = packed.visibleCount * VALLEY_INVERSION_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instBytes,
      );
      copyBits(this.#instanceBits, this.#uploadedInstances, instFloats);
      this.#hasUploadedInstances = true;
      this.#lastUploadedInstanceFloats = instFloats;
      uploadedBytes += instBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'valley-inversion.bg',
        layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (useShared && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(VALLEY_INVERSION_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#stats.drawCalls = 1;
      this.#stats.visibleCount = packed.visibleCount;
      this.#stats.cacheHit = packed.cacheHit;
      this.#stats.probesThisFrame = packed.probesThisFrame;
      this.#stats.lastCoalesced = true;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastTwilightStrength = packed.twilightStrength;
      this.#stats.usedF16 = this.#usedF16;
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      try {
        applySharedColorViewport(
          pass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.#bindGroup);
        pass.draw(VALLEY_INVERSION_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      } finally {
        pass.end();
      }
    } finally {
      this.#colorAttachment.view = undefined as unknown as GPUTextureView;
      this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    }

    this.#stats.drawCalls = 1;
    this.#stats.visibleCount = packed.visibleCount;
    this.#stats.cacheHit = packed.cacheHit;
    this.#stats.probesThisFrame = packed.probesThisFrame;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.lastTwilightStrength = packed.twilightStrength;
    this.#stats.usedF16 = this.#usedF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#cache.clear();
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#hasUploadedInstances = false;
    this.#lastUploadedInstanceFloats = 0;
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.lastTwilightStrength = 0;
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: ValleyInversionSkipReason, cacheHit: boolean, probes: number): void {
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.cacheHit = cacheHit;
    this.#stats.probesThisFrame = probes;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastTwilightStrength = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#instanceBuffer);
    this.#uniformBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameBuffer = null;
    this.#pipeline = null;
    this.#layout = null;
  }
}

export function createValleyInversionPass(
  opts: ValleyInversionPassOptions = {},
): ValleyInversionPass {
  return new ValleyInversionPass(opts);
}

export default createValleyInversionPass;
