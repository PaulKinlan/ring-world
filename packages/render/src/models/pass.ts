// Model pass (render-model-pass, #1102), behind `?flags=models`: draws placed model
// instances (ruins, props, stations, craft) with one draw per model and level of detail,
// into the shared prepass (depth, normal, roughness, motion), the lit pass (depth 'equal'
// after the prepass, 'greater' without it) and the cascaded shadow maps. Raw WebGPU.
//
// - Instances come from `setInstances(packed, count)`: MODEL_INSTANCE_STRIDE floats each,
//   camera-relative metres in the local frame (core models.ts).
// - Models come from an injected `getModel(index, lod)`, so this pass does not wait for the
//   model store; tests pass a cube built in memory. Each DecodedModel is uploaded once.
// - Level of detail by size on screen (lod.ts), with a dithered cross-fade band.
// - Once a frame (whichever of shadow, prepass or lit runs first) the instances are sorted
//   on the CPU into buckets by model, level and class, and uploaded in one writeBuffer.
//   GPU-driven culling is out of scope (task file); the CPU culls by the camera frustum
//   for the screen, never for shadows.
// - Zero instances: no render pass is opened and nothing is uploaded, so the frame is the
//   same as without this pass. `encode` allocates nothing in steady state.
import {
  absS,
  type DecodedModel,
  type FrameContext,
  floorMod,
  MODEL_INSTANCE_FIELD,
  MODEL_INSTANCE_STRIDE,
  MODEL_LOD_COUNT,
  MODEL_VERTEX_LAYOUT,
  type ModelManifest,
  PASS_ORDER,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { AmbientResources } from '../ambient/resources.ts';
import {
  applySharedColorViewport,
  type FrameHookPass,
  type HifiFrameContext,
} from '../frame/hifi-hooks.ts';
import { CASTER_REACH_M, type CascadeFrame } from '../shadows/cascades.ts';
import {
  registerShadowCaster,
  SHADOW_DEPTH_STENCIL,
  SHADOW_FRONT_FACE,
  type ShadowCaster,
  shadowCasterLayout,
} from '../shadows/casters.ts';
import { MAX_CASCADES } from '../shadows/layout.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import {
  createLodPick,
  ditherKeepRange,
  MODEL_LOD_BAND_OCTAVES,
  MODEL_LOD_THRESHOLDS_PX,
  pickLod,
  projectedSizePx,
} from './lod.ts';
import {
  createModelMaterialBindGroupLayout,
  MODEL_MATERIAL_UNIFORM_BYTES,
  MODEL_MATERIAL_UNIFORM_FLOATS,
  type ModelMaterialParams,
  writeModelMaterialUniforms,
} from './material/index.ts';
import { modelMaterialRolesWord } from './material/names.ts';
import {
  buildModelShaderWgsl,
  MODEL_AMBIENT_GROUP,
  MODEL_CASTER_WGSL,
  MODEL_GROUP,
  MODEL_MATERIAL_GROUP,
  MODEL_SHADOW_GROUP,
} from './model.wgsl.ts';
import {
  createModelStore,
  type FetchModelBytes,
  type GpuModelBuffers,
  type ModelStore,
} from './store.ts';
import { getModelsCullPackWasmKernel, type ModelsCullPackWasmKernel } from './wasm.ts';

export const flag = 'models';

/** After trees (220), before ground cover (240): opaque, lit, before the scene copy. */
export const MODELS_PASS_ORDER = PASS_ORDER.trees + 10;

/** Most model indices the pass draws (indices at or above it are skipped). */
export const MAX_MODELS = 256;
/** Largest tint seed fraction kept when a model index rides in the seed's integer part. */
const ROLE_SEED_MAX = 1 - 2 ** -14;
/** Most instances `setInstances` takes; more are ignored. Each may be drawn twice. */
export const MAX_MODEL_INSTANCES = 16384;

/** O'Neill Option B glass-bay seam safety margin (fraction of cylinder circumference). */
export const MODEL_ONEILL_SEAM_MARGIN = 0.015;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
const GPU_STAGE_FRAGMENT = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
const GPU_BUF_COPY_DST = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
const GPU_BUF_VERTEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
const GPU_BUF_UNIFORM = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
const GPU_BUF_STORAGE = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;

/**
 * Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted
 * `oneill-banded-v1` closed cylinders (omitted `bands`) to `3` pairs (`3L + 3W`).
 */
export function modelOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  if (ring.ends === 'caps' && ring.generator === 'oneill-banded-v1' && ring.bands === undefined) {
    return 3;
  }
  return 0;
}

/**
 * Returns `true` when `pos` falls inside an O'Neill Option B transparent glass window strip
 * (normalizing explicit even `6`, odd `3`, and defaulted `oneill-banded-v1` omitted `bands`
 * -> `3L + 3W`, multi-tile `absS(pos)` + `floorMod` safe, with `MODEL_ONEILL_SEAM_MARGIN`
 * clearance) so hero GLB models never float on glass.
 */
export function isModelPlacementInOneillWindow(
  ring: RingSpec | null | undefined,
  pos: RingPos,
): boolean {
  if (!ring || typeof ring !== 'object') return false;
  const explicitPairs = windowBandPairCount(ring);
  const pairs = modelOneillBandPairCount(ring);
  if (pairs <= 0) return false;
  const circ = ring.circumferenceM;
  if (!Number.isFinite(circ) || circ <= 0) return false;
  const rawS = absS(pos);
  if (!Number.isFinite(rawS)) return false;
  const effectiveRing = explicitPairs > 0 ? ring : DEFAULT_BANDED_STRIP;
  const uNorm = floorMod(rawS, circ) / circ;
  return (
    isOneillWindowStrip(effectiveRing, uNorm) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm - MODEL_ONEILL_SEAM_MARGIN, 1)) ||
    isOneillWindowStrip(effectiveRing, floorMod(uNorm + MODEL_ONEILL_SEAM_MARGIN, 1))
  );
}

/**
 * Where an instance's model comes from: the decoded model holding level `lod`, or null when
 * it is not loaded (the pass then tries the other levels, coarser first).
 */
export type ModelSource = (modelIndex: number, lod: number) => DecodedModel | null;

export interface ModelPassOptions {
  getModel?: ModelSource;
  /** Sizes in px at which each finer level takes over (lod.ts). */
  lodThresholdsPx?: readonly number[];
  lodBandOctaves?: number;
  /** Optional colour-free material overrides (culture seed, condition, province). */
  material?: Partial<ModelMaterialParams>;
  /** Accessibility reduced-motion preference (models remain strictly rigid/static). */
  reducedMotion?: boolean;
}

export interface ModelManifestOptions {
  /** Base URL prepended to manifest `file` paths (default `/assets/models/`). */
  readonly baseUrl?: string;
  /** Custom byte fetcher (overrides `fetch(baseUrl + file)`). */
  readonly fetchBytes?: FetchModelBytes;
  /** Optional VRAM ceiling override passed to `createModelStore`. */
  readonly maxBytes?: number;
}

export interface ModelPassStats {
  instances: number;
  /** Instance copies written this frame (cross-fading instances count twice). */
  entries: number;
  /** Copies inside the camera frustum. */
  visible: number;
  drawsLit: number;
  drawsShadow: number;
  meshes: number;
  /** CPU ms of the last sort and upload. */
  prepareCpuMs: number;
}

// Classes inside each (model, level) bucket, in buffer order. Screen draws use solid
// (class 2) and fading (3..4); shadows use solid (1..2) and the dominant fading copies (0, 3).
const C_FADE_HIDDEN = 0;
const C_SOLID_HIDDEN = 1;
const C_SOLID_VISIBLE = 2;
const C_FADE_DOM_VISIBLE = 3;
const C_FADE_OTHER_VISIBLE = 4;
const CLASSES = 5;
const BUCKETS_PER_MODEL = MODEL_LOD_COUNT * CLASSES;

const INSTANCE_BYTES = MODEL_INSTANCE_STRIDE * 4;
const MIN_ENTRY_CAPACITY = 256;
const SPEC_ALL_MASK = 31;
/** Distance margin above MODEL_DISTANT_MAT_DIST2 (100 m) ensuring every fragment in a macro-only bucket is >= 100 m. */
const MODEL_MACRO_ONLY_CLEAR_M = 100.5;

interface ModelSpecPipelines {
  readonly pPrepass: GPURenderPipeline;
  readonly pPrepassFade: GPURenderPipeline;
  readonly pLit: GPURenderPipeline;
  readonly pLitFade: GPURenderPipeline;
  readonly pLitEqual: GPURenderPipeline;
  readonly pLitMacro: GPURenderPipeline;
  readonly pLitMacroFade: GPURenderPipeline;
  readonly pLitMacroEqual: GPURenderPipeline;
}

interface GpuMesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexFormat: GPUIndexFormat;
  model: DecodedModel;
  bytes: number;
}

const F = MODEL_INSTANCE_FIELD;

/** Interleaves a decoded model into MODEL_VERTEX_LAYOUT. Runs once per model, at upload. */
export function interleaveModelVertices(m: DecodedModel): ArrayBuffer {
  const stride = MODEL_VERTEX_LAYOUT.strideBytes;
  const count = Math.floor(m.positions.length / 3);
  const buf = new ArrayBuffer(count * stride);
  const f32 = new Float32Array(buf);
  const i16 = new Int16Array(buf);
  const u16 = new Uint16Array(buf);
  const u8 = new Uint8Array(buf);
  for (let v = 0; v < count; v++) {
    const o = v * stride;
    f32[o / 4] = m.positions[v * 3] as number;
    f32[o / 4 + 1] = m.positions[v * 3 + 1] as number;
    f32[o / 4 + 2] = m.positions[v * 3 + 2] as number;
    i16[(o + 12) / 2] = m.normalsOct[v * 2] ?? 0;
    i16[(o + 12) / 2 + 1] = m.normalsOct[v * 2 + 1] ?? 0;
    u16[(o + 16) / 2] = m.uvs[v * 2] ?? 0;
    u16[(o + 16) / 2 + 1] = m.uvs[v * 2 + 1] ?? 0;
    for (let k = 0; k < 4; k++) u8[o + 20 + k] = m.masks[v * 4 + k] ?? 0;
  }
  return buf;
}

