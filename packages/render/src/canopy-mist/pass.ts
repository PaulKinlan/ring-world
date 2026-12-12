// Auto-discovered rising morning forest-canopy transpiration mist & sunlit woodland vapor wisps
// pass (`?flags=canopy-mist`, order 318 = PASS_ORDER.clouds + 8).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// warm-frame 0-probe per-cell cache, zero per-frame allocations, and strict 0-draw fast-skips.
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
import canopyMistBodyWgsl from './canopy-mist.wgsl?raw';
import {
  CANOPY_MIST_FLAG,
  CANOPY_MIST_HDR_CAP,
  CANOPY_MIST_INSTANCE_BYTES,
  CANOPY_MIST_INSTANCE_FLOATS,
  CANOPY_MIST_MAX_ALPHA,
  CANOPY_MIST_MAX_WISPS,
  CANOPY_MIST_PASS_ORDER,
  CANOPY_MIST_UNIFORM_BYTES,
  CANOPY_MIST_UNIFORM_FLOATS,
  type CanopyHeightSampler,
  CanopyMistCellCache,
  type CanopyMistPassStats,
  type CanopyMistSkipReason,
  canopyMistSkipReason,
  defaultCanopyHeightSampler,
  type PackCanopyMistOptions,
  type PackCanopyMistResult,
  packCanopyMistInto,
  wrapCanopyMistAbsS,
} from './placement.ts';

/** Feature flag gating rising forest-canopy transpiration mist (`?flags=canopy-mist`). */
export const flag = CANOPY_MIST_FLAG;
export { CANOPY_MIST_HDR_CAP, CANOPY_MIST_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const CM_TIME_WRAP_S = 8192;

const CM_F32_ALIASES = 'alias cmf16 = f32;\nalias cmvec3 = vec3<f32>;\nalias cmvec4 = vec4<f32>;';
const CM_F16_ALIASES =
  'enable f16;\nalias cmf16 = f16;\nalias cmvec3 = vec3<f16>;\nalias cmvec4 = vec4<f16>;';

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

/** Composes WGSL for `CanopyMistPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildCanopyMistShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? CM_F16_ALIASES : CM_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    canopyMistBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` variant exported for unit/static checks). */
export const CANOPY_MIST_SHADER_WGSL = buildCanopyMistShaderWgsl(false);
export const CANOPY_MIST_SHADER_F16_WGSL = buildCanopyMistShaderWgsl(true);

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

export interface CanopyMistPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: CanopyHeightSampler;
  readonly packOptions?: PackCanopyMistOptions;
}

