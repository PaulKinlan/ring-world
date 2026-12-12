// Auto-discovered high-altitude glider & dirigible condensation contrails pass
// (`?flags=wingtip-trails`, order 353 = PASS_ORDER.clouds + 43).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport(shared.encoder, targets?.internalWidth, targets?.internalHeight, ctx.width, ctx.height)`,
// `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`, `shader-f16` + `f32` fallback,
// zero per-frame allocations, and strict 0-draw fast-skips on airless/wrecked/inactive rings.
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
import {
  type PackWingtipTrailsOptions,
  packWingtipTrailsInto,
  WINGTIP_TRAILS_FLAG,
  WINGTIP_TRAILS_INSTANCE_BYTES,
  WINGTIP_TRAILS_INSTANCE_FLOATS,
  WINGTIP_TRAILS_MAX_ALPHA,
  WINGTIP_TRAILS_MAX_CONTRAILS,
  WINGTIP_TRAILS_PASS_ORDER,
  WINGTIP_TRAILS_UNIFORM_BYTES,
  WINGTIP_TRAILS_UNIFORM_FLOATS,
  WINGTIP_TRAILS_VERTS_PER_INSTANCE,
  type WingtipTrailsPassStats,
  type WingtipTrailsSkipReason,
  wingtipTrailsSkipReason,
  wrapWingtipTrailsAbsS,
} from './placement.ts';
import wingtipTrailsBodyWgsl from './wingtip-trails.wgsl?raw';

