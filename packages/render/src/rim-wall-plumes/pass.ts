// Auto-discovered M4/M6 Rim-Wall Orographic Condensation Plumes & End-Cap Vapor Cascades pass
// (`?flags=rim-wall-plumes`, verified-unused order 313 = PASS_ORDER.clouds + 3).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`,
// dual `shader-f16` + `f32` fallback, strict vacuum honesty (`density <= 0.05` -> 0 draws),
// underground/space/wrecked fast-skips, O'Neill Option B even-6/odd-3 Land-Strip condensation
// zones (`<= 0.85 * R`), zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.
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
import { packRimWallPlumesInto } from './model.ts';
import rimWallPlumesBodyWgsl from './rim-wall-plumes.wgsl?raw';
import {
  createRimWallPlumesPackResult,
  createRimWallPlumesScratch,
  RIM_WALL_PLUMES_FLAG,
  RIM_WALL_PLUMES_HDR_CAP,
  RIM_WALL_PLUMES_INSTANCE_BYTES,
  RIM_WALL_PLUMES_INSTANCE_FLOATS,
  RIM_WALL_PLUMES_LOW_INSTANCES,
  RIM_WALL_PLUMES_MAX_INSTANCES,
  RIM_WALL_PLUMES_PASS_ORDER,
  RIM_WALL_PLUMES_UNIFORM_BYTES,
  RIM_WALL_PLUMES_UNIFORM_FLOATS,
  RIM_WALL_PLUMES_VERTS_PER_INSTANCE,
  type RimWallPlumesHabitatMode,
  type RimWallPlumesPackOptions,
  type RimWallPlumesPassStats,
  type RimWallPlumesSkipReason,
  resolveRimWallPlumesAirDensity,
  resolveRimWallPlumesHabitatMode,
  wrapRimWallPlumesAbsS,
} from './types.ts';

/** Feature flag gating M4/M6 rim-wall orographic plumes & end-cap vapor cascades (`?flags=rim-wall-plumes`). */
export const flag = RIM_WALL_PLUMES_FLAG;
export { RIM_WALL_PLUMES_HDR_CAP, RIM_WALL_PLUMES_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const RWP_F32_ALIASES =
  'alias rwpf16 = f32;\nalias rwpvec3 = vec3<f32>;\nalias rwpvec4 = vec4<f32>;';
const RWP_F16_ALIASES =
  'enable f16;\nalias rwpf16 = f16;\nalias rwpvec3 = vec3<f16>;\nalias rwpvec4 = vec4<f16>;';

/** Composes WGSL for `RimWallPlumesPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildRimWallPlumesShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? RWP_F16_ALIASES : RWP_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    rimWallPlumesBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` path exported for static/unit checks). */
export const RIM_WALL_PLUMES_SHADER_WGSL = buildRimWallPlumesShaderWgsl(false);
export const RIM_WALL_PLUMES_SHADER_F16_WGSL = buildRimWallPlumesShaderWgsl(true);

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

export interface RimWallPlumesPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly packOptions?: RimWallPlumesPackOptions;
}

export interface RimWallPlumesDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly airDensity?: number | null;
}

