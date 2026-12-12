// Auto-discovered 3D atmospheric wind-streamline & ridge-lift ribbon render pass
// (`?flags=wind-ribbons`, order 303). Coalesces cleanly into any depth-attached
// `ctx.sharedColorPass` (depthWriteEnabled: false, reversed-Z depthCompare: 'greater-equal'),
// supports shader-f16 + f32 fallback, excludes O'Neill Option B window strips, and allocates
// zero heap objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  type RenderPass,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { createLightSample } from '@arcward/light';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '../sky/cylinder-sources.ts';
import { frameLightAtInto } from '../sky/light-compat.ts';
import { CYLINDER_MATH_WGSL, composeWgsl } from '../wgsl/index.ts';
import {
  createWindRibbonsPackScratch,
  packWindRibbonsInto,
  WIND_RIBBON_INSTANCE_BYTES,
  WIND_RIBBON_INSTANCE_FLOATS,
  WIND_RIBBON_UNIFORM_BYTES,
  WIND_RIBBON_UNIFORM_FLOATS,
  WIND_RIBBON_VERTS_PER_INSTANCE,
  WIND_RIBBONS_DEFAULT_MAX_DIST_M,
  WIND_RIBBONS_FLAG,
  WIND_RIBBONS_MAX_ALPHA,
  WIND_RIBBONS_MAX_VISIBLE,
  WIND_RIBBONS_PASS_ORDER,
  type WindGroundSampler,
  type WindRibbonsPassStats,
  type WindRibbonsSkipReason,
  windRibbonsSkipReason,
  wrapWindRibbonsAbsS,
} from './placement.ts';
import windRibbonsBodyWgsl from './wind-ribbons.wgsl?raw';

/** Feature flag gating 3D wind-streamline ribbons (`?flags=wind-ribbons`). */
export const flag = WIND_RIBBONS_FLAG;
export { WIND_RIBBONS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const WR_F32_ALIASES = 'alias wrf16 = f32;\nalias wrvec4 = vec4<f32>;';
const WR_F16_ALIASES = 'enable f16;\nalias wrf16 = f16;\nalias wrvec4 = vec4<f16>;';

/** Composes WGSL for `WindRibbonsPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildWindRibbonsShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? WR_F16_ALIASES : WR_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    windRibbonsBodyWgsl,
  );
}

/** Full composed WGSL shader source (`f32` fallback exported for unit/static inspection). */
export const WIND_RIBBONS_SHADER_WGSL = buildWindRibbonsShaderWgsl(false);
export const WIND_RIBBONS_SHADER_F16_WGSL = buildWindRibbonsShaderWgsl(true);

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

export interface WindRibbonsPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly maxDistM?: number;
  readonly groundSampler?: WindGroundSampler;
}

export interface WindRibbonsFrameContext extends HifiFrameContext {
  readonly windS?: number;
  readonly windU?: number;
  readonly windRibbonsTimeS?: number;
}