/**
 * Computes the union bitmask (bit `c` = cascade `c`) of shadow cascades that active model
 * instances can cast into along `cascades.sun`. Allocates nothing per call and stops early
 * once all valid cascades are active.
 */
export function computeModelShadowCascadeMask(
  instances: Float32Array,
  instanceCount: number,
  radii: Float32Array,
  cascades: CascadeFrame,
  reachM: number = CASTER_REACH_M,
  drawableModels?: Uint8Array | null,
  modelLimit: number = MAX_MODELS,
): number {
  const cCount = Math.min(MAX_CASCADES, Math.max(0, cascades.count | 0));
  if (cCount === 0 || instanceCount <= 0) return 0;
  const rawSunX = cascades.sun[0] ?? 0;
  const rawSunY = cascades.sun[1] ?? 0;
  const rawSunZ = cascades.sun[2] ?? 0;
  if (!(rawSunZ > 0)) return 0;
  const sunLen = Math.hypot(rawSunX, rawSunY, rawSunZ);
  if (!(sunLen > 1e-9) || !Number.isFinite(sunLen)) return 0;
  const invSunLen = 1 / sunLen;
  const sunX = rawSunX * invSunLen;
  const sunY = rawSunY * invSunLen;
  const sunZ = rawSunZ * invSunLen;

  const safeReach =
    reachM === Number.POSITIVE_INFINITY
      ? Number.POSITIVE_INFINITY
      : Number.isFinite(reachM) && reachM > 0
        ? reachM
        : 0;
  const spheres = cascades.sphere;
  let validCascadeMask = 0;
  for (let c = 0; c < cCount; c++) {
    const so = c * 4;
    const sx = spheres[so] ?? NaN;
    const sy = spheres[so + 1] ?? NaN;
    const sz = spheres[so + 2] ?? NaN;
    const sr = spheres[so + 3] ?? 0;
    if (sr > 0 && Number.isFinite(sx + sy + sz + sr)) {
      validCascadeMask |= 1 << c;
    }
  }
  if (validCascadeMask === 0) return 0;

  const maxInst = Math.min(
    Math.floor(instanceCount),
    Math.floor(instances.length / MODEL_INSTANCE_STRIDE),
  );
  const maxModels = Math.min(
    MAX_MODELS,
    radii.length,
    Math.max(0, Math.floor(modelLimit)),
    drawableModels ? drawableModels.length : MAX_MODELS,
  );
  if (maxInst <= 0 || maxModels <= 0) return 0;

  let mask = 0;
  for (let i = 0; i < maxInst; i++) {
    const o = i * MODEL_INSTANCE_STRIDE;
    const m = instances[o + F.modelIndex] as number;
    const fade = instances[o + F.fade] as number;
    if (!(m >= 0 && m < maxModels) || !(fade > 0)) continue;
    const mi = m | 0;
    if (drawableModels && drawableModels[mi] === 0) continue;
    const baseR = radii[mi] as number;
    if (!(baseR > 0)) continue;
    const scale = instances[o + F.scale] as number;
    const r = baseR * Math.max(scale, 0);
    if (!(r > 0)) continue;
    const cx = instances[o + F.x] as number;
    const cy = instances[o + F.y] as number;
    const cz = instances[o + F.z] as number;
    if (!Number.isFinite(cx) || !Number.isFinite(cy) || !Number.isFinite(cz)) continue;

    for (let c = 0; c < cCount; c++) {
      const bit = 1 << c;
      if ((mask & bit) !== 0 || (validCascadeMask & bit) === 0) continue;
      const so = c * 4;
      const sx = spheres[so] as number;
      const sy = spheres[so + 1] as number;
      const sz = spheres[so + 2] as number;
      const sr = spheres[so + 3] as number;
      const rx = cx - sx;
      const ry = cy - sy;
      const rz = cz - sz;
      const rSum = sr + r;
      const proj = rx * sunX + ry * sunY + rz * sunZ;
      if (proj < -rSum || proj > rSum + safeReach) continue;
      const perpSq = rx * rx + ry * ry + rz * rz - proj * proj;
      if (perpSq <= rSum * rSum) {
        mask |= bit;
        if (mask === validCascadeMask) return mask;
      }
    }
  }
  return mask;
}

export class ModelPass implements FrameHookPass {
  readonly name = 'models';
  readonly order = MODELS_PASS_ORDER;
  readonly prepassKind = 'opaque' as const;
  /** Most copies draw without discard; the dithered ones are few. */
  readonly prepassHasDiscard = false;

  #getModel: ModelSource | null;
  readonly #thresholds: readonly number[];
  readonly #band: number;

  #device: GPUDevice | null = null;
  #initGen = 0;
  #ring: RingSpec | null = null;
  #materialOverride: Partial<ModelMaterialParams> | null;
  #manifest: ModelManifest | null = null;
  #manifestOpts: ModelManifestOptions | null = null;
  #store: ModelStore | null = null;
  #lastEvictions = 0;
  readonly #requested = new Uint8Array(MAX_MODELS);
  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #unregisterCaster: (() => void) | null = null;
  #groupLayout: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #bindGroupUniforms: GPUBuffer | null = null;
  #materialBuffer: GPUBuffer | null = null;
  #materialBindGroup: GPUBindGroup | null = null;
  readonly #materialData = new Float32Array(MODEL_MATERIAL_UNIFORM_FLOATS);
  #instanceBuffer: GPUBuffer | null = null;
  #entryCapacity = 0;
  /**
   * Material role words (material/names.ts), one u32 per slot: slot 0 is the identity (0),
   * slot m + 1 is model m's. Instances of a model with a non-identity word carry m + 1 in the
   * integer part of their tint seed on the GPU (see #tagRoles); everything else reads slot 0.
   */
  readonly #roles = new Uint32Array(MAX_MODELS + 1);
  #rolesAny = false;
  #rolesDirty = true;
  #rolesBuffer: GPUBuffer | null = null;

