// Auto-discovered shallow-coast swaying giant kelp fronds & underwater canopy pass
// (`?flags=kelp-forest`, order 282 = PASS_ORDER.water + 2).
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
import kelpForestBodyWgsl from './kelp-forest.wgsl?raw';
import {
  defaultKelpHeightSampler,
  KELP_FOREST_FLAG,
  KELP_FOREST_HDR_CAP,
  KELP_FOREST_INSTANCE_BYTES,
  KELP_FOREST_INSTANCE_FLOATS,
  KELP_FOREST_MAX_CLUSTERS,
  KELP_FOREST_PASS_ORDER,
  KELP_FOREST_UNIFORM_BYTES,
  KELP_FOREST_UNIFORM_FLOATS,
  KELP_FOREST_VERTS_PER_INSTANCE,
  KelpForestCellCache,
  type KelpForestPassStats,
  type KelpForestSkipReason,
  type KelpHeightSampler,
  kelpForestSkipReason,
  type PackKelpForestOptions,
  type PackKelpForestResult,
  packKelpForestInto,
  wrapKelpAbsS,
} from './placement.ts';

/** Feature flag gating shallow-coast swaying giant kelp forests (`?flags=kelp-forest`). */
export const flag = KELP_FOREST_FLAG;
export { KELP_FOREST_HDR_CAP, KELP_FOREST_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const KF_TIME_WRAP_S = 8192;

const KF_F32_ALIASES = 'alias kff16 = f32;\nalias kfvec3 = vec3<f32>;\nalias kfvec4 = vec4<f32>;';
const KF_F16_ALIASES =
  'enable f16;\nalias kff16 = f16;\nalias kfvec3 = vec3<f16>;\nalias kfvec4 = vec4<f16>;';

export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  const features = device?.features;
  return Boolean(features && typeof features.has === 'function' && features.has('shader-f16'));
}

/** Composes WGSL for `KelpForestPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildKelpForestShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? KF_F16_ALIASES : KF_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    kelpForestBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` variant exported for unit/static checks). */
export const KELP_FOREST_SHADER_WGSL = buildKelpForestShaderWgsl(false);
export const KELP_FOREST_SHADER_F16_WGSL = buildKelpForestShaderWgsl(true);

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

export interface KelpForestPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly heightSampler?: KelpHeightSampler;
  readonly packOptions?: PackKelpForestOptions;
}

export interface KelpForestDebugOverride {
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class KelpForestPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'kelp-forest';
  readonly order = KELP_FOREST_PASS_ORDER;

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
  #heightSampler: KelpHeightSampler;
  #packOptions: PackKelpForestOptions;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #cache = new KelpForestCellCache();
  readonly #packResult: PackKelpForestResult = { count: 0, cacheHit: false, probes: 0 };
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(KELP_FOREST_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(KELP_FOREST_UNIFORM_FLOATS);
  #uploadedUniformsValid = false;
  readonly #storage = new Float32Array(KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS);
  readonly #uploadedStorage = new Float32Array(
    KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_FLOATS,
  );
  #uploadedStorageCount = -1;
  readonly #stats: KelpForestPassStats = {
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