/** Feature flag gating high-altitude glider & dirigible condensation contrails (`?flags=wingtip-trails`). */
export const flag = WINGTIP_TRAILS_FLAG;
export { WINGTIP_TRAILS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const WT_F32_ALIASES = 'alias wtf16 = f32;\nalias wtvec3 = vec3<f32>;\nalias wtvec4 = vec4<f32>;';
const WT_F16_ALIASES =
  'enable f16;\nalias wtf16 = f16;\nalias wtvec3 = vec3<f16>;\nalias wtvec4 = vec4<f16>;';

/** Composes WGSL for `WingtipTrailsPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildWingtipTrailsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? WT_F16_ALIASES : WT_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    wingtipTrailsBodyWgsl,
  );
}

/** Full composed WGSL source (`f32` fallback exported for unit/static checks). */
export const WINGTIP_TRAILS_SHADER_WGSL = buildWingtipTrailsShaderWgsl(false);
/** Full composed WGSL source (`shader-f16` variant exported for unit/static checks). */
export const WINGTIP_TRAILS_SHADER_F16_WGSL = buildWingtipTrailsShaderWgsl(true);

function safeDestroy(resource: { destroy(): void } | null | undefined): void {
  try {
    resource?.destroy();
  } catch {
    // Ignore device-lost / double-destroy errors during teardown.
  }
}

function unzero(n: number): number {
  return n === 0 ? 0 : n;
}

function u32SliceChanged(src: Uint32Array, prev: Uint32Array, count: number): boolean {
  for (let i = 0; i < count; i++) {
    if (src[i] !== prev[i]) return true;
  }
  return false;
}

function copyU32Slice(src: Uint32Array, dst: Uint32Array, count: number): void {
  for (let i = 0; i < count; i++) {
    dst[i] = src[i] ?? 0;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 <= edge0) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface WingtipTrailsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly packOptions?: PackWingtipTrailsOptions;
}

export interface WingtipTrailsDebugOverride {
  readonly sunElevRad?: number | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
}

export class WingtipTrailsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'wingtip-trails';
  readonly order = WINGTIP_TRAILS_PASS_ORDER;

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
  #packOptions: PackWingtipTrailsOptions;
  #sunElevOverride: number | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #usedF16 = false;

  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(WINGTIP_TRAILS_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    this.#uniforms.length,
  );
  readonly #lastUniformsU32 = new Uint32Array(WINGTIP_TRAILS_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #storage = new Float32Array(
    WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS,
  );
  readonly #storageU32 = new Uint32Array(
    this.#storage.buffer,
    this.#storage.byteOffset,
    this.#storage.length,
  );
  readonly #lastStorageU32 = new Uint32Array(
    WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;
  readonly #stats: WingtipTrailsPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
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

  constructor(opts: WingtipTrailsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#packOptions = opts.packOptions ?? {};
    this.#passDesc = {
      label: 'wingtip-trails',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<WingtipTrailsPassStats> {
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

  setPackOptions(opts: PackWingtipTrailsOptions): void {
    this.#packOptions = opts;
  }

  setDebugOverride(override: WingtipTrailsDebugOverride): void {
    if ('sunElevRad' in override) {
      const se = override.sunElevRad;
      this.#sunElevOverride = se !== null && se !== undefined && Number.isFinite(se) ? se : null;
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
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'wingtip-trails.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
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
        label: 'wingtip-trails.layout',
        bindGroupLayouts: [layout],
      });

      const compileVariant = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'wingtip-trails.shader.f16' : 'wingtip-trails.shader',
          code: buildWingtipTrailsShaderWgsl(f16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: f16 ? 'wingtip-trails.pipeline.f16' : 'wingtip-trails.pipeline',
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

      let useF16 = wantsF16;
      let pipeline: GPURenderPipeline;
      try {
        pipeline = await compileVariant(wantsF16);
      } catch (err) {
        if (!wantsF16 || token !== this.#initToken) throw err;
        useF16 = false;
        pipeline = await compileVariant(false);
      }

      uniformBuffer = device.createBuffer({
        label: 'wingtip-trails.uniforms',
        size: WINGTIP_TRAILS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'wingtip-trails.instances',
        size: WINGTIP_TRAILS_MAX_CONTRAILS * WINGTIP_TRAILS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(storageBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#storageBuffer = storageBuffer;
      this.#usedF16 = useF16;
      this.#stats.usedF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
      this.#stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      if (token === this.#initToken) {
        this.#destroyResources();
        this.#device = null;
        this.#usedF16 = false;
        this.#stats.usedF16 = false;
        this.#stats.lastSkipReason = 'uninitialized';
        this.#stats.lastUploadedBytes = 0;
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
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
    const skip = wingtipTrailsSkipReason(ring, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    const rawTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    const animTimeS = this.#reducedMotion ? 0 : unzero(floorMod(rawTimeS, 3600));

    const visible = packWingtipTrailsInto(
      ring,
      ctx.view,
      animTimeS,
      this.#storage,
      this.#packOptions,
    );
    if (visible <= 0) {
      this.#recordSkip('no-trails');
      return;
    }

    let sunElevRad: number;
    let sunVis: number;
    let skyLight: number;
    if (
      this.#sunElevOverride !== null &&
      this.#sunVisOverride !== null &&
      this.#skyLightOverride !== null
    ) {
      sunElevRad = this.#sunElevOverride;
      sunVis = this.#sunVisOverride;
      skyLight = this.#skyLightOverride;
    } else {
      const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
      const wrappedAbsS = wrapWingtipTrailsAbsS(ctx.view, ring.circumferenceM);
      frameLightAtInto(
        ring,
        wrappedAbsS,
        ctx.view.u,
        safeViewTime,
        this.#lightSample,
        this.#cylinderSources,
      );
      const sz = clamp(this.#lightSample.sunDirLocal[2] ?? 0, -1, 1);
      sunElevRad = this.#sunElevOverride !== null ? this.#sunElevOverride : Math.asin(sz);
      sunVis =
        this.#sunVisOverride !== null
          ? this.#sunVisOverride
          : clamp(this.#lightSample.sunVisible, 0, 1);
      skyLight =
        this.#skyLightOverride !== null
          ? this.#skyLightOverride
          : clamp(this.#lightSample.skyLight, 0, 1);
    }

    // Twilight rose-gold peaks around golden hour / civil twilight (sunElevRad in [-0.08, 0.24]).
    const twilightRise = smoothstep(-0.14, 0.02, sunElevRad);
    const twilightFall = 1 - smoothstep(0.08, 0.34, sunElevRad);
    const twilightWeight = clamp(twilightRise * twilightFall, 0, 1);
    const sunGain = clamp(sunVis * smoothstep(-0.12, 0.08, sunElevRad), 0, 1);
    const brightness = clamp(0.32 + 0.68 * Math.max(skyLight, sunGain), 0.28, 1.0);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.6, 1.4) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.6, 1.4) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.6, 1.4) : 1;

    const u = this.#uniforms;
    // params: animTimeS, maxAlpha, twilightWeight, brightness
    u[0] = animTimeS;
    u[1] = WINGTIP_TRAILS_MAX_ALPHA;
    u[2] = twilightWeight;
    u[3] = brightness;
    // dayColor: luminous pearl-white
    u[4] = 0.94 * starR;
    u[5] = 0.96 * starG;
    u[6] = 0.99 * starB;
    u[7] = 0;
    // twilightColor: warm rose-gold sunlit condensation
    u[8] = 1.1;
    u[9] = 0.64;
    u[10] = 0.54;
    u[11] = 0;
    // nightColor: soft silver-blue archlight/starlight tint
    u[12] = 0.38;
    u[13] = 0.48;
    u[14] = 0.68;
    u[15] = 0;
    // lighting: sunGain
    u[16] = sunGain;
    u[17] = 0;
    u[18] = 0;
    u[19] = 0;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      u32SliceChanged(this.#uniformsU32, this.#lastUniformsU32, WINGTIP_TRAILS_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      copyU32Slice(this.#uniformsU32, this.#lastUniformsU32, WINGTIP_TRAILS_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      uploadedBytes += WINGTIP_TRAILS_UNIFORM_BYTES;
    }

    const instFloats = visible * WINGTIP_TRAILS_INSTANCE_FLOATS;
    if (
      this.#lastUploadedInstanceCount !== visible ||
      u32SliceChanged(this.#storageU32, this.#lastStorageU32, instFloats)
    ) {
      const instBytes = visible * WINGTIP_TRAILS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuf,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        instBytes,
      );
      copyU32Slice(this.#storageU32, this.#lastStorageU32, instFloats);
      this.#lastUploadedInstanceCount = visible;
      uploadedBytes += instBytes;
    }

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'wingtip-trails.bg',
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
      shared.encoder.draw(WINGTIP_TRAILS_VERTS_PER_INSTANCE, visible, 0, 0);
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
        pass.draw(WINGTIP_TRAILS_VERTS_PER_INSTANCE, visible, 0, 0);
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
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordSkip(reason: WingtipTrailsSkipReason): void {
    this.#stats.visibleCount = 0;
    this.#stats.drawCalls = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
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
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
  }
}

export function createWingtipTrailsPass(opts: WingtipTrailsPassOptions = {}): WingtipTrailsPass {
  return new WingtipTrailsPass(opts);
}

const factory: RenderPassFactory = () => createWingtipTrailsPass();
export default factory;
