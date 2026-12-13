// Instanced procedural fauna render pass (`?flags=fauna`, order 250, #1304).
// Auto-discovered by `packages/render/src/frame/passes.ts`. Coalesces directly into
// `ctx.sharedColorPass` (before `sceneCopy`) when available, receives CSM shadows (`@group(1)`)
// and GTAO ambient occlusion (`@group(2)`), and allocates zero objects per frame in `encode()`.
import {
  FRAME_UNIFORMS_WGSL,
  type FrameContext,
  floorMod,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { AmbientResources, ambientSampleWgsl } from '../ambient/resources.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import { SCENE_COLOR_FORMAT, SCENE_DEPTH_FORMAT } from '../frame/targets.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { shadowAtWgsl } from '../shadows/shadow-at.ts';
import { CYLINDER_MATH_WGSL, composeWgsl, OCTAHEDRAL_WGSL } from '../wgsl/index.ts';
import {
  createFaunaPackScratch,
  type FaunaHorizontalFrustum,
  packFaunaBatchInto,
  partitionFaunaInstancesByLod,
} from './batch.ts';
import faunaBodyWgsl from './fauna.wgsl?raw';
import { buildAllFaunaMeshes } from './meshes.ts';
import {
  createFaunaDrawContext,
  createModularFaunaDrawScratch,
  encodeLegacyFaunaDraws,
  encodeModularFaunaDraws,
  packModularFaunaInto,
  resetFaunaDrawContext,
} from './modular/draw.ts';
import { ModularFaunaAtlas, type ModularFaunaAtlasStats } from './modular-atlas.ts';
import {
  createFaunaSkinLibrary,
  type FaunaSkinLibrary,
  type FaunaSkinUploadInput,
} from './skins.ts';
import {
  FAUNA_DRAW_DISTANCE_M,
  FAUNA_FLAG,
  FAUNA_INSTANCE_BYTES,
  FAUNA_INSTANCE_FLOATS,
  FAUNA_LOD_DISTANCES_M,
  FAUNA_PASS_ORDER,
  FAUNA_PLAN_COUNT,
  FAUNA_VERTEX_BYTES,
  type FaunaLodLevel,
  type FaunaMeshRange,
  type FaunaPassStats,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
  MAX_VISIBLE_FAUNA,
} from './types.ts';

/** Feature flag gating procedural fauna rendering (`?flags=fauna`). */
export const flag = FAUNA_FLAG;

const FAUNA_F32_ALIASES = [
  'alias ff16 = f32;',
  'alias fvec2 = vec2<f32>;',
  'alias fvec3 = vec3<f32>;',
  'alias fvec4 = vec4<f32>;',
].join('\n');

const FAUNA_F16_ALIASES = [
  'enable f16;',
  'alias ff16 = f16;',
  'alias fvec2 = vec2<f16>;',
  'alias fvec3 = vec3<f16>;',
  'alias fvec4 = vec4<f16>;',
].join('\n');

/**
 * Composes WGSL for `FaunaPass`, enabling `shader-f16` packed varyings and indirect/rim
 * shading when supported by the adapter (`f32` fallback for SwiftShader/non-f16).
 */
export function buildFaunaShaderWgsl(useF16 = false): string {
  return composeWgsl(
    useF16 ? FAUNA_F16_ALIASES : FAUNA_F32_ALIASES,
    FRAME_UNIFORMS_WGSL,
    CYLINDER_MATH_WGSL,
    OCTAHEDRAL_WGSL,
    shadowAtWgsl(1, useF16),
    ambientSampleWgsl(2),
    faunaBodyWgsl,
  );
}

/** Full composed WGSL shader source (f32 fallback exported for unit/browser inspection). */
export const FAUNA_SHADER_WGSL = buildFaunaShaderWgsl(false);

/** Hardware `shader-f16` WGSL shader variant exported for inspection and unit tests. */
export const FAUNA_SHADER_F16_WGSL = buildFaunaShaderWgsl(true);

/** Optional per-plan GLB mesh override matching `#5230` (`fauna-glb-override-pipeline`). */
export interface FaunaPlanOverrideMesh {
  readonly vertices: Float32Array;
  readonly indices: Uint32Array;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
}

interface UploadedPlanOverride {
  readonly vertexBuffer: GPUBuffer;
  readonly indexBuffer: GPUBuffer;
  readonly lodRanges: readonly [FaunaMeshRange, FaunaMeshRange, FaunaMeshRange];
}

/** Optional constructor settings for `FaunaPass`. */
export interface FaunaPassOptions {
  /** Initial `prefers-reduced-motion` state freezing locomotion and bioluminescent pulse. */
  readonly reducedMotion?: boolean;
  /** Enables per-species modular `MorphologyGenome` assembly (default `true`; `false` mirrors `?flags=no-modular-fauna`). */
  readonly modularFauna?: boolean;
}

const FAUNA_PARAMS_BYTES = 16;
/** Contact shadow fade-out distance (metres) for grounded & low-hovering fauna. */
export const FAUNA_CONTACT_SHADOW_DIST_M = 85;
/** Body plans that cast grounded contact AO discs (`0` grazer, `3` burrower, `4` construct). */
export const FAUNA_CONTACT_SHADOW_PLANS = [0, 3, 4] as const;

// Spec-defined WebGPU bitflag fallbacks for headless Node runtimes without browser globals.
const GPU_SHADER_STAGE_VERTEX = 0x1;
const GPU_SHADER_STAGE_FRAGMENT = 0x2;
const GPU_BUFFER_USAGE_COPY_DST = 0x8;
const GPU_BUFFER_USAGE_INDEX = 0x10;
const GPU_BUFFER_USAGE_VERTEX = 0x20;
const GPU_BUFFER_USAGE_UNIFORM = 0x40;
const GPU_BUFFER_USAGE_STORAGE = 0x80;

function safeDispose(fn?: () => void): void {
  try {
    fn?.();
  } catch {}
}

function gpuShaderStageBits(): { VERTEX: number; FRAGMENT: number } {
  const s = (globalThis as { GPUShaderStage?: { VERTEX?: number; FRAGMENT?: number } })
    .GPUShaderStage;
  return {
    VERTEX: s?.VERTEX ?? GPU_SHADER_STAGE_VERTEX,
    FRAGMENT: s?.FRAGMENT ?? GPU_SHADER_STAGE_FRAGMENT,
  };
}

function gpuBufferUsageBits() {
  const u = (globalThis as { GPUBufferUsage?: Partial<typeof GPUBufferUsage> }).GPUBufferUsage;
  return {
    VERTEX: u?.VERTEX ?? GPU_BUFFER_USAGE_VERTEX,
    INDEX: u?.INDEX ?? GPU_BUFFER_USAGE_INDEX,
    STORAGE: u?.STORAGE ?? GPU_BUFFER_USAGE_STORAGE,
    UNIFORM: u?.UNIFORM ?? GPU_BUFFER_USAGE_UNIFORM,
    COPY_DST: u?.COPY_DST ?? GPU_BUFFER_USAGE_COPY_DST,
  };
}

export class FaunaPass implements RenderPass {
  readonly name = 'fauna';
  readonly order = FAUNA_PASS_ORDER;

  readonly stats: FaunaPassStats = {
    lastVisibleCount: 0,
    lastDrawCalls: 0,
    lastCoalesced: false,
    lastBindGroupRebuilds: 0,
    lastUploadedBytes: 0,
  };

  #initToken = 0;
  #destroyed = false;
  #device: GPUDevice | null = null;
  #ring: RingSpec | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #farPipeline: GPURenderPipeline | null = null;
  #shadowPipeline: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #prepassFar: GPURenderPipeline | null = null;
  #equalPipeline: GPURenderPipeline | null = null;
  #equalFar: GPURenderPipeline | null = null;
  #depthEncoder: GPUCommandEncoder | null = null;
  #depthSeq = -1;
  #depthVisible = 0;
  #layout: GPUBindGroupLayout | null = null;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #meshRanges: readonly FaunaMeshRange[] = [];
  #lodRanges: readonly (readonly FaunaMeshRange[])[] = [];
  readonly #pendingOverrides = new Map<number, FaunaPlanOverrideMesh>();
  readonly #gpuOverrides = new Map<number, UploadedPlanOverride>();
  readonly #pendingSkins = new Map<number, FaunaSkinUploadInput>();

  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #skins: FaunaSkinLibrary | null = null;
  #modularAtlas: ModularFaunaAtlas | null = null;
  #modularDisabled = false;
  #syncedRingKey: RingKey | null = null;
  #syncedSpeciesRef: readonly FaunaSpeciesRenderSpec[] | null = null;
  #syncedSpeciesLen = -1;
  #bindGroup: GPUBindGroup | null = null;
  #boundFrameUniforms: GPUBuffer | null = null;

  #batch: FaunaRenderBatch | null = null;
  #reducedMotion = false;
  #usingF16 = false;
  #drawDistanceM = FAUNA_DRAW_DISTANCE_M;
  #forcedLod: FaunaLodLevel | null = null;
  #isolate = false;
  #contactShadowsEnabled = true;

  // Pre-allocated CPU scratch (zero heap allocations in encode()).
  readonly #scratch = createFaunaPackScratch(MAX_VISIBLE_FAUNA);
  readonly #modularScratch = createModularFaunaDrawScratch(MAX_VISIBLE_FAUNA);
  readonly #drawCtx = createFaunaDrawContext(this.#gpuOverrides);
  readonly #instanceU32 = new Uint32Array(this.#scratch.lodInstances.buffer);
  readonly #uploadedInstanceU32 = new Uint32Array(MAX_VISIBLE_FAUNA * FAUNA_INSTANCE_FLOATS);
  #uploadedInstanceCount = -1;
  readonly #paramsData = new Float32Array(4);
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #frustum = { fwdS: 1, fwdU: 0, tanHalfFovX: 0 };
  readonly #colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depthAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #passDesc: GPURenderPassDescriptor;

  constructor(opts?: FaunaPassOptions) {
    this.#reducedMotion = opts?.reducedMotion === true;
    this.#modularDisabled = opts?.modularFauna === false;
    this.#passDesc = {
      label: 'fauna',
      colorAttachments: [this.#colorAttachment],
      depthStencilAttachment: this.#depthAttachment,
    };
  }

  /** True when the active GPU pipeline was compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** True when `prefers-reduced-motion` freezes fauna locomotion and bioluminescent pulse. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Profiling only: keep downstream draws (notably sky) out of gpu.fauna. */
  setRenderFlags(flags: ReadonlySet<string>): void {
    this.#isolate = flags.has('fauna-isolate');
  }

  /** True when per-species modular `MorphologyGenome` assembly is enabled (`?flags=no-modular-fauna` disables it). */
  get modularFaunaEnabled(): boolean {
    return !this.#modularDisabled;
  }

  /** Toggles `?flags=no-modular-fauna` fallback mode cleanly at runtime. */
  setModularFaunaEnabled(enabled: boolean): void {
    const disabled = !enabled;
    if (this.#modularDisabled === disabled) return;
    this.#modularDisabled = disabled;
    this.#modularAtlas?.setDisabledByFlag(disabled);
    this.#syncedRingKey = null;
    this.#syncedSpeciesRef = null;
    this.#syncedSpeciesLen = -1;
  }

  /** Returns live `ModularFaunaAtlas` telemetry counters (`null` before `init()`). */
  get modularAtlasStats(): ModularFaunaAtlasStats | null {
    return this.#modularAtlas?.stats() ?? null;
  }

  #syncModularSpecies(batch: FaunaRenderBatch): void {
    const atlas = this.#modularAtlas;
    if (!atlas || this.#modularDisabled) return;
    if (
      batch.ringKey === this.#syncedRingKey &&
      batch.species === this.#syncedSpeciesRef &&
      batch.species.length === this.#syncedSpeciesLen
    ) {
      return;
    }
    atlas.syncRingSpecies(batch.ringKey, batch.species);
    this.#syncedRingKey = batch.ringKey;
    this.#syncedSpeciesRef = batch.species;
    this.#syncedSpeciesLen = batch.species.length;
  }

  /** Supplies the active creature SoA batch rendered by `FaunaPass` (`null` resets to 0 draws). */
  setFaunaBatch(batch: FaunaRenderBatch | null): void {
    this.#batch = batch;
    if (batch && this.#modularAtlas && !this.#destroyed) {
      this.#syncModularSpecies(batch);
    }
  }

  /** Returns the currently bound batch (mostly for diagnostics/tests). */
  getFaunaBatch(): FaunaRenderBatch | null {
    return this.#batch;
  }

  /** Enables/disables skeletal-free locomotion cycles (`prefers-reduced-motion`). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = reduced;
  }

  /** Sets optional draw-distance override (`[50, FAUNA_DRAW_DISTANCE_M * 2]`). */
  setDrawDistanceM(distM: number): void {
    if (Number.isFinite(distM) && distM >= 50) {
      this.#drawDistanceM = Math.min(FAUNA_DRAW_DISTANCE_M * 2, distM);
    }
  }

  /** Optional LOD override (`0 | 1 | 2`, or `null` for automatic distance selection: `<35 m / 35–90 m / >90 m`). */
  setForcedLod(lod: FaunaLodLevel | null): void {
    this.#forcedLod = lod === 0 || lod === 1 || lod === 2 ? lod : null;
  }

  /** Alias for `setForcedLod`, matching `packages/render/workbench/fauna.ts` (`#5227`). */
  setLodOverride(lod: FaunaLodLevel | null): void {
    this.setForcedLod(lod);
  }

  get forcedLod(): FaunaLodLevel | null {
    return this.#forcedLod;
  }

  /** Toggles grounded contact shadow / ground AO discs beneath grounded & low-hovering fauna. */
  setContactShadowsEnabled(enabled: boolean): void {
    this.#contactShadowsEnabled = Boolean(enabled);
  }

  get contactShadowsEnabled(): boolean {
    return this.#contactShadowsEnabled;
  }

  /** True when the active GPU supports `bc5-rg-unorm` fauna UV detail skins. */
  get supportsBc5Skins(): boolean {
    return this.#skins?.supportsBc5 === true;
  }

  /** Uploads or clears a colour-free UV skin pair for `planId` (`0..4`, safe before/after `init`). */
  async setPlanSkin(planId: number, skin: FaunaSkinUploadInput | null): Promise<boolean> {
    if (!Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT) return false;
    if (!skin) {
      this.#pendingSkins.delete(planId);
      this.#skins?.clearPlanSkin(planId);
      return true;
    }
    this.#pendingSkins.set(planId, skin);
    if (this.#skins && !this.#destroyed) {
      return this.#skins.uploadPlanSkin(planId, skin);
    }
    return false;
  }

  /**
   * Registers or clears a runtime `.glb` mesh override (`#5230`) for `planId` (`0..4`).
   * Safe to call before or after `init()`; `null` restores the procedural v2 mesh cleanly.
   */
  setPlanOverride(planId: number, override: FaunaPlanOverrideMesh | null): void {
    if (!Number.isInteger(planId) || planId < 0 || planId >= FAUNA_PLAN_COUNT) return;
    const prevGpu = this.#gpuOverrides.get(planId);
    if (prevGpu) {
      safeDispose(() => prevGpu.vertexBuffer.destroy());
      safeDispose(() => prevGpu.indexBuffer.destroy());
      this.#gpuOverrides.delete(planId);
    }
    if (!override) {
      this.#pendingOverrides.delete(planId);
      return;
    }
    this.#pendingOverrides.set(planId, override);
    if (this.#device && !this.#destroyed) {
      this.#uploadPlanOverride(this.#device, planId, override);
    }
  }

  #uploadPlanOverride(device: GPUDevice, planId: number, override: FaunaPlanOverrideMesh): void {
    if (override.vertices.byteLength === 0 || override.indices.byteLength === 0) return;
    const bufUsage = gpuBufferUsageBits();
    const vb = device.createBuffer({
      label: `fauna-override-vb-${planId}`,
      size: override.vertices.byteLength,
      usage: bufUsage.VERTEX | bufUsage.COPY_DST,
    });
    device.queue.writeBuffer(vb, 0, override.vertices as Float32Array<ArrayBuffer>);
    const ib = device.createBuffer({
      label: `fauna-override-ib-${planId}`,
      size: override.indices.byteLength,
      usage: bufUsage.INDEX | bufUsage.COPY_DST,
    });
    device.queue.writeBuffer(ib, 0, override.indices as Uint32Array<ArrayBuffer>);
    this.#gpuOverrides.set(planId, {
      vertexBuffer: vb,
      indexBuffer: ib,
      lodRanges: override.lodRanges,
    });
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    this.#destroyed = false;
    this.#ring = ring;

    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    let instanceBuffer: GPUBuffer | null = null;
    let paramsBuffer: GPUBuffer | null = null;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;
    let skins: FaunaSkinLibrary | null = null;

    try {
      const atlas = buildAllFaunaMeshes();
      const stage = gpuShaderStageBits();
      const bufUsage = gpuBufferUsageBits();
      const vfStage = stage.VERTEX | stage.FRAGMENT;

      const layout = device.createBindGroupLayout({
        label: 'fauna',
        entries: [
          { binding: 0, visibility: vfStage, buffer: { type: 'uniform' } },
          { binding: 1, visibility: vfStage, buffer: { type: 'uniform' } },
          { binding: 2, visibility: stage.VERTEX, buffer: { type: 'read-only-storage' } },
        ],
      });

      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);
      skins = createFaunaSkinLibrary(device);
      const pipelineLayout = device.createPipelineLayout({
        label: 'fauna',
        bindGroupLayouts: [layout, shadows.layout, ambient.layout, skins.layout],
      });

      const depthLayout = device.createPipelineLayout({
        label: 'fauna-prepass',
        bindGroupLayouts: [layout],
      });
      const compilePipelines = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: 'fauna',
          code: useF16 ? FAUNA_SHADER_F16_WGSL : FAUNA_SHADER_WGSL,
        });
        const bodyVertex: GPUVertexState = {
          module,
          entryPoint: 'vsFauna',
          buffers: [
            {
              arrayStride: FAUNA_VERTEX_BYTES,
              attributes: [
                { shaderLocation: 0, offset: 0, format: 'float32x4' },
                { shaderLocation: 1, offset: 16, format: 'float32x4' },
                { shaderLocation: 2, offset: 32, format: 'float32x4' },
              ],
            },
          ],
        };
        const bodyFragment: GPUFragmentState = {
          module,
          entryPoint: 'fsFauna',
          targets: [{ format: SCENE_COLOR_FORMAT }],
        };
        const bodyDesc: GPURenderPipelineDescriptor = {
          label: 'fauna',
          layout: pipelineLayout,
          vertex: bodyVertex,
          fragment: bodyFragment,
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: true,
            depthCompare: 'greater',
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: 'back',
            frontFace: 'cw',
          },
        };
        const farDesc: GPURenderPipelineDescriptor = {
          ...bodyDesc,
          label: 'fauna-far',
          vertex: { ...bodyVertex, constants: { FAUNA_IS_FAR: 1 } },
          fragment: { ...bodyFragment, constants: { FAUNA_IS_FAR: 1 } },
        };
        const shadowDesc: GPURenderPipelineDescriptor = {
          label: 'fauna-contact-shadow',
          layout: pipelineLayout,
          vertex: {
            module,
            entryPoint: 'vsFaunaShadow',
          },
          fragment: {
            module,
            entryPoint: 'fsFaunaShadow',
            targets: [
              {
                format: SCENE_COLOR_FORMAT,
                blend: {
                  color: {
                    srcFactor: 'zero',
                    dstFactor: 'one-minus-src-alpha',
                    operation: 'add',
                  },
                  alpha: {
                    srcFactor: 'zero',
                    dstFactor: 'one',
                    operation: 'add',
                  },
                },
              },
            ],
          },
          depthStencil: {
            format: SCENE_DEPTH_FORMAT,
            depthWriteEnabled: false,
            depthCompare: 'greater-equal',
          },
          primitive: {
            topology: 'triangle-list',
            cullMode: 'none',
          },
        };
        const depthFragment: GPUFragmentState = {
          module,
          entryPoint: 'fsFaunaPrepass',
          targets: [
            { format: RENDER_TARGETS.normalRoughness.format },
            { format: RENDER_TARGETS.motion.format },
          ],
        };
        const equalDepth: GPUDepthStencilState = {
          format: SCENE_DEPTH_FORMAT,
          depthWriteEnabled: false,
          depthCompare: 'equal',
        };
        const compile = (desc: GPURenderPipelineDescriptor) =>
          typeof device.createRenderPipelineAsync === 'function'
            ? device.createRenderPipelineAsync(desc)
            : device.createRenderPipeline(desc);
        const [body, far, shadow, depth, depthFar, equal, equalFar] = await Promise.all([
          compile(bodyDesc),
          compile(farDesc),
          compile(shadowDesc),
          compile({
            ...bodyDesc,
            label: 'fauna-prepass',
            layout: depthLayout,
            fragment: depthFragment,
          }),
          compile({
            ...farDesc,
            label: 'fauna-prepass-far',
            layout: depthLayout,
            fragment: depthFragment,
          }),
          compile({ ...bodyDesc, label: 'fauna-equal', depthStencil: equalDepth }),
          compile({ ...farDesc, label: 'fauna-equal-far', depthStencil: equalDepth }),
        ]);
        return { body, far, shadow, depth, depthFar, equal, equalFar };
      };

      let hasF16 = typeof device.features?.has === 'function' && device.features.has('shader-f16');
      let compiled: Awaited<ReturnType<typeof compilePipelines>>;
      try {
        compiled = await compilePipelines(hasF16);
      } catch (err) {
        if (!hasF16 || this.#destroyed || token !== this.#initToken) throw err;
        hasF16 = false;
        compiled = await compilePipelines(false);
      }

      if (this.#destroyed || token !== this.#initToken) {
        shadows.release();
        ambient.release();
        skins.destroy();
        return;
      }

      vertexBuffer = device.createBuffer({
        label: 'fauna-vertices',
        size: atlas.vertices.byteLength,
        usage: bufUsage.VERTEX | bufUsage.COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, atlas.vertices as Float32Array<ArrayBuffer>);

      indexBuffer = device.createBuffer({
        label: 'fauna-indices',
        size: atlas.indices.byteLength,
        usage: bufUsage.INDEX | bufUsage.COPY_DST,
      });
      device.queue.writeBuffer(indexBuffer, 0, atlas.indices as Uint32Array<ArrayBuffer>);

      instanceBuffer = device.createBuffer({
        label: 'fauna-instances',
        size: MAX_VISIBLE_FAUNA * FAUNA_INSTANCE_BYTES,
        usage: bufUsage.STORAGE | bufUsage.COPY_DST,
      });

      paramsBuffer = device.createBuffer({
        label: 'fauna-params',
        size: FAUNA_PARAMS_BYTES,
        usage: bufUsage.UNIFORM | bufUsage.COPY_DST,
      });

      if (this.#destroyed || token !== this.#initToken) {
        vertexBuffer.destroy();
        indexBuffer.destroy();
        instanceBuffer.destroy();
        paramsBuffer.destroy();
        shadows.release();
        ambient.release();
        skins.destroy();
        return;
      }

      this.#device = device;
      this.#usingF16 = hasF16;
      this.#pipeline = compiled.body;
      this.#farPipeline = compiled.far;
      this.#shadowPipeline = compiled.shadow;
      this.#prepassPipeline = compiled.depth;
      this.#prepassFar = compiled.depthFar;
      this.#equalPipeline = compiled.equal;
      this.#equalFar = compiled.equalFar;
      this.#layout = layout;
      this.#vertexBuffer = vertexBuffer;
      this.#indexBuffer = indexBuffer;
      this.#instanceBuffer = instanceBuffer;
      this.#paramsBuffer = paramsBuffer;
      this.#meshRanges = atlas.ranges;
      this.#lodRanges = atlas.lodRanges;
      for (const [planId, ov] of this.#pendingOverrides) {
        this.#uploadPlanOverride(device, planId, ov);
      }
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#skins = skins;
      this.#modularAtlas = new ModularFaunaAtlas(device, {
        disabledByFlag: this.#modularDisabled,
      });
      this.#syncedRingKey = null;
      this.#syncedSpeciesRef = null;
      this.#syncedSpeciesLen = -1;
      for (const [planId, sk] of this.#pendingSkins) {
        void skins.uploadPlanSkin(planId, sk).catch(() => {});
      }
      if (this.#batch) {
        this.#syncModularSpecies(this.#batch);
      }
      this.#bindGroup = null;
      this.#boundFrameUniforms = null;
      this.#paramsData.fill(Number.NaN);
      this.#uploadedInstanceCount = -1;
      this.stats.lastUploadedBytes = 0;
    } catch (err) {
      safeDispose(() => vertexBuffer?.destroy());
      safeDispose(() => indexBuffer?.destroy());
      safeDispose(() => instanceBuffer?.destroy());
      safeDispose(() => paramsBuffer?.destroy());
      safeDispose(() => shadows?.release());
      safeDispose(() => ambient?.release());
      safeDispose(() => skins?.destroy());
      if (token === this.#initToken) {
        this.#destroyed = true;
      }
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    if (this.#ring && this.#ring !== ring) {
      this.#modularAtlas?.clearSlots();
      this.#syncedRingKey = null;
      this.#syncedSpeciesRef = null;
      this.#syncedSpeciesLen = -1;
    }
    this.#ring = ring;
  }

  #prepare(ctx: FrameContext): number {
    this.stats.lastUploadedBytes = 0;

    const ring = this.#ring ?? ctx.ring;
    if (
      this.#destroyed ||
      !this.#device ||
      !this.#pipeline ||
      !this.#layout ||
      !this.#vertexBuffer ||
      !this.#indexBuffer ||
      !this.#instanceBuffer ||
      !this.#paramsBuffer ||
      !this.#shadows ||
      !this.#ambient ||
      !this.#skins ||
      !ring ||
      !ctx.frameUniforms ||
      !ctx.view ||
      !this.#batch ||
      this.#batch.count <= 0
    ) {
      return 0;
    }

    if (
      !Number.isFinite(ctx.width) ||
      !Number.isFinite(ctx.height) ||
      ctx.width < 1 ||
      ctx.height < 1
    ) {
      return 0;
    }

    this.#camPos.ts0 = ctx.view.ts0;
    this.#camPos.s = ctx.view.s;
    this.#camPos.u = ctx.view.u;
    this.#camPos.h = ctx.view.h;

    this.#syncModularSpecies(this.#batch);
    const atlas = this.#modularAtlas;
    const useModular = Boolean(atlas?.hasActiveSlots);

    const pitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
    const fovRad = Number.isFinite(ctx.view.fovRad) ? ctx.view.fovRad : 0;
    const aspect = ctx.width / ctx.height;
    let frustum: FaunaHorizontalFrustum | null = null;
    if (Math.abs(pitch) <= 0.85 && fovRad > 0.05 && fovRad < 2.9 && aspect > 0.2 && aspect < 6) {
      const safeYaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
      const pitchWiden = 1 / Math.max(0.55, Math.cos(pitch));
      this.#frustum.fwdS = Math.cos(safeYaw);
      this.#frustum.fwdU = Math.sin(safeYaw);
      this.#frustum.tanHalfFovX = Math.tan(fovRad * 0.5) * aspect * 1.22 * pitchWiden;
      frustum = this.#frustum;
    }

    let visible: number;
    if (useModular && atlas) {
      visible = packModularFaunaInto(
        this.#batch,
        atlas,
        this.#camPos,
        ctx.view.yaw,
        ring,
        this.#drawDistanceM,
        this.#forcedLod,
        frustum,
        this.#modularScratch,
        this.#scratch.lodInstances,
        MAX_VISIBLE_FAUNA,
      );
    } else {
      const packed = packFaunaBatchInto(
        this.#batch,
        this.#camPos,
        ctx.view.yaw,
        ring,
        this.#scratch,
        this.#drawDistanceM,
        MAX_VISIBLE_FAUNA,
      );
      if (packed <= 0) return 0;
      visible = partitionFaunaInstancesByLod(
        this.#scratch,
        this.#camPos.h,
        FAUNA_LOD_DISTANCES_M[0],
        FAUNA_LOD_DISTANCES_M[1],
        this.#forcedLod,
        frustum,
      );
    }
    if (visible <= 0) return 0;

    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
    // `#paramsData` is a Float32Array: compare against the f32-rounded values, and freeze
    // `animTime = 0` under `reducedMotion` so stationary frames upload 0 bytes across timeS.
    const animTime = this.#reducedMotion ? 0 : Math.fround(floorMod(timeS, 1024));
    const motionScale = this.#reducedMotion ? 0 : 1;
    const drawDist = Math.fround(this.#drawDistanceM);
    const shadowDist = Math.fround(FAUNA_CONTACT_SHADOW_DIST_M);
    let uploadedBytes = 0;
    if (
      this.#paramsData[0] !== animTime ||
      this.#paramsData[1] !== motionScale ||
      this.#paramsData[2] !== drawDist ||
      this.#paramsData[3] !== shadowDist
    ) {
      this.#paramsData[0] = animTime;
      this.#paramsData[1] = motionScale;
      this.#paramsData[2] = drawDist;
      this.#paramsData[3] = shadowDist;
      this.#device.queue.writeBuffer(this.#paramsBuffer, 0, this.#paramsData);
      uploadedBytes += this.#paramsData.byteLength;
    }

    const floatCount = visible * FAUNA_INSTANCE_FLOATS;
    let instancesDirty = this.#uploadedInstanceCount !== visible;
    if (!instancesDirty) {
      for (let w = 0; w < floatCount; w++) {
        if (this.#instanceU32[w] !== this.#uploadedInstanceU32[w]) {
          instancesDirty = true;
          break;
        }
      }
    }
    if (instancesDirty) {
      this.#device.queue.writeBuffer(
        this.#instanceBuffer,
        0,
        this.#scratch.lodInstances,
        0,
        floatCount,
      );
      this.#uploadedInstanceU32.set(this.#instanceU32.subarray(0, floatCount), 0);
      this.#uploadedInstanceCount = visible;
      uploadedBytes += visible * FAUNA_INSTANCE_BYTES;
    }
    this.stats.lastUploadedBytes = uploadedBytes;

    if (!this.#bindGroup || this.#boundFrameUniforms !== ctx.frameUniforms) {
      this.#bindGroup = this.#device.createBindGroup({
        label: 'fauna',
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

    return visible;
  }

  // Discard-free opaque hook. Keep the exact same instance order, animation
  // uniforms and vertex specialization for the subsequent depth-equal draw.
  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#depthEncoder = null;
    if (this.#isolate || !this.#prepassPipeline || !this.#prepassFar) return;
    const visible = this.#prepare(ctx);
    if (visible && this.#bindGroup) {
      pass.setBindGroup(0, this.#bindGroup);
      this.#draw(pass, this.#prepassPipeline, this.#prepassFar, false);
    }
    this.#depthEncoder = ctx.encoder;
    this.#depthSeq = (ctx as HifiFrameContext).frameSeq ?? -1;
    this.#depthVisible = visible;
  }

  encode(ctx: FrameContext): void {
    this.stats.lastVisibleCount = 0;
    this.stats.lastDrawCalls = 0;
    this.stats.lastCoalesced = false;
    if (!ctx || !this.#shadows || !this.#ambient || !this.#skins) {
      this.stats.lastUploadedBytes = 0;
      return;
    }
    const hifiCtx = ctx as HifiFrameContext;
    const equal =
      hifiCtx.prepassRan === true &&
      this.#depthEncoder === ctx.encoder &&
      this.#depthSeq === (hifiCtx.frameSeq ?? -1);
    this.#depthEncoder = null;
    if (!equal) this.stats.lastUploadedBytes = 0;
    const shared = hifiCtx.sharedColorPass;
    const readOnly = shared?.hasReadOnlyDepth ?? hifiCtx.prepassRan;
    const coalesced = Boolean(
      !this.#isolate && shared?.hasDepth && shared.encoder && (equal || !readOnly),
    );
    if (
      !coalesced &&
      (!ctx.encoder ||
        typeof ctx.encoder.beginRenderPass !== 'function' ||
        !ctx.colorView ||
        !ctx.depthView)
    )
      return;
    const visible = equal ? this.#depthVisible : this.#prepare(ctx);
    if (!visible || !this.#bindGroup) return;
    const targets = hifiCtx.targets;
    this.#shadows.flush();
    let pass: GPURenderPassEncoder | null = null;
    let draws = 0;
    try {
      if (coalesced && shared) {
        pass = shared.encoder;
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
      } else {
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
      }

      this.#skins.flushRetired();
      pass.setBindGroup(0, this.#bindGroup);
      pass.setBindGroup(1, this.#shadows.bindGroup);
      pass.setBindGroup(2, this.#ambient.bindGroup);
      pass.setBindGroup(3, this.#skins.bindGroup);

      draws = this.#draw(
        pass,
        equal ? this.#equalPipeline : this.#pipeline,
        equal ? this.#equalFar : this.#farPipeline,
        this.#contactShadowsEnabled,
      );
    } finally {
      if (!coalesced) {
        try {
          pass?.end();
        } finally {
          this.#colorAttachment.view = undefined as unknown as GPUTextureView;
          this.#depthAttachment.view = undefined as unknown as GPUTextureView;
        }
      }
    }

    // The coalescer defers end() until the next command-encoder operation.
    // Force that boundary only in diagnostic runs: splitting in production
    // would add a full HDR/depth store and reload on tile GPUs.
    if (this.#isolate) ctx.encoder.insertDebugMarker('fauna-isolate:end');
    this.stats.lastVisibleCount = visible;
    this.stats.lastDrawCalls = draws;
    this.stats.lastCoalesced = coalesced;
  }

  #draw(
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline | null,
    far: GPURenderPipeline | null,
    contacts: boolean,
  ): number {
    const drawCtx = this.#drawCtx;
    drawCtx.pass = pass;
    drawCtx.pipeline = pipeline;
    drawCtx.farPipeline = far;
    drawCtx.shadowPipeline = this.#shadowPipeline;
    drawCtx.contactShadowsEnabled = contacts;
    drawCtx.forcedLod = this.#forcedLod;
    drawCtx.baseVertexBuffer = this.#vertexBuffer;
    drawCtx.baseIndexBuffer = this.#indexBuffer;
    drawCtx.meshRanges = this.#meshRanges;
    drawCtx.lodRanges = this.#lodRanges;
    const atlas = this.#modularAtlas;
    try {
      return atlas?.hasActiveSlots
        ? encodeModularFaunaDraws(drawCtx, atlas, this.#modularScratch)
        : encodeLegacyFaunaDraws(drawCtx, this.#scratch);
    } finally {
      drawCtx.pass = null;
    }
  }

  destroy(): void {
    this.#initToken++;
    this.#destroyed = true;
    this.#usingF16 = false;
    this.#device = null;
    this.#depthEncoder = null;
    this.#prepassPipeline = null;
    this.#prepassFar = null;
    this.#equalPipeline = null;
    this.#equalFar = null;
    this.#pipeline = null;
    this.#farPipeline = null;
    this.#shadowPipeline = null;
    this.#layout = null;
    this.#bindGroup = null;
    this.#boundFrameUniforms = null;
    this.#meshRanges = [];
    this.#lodRanges = [];

    for (const ov of this.#gpuOverrides.values()) {
      safeDispose(() => ov.vertexBuffer.destroy());
      safeDispose(() => ov.indexBuffer.destroy());
    }
    this.#gpuOverrides.clear();

    safeDispose(() => this.#vertexBuffer?.destroy());
    this.#vertexBuffer = null;
    safeDispose(() => this.#indexBuffer?.destroy());
    this.#indexBuffer = null;
    safeDispose(() => this.#instanceBuffer?.destroy());
    this.#instanceBuffer = null;
    safeDispose(() => this.#paramsBuffer?.destroy());
    this.#paramsBuffer = null;

    safeDispose(() => this.#shadows?.release());
    this.#shadows = null;
    safeDispose(() => this.#ambient?.release());
    this.#ambient = null;
    safeDispose(() => this.#skins?.destroy());
    this.#skins = null;
    safeDispose(() => this.#modularAtlas?.destroy());
    this.#modularAtlas = null;
    this.#syncedRingKey = null;
    this.#syncedSpeciesRef = null;
    this.#syncedSpeciesLen = -1;
    resetFaunaDrawContext(this.#drawCtx);
    this.#uploadedInstanceCount = -1;
    this.stats.lastUploadedBytes = 0;
    this.#colorAttachment.view = undefined as unknown as GPUTextureView;
    this.#depthAttachment.view = undefined as unknown as GPUTextureView;
  }
}

const factory: RenderPassFactory = () => new FaunaPass();
export default factory;