  #pPrepass: GPURenderPipeline | null = null;
  #pPrepassFade: GPURenderPipeline | null = null;
  #pLit: GPURenderPipeline | null = null;
  #pLitFade: GPURenderPipeline | null = null;
  #pLitEqual: GPURenderPipeline | null = null;
  #pShadow: GPURenderPipeline | null = null;
  #pShadowFade: GPURenderPipeline | null = null;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #specVertex: GPUVertexState | null = null;
  #specPrimitive: GPUPrimitiveState | null = null;
  readonly #specPipes = new Map<number, ModelSpecPipelines>();
  readonly #specPending = new Set<number>();
  #materialSpecMask = SPEC_ALL_MASK;
  readonly #drawState = {
    vb: null as GPUBuffer | null,
    ib: null as GPUBuffer | null,
  };

  // Instances as given.
  #instances = new Float32Array(0);
  #count = 0;

  // Per-frame scratch, grown only with the instance count or model count.
  #staging = new Float32Array(0);
  #instLod = new Int8Array(0);
  #instOther = new Int8Array(0);
  #instWeight = new Float32Array(0);
  #instVisible = new Uint8Array(0);
  readonly #bucketCount = new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL);
  readonly #bucketStart = new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL + 1);
  readonly #bucketFill = new Uint32Array(MAX_MODELS * BUCKETS_PER_MODEL);
  readonly #bucketMacroOnly = new Uint8Array(MAX_MODELS * MODEL_LOD_COUNT);
  #hasMacroOnlyBuckets = false;
  readonly #radius = new Float32Array(MAX_MODELS);
  readonly #radiusKnown = new Uint8Array(MAX_MODELS);
  readonly #wasmRadii = new Float32Array(MAX_MODELS).fill(-1);
  #maxModel = -1;
  #entries = 0;
  #visibleEntries = 0;
  readonly #pick = createLodPick();
  readonly #range = new Float32Array(2);
  /**
   * The frame the buckets were prepared for: the renderer's `frameSeq` and the encoder.
   * The encoder alone is not enough (the GPU timer hands out the same proxy every frame).
   */
  #preparedFor: GPUCommandEncoder | null = null;
  #preparedSeq: number | undefined = undefined;

  readonly #meshes = new Map<DecodedModel, GpuMesh>();
  #meshBytes = 0;
  #usingF16 = false;
  #reducedMotion = false;
  readonly #specWaiters = new Set<() => void>();
  readonly #retireBufPrev: GPUBuffer[] = [];
  readonly #retireBufNow: GPUBuffer[] = [];

  #stats: ModelPassStats = {
    instances: 0,
    entries: 0,
    visible: 0,
    drawsLit: 0,
    drawsShadow: 0,
    meshes: 0,
    prepareCpuMs: 0,
  };

  readonly #color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  readonly #depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  readonly #depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  readonly #passDesc: GPURenderPassDescriptor = {
    label: 'models',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #passDescEqual: GPURenderPassDescriptor = {
    label: 'models.equal',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };

  #shadowCascadeMask = 0;
  readonly #shadowDrawable = new Uint8Array(MAX_MODELS);

  #makeCaster(): ShadowCaster {
    const self = this;
    return {
      name: 'models',
      get activeCascadeMask(): number {
        return self.#shadowCascadeMask;
      },
      prepareShadow: (ctx, cascades) => self.#prepareShadow(ctx, cascades),
      drawShadow: (pass, cascade) => self.#drawShadow(pass, cascade),
    };
  }

  readonly #caster: ShadowCaster = this.#makeCaster();

  constructor(opts: ModelPassOptions = {}) {
    this.#getModel = opts.getModel ?? null;
    this.#thresholds = opts.lodThresholdsPx ?? MODEL_LOD_THRESHOLDS_PX;
    this.#band = opts.lodBandOctaves ?? MODEL_LOD_BAND_OCTAVES;
    this.#materialOverride = opts.material ?? null;
    this.#reducedMotion = opts.reducedMotion === true;
  }

  /** Whether reduced-motion accessibility mode is enabled. */
  get reducedMotion(): boolean {
    return this.#reducedMotion;
  }

  /** Updates reduced-motion accessibility mode (rigid models remain static). */
  setReducedMotion(reduced: boolean): void {
    this.#reducedMotion = Boolean(reduced);
  }

  /** Whether the active model shader module compiled with hardware `shader-f16`. */
  get usingF16(): boolean {
    return this.#usingF16;
  }

  /** Number of async specialized pipeline masks currently compiling in the background. */
  get pendingSpecializedPipelineCount(): number {
    return this.#specPending.size;
  }

  /** Resolves once all in-flight specialized async pipeline compiles settle (or pass is destroyed). */
  waitForPendingPipelines(): Promise<void> {
    if (this.#specPending.size === 0) return Promise.resolve();
    return new Promise((resolve) => {
      this.#specWaiters.add(resolve);
    });
  }

  #notifySpecWaiters(): void {
    if (this.#specPending.size !== 0) return;
    for (const resolve of this.#specWaiters) resolve();
    this.#specWaiters.clear();
  }

  /**
   * Overrides colour-free material parameters (culture seed/palette, condition, province).
   * Pass `null` to revert to the active ring's seed and condition. Writes the uniform block
   * once on change, never per frame.
   */
  setMaterial(params: Partial<ModelMaterialParams> | null): void {
    this.#materialOverride = params;
    this.#uploadMaterial();
  }

  /**
   * Binds a published `ModelManifest` backed by a VRAM-capped `ModelStore` (`store.ts`).
   * Instances whose `modelIndex` addresses `manifest.models[modelIndex]` trigger lazy fetches
   * on first sight and draw directly from the store's GPU buffers with zero double-upload.
   */
  setManifest(manifest: ModelManifest | null, opts?: ModelManifestOptions): void {
    this.#manifest = manifest;
    this.#manifestOpts = opts ?? null;
    this.setModelMaterials(manifest ? manifest.models : null);
    this.#rebuildStore();
  }

  /**
   * Each model's material names by model index (`ModelEntry.materials`; local id i is
   * `materials[i]`), mapped to looks by material/names.ts. `setManifest` calls this; callers
   * of `setModelSource` call it themselves. Null, or a model left out, keeps the base order.
   */
  setModelMaterials(models: readonly { readonly materials: readonly string[] }[] | null): void {
    this.#roles.fill(0);
    let any = false;
    const n = models ? Math.min(models.length, MAX_MODELS) : 0;
    for (let m = 0; m < n; m++) {
      const word = modelMaterialRolesWord(models?.[m]?.materials ?? []);
      this.#roles[m + 1] = word;
      if (word !== 0) any = true;
    }
    this.#rolesAny = any;
    this.#rolesDirty = true;
    this.#preparedFor = null;
  }

  /** Where models come from. Clears the cached model sizes; uploaded meshes stay. */
  setModelSource(getModel: ModelSource | null): void {
    this.#getModel = getModel;
    this.#radiusKnown.fill(0);
    this.#wasmRadii.fill(-1);
  }

  /**
   * The instances to draw from now on: `count` records of MODEL_INSTANCE_STRIDE floats.
   * Copied, so the caller may reuse `packed`. Grows internal arrays only when `count`
   * exceeds what was seen before.
   */
  setInstances(packed: Float32Array, count: number): void {
    const n = Math.max(0, Math.min(Math.floor(count), MAX_MODEL_INSTANCES));
    const floats = n * MODEL_INSTANCE_STRIDE;
    if (packed.length < floats) {
      throw new Error(`setInstances: ${packed.length} floats hold fewer than ${n} instances`);
    }
    if (this.#instances.length < floats) {
      this.#instances = new Float32Array(floats);
    }
    this.#instances.set(packed.subarray(0, floats));
    this.#count = n;
    this.#preparedFor = null;
    if (n === 0) this.#shadowCascadeMask = 0;
  }

  get instanceCount(): number {
    return this.#count;
  }

  /** Bitmask of shadow cascades this pass will cast into on the current frame. */
  get shadowCascadeMask(): number {
    return this.#shadowCascadeMask;
  }

  get stats(): Readonly<ModelPassStats> {
    return this.#stats;
  }

  /** Bytes of vertex and index buffers uploaded for models. */
  get meshBytes(): number {
    return this.#meshBytes + (this.#store?.stats.residentBytes ?? 0);
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const gen = ++this.#initGen;
    this.#device = device;
    this.#ring = ring;
    let shadows: ShadowResources | null = null;
    let ambient: AmbientResources | null = null;
    let materialBuffer: GPUBuffer | null = null;
    let rolesBuffer: GPUBuffer | null = null;
    try {
      shadows = ShadowResources.acquire(device);
      ambient = AmbientResources.acquire(device);

      const groupLayout = device.createBindGroupLayout({
        label: 'models',
        entries: [
          {
            binding: 0,
            visibility: GPU_STAGE_VERTEX | GPU_STAGE_FRAGMENT,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 2,
            visibility: GPU_STAGE_VERTEX,
            buffer: { type: 'read-only-storage' },
          },
        ],
      });
      const materialLayout = createModelMaterialBindGroupLayout(device, 0);

      const hasF16 =
        typeof device.features?.has === 'function' && device.features.has('shader-f16');
      const casterModule = device.createShaderModule({
        label: 'models.shadow',
        code: MODEL_CASTER_WGSL,
      });
      const layout = device.createPipelineLayout({
        label: 'models',
        bindGroupLayouts: orderedLayouts(
          groupLayout,
          shadows.layout,
          ambient.layout,
          materialLayout,
        ),
      });
      const casterLayout = device.createPipelineLayout({
        label: 'models.shadow',
        bindGroupLayouts: [shadowCasterLayout(device), groupLayout],
      });
      const vertexBuffers: GPUVertexBufferLayout[] = [
        {
          arrayStride: MODEL_VERTEX_LAYOUT.strideBytes,
          stepMode: 'vertex',
          attributes: MODEL_VERTEX_LAYOUT.attributes.map((a) => ({
            format: a.format,
            offset: a.offset,
            shaderLocation: a.shaderLocation,
          })),
        },
      ];
      const primitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        frontFace: 'cw',
        cullMode: 'back',
      };
      const writeDepth: GPUDepthStencilState = {
        format: 'depth32float',
        depthWriteEnabled: true,
        depthCompare: 'greater',
      };
      const prepassTargets: GPUColorTargetState[] = [
        { format: RENDER_TARGETS.normalRoughness.format },
        { format: RENDER_TARGETS.motion.format },
      ];
      const litTargets: GPUColorTargetState[] = [{ format: 'rgba16float' }];
      const compilePipeline = (desc: GPURenderPipelineDescriptor): Promise<GPURenderPipeline> =>
        typeof device.createRenderPipelineAsync === 'function'
          ? device.createRenderPipelineAsync(desc)
          : Promise.resolve(device.createRenderPipeline(desc));
      const compileMain = async (useF16: boolean) => {
        const module = device.createShaderModule({
          label: useF16 ? 'models.f16' : 'models',
          code: buildModelShaderWgsl(undefined, useF16),
        });
        const vertex: GPUVertexState = { module, entryPoint: 'vs', buffers: vertexBuffers };
        const lit = (label: string, entryPoint: string, depthStencil: GPUDepthStencilState) =>
          compilePipeline({
            label,
            layout,
            vertex,
            fragment: { module, entryPoint, targets: litTargets },
            primitive,
            depthStencil,
          });
        const pre = (label: string, entryPoint: string) =>
          compilePipeline({
            label,
            layout,
            vertex,
            fragment: { module, entryPoint, targets: prepassTargets },
            primitive,
            depthStencil: writeDepth,
          });
        const [pPrepass, pPrepassFade, pLit, pLitFade, pLitEqual] = await Promise.all([
          pre('models.prepass', 'fsPrepass'),
          pre('models.prepass.fade', 'fsPrepassFade'),
          lit('models.lit', 'fs', writeDepth),
          lit('models.lit.fade', 'fsFade', writeDepth),
          lit('models.lit.equal', 'fs', {
            format: 'depth32float',
            depthWriteEnabled: false,
            depthCompare: 'equal',
          }),
        ]);
        return {
          module,
          vertex,
          pPrepass,
          pPrepassFade,
          pLit,
          pLitFade,
          pLitEqual,
          usingF16: useF16,
        };
      };
      const compileMainWithFallback = async () => {
        try {
          return await compileMain(hasF16);
        } catch (err) {
          if (!hasF16 || this.#initGen !== gen || this.#device !== device) throw err;
          return await compileMain(false);
        }
      };
      const casterVertex: GPUVertexState = {
        module: casterModule,
        entryPoint: 'vsShadow',
        buffers: vertexBuffers,
      };
      const casterPrimitive: GPUPrimitiveState = {
        topology: 'triangle-list',
        frontFace: SHADOW_FRONT_FACE,
        cullMode: 'back',
      };

      const [main, pShadow, pShadowFade] = await Promise.all([
        compileMainWithFallback(),
        compilePipeline({
          label: 'models.shadow',
          layout: casterLayout,
          vertex: casterVertex,
          primitive: casterPrimitive,
          depthStencil: SHADOW_DEPTH_STENCIL,
        }),
        compilePipeline({
          label: 'models.shadow.fade',
          layout: casterLayout,
          vertex: casterVertex,
          fragment: { module: casterModule, entryPoint: 'fsShadowFade', targets: [] },
          primitive: casterPrimitive,
          depthStencil: SHADOW_DEPTH_STENCIL,
        }),
      ]);
      if (this.#initGen !== gen || this.#device !== device) {
        shadows.release();
        ambient.release();
        return;
      }
      const { module, vertex, pPrepass, pPrepassFade, pLit, pLitFade, pLitEqual, usingF16 } = main;
      rolesBuffer = device.createBuffer({
        label: 'models.roles',
        size: this.#roles.byteLength,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      materialBuffer = device.createBuffer({
        label: 'models.material',
        size: MODEL_MATERIAL_UNIFORM_BYTES,
        usage: GPU_BUF_UNIFORM | GPU_BUF_COPY_DST,
      });
      const materialBindGroup = device.createBindGroup({
        label: 'models.material',
        layout: materialLayout,
        entries: [{ binding: 0, resource: { buffer: materialBuffer } }],
      });
      this.#shadows = shadows;
      this.#ambient = ambient;
      this.#usingF16 = usingF16;
      this.#groupLayout = groupLayout;
      this.#rolesBuffer = rolesBuffer;
      this.#rolesDirty = true;
      this.#materialBuffer = materialBuffer;
      this.#materialBindGroup = materialBindGroup;
      this.#pPrepass = pPrepass;
      this.#pPrepassFade = pPrepassFade;
      this.#pLit = pLit;
      this.#pLitFade = pLitFade;
      this.#pLitEqual = pLitEqual;
      this.#pShadow = pShadow;
      this.#pShadowFade = pShadowFade;
      this.#shaderModule = module;
      this.#pipelineLayout = layout;
      this.#specVertex = vertex;
      this.#specPrimitive = primitive;
      this.#uploadMaterial();
      this.#rebuildStore();
      this.#unregisterCaster = registerShadowCaster(device, this.#caster);
    } catch (err) {
      if (this.#materialBuffer !== materialBuffer) materialBuffer?.destroy();
      if (this.#rolesBuffer !== rolesBuffer) rolesBuffer?.destroy();
      if (this.#shadows !== shadows) shadows?.release();
      if (this.#ambient !== ambient) ambient?.release();
      if (this.#initGen === gen) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec): void {
    this.#ring = ring;
    this.#uploadMaterial();
  }

  #uploadMaterial(): void {
    const device = this.#device;
    const buffer = this.#materialBuffer;
    if (!device || !buffer) return;
    const ov = this.#materialOverride;
    const ring = this.#ring;
    writeModelMaterialUniforms(this.#materialData, {
      cultureSeed: ov?.cultureSeed ?? ring?.seed ?? 0,
      palette: ov?.palette,
      condition: ov?.condition ?? ring?.condition ?? 'pristine',
      province: ov?.province,
    });
    device.queue.writeBuffer(
      buffer,
      0,
      this.#materialData.buffer,
      this.#materialData.byteOffset,
      this.#materialData.byteLength,
    );
    const wx = this.#materialData[40] as number;
    const dustW = this.#materialData[47] as number;
    const coverPeak = this.#materialData[54] as number;
    const hasWeather = wx >= 0.001;
    const mask =
      (hasWeather ? 1 : 0) |
      (hasWeather && wx + 0.08 > 0.25 ? 2 : 0) |
      (hasWeather && wx + 0.08 > 0.7 ? 4 : 0) |
      (dustW !== 0 ? 8 : 0) |
      (coverPeak > 0 ? 16 : 0);
    this.#materialSpecMask = mask;
    this.#ensureSpec(mask);
  }

  #ensureSpec(mask: number): void {
    if (this.#specPipes.has(mask) || this.#specPending.has(mask)) return;
    const device = this.#device;
    const module = this.#shaderModule;
    const layout = this.#pipelineLayout;
    const vertex = this.#specVertex;
    const primitive = this.#specPrimitive;
    if (
      !device ||
      !module ||
      !layout ||
      !vertex ||
      !primitive ||
      typeof device.createRenderPipelineAsync !== 'function'
    ) {
      return;
    }
    const gen = this.#initGen;
    this.#specPending.add(mask);
    const constants: Record<string, number> = {
      MM_HAS_STAIN: mask & 1 ? 1 : 0,
      MM_HAS_RUST: mask & 2 ? 1 : 0,
      MM_HAS_HEAVY: mask & 4 ? 1 : 0,
      MM_HAS_DUST: mask & 8 ? 1 : 0,
      MM_HAS_COVER: mask & 16 ? 1 : 0,
    };
    const macroConstants: Record<string, number> = {
      ...constants,
      MODEL_MACRO_ONLY: 1,
    };
    const writeDepth: GPUDepthStencilState = {
      format: 'depth32float',
      depthWriteEnabled: true,
      depthCompare: 'greater',
    };
    const equalDepth: GPUDepthStencilState = {
      format: 'depth32float',
      depthWriteEnabled: false,
      depthCompare: 'equal',
    };
    const prepassTargets: GPUColorTargetState[] = [
      { format: RENDER_TARGETS.normalRoughness.format },
      { format: RENDER_TARGETS.motion.format },
    ];
    const litTargets: GPUColorTargetState[] = [{ format: 'rgba16float' }];
    const reuseBase = mask === SPEC_ALL_MASK;
    try {
      void Promise.all([
        reuseBase && this.#pPrepass
          ? Promise.resolve(this.#pPrepass)
          : device.createRenderPipelineAsync({
              label: `models.prepass.${mask}`,
              layout,
              vertex,
              fragment: { module, entryPoint: 'fsPrepass', constants, targets: prepassTargets },
              primitive,
              depthStencil: writeDepth,
            }),
        reuseBase && this.#pPrepassFade
          ? Promise.resolve(this.#pPrepassFade)
          : device.createRenderPipelineAsync({
              label: `models.prepass.fade.${mask}`,
              layout,
              vertex,
              fragment: {
                module,
                entryPoint: 'fsPrepassFade',
                constants,
                targets: prepassTargets,
              },
              primitive,
              depthStencil: writeDepth,
            }),
        reuseBase && this.#pLit
          ? Promise.resolve(this.#pLit)
          : device.createRenderPipelineAsync({
              label: `models.lit.${mask}`,
              layout,
              vertex,
              fragment: { module, entryPoint: 'fs', constants, targets: litTargets },
              primitive,
              depthStencil: writeDepth,
            }),
        reuseBase && this.#pLitFade
          ? Promise.resolve(this.#pLitFade)
          : device.createRenderPipelineAsync({
              label: `models.lit.fade.${mask}`,
              layout,
              vertex,
              fragment: { module, entryPoint: 'fsFade', constants, targets: litTargets },
              primitive,
              depthStencil: writeDepth,
            }),
        reuseBase && this.#pLitEqual
          ? Promise.resolve(this.#pLitEqual)
          : device.createRenderPipelineAsync({
              label: `models.lit.equal.${mask}`,
              layout,
              vertex,
              fragment: { module, entryPoint: 'fs', constants, targets: litTargets },
              primitive,
              depthStencil: equalDepth,
            }),
        device.createRenderPipelineAsync({
          label: `models.lit.macro.${mask}`,
          layout,
          vertex,
          fragment: { module, entryPoint: 'fs', constants: macroConstants, targets: litTargets },
          primitive,
          depthStencil: writeDepth,
        }),
        device.createRenderPipelineAsync({
          label: `models.lit.macro.fade.${mask}`,
          layout,
          vertex,
          fragment: {
            module,
            entryPoint: 'fsFade',
            constants: macroConstants,
            targets: litTargets,
          },
          primitive,
          depthStencil: writeDepth,
        }),
        device.createRenderPipelineAsync({
          label: `models.lit.macro.equal.${mask}`,
          layout,
          vertex,
          fragment: { module, entryPoint: 'fs', constants: macroConstants, targets: litTargets },
          primitive,
          depthStencil: equalDepth,
        }),
      ]).then(
        ([
          pPrepass,
          pPrepassFade,
          pLit,
          pLitFade,
          pLitEqual,
          pLitMacro,
          pLitMacroFade,
          pLitMacroEqual,
        ]) => {
          this.#specPending.delete(mask);
          if (this.#initGen !== gen || this.#device !== device) {
            this.#notifySpecWaiters();
            return;
          }
          this.#specPipes.set(mask, {
            pPrepass,
            pPrepassFade,
            pLit,
            pLitFade,
            pLitEqual,
            pLitMacro,
            pLitMacroFade,
            pLitMacroEqual,
          });
          this.#notifySpecWaiters();
        },
        () => {
          this.#specPending.delete(mask);
          this.#notifySpecWaiters();
        },
      );
    } catch {
      this.#specPending.delete(mask);
      this.#notifySpecWaiters();
    }
  }

  #rebuildStore(): void {
    this.#store?.destroy();
    this.#store = null;
    this.#lastEvictions = 0;
    this.#requested.fill(0);
    this.#radiusKnown.fill(0);
    this.#wasmRadii.fill(-1);
    const device = this.#device;
    const manifest = this.#manifest;
    if (!device || !manifest) return;
    const baseUrl = this.#manifestOpts?.baseUrl ?? '/assets/models/';
    const fetchBytes: FetchModelBytes =
      this.#manifestOpts?.fetchBytes ??
      (async (file) => {
        const res = await fetch(`${baseUrl}${file}`);
        if (!res.ok) throw new Error(`model fetch ${res.status}: ${baseUrl}${file}`);
        return res.arrayBuffer();
      });
    this.#store = createModelStore(device, manifest, fetchBytes, {
      maxBytes: this.#manifestOpts?.maxBytes,
    });
  }

  get hasPrepassWork(): boolean {
    return this.#entries > 0 && this.#visibleEntries > 0;
  }

  preparePrepass(ctx: FrameContext): void {
    this.#prepare(ctx);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    this.#prepare(ctx);
    const spec = this.#specPipes.get(this.#materialSpecMask);
    const pPrepass = spec?.pPrepass ?? this.#pPrepass;
    const pPrepassFade = spec?.pPrepassFade ?? this.#pPrepassFade;
    if (this.#visibleEntries === 0 || !pPrepass || !pPrepassFade) return;
    const shadows = this.#shadows;
    const ambient = this.#ambient;
    const materialBindGroup = this.#materialBindGroup;
    if (!shadows || !ambient || !this.#bindGroup || !materialBindGroup) return;
    shadows.flush();
    pass.setBindGroup(MODEL_GROUP, this.#bindGroup);
    pass.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
    // The prepass runs before the ambient pass: bind the permanent fallback (as terrain).
    pass.setBindGroup(MODEL_AMBIENT_GROUP, ambient.fallbackBindGroup);
    pass.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
    this.#drawScreen(pass, pPrepass, pPrepassFade);
  }

  encode(baseCtx: FrameContext): void {
    const ctx = baseCtx as HifiFrameContext;
    if (!ctx.frameUniforms) return;
    const useEqual = ctx.prepassRan === true;
    const shared = ctx.sharedColorPass;
    const canCoalesce = Boolean(useEqual && shared?.encoder && shared.hasDepth);
    const canStandalone = Boolean(
      ctx.colorView &&
        ctx.depthView &&
        ctx.encoder &&
        typeof ctx.encoder.beginRenderPass === 'function',
    );
    const seq = ctx.frameSeq;
    const preparedAlready = this.#preparedFor === ctx.encoder && this.#preparedSeq === seq;
    if (!preparedAlready && !canCoalesce && !canStandalone) return;

    this.#prepare(ctx);
    if (this.#visibleEntries === 0) return;
    const shadows = this.#shadows;
    const ambient = this.#ambient;
    const bindGroup = this.#bindGroup;
    const materialBindGroup = this.#materialBindGroup;
    if (!shadows || !ambient || !bindGroup || !materialBindGroup) return;
    const spec = this.#specPipes.get(this.#materialSpecMask);
    const solid = useEqual ? (spec?.pLitEqual ?? this.#pLitEqual) : (spec?.pLit ?? this.#pLit);
    // After the prepass dithered the depth, 'equal' keeps exactly its pixels: no discard.
    const fade = useEqual
      ? (spec?.pLitEqual ?? this.#pLitEqual)
      : (spec?.pLitFade ?? this.#pLitFade);
    if (!solid || !fade) return;
    const solidMacro = useEqual ? (spec?.pLitMacroEqual ?? null) : (spec?.pLitMacro ?? null);
    const fadeMacro = useEqual ? (spec?.pLitMacroEqual ?? null) : (spec?.pLitMacroFade ?? null);

    if (!canCoalesce && !canStandalone) return;

    shadows.flush();
    if (canCoalesce && shared) {
      applySharedColorViewport(
        shared.encoder,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      shared.encoder.setBindGroup(MODEL_GROUP, bindGroup);
      shared.encoder.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
      shared.encoder.setBindGroup(MODEL_AMBIENT_GROUP, ambient.bindGroup);
      shared.encoder.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
      this.#stats.drawsLit = this.#drawScreenLit(
        shared.encoder,
        solid,
        fade,
        solidMacro,
        fadeMacro,
      );
      return;
    }

    if (!canStandalone) return;
    let pass: GPURenderPassEncoder | null = null;
    try {
      this.#color.view = ctx.colorView;
      let desc: GPURenderPassDescriptor;
      if (useEqual) {
        this.#depthReadOnly.view = ctx.depthView;
        desc = this.#passDescEqual;
      } else {
        this.#depth.view = ctx.depthView;
        desc = this.#passDesc;
      }
      pass = ctx.encoder.beginRenderPass(desc);
      applySharedColorViewport(
        pass,
        ctx.targets?.internalWidth,
        ctx.targets?.internalHeight,
        ctx.width,
        ctx.height,
      );
      pass.setBindGroup(MODEL_GROUP, bindGroup);
      pass.setBindGroup(MODEL_SHADOW_GROUP, shadows.bindGroup);
      pass.setBindGroup(MODEL_AMBIENT_GROUP, ambient.bindGroup);
      pass.setBindGroup(MODEL_MATERIAL_GROUP, materialBindGroup);
      this.#stats.drawsLit = this.#drawScreenLit(pass, solid, fade, solidMacro, fadeMacro);
    } finally {
      try {
        pass?.end();
      } finally {
        const none = undefined as unknown as GPUTextureView;
        this.#color.view = none;
        this.#depth.view = none;
        this.#depthReadOnly.view = none;
      }
    }
  }

  #flushRetired(): void {
    for (let i = 0; i < this.#retireBufPrev.length; i++) {
      this.#retireBufPrev[i]?.destroy();
    }
    this.#retireBufPrev.length = 0;
    for (let i = 0; i < this.#retireBufNow.length; i++) {
      const buf = this.#retireBufNow[i];
      if (buf) this.#retireBufPrev.push(buf);
    }
    this.#retireBufNow.length = 0;
  }

  #drainRetired(): void {
    for (let i = 0; i < this.#retireBufPrev.length; i++) this.#retireBufPrev[i]?.destroy();
    this.#retireBufPrev.length = 0;
    for (let i = 0; i < this.#retireBufNow.length; i++) this.#retireBufNow[i]?.destroy();
    this.#retireBufNow.length = 0;
  }

  destroy(): void {
    this.#initGen++;
    this.#unregisterCaster?.();
    this.#unregisterCaster = null;
    for (const mesh of this.#meshes.values()) {
      mesh.vertexBuffer.destroy();
      mesh.indexBuffer.destroy();
    }
    this.#meshes.clear();
    this.#meshBytes = 0;
    this.#store?.destroy();
    this.#store = null;
    this.#lastEvictions = 0;
    this.#requested.fill(0);
    this.#instanceBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#drainRetired();
    this.#entryCapacity = 0;
    this.#bindGroup = null;
    this.#bindGroupUniforms = null;
    this.#groupLayout = null;
    this.#rolesBuffer?.destroy();
    this.#rolesBuffer = null;
    this.#materialBuffer?.destroy();
    this.#materialBuffer = null;
    this.#materialBindGroup = null;
    this.#shadows?.release();
    this.#shadows = null;
    this.#ambient?.release();
    this.#ambient = null;
    this.#pPrepass = null;
    this.#pPrepassFade = null;
    this.#pLit = null;
    this.#pLitFade = null;
    this.#pLitEqual = null;
    this.#pShadow = null;
    this.#pShadowFade = null;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#specVertex = null;
    this.#specPrimitive = null;
    this.#specPipes.clear();
    this.#specPending.clear();
    this.#usingF16 = false;
    this.#notifySpecWaiters();
    this.#materialSpecMask = SPEC_ALL_MASK;
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    this.#device = null;
    this.#ring = null;
    this.#preparedFor = null;
    this.#preparedSeq = undefined;
    this.#entries = 0;
    this.#visibleEntries = 0;
    this.#shadowCascadeMask = 0;
    this.#radiusKnown.fill(0);
    this.#wasmRadii.fill(-1);
    const none = undefined as unknown as GPUTextureView;
    this.#color.view = none;
    this.#depth.view = none;
    this.#depthReadOnly.view = none;
  }

  // ---- once a frame -------------------------------------------------------------------

  /** Sorts the instances into buckets and uploads them, once per frame (per encoder). */
  #prepare(ctx: FrameContext): void {
    const seq = (ctx as HifiFrameContext).frameSeq;
    if (this.#preparedFor === ctx.encoder && this.#preparedSeq === seq) return;
    this.#preparedFor = ctx.encoder;
    this.#preparedSeq = seq;
    this.#flushRetired();
    this.#stats.drawsShadow = 0;
    this.#entries = 0;
    this.#visibleEntries = 0;
    this.#maxModel = -1;
    const n = this.#count;
    const device = this.#device;
    const getModel = this.#getModel;
    const store = this.#store;
    this.#stats.instances = n;
    this.#hasMacroOnlyBuckets = false;
    if (n === 0 || !device || (!getModel && !store) || !this.#groupLayout || !ctx.frameUniforms) {
      this.#publish(0);
      return;
    }
    if (store) {
      const ev = store.stats.evictions;
      if (ev !== this.#lastEvictions) {
        this.#lastEvictions = ev;
        this.#requested.fill(0);
      }
    }
    const t0 = performance.now();

    // Camera basis and frustum, from the view (camera.ts viewProjection conventions).
    const v = ctx.view;
    const yaw = Number.isFinite(v.yaw) ? v.yaw : 0;
    const pitch = Number.isFinite(v.pitch) ? v.pitch : 0;
    const fov = Number.isFinite(v.fovRad) && v.fovRad > 0 ? v.fovRad : 1.2;
    const cy = Math.cos(yaw);
    const sy = Math.sin(yaw);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);
    const fx = cp * cy;
    const fy = cp * sy;
    const fz = sp;
    const rx = -sy;
    const ry = cy;
    const ux = -sp * cy;
    const uy = -sp * sy;
    const uz = cp;
    const heightPx = ctx.height > 0 ? ctx.height : 1;
    const aspect = ctx.width > 0 ? ctx.width / heightPx : 1;
    const tanY = Math.tan(0.5 * fov);
    const tanX = tanY * aspect;
    const invX = 1 / Math.sqrt(1 + tanX * tanX);
    const invY = 1 / Math.sqrt(1 + tanY * tanY);

    const wasm = getModelsCullPackWasmKernel();
    if (
      wasm &&
      MODEL_LOD_COUNT === 3 &&
      MODEL_INSTANCE_STRIDE === 8 &&
      MAX_MODELS === 256 &&
      n <= MAX_MODEL_INSTANCES
    ) {
      this.#prepareWasm(
        wasm,
        device,
        ctx.frameUniforms,
        getModel,
        store,
        n,
        t0,
        fov,
        heightPx,
        fx,
        fy,
        fz,
        rx,
        ry,
        ux,
        uy,
        uz,
        tanX,
        tanY,
        invX,
        invY,
      );
      return;
    }

    this.#prepareTs(
      device,
      ctx.frameUniforms,
      getModel,
      store,
      n,
      t0,
      fov,
      heightPx,
      fx,
      fy,
      fz,
      rx,
      ry,
      ux,
      uy,
      uz,
      tanX,
      tanY,
      invX,
      invY,
    );
  }

  #prepareWasm(
    wasm: ModelsCullPackWasmKernel,
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    getModel: ModelSource | null,
    store: ModelStore | null,
    n: number,
    t0: number,
    fov: number,
    heightPx: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    ux: number,
    uy: number,
    uz: number,
    tanX: number,
    tanY: number,
    invX: number,
    invY: number,
  ): void {
    const focal = 1 / Math.tan(0.5 * fov);
    const levels = Math.min(MODEL_LOD_COUNT, this.#thresholds.length + 1);
    const th0 = this.#thresholds[0] ?? 0;
    const th1 = this.#thresholds[1] ?? 0;
    const edgeRatio = this.#band > 0 ? 2 ** this.#band : 1;

    wasm.instances.set(this.#instances.subarray(0, n * MODEL_INSTANCE_STRIDE));
    wasm.radii.set(this.#wasmRadii);

    let total = wasm.pass1CullCount(
      n,
      heightPx,
      focal,
      fx,
      fy,
      fz,
      rx,
      ry,
      ux,
      uy,
      uz,
      tanX,
      tanY,
      invX,
      invY,
      this.#band,
      levels,
      th0,
      th1,
      edgeRatio,
    );

    if ((wasm.res[2] as number) !== 0) {
      let resolvedPositive = false;
      for (let m = 0; m < MAX_MODELS; m++) {
        if (wasm.missingFlags[m] === 1) {
          const r = this.#modelRadius(m, getModel, store);
          wasm.radii[m] = Number.isFinite(r) && r > 0 ? r : 0;
          if (Number.isFinite(r) && r > 0) resolvedPositive = true;
        }
      }
      if (resolvedPositive) {
        total = wasm.pass1CullCount(
          n,
          heightPx,
          focal,
          fx,
          fy,
          fz,
          rx,
          ry,
          ux,
          uy,
          uz,
          tanX,
          tanY,
          invX,
          invY,
          this.#band,
          levels,
          th0,
          th1,
          edgeRatio,
        );
      }
    }

    const maxModel = wasm.res[1] as number;
    this.#maxModel = maxModel;
    if (maxModel >= 0) {
      const buckets = (maxModel + 1) * BUCKETS_PER_MODEL;
      this.#bucketStart.set(wasm.bucketStart.subarray(0, buckets + 1));
    } else {
      this.#bucketStart[0] = 0;
    }
    if (total === 0) {
      this.#publish(t0);
      return;
    }

    this.#ensureEntryCapacity(device, total, frameUniforms);
    const visibleEntries = wasm.pass2Pack(n);
    this.#tagRoles(device, wasm.staging, maxModel);
    this.#markMacroBuckets(wasm.staging, maxModel);
    this.#entries = total;
    this.#visibleEntries = visibleEntries;
    device.queue.writeBuffer(
      this.#instanceBuffer as GPUBuffer,
      0,
      wasm.staging.buffer,
      wasm.staging.byteOffset,
      total * INSTANCE_BYTES,
    );
    this.#publish(t0);
  }

  #prepareTs(
    device: GPUDevice,
    frameUniforms: GPUBuffer,
    getModel: ModelSource | null,
    store: ModelStore | null,
    n: number,
    t0: number,
    fov: number,
    heightPx: number,
    fx: number,
    fy: number,
    fz: number,
    rx: number,
    ry: number,
    ux: number,
    uy: number,
    uz: number,
    tanX: number,
    tanY: number,
    invX: number,
    invY: number,
  ): void {
    if (this.#instLod.length < n) {
      this.#instLod = new Int8Array(n);
      this.#instOther = new Int8Array(n);
      this.#instWeight = new Float32Array(n);
      this.#instVisible = new Uint8Array(n);
      this.#staging = new Float32Array(n * MODEL_INSTANCE_STRIDE * 2);
    }

    const inst = this.#instances;
    const counts = this.#bucketCount;
    counts.fill(0);
    const pick = this.#pick;
    let maxModel = -1;

    // Pass 1: level, visibility and bucket counts.
    for (let i = 0; i < n; i++) {
      const o = i * MODEL_INSTANCE_STRIDE;
      const m = inst[o + F.modelIndex] as number;
      const fade = inst[o + F.fade] as number;
      this.#instLod[i] = -1;
      if (!(m >= 0 && m < MAX_MODELS) || !(fade > 0)) continue;
      const mi = m | 0;
      const radius = this.#modelRadius(mi, getModel, store);
      if (radius <= 0) continue;
      const x = inst[o + F.x] as number;
      const y = inst[o + F.y] as number;
      const z = inst[o + F.z] as number;
      const scale = inst[o + F.scale] as number;
      const r = radius * Math.max(scale, 0);
      if (!(r > 0) || !Number.isFinite(x + y + z)) continue;
      const dist = Math.sqrt(x * x + y * y + z * z);
      pickLod(projectedSizePx(r, dist, fov, heightPx), pick, this.#thresholds, this.#band);
      // Sphere against the four side planes and the near side of the camera.
      const d = x * fx + y * fy + z * fz;
      const cx = x * rx + y * ry;
      const cu = x * ux + y * uy + z * uz;
      const visible =
        d > -r && (Math.abs(cx) - tanX * d) * invX < r && (Math.abs(cu) - tanY * d) * invY < r;
      this.#instLod[i] = pick.lod;
      this.#instOther[i] = pick.other;
      this.#instWeight[i] = pick.otherWeight;
      this.#instVisible[i] = visible ? 1 : 0;
      const fading = pick.other >= 0 || fade < 1;
      const base = mi * BUCKETS_PER_MODEL;
      const domClass = fading
        ? visible
          ? C_FADE_DOM_VISIBLE
          : C_FADE_HIDDEN
        : visible
          ? C_SOLID_VISIBLE
          : C_SOLID_HIDDEN;
      counts[base + pick.lod * CLASSES + domClass] =
        (counts[base + pick.lod * CLASSES + domClass] as number) + 1;
      if (pick.other >= 0 && visible) {
        const k = base + pick.other * CLASSES + C_FADE_OTHER_VISIBLE;
        counts[k] = (counts[k] as number) + 1;
      }
      if (mi > maxModel) maxModel = mi;
    }

    // Prefix sums over the buckets that can be non-zero.
    const buckets = (maxModel + 1) * BUCKETS_PER_MODEL;
    const start = this.#bucketStart;
    const fill = this.#bucketFill;
    let total = 0;
    for (let b = 0; b < buckets; b++) {
      start[b] = total;
      fill[b] = total;
      total += counts[b] as number;
    }
    start[buckets] = total;
    this.#maxModel = maxModel;
    if (total === 0) {
      this.#publish(t0);
      return;
    }
    this.#ensureEntryCapacity(device, total, frameUniforms);

    // Pass 2: write each copy into its bucket.
    const out = this.#staging;
    const range = this.#range;
    let visibleEntries = 0;
    for (let i = 0; i < n; i++) {
      const lod = this.#instLod[i] as number;
      if (lod < 0) continue;
      const o = i * MODEL_INSTANCE_STRIDE;
      const mi = (inst[o + F.modelIndex] as number) | 0;
      const fade = inst[o + F.fade] as number;
      const other = this.#instOther[i] as number;
      const w = this.#instWeight[i] as number;
      const visible = this.#instVisible[i] === 1;
      const fading = other >= 0 || fade < 1;
      const base = mi * BUCKETS_PER_MODEL;
      const domClass = fading
        ? visible
          ? C_FADE_DOM_VISIBLE
          : C_FADE_HIDDEN
        : visible
          ? C_SOLID_VISIBLE
          : C_SOLID_HIDDEN;
      ditherKeepRange(true, w, fade, range);
      this.#writeEntry(out, base + lod * CLASSES + domClass, inst, o, range);
      if (visible) visibleEntries++;
      if (other >= 0 && visible) {
        ditherKeepRange(false, w, fade, range);
        this.#writeEntry(out, base + other * CLASSES + C_FADE_OTHER_VISIBLE, inst, o, range);
        visibleEntries++;
      }
    }
    this.#tagRoles(device, out, maxModel);
    this.#markMacroBuckets(out, maxModel);
    this.#entries = total;
    this.#visibleEntries = visibleEntries;
    device.queue.writeBuffer(
      this.#instanceBuffer as GPUBuffer,
      0,
      out.buffer,
      out.byteOffset,
      total * INSTANCE_BYTES,
    );
    this.#publish(t0);
  }

  #publish(t0: number): void {
    const s = this.#stats;
    s.entries = this.#entries;
    s.visible = this.#visibleEntries;
    s.meshes = this.#meshes.size + (this.#store?.stats.residentModels ?? 0);
    s.prepareCpuMs = t0 > 0 ? performance.now() - t0 : 0;
    if (this.#entries === 0) {
      s.drawsLit = 0;
      s.drawsShadow = 0;
    }
  }

  #writeEntry(
    out: Float32Array,
    bucket: number,
    inst: Float32Array,
    o: number,
    range: Float32Array,
  ): void {
    const at = (this.#bucketFill[bucket] as number) * MODEL_INSTANCE_STRIDE;
    this.#bucketFill[bucket] = (this.#bucketFill[bucket] as number) + 1;
    out[at] = inst[o + F.x] as number;
    out[at + 1] = inst[o + F.y] as number;
    out[at + 2] = inst[o + F.z] as number;
    out[at + 3] = inst[o + F.yaw] as number;
    out[at + 4] = inst[o + F.scale] as number;
    out[at + 5] = range[0] as number;
    out[at + 6] = inst[o + F.tintSeed] as number;
    out[at + 7] = range[1] as number;
  }

  /**
   * Uploads the role words when they changed, and puts m + 1 into the integer part of the
   * tint seed (slot 6) of every packed copy of a model m whose word is not the identity. The
   * shader splits it back (model.wgsl.ts). Models in the base order cost nothing here.
   */
  #tagRoles(device: GPUDevice, out: Float32Array, maxModel: number): void {
    if (this.#rolesDirty && this.#rolesBuffer) {
      device.queue.writeBuffer(this.#rolesBuffer, 0, this.#roles);
      this.#rolesDirty = false;
    }
    if (!this.#rolesAny) return;
    const start = this.#bucketStart;
    const last = Math.min(maxModel, MAX_MODELS - 1);
    for (let m = 0; m <= last; m++) {
      if (this.#roles[m + 1] === 0) continue;
      const from = start[m * BUCKETS_PER_MODEL] as number;
      const to = start[(m + 1) * BUCKETS_PER_MODEL] as number;
      for (let e = from; e < to; e++) {
        const at = e * MODEL_INSTANCE_STRIDE + 6;
        const seed = out[at] as number;
        const f = seed - Math.floor(seed);
        // Below 1 even after rounding to f32 at m + 1 = 256 (spacing 2^-15).
        out[at] = m + 1 + Math.min(f, ROLE_SEED_MAX);
      }
    }
  }

  #ensureEntryCapacity(device: GPUDevice, entries: number, frameUniforms: GPUBuffer): void {
    if (entries > this.#entryCapacity || !this.#instanceBuffer) {
      let cap = Math.max(MIN_ENTRY_CAPACITY, this.#entryCapacity);
      while (cap < entries) cap *= 2;
      const next = device.createBuffer({
        label: 'models.instances',
        size: cap * INSTANCE_BYTES,
        usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
      });
      if (this.#instanceBuffer) this.#retireBufNow.push(this.#instanceBuffer);
      this.#instanceBuffer = next;
      this.#entryCapacity = cap;
      this.#bindGroup = null;
    }
    if (!this.#bindGroup || this.#bindGroupUniforms !== frameUniforms) {
      this.#bindGroup = device.createBindGroup({
        label: 'models',
        layout: this.#groupLayout as GPUBindGroupLayout,
        entries: [
          { binding: 0, resource: { buffer: frameUniforms } },
          { binding: 1, resource: { buffer: this.#instanceBuffer as GPUBuffer } },
          { binding: 2, resource: { buffer: this.#rolesBuffer as GPUBuffer } },
        ],
      });
      this.#bindGroupUniforms = frameUniforms;
    }
  }

  /** Bounding radius of model `m` in metres, from whichever level is loaded; 0 if none. */
  #modelRadius(m: number, getModel: ModelSource | null, store: ModelStore | null): number {
    if (this.#radiusKnown[m] === 1) return this.#radius[m] as number;
    if (getModel) {
      for (let lod = MODEL_LOD_COUNT - 1; lod >= 0; lod--) {
        const model = getModel(m, lod);
        if (model) {
          this.#radius[m] = model.boundsM.radius;
          this.#radiusKnown[m] = 1;
          this.#wasmRadii[m] =
            Number.isFinite(model.boundsM.radius) && model.boundsM.radius > 0
              ? model.boundsM.radius
              : 0;
          return model.boundsM.radius;
        }
      }
      return 0;
    }
    if (store) {
      const entry = this.#manifest?.models[m];
      if (!entry) return 0;
      for (let lod = MODEL_LOD_COUNT - 1; lod >= 0; lod--) {
        const buf = store.get(entry.id, lod);
        if (buf) {
          this.#radius[m] = buf.boundsM.radius;
          this.#radiusKnown[m] = 1;
          this.#wasmRadii[m] =
            Number.isFinite(buf.boundsM.radius) && buf.boundsM.radius > 0 ? buf.boundsM.radius : 0;
          return buf.boundsM.radius;
        }
      }
      if (this.#requested[m] === 0) {
        this.#requested[m] = 1;
        void store.request(entry.id, 0);
      }
    }
    return 0;
  }

  // ---- drawing ------------------------------------------------------------------------

  /**
   * Marks each `(m, lod)` bucket whose visible instances all sit beyond `MODEL_MACRO_ONLY_CLEAR_M`
   * (+ scaled bounding radius), allowing `MODEL_MACRO_ONLY` lit pipelines to skip compiling 3D noise
   * live registers for distant buckets with 100% bit-identical output.
   */
  #markMacroBuckets(out: Float32Array, maxModel: number): void {
    let anyMacro = false;
    const start = this.#bucketStart;
    const flags = this.#bucketMacroOnly;
    const last = Math.min(maxModel, MAX_MODELS - 1);
    for (let m = 0; m <= last; m++) {
      const baseR = this.#radius[m] as number;
      const mBase = m * BUCKETS_PER_MODEL;
      const fBase = m * MODEL_LOD_COUNT;
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        const b = mBase + lod * CLASSES;
        const first = start[b + C_SOLID_VISIBLE] as number;
        const end = start[b + C_FADE_OTHER_VISIBLE + 1] as number;
        if (end <= first) {
          flags[fBase + lod] = 0;
          continue;
        }
        let allFar = true;
        for (let e = first; e < end; e++) {
          const at = e * MODEL_INSTANCE_STRIDE;
          const x = out[at] as number;
          const y = out[at + 1] as number;
          const z = out[at + 2] as number;
          const scale = out[at + 4] as number;
          const clear = MODEL_MACRO_ONLY_CLEAR_M + baseR * Math.max(scale, 0);
          if (x * x + y * y + z * z < clear * clear) {
            allFar = false;
            break;
          }
        }
        flags[fBase + lod] = allFar ? 1 : 0;
        if (allFar) anyMacro = true;
      }
    }
    this.#hasMacroOnlyBuckets = anyMacro;
  }

  /** Lit screen draws: routes all-distant `(m, lod)` buckets through `MODEL_MACRO_ONLY` when ready. */
  #drawScreenLit(
    pass: GPURenderPassEncoder,
    solid: GPURenderPipeline,
    fade: GPURenderPipeline,
    solidMacro: GPURenderPipeline | null,
    fadeMacro: GPURenderPipeline | null,
  ): number {
    if (!this.#hasMacroOnlyBuckets || !solidMacro || !fadeMacro) {
      return this.#drawScreen(pass, solid, fade);
    }
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    let draws = 0;
    const flags = this.#bucketMacroOnly;
    const drawFiltered = (
      pipe: GPURenderPipeline,
      wantMacro: 0 | 1,
      fromClass: number,
      toClass: number,
    ): void => {
      let bound = false;
      for (let m = 0; m <= this.#maxModel; m++) {
        const fBase = m * MODEL_LOD_COUNT;
        for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
          if (flags[fBase + lod] !== wantMacro) continue;
          const b = m * BUCKETS_PER_MODEL + lod * CLASSES;
          if (
            (this.#bucketStart[b + toClass + 1] as number) <=
            (this.#bucketStart[b + fromClass] as number)
          ) {
            continue;
          }
          if (!bound) {
            pass.setPipeline(pipe);
            bound = true;
          }
          draws += this.#drawRange(pass, m, lod, fromClass, toClass);
        }
      }
    };
    if (fade === solid && fadeMacro === solidMacro) {
      drawFiltered(solid, 0, C_SOLID_VISIBLE, C_FADE_OTHER_VISIBLE);
      drawFiltered(solidMacro, 1, C_SOLID_VISIBLE, C_FADE_OTHER_VISIBLE);
    } else {
      drawFiltered(solid, 0, C_SOLID_VISIBLE, C_SOLID_VISIBLE);
      drawFiltered(solidMacro, 1, C_SOLID_VISIBLE, C_SOLID_VISIBLE);
      drawFiltered(fade, 0, C_FADE_DOM_VISIBLE, C_FADE_OTHER_VISIBLE);
      drawFiltered(fadeMacro, 1, C_FADE_DOM_VISIBLE, C_FADE_OTHER_VISIBLE);
    }
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    return draws;
  }

  /** Screen draws (prepass or lit). Returns the number of draw calls. */
  #drawScreen(
    pass: GPURenderPassEncoder,
    solid: GPURenderPipeline,
    fade: GPURenderPipeline,
  ): number {
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    let draws = 0;
    pass.setPipeline(solid);
    if (fade === solid) {
      // Depth 'equal' after the prepass shares one pipeline for solid and fading copies, whose
      // classes (C_SOLID_VISIBLE..C_FADE_OTHER_VISIBLE) sit contiguously in each (m, lod) bucket.
      for (let m = 0; m <= this.#maxModel; m++) {
        for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
          draws += this.#drawRange(pass, m, lod, C_SOLID_VISIBLE, C_FADE_OTHER_VISIBLE);
        }
      }
      this.#drawState.vb = null;
      this.#drawState.ib = null;
      return draws;
    }
    for (let m = 0; m <= this.#maxModel; m++) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        draws += this.#drawRange(pass, m, lod, C_SOLID_VISIBLE, C_SOLID_VISIBLE);
      }
    }
    pass.setPipeline(fade);
    for (let m = 0; m <= this.#maxModel; m++) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        draws += this.#drawRange(pass, m, lod, C_FADE_DOM_VISIBLE, C_FADE_OTHER_VISIBLE);
      }
    }
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    return draws;
  }

  #prepareShadow(ctx: FrameContext, cascades: CascadeFrame): void {
    this.#shadowCascadeMask = 0;
    this.#prepare(ctx);
    if (
      this.#entries === 0 ||
      this.#maxModel < 0 ||
      !this.#pShadow ||
      !this.#pShadowFade ||
      !this.#bindGroup
    ) {
      return;
    }
    const lastModel = Math.min(this.#maxModel, MAX_MODELS - 1);
    let anyDrawable = false;
    for (let m = 0; m <= lastModel; m++) {
      const ok = this.#radiusKnown[m] === 1 && this.#hasDrawableShadowMesh(m);
      this.#shadowDrawable[m] = ok ? 1 : 0;
      if (ok) anyDrawable = true;
    }
    if (!anyDrawable) return;
    this.#shadowCascadeMask = computeModelShadowCascadeMask(
      this.#instances,
      this.#count,
      this.#radius,
      cascades,
      CASTER_REACH_M,
      this.#shadowDrawable,
      lastModel + 1,
    );
  }

  #hasDrawableShadowMesh(m: number): boolean {
    if (this.#getModel) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        const model = this.#getModel(m, lod);
        if (model && resolveLodRange(model, lod)) return true;
      }
      return false;
    }
    const store = this.#store;
    const entry = this.#manifest?.models[m];
    if (!store || !entry) return false;
    for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
      const buf = store.get(entry.id, lod);
      if (buf && buf.indexCount > 0) return true;
    }
    if (this.#requested[m] === 0) {
      this.#requested[m] = 1;
      void store.request(entry.id, 0);
    }
    return false;
  }

  #drawShadow(pass: GPURenderPassEncoder, cascade: number): void {
    if (
      this.#entries === 0 ||
      !this.#pShadow ||
      !this.#pShadowFade ||
      !this.#bindGroup ||
      (this.#shadowCascadeMask & (1 << cascade)) === 0
    ) {
      return;
    }
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    let draws = 0;
    pass.setBindGroup(1, this.#bindGroup);
    pass.setPipeline(this.#pShadow);
    for (let m = 0; m <= this.#maxModel; m++) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        draws += this.#drawRange(pass, m, lod, C_SOLID_HIDDEN, C_SOLID_VISIBLE);
      }
    }
    pass.setPipeline(this.#pShadowFade);
    for (let m = 0; m <= this.#maxModel; m++) {
      for (let lod = 0; lod < MODEL_LOD_COUNT; lod++) {
        draws += this.#drawRange(pass, m, lod, C_FADE_HIDDEN, C_FADE_HIDDEN);
        draws += this.#drawRange(pass, m, lod, C_FADE_DOM_VISIBLE, C_FADE_DOM_VISIBLE);
      }
    }
    this.#drawState.vb = null;
    this.#drawState.ib = null;
    this.#stats.drawsShadow += draws;
  }

  /** Draws classes `fromClass..toClass` of bucket (m, lod). Returns 1 if it drew. */
  #drawRange(
    pass: GPURenderPassEncoder,
    m: number,
    lod: number,
    fromClass: number,
    toClass: number,
  ): number {
    const b = m * BUCKETS_PER_MODEL + lod * CLASSES;
    const first = this.#bucketStart[b + fromClass] as number;
    const end = this.#bucketStart[b + toClass + 1] as number;
    if (end <= first) return 0;
    if (this.#getModel) {
      const mesh = this.#meshFor(m, lod);
      if (!mesh) return 0;
      const range = resolveLodRange(mesh.model, lod);
      if (!range) return 0;
      if (this.#drawState.vb !== mesh.vertexBuffer) {
        pass.setVertexBuffer(0, mesh.vertexBuffer);
        this.#drawState.vb = mesh.vertexBuffer;
      }
      if (this.#drawState.ib !== mesh.indexBuffer) {
        pass.setIndexBuffer(mesh.indexBuffer, mesh.indexFormat);
        this.#drawState.ib = mesh.indexBuffer;
      }
      pass.drawIndexed(range.indexCount, end - first, range.firstIndex, 0, first);
      return 1;
    }
    const buf = this.#storeBuffersFor(m, lod);
    if (!buf || buf.indexCount <= 0) return 0;
    if (this.#drawState.vb !== buf.vertexBuffer) {
      pass.setVertexBuffer(0, buf.vertexBuffer);
      this.#drawState.vb = buf.vertexBuffer;
    }
    if (this.#drawState.ib !== buf.indexBuffer) {
      pass.setIndexBuffer(buf.indexBuffer, buf.indexFormat);
      this.#drawState.ib = buf.indexBuffer;
    }
    pass.drawIndexed(buf.indexCount, end - first, buf.firstIndex, 0, first);
    return 1;
  }

  /** Resident store GPU buffers for `(m, lod)`, else nearest loaded level (coarser first). */
  #storeBuffersFor(m: number, lod: number): GpuModelBuffers | null {
    const store = this.#store;
    const entry = this.#manifest?.models[m];
    if (!store || !entry) return null;
    let buf = store.get(entry.id, lod);
    if (!buf) {
      for (let k = 1; k < MODEL_LOD_COUNT && !buf; k++) {
        if (lod + k < MODEL_LOD_COUNT) buf = store.get(entry.id, lod + k);
        if (!buf && lod - k >= 0) buf = store.get(entry.id, lod - k);
      }
    }
    if (!buf) {
      if (this.#requested[m] === 0) {
        this.#requested[m] = 1;
        void store.request(entry.id, lod);
      }
      return null;
    }
    return buf;
  }

  /** The GPU mesh for (m, lod): the requested level, else the nearest loaded (coarser first). */
  #meshFor(m: number, lod: number): GpuMesh | null {
    const getModel = this.#getModel;
    if (!getModel) return null;
    let model = getModel(m, lod);
    if (!model) {
      for (let k = 1; k < MODEL_LOD_COUNT && !model; k++) {
        if (lod + k < MODEL_LOD_COUNT) model = getModel(m, lod + k);
        if (!model && lod - k >= 0) model = getModel(m, lod - k);
      }
    }
    if (!model) return null;
    let mesh: GpuMesh | null | undefined = this.#meshes.get(model);
    if (!mesh) {
      mesh = this.#upload(model);
      if (!mesh) return null;
    }
    return mesh;
  }

  #upload(model: DecodedModel): GpuMesh | null {
    const device = this.#device;
    if (!device) return null;
    let vertexBuffer: GPUBuffer | null = null;
    let indexBuffer: GPUBuffer | null = null;
    try {
      const vertices = interleaveModelVertices(model);
      vertexBuffer = device.createBuffer({
        label: 'models.vertices',
        size: Math.max(4, vertices.byteLength),
        usage: GPU_BUF_VERTEX | GPU_BUF_COPY_DST,
      });
      device.queue.writeBuffer(vertexBuffer, 0, vertices);
      const idx = model.indices;
      const indexFormat: GPUIndexFormat = idx instanceof Uint16Array ? 'uint16' : 'uint32';
      // writeBuffer sizes must be multiples of 4: pad uint16 data.
      const indexBytes = (idx.byteLength + 3) & ~3;
      indexBuffer = device.createBuffer({
        label: 'models.indices',
        size: Math.max(4, indexBytes),
        usage: GPU_BUF_INDEX | GPU_BUF_COPY_DST,
      });
      if (indexBytes === idx.byteLength) {
        device.queue.writeBuffer(indexBuffer, 0, idx.buffer, idx.byteOffset, idx.byteLength);
      } else {
        const padded = new Uint8Array(indexBytes);
        padded.set(new Uint8Array(idx.buffer, idx.byteOffset, idx.byteLength));
        device.queue.writeBuffer(indexBuffer, 0, padded);
      }
      const mesh: GpuMesh = {
        vertexBuffer,
        indexBuffer,
        indexFormat,
        model,
        bytes: vertexBuffer.size + indexBuffer.size,
      };
      this.#meshes.set(model, mesh);
      this.#meshBytes += mesh.bytes;
      return mesh;
    } catch (err) {
      indexBuffer?.destroy();
      vertexBuffer?.destroy();
      throw err;
    }
  }
}

/** The index range of level `lod`, or the nearest level the model has. */
function resolveLodRange(
  model: DecodedModel,
  lod: number,
): { firstIndex: number; indexCount: number } | null {
  const lods = model.lods;
  if (lods.length === 0) return null;
  const r = lods[Math.min(lod, lods.length - 1)];
  return r && r.indexCount > 0 ? r : null;
}

function orderedLayouts(
  model: GPUBindGroupLayout,
  shadows: GPUBindGroupLayout,
  ambient: GPUBindGroupLayout,
  material: GPUBindGroupLayout,
): GPUBindGroupLayout[] {
  const out: GPUBindGroupLayout[] = [];
  out[MODEL_GROUP] = model;
  out[MODEL_SHADOW_GROUP] = shadows;
  out[MODEL_AMBIENT_GROUP] = ambient;
  out[MODEL_MATERIAL_GROUP] = material;
  return out;
}

export function createModelPass(opts?: ModelPassOptions): ModelPass {
  return new ModelPass(opts);
}

const factory: RenderPassFactory = () => new ModelPass() as RenderPass;
export default factory;
