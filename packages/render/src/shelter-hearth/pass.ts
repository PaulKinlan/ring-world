// Auto-discovered M5 Warm Shelter Hearth Embers, Rising Smoke Plumes & Night-Shelter Beacon Glow
// pass (`?flags=shelter-hearth`, verified-unused order 311 = PASS_ORDER.clouds + 1).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`,
// dual `shader-f16` + `f32` fallback, strict Option B even-6/odd-3 glass exclusion, strict vacuum
// honesty (zero combustion smoke/sparks -> electric induction beacon glow only), zero per-frame
// allocations, and exact 0-byte `reducedMotion` freeze.
import {
  absS,
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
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
import firelightBodyWgsl from './firelight.wgsl?raw';
import {
  defaultShelterHearthHeightSampler,
  fillCameraBasisInto,
  packShelterHearthsInto,
} from './model.ts';
import shelterHearthBodyWgsl from './shelter-hearth.wgsl?raw';
import {
  createShelterHearthPackResult,
  createShelterHearthScratch,
  resolveShelterHearthAirDensity,
  SHELTER_HEARTH_FIRELIGHT_HDR_CAP,
  SHELTER_HEARTH_FLAG,
  SHELTER_HEARTH_HDR_CAP,
  SHELTER_HEARTH_INSTANCE_BYTES,
  SHELTER_HEARTH_INSTANCE_FLOATS,
  SHELTER_HEARTH_LOW_INSTANCES,
  SHELTER_HEARTH_MAX_AGL_M,
  SHELTER_HEARTH_MAX_INSTANCES,
  SHELTER_HEARTH_PASS_ORDER,
  SHELTER_HEARTH_UNIFORM_BYTES,
  SHELTER_HEARTH_UNIFORM_FLOATS,
  SHELTER_HEARTH_VERTS_PER_INSTANCE,
  type ShelterHearthHeightSampler,
  type ShelterHearthPackOptions,
  type ShelterHearthPassStats,
  type ShelterHearthSkipReason,
  type ShelterHearthSource,
} from './types.ts';

/** Feature flag gating M5 shelter hearth embers, smoke plumes & night-shelter beacons (`?flags=shelter-hearth`). */
export const flag = SHELTER_HEARTH_FLAG;
export { SHELTER_HEARTH_HDR_CAP, SHELTER_HEARTH_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const SH_F32_ALIASES = 'alias shf16 = f32;\nalias shvec3 = vec3<f32>;\nalias shvec4 = vec4<f32>;';
const SH_F16_ALIASES =
  'enable f16;\nalias shf16 = f16;\nalias shvec3 = vec3<f16>;\nalias shvec4 = vec4<f16>;';

/** Composes WGSL for `ShelterHearthPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildShelterHearthShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? SH_F16_ALIASES : SH_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    shelterHearthBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` path exported for static/unit checks). */
export const SHELTER_HEARTH_SHADER_WGSL = buildShelterHearthShaderWgsl(false);
export const SHELTER_HEARTH_SHADER_F16_WGSL = buildShelterHearthShaderWgsl(true);

/** Composes deferred ground/rock firelight WGSL shared by `ShelterHearthPass` and `SignalFiresPass`. */
export function buildShelterHearthFirelightShaderWgsl(): string {
  return composeWgsl(FRAME_UNIFORMS_WGSL, CYLINDER_MATH_WGSL, firelightBodyWgsl);
}

/** Full composed deferred firelight WGSL source (exported for static/unit/compile checks). */
export const SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL = buildShelterHearthFirelightShaderWgsl();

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

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

export interface ShelterHearthPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly firelightEnabled?: boolean;
  readonly hearths?: readonly ShelterHearthSource[] | null;
  readonly heightSampler?: ShelterHearthHeightSampler;
  readonly packOptions?: ShelterHearthPackOptions;
}

export interface ShelterHearthDebugOverride {
  readonly skyLight?: number | null;
  readonly wind?: readonly [number, number] | null;
  readonly airDensity?: number | null;
}

export class ShelterHearthPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'shelter-hearth';
  readonly order = SHELTER_HEARTH_PASS_ORDER;

  #initToken = 0;
  #device: GPUDevice | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #layout: GPUBindGroupLayout | null = null;
  #firelightPipeline: GPURenderPipeline | null = null;
  #firelightLayout: GPUBindGroupLayout | null = null;
  #uniformBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameBuffer: GPUBuffer | null = null;
  #firelightBindGroup: GPUBindGroup | null = null;
  #boundFirelightFrameBuffer: GPUBuffer | null = null;
  #boundFirelightDepthView: GPUTextureView | null = null;
  #ring: RingSpec | null = null;

  #active: boolean;
  #reducedMotion: boolean;
  #firelightEnabled: boolean;
  #hearths: readonly ShelterHearthSource[] | null;
  #heightSampler: ShelterHearthHeightSampler;
  readonly #packOptsHigh: {
    maxInstances: number;
    maxDistM?: number;
    fallbackEnabled?: boolean;
    airDensityOverride?: number | null;
  };
  readonly #packOptsLow: {
    maxInstances: number;
    maxDistM?: number;
    fallbackEnabled?: boolean;
    airDensityOverride?: number | null;
  };

  #skyLightOverride: number | null = null;
  #windOverride: readonly [number, number] | null = null;
  #airDensityOverride: number | null = null;
  #usingF16 = false;
  lastUsedF16 = false;
  lastUploadedBytes = 0;

  readonly #scratch = createShelterHearthScratch();
  readonly #packResult = createShelterHearthPackResult();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(SHELTER_HEARTH_UNIFORM_FLOATS);
  readonly #lastUploadedUniforms = new Float32Array(SHELTER_HEARTH_UNIFORM_FLOATS);
  #hasUploadedUniforms = false;
  readonly #instances = new Float32Array(
    SHELTER_HEARTH_MAX_INSTANCES * SHELTER_HEARTH_INSTANCE_FLOATS,
  );
  readonly #lastUploadedInstances = new Float32Array(
    SHELTER_HEARTH_MAX_INSTANCES * SHELTER_HEARTH_INSTANCE_FLOATS,
  );
  #lastUploadedInstanceCount = -1;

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

  readonly #stats: ShelterHearthPassStats = {
    drawCalls: 0,
    firelightDrawCalls: 0,
    visibleCount: 0,
    vacuumMode: false,
    excludedOptionB: 0,
    frustumCulled: 0,
    usedFallback: false,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usingF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: ShelterHearthPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#firelightEnabled = options.firelightEnabled ?? true;
    this.#hearths = options.hearths ?? null;
    this.#heightSampler = options.heightSampler ?? defaultShelterHearthHeightSampler;
    const baseOpts = options.packOptions;
    this.#airDensityOverride = baseOpts?.airDensityOverride ?? null;
    this.#packOptsHigh = {
      maxInstances: baseOpts?.maxInstances ?? SHELTER_HEARTH_MAX_INSTANCES,
      maxDistM: baseOpts?.maxDistM,
      fallbackEnabled: baseOpts?.fallbackEnabled,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#packOptsLow = {
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? SHELTER_HEARTH_MAX_INSTANCES,
        SHELTER_HEARTH_LOW_INSTANCES,
      ),
      maxDistM: baseOpts?.maxDistM,
      fallbackEnabled: baseOpts?.fallbackEnabled,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#passDesc = {
      label: 'shelter-hearth.standalone',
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

  get firelightEnabled(): boolean {
    return this.#firelightEnabled;
  }

  setFirelightEnabled(enabled: boolean): void {
    this.#firelightEnabled = !!enabled;
  }

  get usingF16(): boolean {
    return this.#usingF16;
  }

  setHearths(hearths: readonly ShelterHearthSource[] | null): void {
    this.#hearths = hearths;
  }

  setHeightSampler(sampler: ShelterHearthHeightSampler): void {
    this.#heightSampler = sampler;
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

  setDebugOverride(override: ShelterHearthDebugOverride): void {
    if ('skyLight' in override) {
      const sl = override.skyLight;
      this.#skyLightOverride =
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0, 1.5) : null;
    }
    if ('wind' in override) {
      const w = override.wind;
      if (w && w.length === 2 && Number.isFinite(w[0]) && Number.isFinite(w[1])) {
        this.#windOverride = [w[0], w[1]];
      } else {
        this.#windOverride = null;
      }
    }
    if ('airDensity' in override) {
      this.setAirDensityOverride(override.airDensity ?? null);
    }
  }

  getStats(): Readonly<ShelterHearthPassStats> {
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
      const useF16 = device.features?.has('shader-f16') === true;
      const layout = device.createBindGroupLayout({
        label: 'shelter-hearth.bgl',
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
        label: 'shelter-hearth.layout',
        bindGroupLayouts: [layout],
      });
      const module = device.createShaderModule({
        label: 'shelter-hearth.shader',
        code: buildShelterHearthShaderWgsl(useF16),
      });
      const desc: GPURenderPipelineDescriptor = {
        label: 'shelter-hearth.pipeline',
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

      const pipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(desc)
          : device.createRenderPipeline(desc);
      if (token !== this.#initToken) return;

      const firelightLayout = device.createBindGroupLayout({
        label: 'shelter-hearth.firelight.bgl',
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
          {
            binding: 3,
            visibility: GPU_STAGE_FRAGMENT,
            texture: { sampleType: 'depth' },
          },
        ],
      });
      const firelightPipelineLayout = device.createPipelineLayout({
        label: 'shelter-hearth.firelight.layout',
        bindGroupLayouts: [firelightLayout],
      });
      const firelightModule = device.createShaderModule({
        label: 'shelter-hearth.firelight.shader',
        code: SHELTER_HEARTH_FIRELIGHT_SHADER_WGSL,
      });
      const firelightDesc: GPURenderPipelineDescriptor = {
        label: 'shelter-hearth.firelight.pipeline',
        layout: firelightPipelineLayout,
        vertex: { module: firelightModule, entryPoint: 'vsFirelight' },
        fragment: {
          module: firelightModule,
          entryPoint: 'fsFirelight',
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
          depthCompare: 'always',
        },
      };
      const firelightPipeline =
        typeof device.createRenderPipelineAsync === 'function'
          ? await device.createRenderPipelineAsync(firelightDesc)
          : device.createRenderPipeline(firelightDesc);
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'shelter-hearth.uniforms',
        size: SHELTER_HEARTH_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'shelter-hearth.instances',
        size: SHELTER_HEARTH_MAX_INSTANCES * SHELTER_HEARTH_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#firelightLayout = firelightLayout;
      this.#firelightPipeline = firelightPipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usingF16 = useF16;
      this.lastUsedF16 = useF16;
      this.#hasUploadedUniforms = false;
      this.#lastUploadedInstanceCount = -1;
      this.lastUploadedBytes = 0;
      this.#stats.usingF16 = useF16;
      this.#stats.lastUploadedBytes = 0;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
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
    const shared = ctx.sharedColorPass;
    const canCoalesce = Boolean(shared?.encoder && (shared.hasDepth || shared.hasReadOnlyDepth));
    if (
      !device ||
      !pipeline ||
      !uniformBuf ||
      !instanceBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce &&
        (!ctx.colorView ||
          !ctx.depthView ||
          !ctx.encoder ||
          typeof ctx.encoder.beginRenderPass !== 'function'))
    ) {
      this.#recordSkip('uninitialized', false, 0, 0, false);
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
      this.#recordSkip('zero-viewport', false, 0, 0, false);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!this.#active || !ring) {
      this.#recordSkip('disabled', false, 0, 0, false);
      return;
    }

    const camS = absS(ctx.view);
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const fovRad = Number.isFinite(ctx.view.fovRad) ? ctx.view.fovRad : 1.15;
    const aspect = rawW / Math.max(1, rawH);

    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packShelterHearthsInto(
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
      this.#hearths,
      this.#heightSampler,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(
        packed.skipReason,
        packed.vacuumMode,
        packed.excludedOptionB,
        packed.frustumCulled,
        packed.usedFallback,
      );
      return;
    }

    const safeViewTime = Number.isFinite(ctx.view.timeS) ? ctx.view.timeS : 0;
    frameLightAtInto(ring, camS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : clamp(this.#lightSample.skyLight, 0.02, 1.5);
    const sunVisible =
      this.#skyLightOverride !== null
        ? smoothstep(0.22, 0.72, this.#skyLightOverride)
        : clamp(this.#lightSample.sunVisible, 0, 1);

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

    const airDensity = resolveShelterHearthAirDensity(ring, this.#airDensityOverride);
    const windS = this.#windOverride ? this.#windOverride[0] : 1.8;
    const windU = this.#windOverride ? this.#windOverride[1] : 0.6;

    const animTimeS = this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : ctx.timeS % 3600;
    const groundAtCam = this.#heightSampler(ring, camS, camU);
    const camAGL = Number.isFinite(groundAtCam) ? Math.max(0, camH - groundAtCam) : camH;
    const altFade =
      1 - smoothstep(SHELTER_HEARTH_MAX_AGL_M * 0.72, SHELTER_HEARTH_MAX_AGL_M, camAGL);

    fillCameraBasisInto(yaw, pitch, this.#scratch.basis);
    const rx = this.#scratch.basis[3] ?? 0;
    const ry = this.#scratch.basis[4] ?? 1;
    const rz = this.#scratch.basis[5] ?? 0;
    const ux = this.#scratch.basis[6] ?? 0;
    const uy = this.#scratch.basis[7] ?? 0;
    const uz = this.#scratch.basis[8] ?? 1;

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = altFade;
    u[2] = SHELTER_HEARTH_HDR_CAP;
    u[3] = skyLight;
    u[4] = rx;
    u[5] = ry;
    u[6] = rz;
    u[7] = Math.sin(pitch);
    u[8] = ux;
    u[9] = uy;
    u[10] = uz;
    u[11] = this.#reducedMotion ? 1 : 0;
    u[12] = windS;
    u[13] = windU;
    u[14] = starR;
    u[15] = starG;
    u[16] = starB;
    u[17] = camH;
    u[18] = ring.radiusM;
    u[19] = airDensity;
    u[20] = ctx.quality === 'low' ? 0 : 1;
    u[21] = this.#firelightEnabled ? 1 : 0;
    u[22] = SHELTER_HEARTH_FIRELIGHT_HDR_CAP;
    u[23] = sunVisible;

    let uploadedBytes = 0;
    let uniformChanged = !this.#hasUploadedUniforms;
    if (!uniformChanged) {
      for (let i = 0; i < SHELTER_HEARTH_UNIFORM_FLOATS; i++) {
        if (u[i] !== this.#lastUploadedUniforms[i]) {
          uniformChanged = true;
          break;
        }
      }
    }
    if (uniformChanged) {
      device.queue.writeBuffer(uniformBuf, 0, u);
      for (let i = 0; i < SHELTER_HEARTH_UNIFORM_FLOATS; i++) {
        this.#lastUploadedUniforms[i] = u[i] as number;
      }
      this.#hasUploadedUniforms = true;
      uploadedBytes += SHELTER_HEARTH_UNIFORM_BYTES;
    }

    const instFloats = packed.visibleCount * SHELTER_HEARTH_INSTANCE_FLOATS;
    let instChanged = packed.visibleCount !== this.#lastUploadedInstanceCount;
    if (!instChanged) {
      for (let i = 0; i < instFloats; i++) {
        if (this.#instances[i] !== this.#lastUploadedInstances[i]) {
          instChanged = true;
          break;
        }
      }
    }
    if (instChanged) {
      const instBytes = packed.visibleCount * SHELTER_HEARTH_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instBytes,
      );
      for (let i = 0; i < instFloats; i++) {
        this.#lastUploadedInstances[i] = this.#instances[i] as number;
      }
      this.#lastUploadedInstanceCount = packed.visibleCount;
      uploadedBytes += instBytes;
    }
    this.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'shelter-hearth.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    const canDrawFirelight = Boolean(
      this.#firelightEnabled &&
        this.#firelightPipeline &&
        this.#firelightLayout &&
        ctx.depthView &&
        (!canCoalesce || shared?.hasReadOnlyDepth),
    );
    if (
      canDrawFirelight &&
      this.#firelightLayout &&
      ctx.depthView &&
      (!this.#firelightBindGroup ||
        this.#boundFirelightFrameBuffer !== ctx.frameUniforms ||
        this.#boundFirelightDepthView !== ctx.depthView)
    ) {
      this.#firelightBindGroup = device.createBindGroup({
        label: 'shelter-hearth.firelight.bg',
        layout: this.#firelightLayout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
          { binding: 3, resource: ctx.depthView },
        ],
      });
      this.#boundFirelightFrameBuffer = ctx.frameUniforms;
      this.#boundFirelightDepthView = ctx.depthView;
    }

    if (canCoalesce && shared?.encoder) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      if (canDrawFirelight && this.#firelightPipeline && this.#firelightBindGroup) {
        shared.encoder.setPipeline(this.#firelightPipeline);
        shared.encoder.setBindGroup(0, this.#firelightBindGroup);
        shared.encoder.draw(SHELTER_HEARTH_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      }
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(SHELTER_HEARTH_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      this.#recordDraw(packed, true, uploadedBytes, canDrawFirelight);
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
      if (canDrawFirelight && this.#firelightPipeline && this.#firelightBindGroup) {
        pass.setPipeline(this.#firelightPipeline);
        pass.setBindGroup(0, this.#firelightBindGroup);
        pass.draw(SHELTER_HEARTH_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
      }
      pass.setPipeline(pipeline);
      pass.setBindGroup(0, this.#bindGroup);
      pass.draw(SHELTER_HEARTH_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
    } finally {
      try {
        pass?.end();
      } finally {
        this.#colorAttachment.view = undefined as unknown as GPUTextureView;
        this.#depthAttachment.view = undefined as unknown as GPUTextureView;
      }
    }

    this.#recordDraw(packed, false, uploadedBytes, canDrawFirelight);
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyResources();
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
    this.#device = null;
    this.#ring = null;
    this.#usingF16 = false;
    this.lastUsedF16 = false;
    this.#hasUploadedUniforms = false;
    this.#lastUploadedInstanceCount = -1;
    this.lastUploadedBytes = 0;
    this.#stats.drawCalls = 0;
    this.#stats.firelightDrawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.vacuumMode = false;
    this.#stats.excludedOptionB = 0;
    this.#stats.frustumCulled = 0;
    this.#stats.usedFallback = false;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usingF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordDraw(
    packed: {
      visibleCount: number;
      vacuumMode: boolean;
      excludedOptionB: number;
      frustumCulled: number;
      usedFallback: boolean;
    },
    coalesced: boolean,
    uploadedBytes: number,
    drewFirelight: boolean,
  ): void {
    this.#stats.firelightDrawCalls = drewFirelight ? 1 : 0;
    this.#stats.drawCalls = drewFirelight ? 2 : 1;
    this.#stats.visibleCount = packed.visibleCount;
    this.#stats.vacuumMode = packed.vacuumMode;
    this.#stats.excludedOptionB = packed.excludedOptionB;
    this.#stats.frustumCulled = packed.frustumCulled;
    this.#stats.usedFallback = packed.usedFallback;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usingF16 = this.#usingF16;
    this.#stats.lastUploadedBytes = uploadedBytes;
  }

  #recordSkip(
    reason: ShelterHearthSkipReason,
    vacuumMode: boolean,
    excludedOptionB: number,
    frustumCulled: number,
    usedFallback: boolean,
  ): void {
    this.lastUploadedBytes = 0;
    this.#stats.drawCalls = 0;
    this.#stats.firelightDrawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.vacuumMode = vacuumMode;
    this.#stats.excludedOptionB = excludedOptionB;
    this.#stats.frustumCulled = frustumCulled;
    this.#stats.usedFallback = usedFallback;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = reason;
    this.#stats.lastUploadedBytes = 0;
  }

  #destroyResources(): void {
    safeDestroy(this.#uniformBuffer);
    safeDestroy(this.#instanceBuffer);
    this.#uniformBuffer = null;
    this.#instanceBuffer = null;
    this.#bindGroup = null;
    this.#boundFrameBuffer = null;
    this.#firelightBindGroup = null;
    this.#boundFirelightFrameBuffer = null;
    this.#boundFirelightDepthView = null;
    this.#pipeline = null;
    this.#layout = null;
    this.#firelightPipeline = null;
    this.#firelightLayout = null;
  }
}

export function createShelterHearthPass(opts: ShelterHearthPassOptions = {}): ShelterHearthPass {
  return new ShelterHearthPass(opts);
}

const factory: RenderPassFactory = () => createShelterHearthPass();
export default factory;
