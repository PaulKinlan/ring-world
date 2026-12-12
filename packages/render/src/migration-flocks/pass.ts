// Auto-discovered M3 Seasonal Sky-Migration V-Formations & High-Altitude Thermal Flocks pass
// (`?flags=migration-flocks`, verified-unused order 312 = PASS_ORDER.clouds + 2).
// Coalesces directly into any depth-attached `ctx.sharedColorPass` using HiFi-TAA-safe
// `applySharedColorViewport`, `depthWriteEnabled: false`, reversed-Z `depthCompare: 'greater-equal'`,
// dual `shader-f16` + `f32` fallback, strict vacuum honesty (`density <= 0.05` -> 0 draws),
// underground/space/wrecked fast-skips, O'Neill Option B cylinder containment (`<= 0.85 * R`),
// zero per-frame allocations, and exact 0-byte `reducedMotion` freeze.
import {
  absS,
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
import migrationFlocksBodyWgsl from './migration-flocks.wgsl?raw';
import { packMigrationFlocksInto } from './model.ts';
import {
  createMigrationFlocksPackResult,
  createMigrationFlocksScratch,
  MIGRATION_FLOCKS_FLAG,
  MIGRATION_FLOCKS_HDR_CAP,
  MIGRATION_FLOCKS_INSTANCE_BYTES,
  MIGRATION_FLOCKS_INSTANCE_FLOATS,
  MIGRATION_FLOCKS_LOW_INSTANCES,
  MIGRATION_FLOCKS_MAX_DIST_M,
  MIGRATION_FLOCKS_MAX_INSTANCES,
  MIGRATION_FLOCKS_PASS_ORDER,
  MIGRATION_FLOCKS_UNIFORM_BYTES,
  MIGRATION_FLOCKS_UNIFORM_FLOATS,
  MIGRATION_FLOCKS_VERTS_PER_INSTANCE,
  type MigrationFlocksPackOptions,
  type MigrationFlocksPassStats,
  type MigrationFlocksSkipReason,
  type MigrationFlocksState,
  resolveMigrationFlocksAirDensity,
  wrapMigrationFlocksAbsS,
} from './types.ts';

/** Feature flag gating M3 seasonal sky-migration V-formations & thermal flocks (`?flags=migration-flocks`). */
export const flag = MIGRATION_FLOCKS_FLAG;
export { MIGRATION_FLOCKS_HDR_CAP, MIGRATION_FLOCKS_PASS_ORDER };

const GPU_STAGE_VERTEX = 0x1;
const GPU_STAGE_FRAGMENT = 0x2;
const GPU_USAGE_COPY_DST = 0x08;
const GPU_USAGE_UNIFORM = 0x40;
const GPU_USAGE_STORAGE = 0x80;

const MF_F32_ALIASES = 'alias mf16 = f32;\nalias mfvec3 = vec3<f32>;\nalias mfvec4 = vec4<f32>;';
const MF_F16_ALIASES =
  'enable f16;\nalias mf16 = f16;\nalias mfvec3 = vec3<f16>;\nalias mfvec4 = vec4<f16>;';

/** Composes WGSL for `MigrationFlocksPass` (`shader-f16` packed varyings or `f32` fallback). */
export function buildMigrationFlocksShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? MF_F16_ALIASES : MF_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    migrationFlocksBodyWgsl,
  );
}

/** Full composed WGSL sources (`f32` fallback and `shader-f16` path exported for static/unit checks). */
export const MIGRATION_FLOCKS_SHADER_WGSL = buildMigrationFlocksShaderWgsl(false);
export const MIGRATION_FLOCKS_SHADER_F16_WGSL = buildMigrationFlocksShaderWgsl(true);

