// Shared constants, public types, internal structs, and pure helpers for ModelPass.
import {
  absS,
  type DecodedModel,
  floorMod,
  MODEL_INSTANCE_STRIDE,
  MODEL_LOD_COUNT,
  PASS_ORDER,
  type RingPos,
  type RingSpec,
} from '@arcward/core';
import { isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import type { ModelMaterialParams } from './material/index.ts';
import {
  MODEL_AMBIENT_GROUP,
  MODEL_GROUP,
  MODEL_MATERIAL_GROUP,
  MODEL_SHADOW_GROUP,
} from './model.wgsl.ts';
import type { FetchModelBytes } from './store.ts';

export const flag = 'models';

/** After trees (220), before ground cover (240): opaque, lit, before the scene copy. */
export const MODELS_PASS_ORDER = PASS_ORDER.trees + 10;

/** Most model indices the pass draws (indices at or above it are skipped). */
export const MAX_MODELS = 256;

/** Tail `u32` slots in `modelRoles` carrying optional active craft 3D pitch/roll attitude (#7184). */
export const CRAFT_ATTITUDE_SLOT_IDX = MAX_MODELS + 1;
export const CRAFT_ATTITUDE_PR_IDX = MAX_MODELS + 2;
export const CRAFT_ATTITUDE_YO_IDX = MAX_MODELS + 3;
export const MODEL_ROLES_WORDS = MAX_MODELS + 4;

/** Packs two radian angles in `[-pi, +pi]` into a WGSL `unpack2x16snorm`-compatible `u32`. */
export function pack2x16SnormAnglePair(aRad: number, bRad: number): number {
  const aNorm = Number.isFinite(aRad) ? Math.max(-1, Math.min(1, aRad / Math.PI)) : 0;
  const bNorm = Number.isFinite(bRad) ? Math.max(-1, Math.min(1, bRad / Math.PI)) : 0;
  const aI16 = Math.round(aNorm * 32767) & 0xffff;
  const bI16 = Math.round(bNorm * 32767) & 0xffff;
  return ((bI16 << 16) | aI16) >>> 0;
}

/** Writes active craft attitude tail words into `roles`; returns true iff any word changed. */
export function writeCraftAttitudeRoles(
  roles: Uint32Array,
  modelIndex: number,
  pitchRad: number,
  rollRad: number,
  yawOffsetRad: number,
  wearable = false,
): boolean {
  const nextSlot =
    Number.isInteger(modelIndex) && modelIndex >= 0 && modelIndex < MAX_MODELS ? modelIndex + 1 : 0;
  const nextPr = nextSlot > 0 ? pack2x16SnormAnglePair(pitchRad, rollRad) : 0;
  // The wing has no authored yaw correction. That lane carries hinge openness;
  // its unused partner distinguishes this rig from ordinary rigid hulls.
  const nextYo = nextSlot > 0 ? pack2x16SnormAnglePair(yawOffsetRad, wearable ? 1 : 0) : 0;
  if (
    roles[CRAFT_ATTITUDE_SLOT_IDX] === nextSlot &&
    roles[CRAFT_ATTITUDE_PR_IDX] === nextPr &&
    roles[CRAFT_ATTITUDE_YO_IDX] === nextYo
  ) {
    return false;
  }
  roles[CRAFT_ATTITUDE_SLOT_IDX] = nextSlot;
  roles[CRAFT_ATTITUDE_PR_IDX] = nextPr;
  roles[CRAFT_ATTITUDE_YO_IDX] = nextYo;
  return true;
}

/** Largest tint seed fraction kept when a model index rides in the seed's integer part. */
export const ROLE_SEED_MAX = 1 - 2 ** -14;

/** Most instances `setInstances` takes; more are ignored. Each may be drawn twice. */
export const MAX_MODEL_INSTANCES = 16384;

/** O'Neill Option B glass-bay seam safety margin (fraction of cylinder circumference). */
export const MODEL_ONEILL_SEAM_MARGIN = 0.015;

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

export const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
export const GPU_BUF_VERTEX =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;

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
export const C_FADE_HIDDEN = 0;
export const C_SOLID_HIDDEN = 1;
export const C_SOLID_VISIBLE = 2;
export const C_FADE_DOM_VISIBLE = 3;
export const C_FADE_OTHER_VISIBLE = 4;
export const CLASSES = 5;
export const BUCKETS_PER_MODEL = MODEL_LOD_COUNT * CLASSES;

export const INSTANCE_STRIDE = MODEL_INSTANCE_STRIDE;
export const INSTANCE_BYTES = INSTANCE_STRIDE * 4;
export const MIN_ENTRY_CAPACITY = 256;
export const SPEC_ALL_MASK = 31;

/** Distance margin above MODEL_DISTANT_MAT_DIST2 (100 m) ensuring every fragment in a macro-only bucket is >= 100 m. */
export const MODEL_MACRO_ONLY_CLEAR_M = 100.5;
export const MACRO_CLEAR_MIN_SQ = MODEL_MACRO_ONLY_CLEAR_M * MODEL_MACRO_ONLY_CLEAR_M;

export interface ModelSpecPipelines {
  readonly pPrepass: GPURenderPipeline;
  readonly pPrepassFade: GPURenderPipeline;
  readonly pLit: GPURenderPipeline;
  readonly pLitFade: GPURenderPipeline;
  readonly pLitEqual: GPURenderPipeline;
  readonly pLitMacro: GPURenderPipeline;
  readonly pLitMacroFade: GPURenderPipeline;
  readonly pLitMacroEqual: GPURenderPipeline;
}

export interface GpuMesh {
  vertexBuffer: GPUBuffer;
  indexBuffer: GPUBuffer;
  indexFormat: GPUIndexFormat;
  model: DecodedModel;
  bytes: number;
}

export interface ModelDrawState {
  vb: GPUBuffer | null;
  ib: GPUBuffer | null;
}

export interface ModelBucketView {
  readonly bucketStart: Uint32Array;
  readonly bucketMacroOnly: Uint8Array;
  readonly hasMacroOnlyBuckets: boolean;
  readonly maxModel: number;
  readonly entries: number;
}

export interface ModelPassDescriptors {
  readonly color: GPURenderPassColorAttachment;
  readonly depth: GPURenderPassDepthStencilAttachment;
  readonly depthReadOnly: GPURenderPassDepthStencilAttachment;
  readonly passDesc: GPURenderPassDescriptor;
  readonly passDescEqual: GPURenderPassDescriptor;
}

/** Allocates reusable render pass attachment descriptors for standalone ModelPass lit draws. */
export function createModelPassDescriptors(): ModelPassDescriptors {
  const color: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depth: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthLoadOp: 'load',
    depthStoreOp: 'store',
  };
  const depthReadOnly: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  return {
    color,
    depth,
    depthReadOnly,
    passDesc: {
      label: 'models',
      colorAttachments: [color],
      depthStencilAttachment: depth,
    },
    passDescEqual: {
      label: 'models.equal',
      colorAttachments: [color],
      depthStencilAttachment: depthReadOnly,
    },
  };
}

/** Clears texture view references on reusable pass descriptors so frames do not retain views. */
export function clearModelPassViews(descs: ModelPassDescriptors): void {
  const none = undefined as unknown as GPUTextureView;
  descs.color.view = none;
  descs.depth.view = none;
  descs.depthReadOnly.view = none;
}

/** Creates the zero-initialized stats record owned by ModelPass. */
export function createEmptyModelPassStats(): ModelPassStats {
  return {
    instances: 0,
    entries: 0,
    visible: 0,
    drawsLit: 0,
    drawsShadow: 0,
    meshes: 0,
    prepareCpuMs: 0,
  };
}

/** The index range of level `lod`, or the nearest level the model has. */
export function resolveLodRange(
  model: DecodedModel,
  lod: number,
): { firstIndex: number; indexCount: number } | null {
  const lods = model.lods;
  if (lods.length === 0) return null;
  const r = lods[Math.min(lod, lods.length - 1)];
  return r && r.indexCount > 0 ? r : null;
}

/** Places bind group layouts at the shader group indices expected by model.wgsl.ts. */
export function orderedLayouts(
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