export class WindRibbonsPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'wind-ribbons';
  readonly order = WIND_RIBBONS_PASS_ORDER;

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
  #maxDistM: number;
  #groundSampler: WindGroundSampler | undefined;
  #sunVisibleOverride: number | null = null;
  #usedF16 = false;

  readonly #scratch = createWindRibbonsPackScratch();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(WIND_RIBBON_UNIFORM_FLOATS);
  readonly #uniformBits: Uint32Array;
  readonly #uploadedUniforms = new Uint32Array(WIND_RIBBON_UNIFORM_FLOATS);
  readonly #storage = new Float32Array(WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS);
  readonly #storageBits: Uint32Array;
  readonly #uploadedStorage = new Uint32Array(
    WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS,
  );
  #hasUploadedUniforms = false;
  #hasUploadedStorage = false;
  #lastUploadedStorageFloats = 0;
  readonly #camPos: { ts0: number; s: number; u: number; h: number } = {
    ts0: 0,
    s: 0,
    u: 0,
    h: 0,
  };
  readonly #packOpts: {
    maxDistM: number;
    windS: number;
    windU: number;
    reducedMotion: boolean;
    groundSampler: WindGroundSampler | undefined;
  };
  readonly #stats: WindRibbonsPassStats = {
    visibleCount: 0,
    drawCalls: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    lastPackMs: 0,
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

  constructor(opts: WindRibbonsPassOptions = {}) {
    this.#active = opts.active ?? true;
    this.#reducedMotion = opts.reducedMotion ?? false;
    this.#uniformBits = new Uint32Array(
      this.#uniforms.buffer,
      this.#uniforms.byteOffset,
      WIND_RIBBON_UNIFORM_FLOATS,
    );
    this.#storageBits = new Uint32Array(
      this.#storage.buffer,
      this.#storage.byteOffset,
      WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_FLOATS,
    );
    this.#maxDistM =
      opts.maxDistM !== undefined && Number.isFinite(opts.maxDistM)
        ? clamp(opts.maxDistM, 160, 3_200)
        : WIND_RIBBONS_DEFAULT_MAX_DIST_M;
    this.#groundSampler = opts.groundSampler;
    this.#packOpts = {
      maxDistM: this.#maxDistM,
      windS: 0,
      windU: 0,
      reducedMotion: this.#reducedMotion,
      groundSampler: this.#groundSampler,
    };
    this.#passDesc = {
      label: 'wind-ribbons',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  get stats(): Readonly<WindRibbonsPassStats> {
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
    this.#packOpts.reducedMotion = this.#reducedMotion;
  }

  setGroundSampler(sampler: WindGroundSampler | undefined): void {
    this.#groundSampler = sampler;
    this.#packOpts.groundSampler = sampler;
  }

  setSunVisibleOverride(sunVisible: number | null): void {
    this.#sunVisibleOverride =
      sunVisible !== null && Number.isFinite(sunVisible) ? clamp(sunVisible, 0, 1) : null;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let storageBuffer: GPUBuffer | null = null;
    try {
      const layout = device.createBindGroupLayout({
        label: 'wind-ribbons.bgl',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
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
        label: 'wind-ribbons.layout',
        bindGroupLayouts: [layout],
      });
      const compilePipeline = async (f16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: f16 ? 'wind-ribbons.shader.f16' : 'wind-ribbons.shader.f32',
          code: f16 ? WIND_RIBBONS_SHADER_F16_WGSL : WIND_RIBBONS_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'wind-ribbons.pipeline',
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
                    srcFactor: 'src-alpha',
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
        if (token !== this.#initToken) return;
        useF16 = false;
        pipeline = await compilePipeline(false);
      }
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'wind-ribbons.uniforms',
        size: WIND_RIBBON_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      storageBuffer = device.createBuffer({
        label: 'wind-ribbons.instances',
        size: WIND_RIBBONS_MAX_VISIBLE * WIND_RIBBON_INSTANCE_BYTES,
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
      this.#hasUploadedUniforms = false;
      this.#hasUploadedStorage = false;
      this.#lastUploadedStorageFloats = 0;
      this.#stats.usedF16 = useF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(storageBuffer);
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as WindRibbonsFrameContext;
    const shared = ctx?.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    const device = this.#device;
    const pipeline = this.#pipeline;
    const uniformBuf = this.#uniformBuffer;
    const storageBuf = this.#storageBuffer;
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !storageBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized');
      return;
    }
    if (!(ctx.width > 0) || !(ctx.height > 0)) {
      this.#recordSkip('zero-viewport');
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    const skip = windRibbonsSkipReason(ring, ctx.view.h, this.#active);
    if (skip !== 'ok' || !ring) {
      this.#recordSkip(skip);
      return;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;
    this.#packOpts.windS =
      typeof ctx.windS === 'number' && Number.isFinite(ctx.windS) ? ctx.windS : 0;
    this.#packOpts.windU =
      typeof ctx.windU === 'number' && Number.isFinite(ctx.windU) ? ctx.windU : 0;

    const visible = packWindRibbonsInto(
      ring,
      this.#camPos as RingPos,
      this.#storage,
      this.#scratch,
      this.#packOpts,
    );
    if (visible <= 0) {
      this.#recordSkip('empty');
      return;
    }

    const rawTimeS = ctx.windRibbonsTimeS ?? ctx.timeS;
    const animTimeS =
      this.#reducedMotion || !Number.isFinite(rawTimeS) ? 0 : floorMod(rawTimeS, 3600);
    let sunVis: number;
    if (this.#sunVisibleOverride !== null) {
      sunVis = this.#sunVisibleOverride;
    } else {
      const camAbsS = wrapWindRibbonsAbsS(this.#camPos as RingPos, ring.circumferenceM);
      const lightTimeS = this.#reducedMotion
        ? 0
        : Number.isFinite(ctx.view.timeS)
          ? floorMod(ctx.view.timeS, 86_400)
          : 0;
      frameLightAtInto(
        ring,
        Number.isFinite(camAbsS) ? camAbsS : 0,
        this.#camPos.u,
        lightTimeS,
        this.#lightSample,
        this.#cylinderSources,
      );
      sunVis = clamp(this.#lightSample.sunVisible, 0, 1);
    }
    const densityGain = clamp((ring.atmosphere?.density ?? 1) * 0.72 + 0.28, 0.35, 1.0);

    const u = this.#uniforms;
    // params: animTimeS, sunVis, maxAlpha, densityGain
    u[0] = animTimeS;
    u[1] = sunVis;
    u[2] = WIND_RIBBONS_MAX_ALPHA;
    u[3] = densityGain;
    // laminarColor: sunlit crisp sky-mist RGB + ambient floor
    u[4] = 0.88;
    u[5] = 0.94;
    u[6] = 1.0;
    u[7] = 0.24;
    // ridgeColor: warm sunlit pearl-gold/amber ridge-lift accent
    u[8] = 1.0;
    u[9] = 0.9;
    u[10] = 0.68;
    u[11] = 0;
    // nightColor: soft moonlit/archlight silver-blue airflow cue
    u[12] = 0.11;
    u[13] = 0.16;
    u[14] = 0.24;
    u[15] = 0;
    u[16] = 0;
    u[17] = 0;
    u[18] = 0;
    u[19] = 0;

    let uploadedBytes = 0;
    if (
      !this.#hasUploadedUniforms ||
      hasBitChanges(this.#uniformBits, this.#uploadedUniforms, WIND_RIBBON_UNIFORM_FLOATS)
    ) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      copyBits(this.#uniformBits, this.#uploadedUniforms, WIND_RIBBON_UNIFORM_FLOATS);
      this.#hasUploadedUniforms = true;
      uploadedBytes += WIND_RIBBON_UNIFORM_BYTES;
    }

    const storageFloats = visible * WIND_RIBBON_INSTANCE_FLOATS;
    if (
      !this.#hasUploadedStorage ||
      this.#lastUploadedStorageFloats !== storageFloats ||
      hasBitChanges(this.#storageBits, this.#uploadedStorage, storageFloats)
    ) {
      const storageBytes = visible * WIND_RIBBON_INSTANCE_BYTES;
      device.queue.writeBuffer(
        storageBuf,
        0,
        this.#storage.buffer,
        this.#storage.byteOffset,
        storageBytes,
      );
      copyBits(this.#storageBits, this.#uploadedStorage, storageFloats);
      this.#hasUploadedStorage = true;
      this.#lastUploadedStorageFloats = storageFloats;
      uploadedBytes += storageBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'wind-ribbons.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: storageBuf } },
        ],
      });
      this.#boundFrameUniforms = ctx.frameUniforms;
    }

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
      shared.encoder.draw(WIND_RIBBON_VERTS_PER_INSTANCE, visible, 0, 0);
      this.#stats.lastCoalesced = true;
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
        pass.draw(WIND_RIBBON_VERTS_PER_INSTANCE, visible, 0, 0);
      } finally {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
      this.#stats.lastCoalesced = false;
    }

    this.#stats.visibleCount = visible;
    this.#stats.drawCalls = 1;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usedF16 = this.#usedF16;
  }

  destroy(): void {
    this.#initToken++;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#destroyResources();
    this.#device = null;
    this.#ring = null;
    this.#usedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#hasUploadedStorage = false;
    this.#lastUploadedStorageFloats = 0;
    this.#stats.usedF16 = false;
    this.#recordSkip('uninitialized');
  }

  #recordSkip(reason: WindRibbonsSkipReason): void {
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
  }
}

export function createWindRibbonsPass(opts: WindRibbonsPassOptions = {}): WindRibbonsPass {
  return new WindRibbonsPass(opts);
}

export default createWindRibbonsPass;