/** Returns true when `device` advertises `shader-f16` support. */
export function deviceHasShaderF16(device: GPUDevice | null | undefined): boolean {
  try {
    return Boolean(device?.features?.has('shader-f16'));
  } catch {
    return false;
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

export interface MigrationFlocksPassOptions {
  readonly active?: boolean;
  readonly reducedMotion?: boolean;
  readonly migrationState?: MigrationFlocksState | null;
  readonly packOptions?: MigrationFlocksPackOptions;
}

export interface MigrationFlocksDebugOverride {
  readonly sunDir?: readonly [number, number, number] | null;
  readonly sunVisible?: number | null;
  readonly skyLight?: number | null;
  readonly airDensity?: number | null;
}

export class MigrationFlocksPass implements RenderPass {
  /** `?flags=cylinder-light-sources`: a closed cylinder's light comes from its own sources (`frameLightAtInto`), as the frame light does. */
  #cylinderSources = false;

  /** Called by the Renderer with the page flags each time the pass is mounted, before its first `encode`. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#cylinderSources = flags.has(CYLINDER_LIGHT_SOURCES_FLAG);
  }

  readonly name = 'migration-flocks';
  readonly order = MIGRATION_FLOCKS_PASS_ORDER;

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
  #migrationState: MigrationFlocksState | null;
  readonly #packOptsHigh: {
    maxInstances: number;
    maxDistM?: number;
    airDensityOverride?: number | null;
  };
  readonly #packOptsLow: {
    maxInstances: number;
    maxDistM?: number;
    airDensityOverride?: number | null;
  };

  #sunDirOverride: readonly [number, number, number] | null = null;
  #sunVisOverride: number | null = null;
  #skyLightOverride: number | null = null;
  #airDensityOverride: number | null = null;
  #usingF16 = false;

  readonly #scratch = createMigrationFlocksScratch();
  readonly #packResult = createMigrationFlocksPackResult();
  readonly #lightSample = createLightSample();
  readonly #uniforms = new Float32Array(MIGRATION_FLOCKS_UNIFORM_FLOATS);
  readonly #uploadedUniforms = new Float32Array(MIGRATION_FLOCKS_UNIFORM_FLOATS);
  #uploadedUniformsValid = false;
  readonly #instances = new Float32Array(
    MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
  );
  readonly #uploadedInstances = new Float32Array(
    MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_FLOATS,
  );
  #uploadedInstancesCount = -1;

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

  readonly #stats: MigrationFlocksPassStats = {
    drawCalls: 0,
    visibleCount: 0,
    skeinCount: 0,
    thermalCount: 0,
    frustumCulledClusters: 0,
    excludedOptionBThermals: 0,
    altitudeCeilingM: 2400,
    lastCoalesced: false,
    lastSkipReason: 'uninitialized',
    usingF16: false,
    lastUploadedBytes: 0,
  };

  constructor(options: MigrationFlocksPassOptions = {}) {
    this.#active = options.active ?? true;
    this.#reducedMotion = options.reducedMotion ?? false;
    this.#migrationState = options.migrationState ?? null;
    const baseOpts = options.packOptions;
    this.#airDensityOverride = baseOpts?.airDensityOverride ?? null;
    this.#packOptsHigh = {
      maxInstances: baseOpts?.maxInstances ?? MIGRATION_FLOCKS_MAX_INSTANCES,
      maxDistM: baseOpts?.maxDistM,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#packOptsLow = {
      maxInstances: Math.min(
        baseOpts?.maxInstances ?? MIGRATION_FLOCKS_MAX_INSTANCES,
        MIGRATION_FLOCKS_LOW_INSTANCES,
      ),
      maxDistM: baseOpts?.maxDistM,
      airDensityOverride: this.#airDensityOverride,
    };
    this.#passDesc = {
      label: 'migration-flocks.standalone',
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

  setMigrationState(state: MigrationFlocksState | null): void {
    this.#migrationState = state;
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

  setDebugOverride(override: MigrationFlocksDebugOverride): void {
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
        sl !== null && sl !== undefined && Number.isFinite(sl) ? clamp(sl, 0.08, 1.4) : null;
    }
    if ('airDensity' in override) {
      this.setAirDensityOverride(override.airDensity ?? null);
    }
  }

  getStats(): Readonly<MigrationFlocksPassStats> {
    return this.#stats;
  }

  getLastUniforms(): Float32Array {
    return this.#uniforms;
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    const token = ++this.#initToken;
    this.#ring = ring;
    this.#destroyResources();
    this.#device = null;
    this.#usingF16 = false;
    this.#stats.usingF16 = false;
    this.#stats.lastUploadedBytes = 0;
    this.#uploadedUniformsValid = false;
    this.#uploadedInstancesCount = -1;

    let uniformBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    try {
      const wantsF16 = deviceHasShaderF16(device);
      const layout = device.createBindGroupLayout({
        label: 'migration-flocks.bgl',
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
        label: 'migration-flocks.layout',
        bindGroupLayouts: [layout],
      });
      const buildPipeline = async (useF16: boolean): Promise<GPURenderPipeline> => {
        const module = device.createShaderModule({
          label: useF16 ? 'migration-flocks.shader-f16' : 'migration-flocks.shader',
          code: useF16 ? MIGRATION_FLOCKS_SHADER_F16_WGSL : MIGRATION_FLOCKS_SHADER_WGSL,
        });
        const desc: GPURenderPipelineDescriptor = {
          label: useF16 ? 'migration-flocks.pipeline-f16' : 'migration-flocks.pipeline',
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
      if (token !== this.#initToken) return;

      uniformBuffer = device.createBuffer({
        label: 'migration-flocks.uniforms',
        size: MIGRATION_FLOCKS_UNIFORM_BYTES,
        usage: GPU_USAGE_UNIFORM | GPU_USAGE_COPY_DST,
      });
      instanceBuffer = device.createBuffer({
        label: 'migration-flocks.instances',
        size: MIGRATION_FLOCKS_MAX_INSTANCES * MIGRATION_FLOCKS_INSTANCE_BYTES,
        usage: GPU_USAGE_STORAGE | GPU_USAGE_COPY_DST,
      });

      if (token !== this.#initToken) {
        safeDestroy(uniformBuffer);
        safeDestroy(instanceBuffer);
        return;
      }

      this.#device = device;
      this.#layout = layout;
      this.#pipeline = pipeline;
      this.#uniformBuffer = uniformBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#usingF16 = useF16;
      this.#stats.usingF16 = useF16;
      this.#stats.lastSkipReason = 'ok';
    } catch (err) {
      safeDestroy(uniformBuffer);
      safeDestroy(instanceBuffer);
      this.#device = null;
      this.#destroyResources();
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
      !instanceBuf ||
      !this.#layout ||
      !ctx?.view ||
      !ctx.frameUniforms ||
      (!canCoalesce && !hasStandalone)
    ) {
      this.#recordSkip('uninitialized', 0, 0, 2400);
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
      this.#recordSkip('zero-viewport', 0, 0, 2400);
      return;
    }

    const ring = ctx.ring ?? this.#ring;
    if (!this.#active || !ring) {
      this.#recordSkip('disabled', 0, 0, 2400);
      return;
    }

    const rawAbsS = absS(ctx.view);
    const wrappedS = wrapMigrationFlocksAbsS(ctx.view, ring.circumferenceM);
    const camS = Number.isFinite(rawAbsS) ? rawAbsS : wrappedS;
    const camU = Number.isFinite(ctx.view.u) ? ctx.view.u : 0;
    const camH = Number.isFinite(ctx.view.h) ? ctx.view.h : 0;
    const yaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const fovRad = Number.isFinite(ctx.view.fovRad) ? ctx.view.fovRad : 1.15;
    const aspect = rawW / Math.max(1, rawH);

    // Freeze animation time strictly to 0 under reducedMotion for exact 0-byte frame stability.
    const animTimeS =
      this.#reducedMotion || !Number.isFinite(ctx.timeS) ? 0 : floorMod(ctx.timeS, 3600);
    const packOpts = ctx.quality === 'low' ? this.#packOptsLow : this.#packOptsHigh;
    const packed = packMigrationFlocksInto(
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
      animTimeS,
      this.#migrationState,
      this.#active,
      packOpts,
    );
    if (packed.skipReason !== 'ok' || packed.visibleCount <= 0) {
      this.#recordSkip(
        packed.skipReason,
        packed.frustumCulledClusters,
        packed.excludedOptionBThermals,
        packed.altitudeCeilingM,
      );
      return;
    }

    const safeViewTime = this.#reducedMotion
      ? 0
      : Number.isFinite(ctx.view.timeS)
        ? ctx.view.timeS
        : 0;
    const lightS = Number.isFinite(wrappedS) ? wrappedS : Number.isFinite(camS) ? camS : 0;
    frameLightAtInto(ring, lightS, camU, safeViewTime, this.#lightSample, this.#cylinderSources);
    const sunDir = this.#sunDirOverride ?? this.#lightSample.sunDirLocal;
    const sunVis =
      this.#sunVisOverride !== null
        ? this.#sunVisOverride
        : Number.isFinite(this.#lightSample.sunVisible)
          ? clamp(this.#lightSample.sunVisible, 0, 1)
          : 0.85;
    const skyLight =
      this.#skyLightOverride !== null
        ? this.#skyLightOverride
        : Number.isFinite(this.#lightSample.skyLight)
          ? clamp(this.#lightSample.skyLight, 0.08, 1.4)
          : 0.85;

    const sunXRaw = Number.isFinite(sunDir[0]) ? (sunDir[0] ?? 0.65) : 0.65;
    const sunYRaw = Number.isFinite(sunDir[1]) ? (sunDir[1] ?? 0.25) : 0.25;
    const sunZRaw = Number.isFinite(sunDir[2]) ? (sunDir[2] ?? 0.48) : 0.48;
    const sunLen = Math.hypot(sunXRaw, sunYRaw, sunZRaw) || 1;

    const starRgb = ring.star?.colorRGB;
    const starR = Number.isFinite(starRgb?.[0]) ? clamp(starRgb?.[0] ?? 1, 0.72, 1.25) : 1;
    const starG = Number.isFinite(starRgb?.[1]) ? clamp(starRgb?.[1] ?? 1, 0.72, 1.25) : 1;
    const starB = Number.isFinite(starRgb?.[2]) ? clamp(starRgb?.[2] ?? 1, 0.72, 1.25) : 1;

    const airDensity = resolveMigrationFlocksAirDensity(ring, this.#airDensityOverride);
    const seasonQ = this.#migrationState?.seasonQuarter ?? 0;
    const seasonNorm = clamp(((Math.floor(seasonQ) % 4) + 4) % 4, 0, 3) / 3;
    const maxDistM = packOpts.maxDistM ?? MIGRATION_FLOCKS_MAX_DIST_M;

    const u = this.#uniforms;
    u[0] = animTimeS;
    u[1] = MIGRATION_FLOCKS_HDR_CAP;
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
    u[14] = seasonNorm;
    u[15] = 0;
    u[16] = 0.56 * starR;
    u[17] = 0.68 * starG;
    u[18] = 0.84 * starB;
    u[19] = maxDistM;

    let uploadedBytes = 0;
    let uniformsDirty = !this.#uploadedUniformsValid;
    if (!uniformsDirty) {
      for (let i = 0; i < MIGRATION_FLOCKS_UNIFORM_FLOATS; i++) {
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
      uploadedBytes += MIGRATION_FLOCKS_UNIFORM_BYTES;
    }

    const floatCount = packed.visibleCount * MIGRATION_FLOCKS_INSTANCE_FLOATS;
    let instancesDirty = this.#uploadedInstancesCount !== packed.visibleCount;
    if (!instancesDirty) {
      for (let i = 0; i < floatCount; i++) {
        if (this.#instances[i] !== this.#uploadedInstances[i]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      const instanceBytes = packed.visibleCount * MIGRATION_FLOCKS_INSTANCE_BYTES;
      device.queue.writeBuffer(
        instanceBuf,
        0,
        this.#instances.buffer,
        this.#instances.byteOffset,
        instanceBytes,
      );
      this.#uploadedInstances.set(this.#instances.subarray(0, floatCount));
      this.#uploadedInstancesCount = packed.visibleCount;
      uploadedBytes += instanceBytes;
    }
    this.#stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameBuffer !== ctx.frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'migration-flocks.bg',
        layout: this.#layout,
        entries: [
          { binding: 0, resource: { buffer: ctx.frameUniforms } },
          { binding: 1, resource: { buffer: uniformBuf } },
          { binding: 2, resource: { buffer: instanceBuf } },
        ],
      });
      this.#boundFrameBuffer = ctx.frameUniforms;
    }

    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        targets?.internalWidth,
        targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setPipeline(pipeline);
      shared.encoder.setBindGroup(0, this.#bindGroup);
      shared.encoder.draw(MIGRATION_FLOCKS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
      pass.draw(MIGRATION_FLOCKS_VERTS_PER_INSTANCE, packed.visibleCount, 0, 0);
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
    this.#uploadedUniformsValid = false;
    this.#uploadedInstancesCount = -1;
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.skeinCount = 0;
    this.#stats.thermalCount = 0;
    this.#stats.frustumCulledClusters = 0;
    this.#stats.excludedOptionBThermals = 0;
    this.#stats.altitudeCeilingM = 2400;
    this.#stats.lastCoalesced = false;
    this.#stats.lastSkipReason = 'uninitialized';
    this.#stats.usingF16 = false;
    this.#stats.lastUploadedBytes = 0;
  }

  #recordDraw(
    packed: {
      visibleCount: number;
      skeinCount: number;
      thermalCount: number;
      frustumCulledClusters: number;
      excludedOptionBThermals: number;
      altitudeCeilingM: number;
    },
    coalesced: boolean,
  ): void {
    this.#stats.drawCalls = 1;
    this.#stats.visibleCount = packed.visibleCount;
    this.#stats.skeinCount = packed.skeinCount;
    this.#stats.thermalCount = packed.thermalCount;
    this.#stats.frustumCulledClusters = packed.frustumCulledClusters;
    this.#stats.excludedOptionBThermals = packed.excludedOptionBThermals;
    this.#stats.altitudeCeilingM = packed.altitudeCeilingM;
    this.#stats.lastCoalesced = coalesced;
    this.#stats.lastSkipReason = 'ok';
    this.#stats.usingF16 = this.#usingF16;
  }

  #recordSkip(
    reason: MigrationFlocksSkipReason,
    frustumCulledClusters: number,
    excludedOptionBThermals: number,
    altitudeCeilingM: number,
  ): void {
    this.#stats.drawCalls = 0;
    this.#stats.visibleCount = 0;
    this.#stats.skeinCount = 0;
    this.#stats.thermalCount = 0;
    this.#stats.frustumCulledClusters = frustumCulledClusters;
    this.#stats.excludedOptionBThermals = excludedOptionBThermals;
    this.#stats.altitudeCeilingM = altitudeCeilingM;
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
    this.#pipeline = null;
    this.#layout = null;
  }
}

export function createMigrationFlocksPass(
  opts: MigrationFlocksPassOptions = {},
): MigrationFlocksPass {
  return new MigrationFlocksPass(opts);
}

const factory: RenderPassFactory = () => createMigrationFlocksPass();
export default factory;