export class RimWallPlumesPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'rim-wall-plumes';
  readonly order = RIM_WALL_PLUMES_PASS_ORDER;

  #initToken = 0;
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
  readonly #packOptsHigh: {
    maxInstances: number;
    maxWallDistM?: number;
    airDensityOverride?: number | null;
  };
  readonly #packOptsLow: {
    maxInstances: number;
    maxWallDistM?: number;
    airDensityOverride?: number | null;
  };

  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #airDensityOverride: number | null = null;
  #usingF16 = false;

  readonly #scratch = createRimWallPlumesScratch();
  readonly #packResult = createRimWallPlumesPackResult();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(RIM_WALL_PLUMES_UNIFORM_FLOATS);
  readonly #uniformsU32 = new Uint32Array(
    this.#uniforms.buffer,
    this.#uniforms.byteOffset,
    RIM_WALL_PLUMES_UNIFORM_FLOATS,
  );
  readonly #lastUploadedUniforms = new Uint32Array(RIM_WALL_PLUMES_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS,
  );
  readonly #instancesU32 = new Uint32Array(
    this.#instances.buffer,
    this.#instances.byteOffset,
    RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS,
  );
  readonly #lastUploadedInstances = new Uint32Array(
    RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceFloats = -1;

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

  readonly #stats: RimWallPlumesPassStats = {
    drawCalls: 0,
    habitatMode: 'open-ring',
    visibleCount: 0,
    excludedOptionB: 0,
    frustumCulled: 0,
    maxPlumeTopM: 0,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usingF16: false,
    lastUsedF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: RimWallPlumesPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    const baseOpts = options.packOptions;
    this.#airDensityOverride = baseOpts?.airDensityOverride ?? null;
    this.#packOptsHigh = {
      maxInstances: baseOpts?.maxInstances ?? RIM_WALL_PLUMES_MAX_INSTANCES,
      maxWallDistM: baseOpts?.maxWallDistM,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#packOptsLow = {
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? RIM_WALL_PLUMES_MAX_INSTANCES,
        RIM_WALL_PLUMES_LOW_INSTANCES,
      ),
      maxWallDistM: baseOpts?.maxWallDistM,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#passDesc = {
      label: 'rim-wall-plumes.standalone',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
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

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setAirDensityOverride(airDensity: number | null): void {
    const clean =
      airDensity !== null && airDensity !== undefined && Number.isFinite(airDensity)
        ? Math.max(0, airDensity)
        : null;
    this.#airDensityOverride = clean;
    this.#packOptsHigh.airDensityOverride = clean;
    this.#packOptsLow.airDensityOverride = clean;
  }

  setDebugOverride(override: RimWallPlumesDebugOverride): void {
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
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0.06, 1.4) : null;
    }
    if ('airDensity' in override) {
      this.setAirDensityOverride(override.airDensity ?? null);
    }
  }

  getStats(): Readonly<RimWallPlumesPassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = device;

    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const wantF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'rim-wall-plumes.bgl',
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
        label: 'rim-wall-plumes.layout',
        bindGroupLayouts: [layout],
      });

      const compilePipeline = async (useF16: boolean): Promise<GPURenderPipeline | null> => {
        const module = device.createShaderModule({
          label: 'rim-wall-plumes.shader',
          code: buildRimWallPlumesShaderWgsl(useF16),
        });
        const desc: GPURenderPipelineDescriptor = {
          label: 'rim-wall-plumes.pipeline',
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
          } catch (asyncErr) {
            if (token !== this.#initToken) return null;
            if (typeof device.createRenderPipeline === 'function') {
              return device.createRenderPipeline(desc);
            }
            throw asyncErr;
          }
        }
        if (typeof device.createRenderPipeline === 'function') {
          return device.createRenderPipeline(desc);
        }
        return null;
      };

      let usedF16 = wantF16;
      let pipeline: GPURenderPipeline | null = null;
      if (wantF16) {
        try {
          pipeline = await compilePipeline(true);
        } catch {
          if (token !== this.#initToken) return;
          usedF16 = false;
          pipeline = await compilePipeline(false);
        }
      } else {
        pipeline = await compilePipeline(false);
      }
      if (token !== this.#initToken || !pipeline) {
        if (token === this.#initToken) {
          this.#device = null;
        }
        return;
      }

      uniformBuffer = device.createBuffer({
        label: 'rim-wall-plumes.uniforms',
        size: RIM_WALL_PLUMES_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'rim-wall-plumes.instances',
        size: RIM_WALL_PLUMES_MAX_INSTANCES * RIM_WALL_PLUMES_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usingF16 = usedF16;
      this.#stats.usingF16 = usedF16;
      this.#stats.lastUsedF16 = usedF16;
      this.#stats.lastUploadedBytes = 0;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceFloats = -1;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      this.#destroyResources();
      this.#device = null;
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
    const instanceBuf = this.#instanceBuffer;
    const shared = ctx?.sharedColorPass;
    const useShared = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !instanceBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!useShared &&
        (!ctx.colorView || !ctx.depthView || typeof ctx.encoder?.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized', 'open-ring', 0, 0);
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
      this.#recordSkip('zero-viewport', 'open-ring', 0, 0);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!this.#active || !ring) {
      this.#recordSkip('disabled', resolveRimWallPlumesHabitatMode(ring), 0, 0);
      return;
    }

    const camS = wrapRimWallPlumesAbsS(ctx.view.ts0, ctx.view.s, ring.circumferenceM);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const fovRad = Number.isFinite(ctx.view.fovRad) ? ctx.view.fovRad : 1.15;
    const aspect = rawW / Math.max(1, rawH);

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packRimWallPlumesInto(
      this.#instances,
      this.#scratch,
      this.#packResult,
      ring,
      camS,
      camU,
      camH,
      yaw,
      pitch,
      fovRad,
      aspect,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(
        packed.skipReason,
        packed.habitatMode,
        packed.excludedOptionB,
        packed.frustumCulled,
      );
      return;
    }

    const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
    frameLightAtInto(
      ring,
      camS,
      camU,
      this.#reducedMotion ? 0 : safeViewTime,
      this.#lightSample,
      this.#cylinderSources,
    );
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : clamp(this.#lightSample.sunVisible, 0, 1);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0.06, 1.4);

    const sunXRaw = sunDir[0] ?? 0.72;
    const sunYRaw = sunDir[1] ?? 0.36;
    const sunZRaw = sunDir[2] ?? 0.22;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

    const airDensity = resolveRimWallPlumesAirDensity(ring, this.#airDensityOverride);
    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = RIM_WALL_PLUMES_HDR_CAP;
    u[2] = skyLight;
    u[3] = sunVis;
    u[4] = sunXRaw / sunLen;
    u[5] = sunYRaw / sunLen;
    u[6] = sunZRaw / sunLen;
    u[7] = this.#reducedMotion ? 1 : 0;
    u[8] = starR;
    u[9] = starG;
    u[10] = starB;
    u[11] = camH;
    u[12] = ring.radiusM;
    u[13] = airDensity;
    u[14] = 1.0;
    u[15] = 0;
    u[16] = 0.56 * starR;
    u[17] = 0.68 * starG;
    u[18] = 0.84 * starB;
    u[19] = 0;

    let uploadedBytes = 0;
    let uniformsDirty = !this.#hasUploadedUniforms;
    if (!uniformsDirty) {
      for (let i = 0; i < RIM_WALL_PLUMES_UNIFORM_FLOATS; i++) {
        if (this.#uniformsU32[i] !== this.#lastUploadedUniforms[i]) {
          uniformsDirty = true;
          break;
        }
      }
    }
    if (uniformsDirty) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      this.#lastUploadedUniforms.set(this.#uniformsU32);
      this.#hasUploadedUniforms = true;
      uploadedBytes += RIM_WALL_PLUMES_UNIFORM_BYTES;
    }

    const instanceFloats = packed.visibleCount * RIM_WALL_PLUMES_INSTANCE_FLOATS;
    let instancesDirty = instanceFloats !== this.#lastUploadedInstanceFloats;
    if (!instancesDirty) {
      for (let i = 0; i < instanceFloats; i++) {
        if (this.#instancesU32[i] !== this.#lastUploadedInstances[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instanceBytes = packed.visibleCount * RIM_WALL_PLUMES_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instanceBytes,
      );
      this.#lastUploadedInstances.set(this.#instancesU32.subarray(0, instanceFloats), 0);
      this.#lastUploadedInstanceFloats = instanceFloats;
      uploadedBytes += instanceBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'rim-wall-plumes.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (useShared && shared?.encoder) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(RIM_WALL_PLUMES_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#recordDraw(packed, true);
      return;
    }

    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#colorAttachment.view = ctx.colorView;
      this.#depthAttachment.view = ctx.depthView;
      pass = ctx.encoder.beginRenderPass(this.#passDesc);
      applySharedColorViewport(
        pass,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(RIM_WALL_PLUMES_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.#recordDraw(packed, false);
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyResources();
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usingF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceFloats = -1;
    this.#stats.drawCalls = 0;
    this.#stats.habitatMode = 'open-ring';
    this.#stats.visibleCount = 0;
    this.#stats.excludedOptionB = 0;
    this.#stats.frustumCulled = 0;
    this.#stats.maxPlumeTopM = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usingF16 = false;
    this.#stats.lastUsedF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordDraw(
    packed: {
      habitatMode: RimWallPlumesHabitatMode;
      visibleCount: number;
      excludedOptionB: number;
      frustumCulled: number;
      maxPlumeTopM: number;
    },
    coalesced: boolean,
  ): void {
    this.#stats.drawCalls = 1;
    this.#stats.habitatMode = packed.habitatMode;
    this.#stats.visibleCount = packed.visibleCount;
    this.#stats.excludedOptionB = packed.excludedOptionB;
    this.#stats.frustumCulled = packed.frustumCulled;
    this.#stats.maxPlumeTopM = packed.maxPlumeTopM;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usingF16 = this.#usingF16;
    this.#stats.lastUsedF16 = this.#usingF16;
  }

  #recordSkip(
    reason: RimWallPlumesSkipReason,
    habitatMode: RimWallPlumesHabitatMode,
    excludedOptionB: number,
    frustumCulled: number,
  ): void {
    this.#stats.drawCalls = 0;
    this.#stats.habitatMode = habitatMode;
    this.#stats.visibleCount = 0;
    this.#stats.excludedOptionB = excludedOptionB;
    this.#stats.frustumCulled = frustumCulled;
    this.#stats.maxPlumeTopM = 0;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastUsedF16 = this.#usingF16;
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
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceFloats = -1;
  }
}

export function createRimWallPlumesPass(opts: RimWallPlumesPassOptions = {}): RimWallPlumesPass {
  return new RimWallPlumesPass(opts);
}

const factory: RenderPassFactory = () => createRimWallPlumesPass();
export default factory;