  constructor(opts: KelpForestPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#heightSampler = opts.heightSampler ?? defaultKelpHeightSampler;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'kelp-forest',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<KelpForestPassStats> {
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

  setHeightSampler(sampler: KelpHeightSampler): void {
    if (this.#heightSampler !== sampler) {
      this.#heightSampler = sampler;
      this.#cache.invalidate();
    }
  }

  setPackOptions(opts: PackKelpForestOptions): void {
    this.#packOptions = opts;
    this.#cache.invalidate();
  }

  setDebugOverride(override: KelpForestDebugOverride): void {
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
        label: 'kelp-forest.bgl',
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
        label: 'kelp-forest.layout',
        bindGroupLayouts: [layout],
      });
      const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'kelp-forest.shader-f16' : 'kelp-forest.shader',
          code: useF16 ? KELP_FOREST_SHADER_F16_WGSL : KELP_FOREST_SHADER_WGSL,
        });
        const pipelineDesc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'kelp-forest.pipeline-f16' : 'kelp-forest.pipeline',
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
          return device.createRenderPipelineAsync(pipelineDesc).catch((err) => {
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(pipelineDesc);
            }
            throw err;
          });
        }
        return device.createRenderPipeline(pipelineDesc);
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
        label: 'kelp-forest.uniforms',
        size: KELP_FOREST_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'kelp-forest.clusters',
        size: KELP_FOREST_MAX_CLUSTERS * KELP_FOREST_INSTANCE_BYTES,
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
    const skip = kelpForestSkipReason(ring, ctx.view.h, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const visible = packKelpForestInto(
      ring,
      ctx.view,
      this.#heightSampler,
      this.#cache,
      this.#storage,
      this.#packResult,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-kelp');
      this.#stats.cacheHit = this.#packResult.cacheHit;
      this.#stats.probesThisFrame = this.#packResult.probes;
      return;
    }

    let sunVis = 0.85;
    let skyLight = 0.85;
    if (this.#sunVisOverride !== null && this.#skyLightOverride !== null) {
      sunVis = this.#sunVisOverride;
      skyLight = this.#skyLightOverride;
    } else {
      const safeViewTime = this.#reducedMotion
        ? 0
        : Number.isFinite(ctx.view.timeS)
          ? ctx.view.timeS
          : 0;
      const wrappedAbsS = wrapKelpAbsS(ctx.view, ring.circumferenceM);
      const safeU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
      frameLightAtInto(
        ring,
        Number.isFinite(wrappedAbsS) ? wrappedAbsS : 0,
        safeU,
        safeViewTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : Number.isFinite(this.#lightSample.sunVisible)
            ? clamp(this.#lightSample.sunVisible, 0, 1)
            : 0.85;
      skyLight =
        this.#skyLightOverride !== null
          ? this.#skyLightOverride
          : Number.isFinite(this.#lightSample.skyLight)
            ? clamp(this.#lightSample.skyLight, 0, 1)
            : 0.85;
    }

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    let animTimeS = 0;
    if (!this.#reducedMotion && rawTimeS !== 0) {
      const wrapped = floorMod(rawTimeS, KF_TIME_WRAP_S);
      animTimeS = wrapped === 0 ? KF_TIME_WRAP_S : wrapped;
    }

    const u = this.#uniforms;
    // params: animTimeS, sunIntensity, ambientIntensity, reserved
    u[0] = animTimeS;
    u[1] = clamp(sunVis, 0, 1);
    u[2] = clamp(0.2 + 0.8 * skyLight, 0.16, 1);
    u[3] = 0;
    // deepColor: deep olive kelp frond base
    u[4] = 0.16 * starR;
    u[5] = 0.34 * starG;
    u[6] = 0.12 * starB;
    u[7] = 0;
    // amberColor: warm sunlit amber-olive upper kelp & canopy highlight
    u[8] = 0.68 * starR;
    u[9] = 0.64 * starG;
    u[10] = 0.16 * starB;
    u[11] = 0;
    // waterTint: translucent coastal teal water scatter
    u[12] = 0.08;
    u[13] = 0.32;
    u[14] = 0.34;
    u[15] = 0;

    let uploadedBytes = 0;
    let uniformsDirty = !this.#uploadedUniformsValid;
    if (!uniformsDirty) {
      for (let i = 0; i < KELP_FOREST_UNIFORM_FLOATS; i++) {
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
      uploadedBytes += KELP_FOREST_UNIFORM_BYTES;
    }

    const floatCount = visible * KELP_FOREST_INSTANCE_FLOATS;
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
      const storageBytes = visible * KELP_FOREST_INSTANCE_BYTES;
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
        label: 'kelp-forest.bg',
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
    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(KELP_FOREST_VERTS_PER_INSTANCE, visible, 0, 0);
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
        pass.draw(KELP_FOREST_VERTS_PER_INSTANCE, visible, 0, 0);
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

  #recordSkip(reason: KelpForestSkipReason): void {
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

export function createKelpForestPass(opts: KelpForestPassOptions = {}): KelpForestPass {
  return new KelpForestPass(opts);
}

const factory: RenderPassFactory = () => createKelpForestPass();
export default factory;