export interface CanopyMistDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class CanopyMistPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'canopy-mist';
  readonly order = CANOPY_MIST_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #storageBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #heightSampler: CanopyHeightSampler;
  #packOptions: PackCanopyMistOptions;
  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new CanopyMistCellCache();
  readonly #packResult: PackCanopyMistResult = { count: 0, cacheHit: false, probes: 0 };
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(CANOPY_MIST_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(CANOPY_MIST_UNIFORM_FLOATS);
  #uploadedUniformsValid = false;
  readonly #storage = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
  readonly #uploadedStorage = new Float32Array(CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_FLOATS);
  #uploadedStorageCount = -1;
  readonly #stats: CanopyMistPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usedF16: false,
    cacheHit: false,
    probesThisFrame: 0,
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

  lastUsedF16 = false;

  constructor(opts: CanopyMistPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#heightSampler = opts.heightSampler ?? defaultCanopyHeightSampler;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'canopy-mist',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<CanopyMistPassStats> {
    return this.#stats;
  }

  get usingF16(): boolean {
    return this.#usedF16;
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

  setHeightSampler(sampler: CanopyHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.invalidate();
    }
  }

  setPackOptions(opts: PackCanopyMistOptions): void {
    this.#packOptions = opts;
    this.#cache.invalidate();
  }

  setDebugOverride(override: CanopyMistDebugOverride): void {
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
    this.#ring = ring;
    this.#cache.invalidate();
    this.#destroyResources();
    this.#device = null;
    this.#usedF16 = false;
    this.lastUsedF16 = false;
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
    this.#uploadedUniformsValid = false;
    this.#uploadedStorageCount = -1;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = deviceHasShaderF16(device);
      const layout = device.createBindGroupLayout({
        label: 'canopy-mist.bgl',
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
        label: 'canopy-mist.layout',
        bindGroupLayouts: [layout],
      });
      const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'canopy-mist.shader-f16' : 'canopy-mist.shader',
          code: useF16 ? CANOPY_MIST_SHADER_F16_WGSL : CANOPY_MIST_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'canopy-mist.pipeline-f16' : 'canopy-mist.pipeline',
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
                    srcFactor: 'zero',
                    dstFactor: 'one',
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
          return device.createRenderPipelineAsync(desc).catch((err) => {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw err;
          });
        }
        return device.createRenderPipeline(desc);
      };

      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await buildPipeline(wantsF16);
      } catch (err) {
        if (!wantsF16 || token !== this.#initToken) {
          if (token !== this.#initToken) return;
          throw err;
        }
        useF16 = false;
        pipeline = await buildPipeline(false);
      }

      uniformBuffer = device.createBuffer({
        label: 'canopy-mist.uniforms',
        size: CANOPY_MIST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'canopy-mist.wisps',
        size: CANOPY_MIST_MAX_WISPS * CANOPY_MIST_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      this.#device = null;
      this.#destroyResources();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring !== ring) {
      this.#ring = ring;
      this.#cache.invalidate();
    }
  }

  encode(baseCtx: FrameContext): void {
    this.lastUsedF16 = false;
    const ctx = baseCtx as HifiFrameContext;
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const storageBuf = this.#storageBuffer;
    const shared = ctx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const hasStandalone = Boolean(
      ctx?.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !storageBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.#recordSkip('uninitialized');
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
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const skip = canopyMistSkipReason(ring, ctx.view.h, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const visible = packCanopyMistInto(
      ring,
      ctx.view,
      this.#heightSampler,
      this.#cache,
      this.#storage,
      this.#packResult,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-canopy');
      this.#stats.cacheHit = this.#packResult.cacheHit;
      this.#stats.probesThisFrame = this.#packResult.probes;
      return;
    }

    let sunX = 0.94;
    let sunY = 0.0;
    let sunZ = 0.34;
    let sunVis = 0.9;
    let skyLight = 0.82;
    if (
      this.#sunDirOverride !== null &&
      this.#sunVisOverride !== null &&
      this.#skyLightOverride !== null
    ) {
      sunX = this.#sunDirOverride[0];
      sunY = this.#sunDirOverride[1];
      sunZ = this.#sunDirOverride[2];
      sunVis = this.#sunVisOverride;
      skyLight = this.#skyLightOverride;
    } else {
      const safeViewTime = this.#reducedMotion
        ? 0
        : Number.isFinite(ctx.view.timeS)
          ? ctx.view.timeS
          : 0;
      const wrappedAbsS = wrapCanopyMistAbsS(ctx.view, ring.circumferenceM);
      const safeU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      frameLightAtInto(
        ring,
        Number.isFinite(wrappedAbsS) ? wrappedAbsS : 0,
        safeU,
        safeViewTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      if (this.#sunDirOverride !== null) {
        sunX = this.#sunDirOverride[0];
        sunY = this.#sunDirOverride[1];
        sunZ = this.#sunDirOverride[2];
      } else {
        const sx = this.#lightSample.sunDirLocal[0] ?? 0.94;
        const sy = this.#lightSample.sunDirLocal[1] ?? 0.0;
        const sz = this.#lightSample.sunDirLocal[2] ?? 0.34;
        const len = Math.hypot(sx, sy, sz);
        if (len > 1e-5) {
          sunX = sx / len;
          sunY = sy / len;
          sunZ = sz / len;
        }
      }
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : Number.isFinite(this.#lightSample.sunVisible)
            ? clamp(this.#lightSample.sunVisible, 0, 1)
            : 0.9;
      skyLight =
        this.#skyLightOverride !== null
          ? this.#skyLightOverride
          : Number.isFinite(this.#lightSample.skyLight)
            ? clamp(this.#lightSample.skyLight, 0, 1)
            : 0.82;
    }

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    let animTimeS = 0;
    if (!this.#reducedMotion && rawTimeS !== 0) {
      const wrapped = floorMod(rawTimeS, CM_TIME_WRAP_S);
      animTimeS = wrapped === 0 ? CM_TIME_WRAP_S : wrapped;
    }
    const elevT = clamp((sunZ + 0.04) / 0.18, 0, 1);
    const elevFactor = elevT * elevT * (3 - 2 * elevT);

    const u = this.#uniforms;
    // params: animTimeS, maxAlpha, sunIntensity, ambientIntensity
    u[0] = animTimeS;
    u[1] = CANOPY_MIST_MAX_ALPHA;
    u[2] = sunVis * elevFactor;
    u[3] = clamp(0.18 + 0.82 * skyLight, 0.16, 1);
    // sunDir: (sx, sy, sz, gMie = 0.56)
    u[4] = sunX;
    u[5] = sunY;
    u[6] = sunZ;
    u[7] = 0.56;
    // litColor: warm morning golden backlit transpiration rim-glow
    u[8] = 1.06 * starR;
    u[9] = 0.88 * starG;
    u[10] = 0.56 * starB;
    u[11] = 0;
    // shadeColor: cool misty pearl-blue shaded woodland vapor
    u[12] = 0.56;
    u[13] = 0.68;
    u[14] = 0.86;
    u[15] = 0;

    let uploadedBytes = 0;
    let uniformsDirty = !this.#uploadedUniformsValid;
    if (!uniformsDirty) {
      for (let i = 0; i < CANOPY_MIST_UNIFORM_FLOATS; i++) {
        if (u[i] !== this.#uploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      this.#uploadedUniforms.set(u);
      this.#uploadedUniformsValid = true;
      uploadedBytes += CANOPY_MIST_UNIFORM_BYTES;
    }

    const floatCount = visible * CANOPY_MIST_INSTANCE_FLOATS;
    let storageDirty = this.#uploadedStorageCount !== visible;
    if (!storageDirty) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#storage[i] !== this.#uploadedStorage[i]) {
          storageDirty = true;
          break;
        }
      }
    }
    if (storageDirty) {
      const storageBytes = visible * CANOPY_MIST_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuf,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      this.#uploadedStorage.set(this.#storage.subarray(0, floatCount));
      this.#uploadedStorageCount = visible;
      uploadedBytes += storageBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'canopy-mist.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: storageBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

    let coalesced = false;
    if (canCoalesce && shared?.encoder) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(6, visible, 0, 0);
      coalesced = true;
    } else {
      let pass: GPURenderPassEncoder | null = null;
      try {
        this.#colorAttachment.view = ctx.colorView;
        this.#depthAttachment.view = ctx.depthView;
        pass = ctx.encoder.beginRenderPass(this.#passDesc);
        applySharedColorViewport(
          pass,
          ctx.targets?.internalWidth,
          ctx.targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        pass.setPipeline(pipeline);
        pass.setBindGroup(0, this.#bindGroup);
        pass.draw(6, visible, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    this.#stats.visibleCount = visible;
    this.#stats.drawCalls = 1;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usedF16 = this.#usedF16;
    this.lastUsedF16 = this.#usedF16;
    this.#stats.cacheHit = this.#packResult.cacheHit;
    this.#stats.probesThisFrame = this.#packResult.probes;
  }

  destroy(): void {
    this.#initToken++;
    this.#cache.invalidate();
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.lastUsedF16 = false;
    this.#uploadedUniformsValid = false;
    this.#uploadedStorageCount = -1;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: CanopyMistSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.cacheHit = false;
    this.#stats.probesThisFrame = 0;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#storageBuffer);
    this.#uniformBuffer = null;
    this.#storageBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#pipeline = null;
    this.#layout = null;
  }
}

export function createCanopyMistPass(opts: CanopyMistPassOptions = {}): CanopyMistPass {
  return new CanopyMistPass(opts);
}

const factory: RenderPassFactory = () => createCanopyMistPass();
export default factory;
