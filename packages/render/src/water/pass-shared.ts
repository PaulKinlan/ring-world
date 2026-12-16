// Shared constants, public types, descriptor helpers, GPU resource container, and O'Neill helpers.
import { type WaterLook, waterLookFor } from '@arcward/content';
import { PASS_ORDER, type Quality, type RingSpec } from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import { DEFAULT_FLOW_CYCLE_S, DEFAULT_FLOW_STRENGTH_M } from './math.ts';
import { emptyBindGroupSlot, safeDestroy, type WaterBindGroupSlot } from './shaders.ts';
import type { GpuWaterTileCache } from './tiles.ts';

/** Tunable whitewater rapids & waterfall plunge-pool foam controls (#325). */
export interface RapidsTuning {
  readonly slopeThreshold: number;
  readonly speedThresholdMs: number;
  readonly foamGain: number;
  readonly foamBrightness: number;
}

export const DEFAULT_RAPIDS_TUNING: Readonly<RapidsTuning> = {
  slopeThreshold: 0.05,
  speedThresholdMs: 1.1,
  foamGain: 1.0,
  foamBrightness: 1.0,
};

/** Feature flag gating this pass behind `?flags=render-water`. */
export const flag = 'render-water';

/** Pass sort order for high-fidelity water rendering. */
export const WATER_PASS_ORDER = PASS_ORDER.water;

/** Maximum instanced wet tiles rendered per frame. */
export const MAX_WATER_DRAW_TILES = 256;

/** Beyond this horizontal distance SSR bends smoothly to the sky-and-arch probe (`reflectionAt`);
 *  capping `prepass.waterSurface` avoids opening full-res targets when only distant water is in view (#1633). */
export const PREPASS_WATER_MAX_DIST_M = 1_800;

export const INSTANCE_FLOATS = 8; // 2 * vec4<f32> = 32 bytes
export const INSTANCE_BYTES = INSTANCE_FLOATS * 4;
export const WATER_PARAMS_FLOATS = 32; // 8 * vec4<f32> = 128 bytes
export const WATER_PARAMS_BYTES = WATER_PARAMS_FLOATS * 4;
export const UNDERWATER_PARAMS_BYTES = 48; // 3 * vec4<f32>
const WATER_LIT_VARIANTS = 512; // 9 boolean override bits
const WATER_PREPASS_VARIANTS = 64; // 6 boolean override bits
export const WATER_ICE_SNOW_LO = 0.35;

/** Camera clearance <= 38 m guarantees `flyFactor === 0.0` bit-exact. */
export const WATER_GROUND_FLY_THRESHOLD_M = 38;

/** Minimum 3D distance above which `distM >= 110 m` on every drawn pixel (`W_HAS_MICRO = false`). */
export const WATER_MICRO_DETAIL_CLEAR_DIST_M = 120;

/** Hue-preserving HDR radiance cap enforced on water surface highlights and glints. */
export const WATER_HDR_CAP = 6.0;

export const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
export const GPU_BUF_VERTEX =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
export const GPU_TEX_COPY_DST =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.COPY_DST : 0x02;
export const GPU_TEX_BINDING =
  typeof GPUTextureUsage !== 'undefined' ? GPUTextureUsage.TEXTURE_BINDING : 0x04;

/**
 * Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted
 * `oneill-banded-v1` closed cylinders (omitted/non-finite `bands`) to `3` pairs (`3L + 3W`),
 * while keeping open rings and Option A (`bands <= 1`) at `0`.
 */
export function waterOneillBandPairCount(ring: RingSpec | null | undefined): number {
  if (!ring || typeof ring !== 'object') return 0;
  const explicit = windowBandPairCount(ring);
  if (explicit > 0) return explicit;
  if (
    ring.ends === 'caps' &&
    ring.generator === 'oneill-banded-v1' &&
    (ring.bands === undefined || !Number.isFinite(ring.bands))
  ) {
    return 3;
  }
  return 0;
}

export interface WaterFrameContext extends HifiFrameContext {
  /** Optional explicit octahedral sky-and-arch probe (overrides `ReflectionsPass.probeView`). */
  reflectionProbeView?: GPUTextureView;
  /** Optional explicit scene copy view override when running outside full `Renderer` hi-fi loop. */
  sceneCopyView?: GPUTextureView;
  /** Optional explicit SSR reflection view override (overrides `ReflectionsPass.reflectionView`). */
  reflectionView?: GPUTextureView;
  /** Optional explicit animation time (seconds); defaults to `ctx.timeS`. */
  waterTimeS?: number;
}

export interface WaterPassOptions {
  /** Initial look preset (defaults to shipped `@arcward/content` `'default'`). */
  look?: WaterLook;
  initialQuality?: import('@arcward/core').Quality;
  /** Multiplier on `look.waveScale` for weather / stormy-sea tuning (default 1). */
  windWaveGain?: number;
  /** Distance (m) where high-fidelity water begins fading back to terrain's water material. */
  farFadeStartM?: number;
  /** Distance (m) where high-fidelity water finishes fading out. */
  farFadeEndM?: number;
  /** Two-phase flow cycle period in seconds (default 6 s). */
  flowCycleS?: number;
  /** Two-phase flow UV excursion amplitude in metres (default 1.6 m). */
  flowStrengthM?: number;
  /** Maximum cached wet tiles (defaults to 96 laptop / 192 hero). */
  cacheCapacity?: number;
  /** Freeze wave phases, capillary ripples, and flow advection for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
}

export interface WaterPassStats {
  residentTiles: number;
  drawnTiles: number;
  capacity: number;
  underwaterDepthM: number;
  lookKey: string;
}

export interface WaterBatchCounts {
  preparedFrameSeq: number;
  preparedDrawCount: number;
  preparedNearFineCount: number;
  preparedNearNoDiscCount: number;
  preparedNearLitOnlyCount: number;
  preparedMidFineCount: number;
  preparedMidNoDiscCount: number;
  preparedMidLitOnlyCount: number;
  preparedCoarsePrepassCount: number;
  preparedCoarsePreNoDiscCount: number;
  preparedCoarseCount: number;
  preparedFarCoarseCount: number;
  preparedCanFly: boolean;
  preparedHasMicro: boolean;
  preparedHasOneill: boolean;
  preparedHasFarFade: boolean;
  prepassEnabled: boolean;
}

/** Allocates long-lived CPU batch counters initialized to zero. */
export function createWaterBatchCounts(): WaterBatchCounts {
  return {
    preparedFrameSeq: -1,
    preparedDrawCount: 0,
    preparedNearFineCount: 0,
    preparedNearNoDiscCount: 0,
    preparedNearLitOnlyCount: 0,
    preparedMidFineCount: 0,
    preparedMidNoDiscCount: 0,
    preparedMidLitOnlyCount: 0,
    preparedCoarsePrepassCount: 0,
    preparedCoarsePreNoDiscCount: 0,
    preparedCoarseCount: 0,
    preparedFarCoarseCount: 0,
    preparedCanFly: true,
    preparedHasMicro: true,
    preparedHasOneill: true,
    preparedHasFarFade: true,
    prepassEnabled: false,
  };
}

/** Zeroes per-batch tile counters without allocating. */
export function resetWaterBatchCounts(c: WaterBatchCounts): void {
  c.preparedNearFineCount = 0;
  c.preparedNearNoDiscCount = 0;
  c.preparedNearLitOnlyCount = 0;
  c.preparedMidFineCount = 0;
  c.preparedMidNoDiscCount = 0;
  c.preparedMidLitOnlyCount = 0;
  c.preparedCoarsePrepassCount = 0;
  c.preparedCoarsePreNoDiscCount = 0;
  c.preparedCoarseCount = 0;
  c.preparedFarCoarseCount = 0;
}

export interface WaterPassAttachmentDescs {
  readonly colorAttachment: GPURenderPassColorAttachment;
  readonly depthReadOnlyAttachment: GPURenderPassDepthStencilAttachment;
  readonly passDesc: GPURenderPassDescriptor;
  readonly passDescHwDepth: GPURenderPassDescriptor;
  readonly uwColorAttachment: GPURenderPassColorAttachment;
  readonly uwPassDesc: GPURenderPassDescriptor;
}

/** Allocates reusable render pass attachment descriptors for standalone lit and underwater draws. */
export function createWaterPassAttachmentDescs(): WaterPassAttachmentDescs {
  const colorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  const depthReadOnlyAttachment: GPURenderPassDepthStencilAttachment = {
    view: undefined as unknown as GPUTextureView,
    depthReadOnly: true,
  };
  const uwColorAttachment: GPURenderPassColorAttachment = {
    view: undefined as unknown as GPUTextureView,
    loadOp: 'load',
    storeOp: 'store',
  };
  return {
    colorAttachment,
    depthReadOnlyAttachment,
    passDesc: {
      label: 'water',
      colorAttachments: [colorAttachment],
    },
    passDescHwDepth: {
      label: 'water',
      colorAttachments: [colorAttachment],
      depthStencilAttachment: depthReadOnlyAttachment,
    },
    uwColorAttachment,
    uwPassDesc: {
      label: 'water.underwater',
      colorAttachments: [uwColorAttachment],
    },
  };
}

/** Clears texture view references on reusable pass descriptors so frames do not retain views. */
export function clearWaterPassAttachmentViews(d: WaterPassAttachmentDescs): void {
  const none = undefined as unknown as GPUTextureView;
  d.colorAttachment.view = none;
  d.depthReadOnlyAttachment.view = none;
  d.uwColorAttachment.view = none;
}

export interface WaterGpuResources {
  cache: GpuWaterTileCache | null;
  vertexBuffer: GPUBuffer | null;
  indexBuffer: GPUBuffer | null;
  prepassMidIndexBuffer: GPUBuffer | null;
  coarseIndexBuffer: GPUBuffer | null;
  farCoarseIndexBuffer: GPUBuffer | null;
  indexCount: number;
  prepassMidIndexCount: number;
  coarseIndexCount: number;
  farCoarseIndexCount: number;
  instanceBuffer: GPUBuffer | null;
  paramsBuffer: GPUBuffer | null;
  underwaterBuffer: GPUBuffer | null;
  sampler: GPUSampler | null;
  dummyBlack: GPUTexture | null;
  dummyBlackView: GPUTextureView | null;
  fallbackProbe: GPUTexture | null;
  fallbackProbeView: GPUTextureView | null;
  rippleTex: GPUTexture | null;
  rippleView: GPUTextureView | null;
  rippleSampler: GPUSampler | null;
  layout: GPUBindGroupLayout | null;
  depthLayout: GPUBindGroupLayout | null;
  underwaterLayout: GPUBindGroupLayout | null;
  pipeline: GPURenderPipeline | null;
  readOnlyDepthPipeline: GPURenderPipeline | null;
  readonly litPipelines: (GPURenderPipeline | null)[];
  readonly litReadOnlyDepthPipelines: (GPURenderPipeline | null)[];
  readonly litPending: Uint8Array;
  readonly litReadOnlyDepthPending: Uint8Array;
  litDescTemplate: GPURenderPipelineDescriptor | null;
  litReadOnlyDepthDescTemplate: GPURenderPipelineDescriptor | null;
  litVertexBase: GPUVertexState | null;
  litFragmentBase: GPUFragmentState | null;
  prepassPipeline: GPURenderPipeline | null;
  readonly prepassPipelines: (GPURenderPipeline | null)[];
  readonly prepassPending: Uint8Array;
  prepassDescTemplate: GPURenderPipelineDescriptor | null;
  prepassFragmentBase: GPUFragmentState | null;
  underwaterPipeline: GPURenderPipeline | null;
  underwaterReadOnlyDepthPipeline: GPURenderPipeline | null;
  resolvedLitDepthless: GPURenderPipeline | null;
  resolvedLitReadOnlyDepth: GPURenderPipeline | null;
  bindGroup: GPUBindGroup | null;
  readonly bgSlots: readonly [WaterBindGroupSlot, WaterBindGroupSlot];
  bgNextSlot: 0 | 1;
  depthBindGroup: GPUBindGroup | null;
  boundLitDepth: GPUTextureView | null;
  uwBindGroup: GPUBindGroup | null;
  boundUwDepth: GPUTextureView | null;
  usingF16: boolean;
  lastUsedF16: boolean;
}

/** Allocates the mutable GPU resource holder owned by a WaterPass instance. */
export function createWaterGpuResources(): WaterGpuResources {
  return {
    cache: null,
    vertexBuffer: null,
    indexBuffer: null,
    prepassMidIndexBuffer: null,
    coarseIndexBuffer: null,
    farCoarseIndexBuffer: null,
    indexCount: 0,
    prepassMidIndexCount: 0,
    coarseIndexCount: 0,
    farCoarseIndexCount: 0,
    instanceBuffer: null,
    paramsBuffer: null,
    underwaterBuffer: null,
    sampler: null,
    dummyBlack: null,
    dummyBlackView: null,
    fallbackProbe: null,
    fallbackProbeView: null,
    rippleTex: null,
    rippleView: null,
    rippleSampler: null,
    layout: null,
    depthLayout: null,
    underwaterLayout: null,
    pipeline: null,
    readOnlyDepthPipeline: null,
    litPipelines: new Array<GPURenderPipeline | null>(WATER_LIT_VARIANTS).fill(null),
    litReadOnlyDepthPipelines: new Array<GPURenderPipeline | null>(WATER_LIT_VARIANTS).fill(null),
    litPending: new Uint8Array(WATER_LIT_VARIANTS),
    litReadOnlyDepthPending: new Uint8Array(WATER_LIT_VARIANTS),
    litDescTemplate: null,
    litReadOnlyDepthDescTemplate: null,
    litVertexBase: null,
    litFragmentBase: null,
    prepassPipeline: null,
    prepassPipelines: new Array<GPURenderPipeline | null>(WATER_PREPASS_VARIANTS).fill(null),
    prepassPending: new Uint8Array(WATER_PREPASS_VARIANTS),
    prepassDescTemplate: null,
    prepassFragmentBase: null,
    underwaterPipeline: null,
    underwaterReadOnlyDepthPipeline: null,
    resolvedLitDepthless: null,
    resolvedLitReadOnlyDepth: null,
    bindGroup: null,
    bgSlots: [emptyBindGroupSlot(), emptyBindGroupSlot()],
    bgNextSlot: 0,
    depthBindGroup: null,
    boundLitDepth: null,
    uwBindGroup: null,
    boundUwDepth: null,
    usingF16: false,
    lastUsedF16: false,
  };
}

/** Destroys all GPU buffers, textures, caches, and pipeline references on `res`. */
export function releaseWaterGpuResources(res: WaterGpuResources): void {
  safeDestroy(res.cache);
  res.cache = null;
  safeDestroy(res.vertexBuffer);
  res.vertexBuffer = null;
  safeDestroy(res.indexBuffer);
  res.indexBuffer = null;
  safeDestroy(res.prepassMidIndexBuffer);
  res.prepassMidIndexBuffer = null;
  safeDestroy(res.coarseIndexBuffer);
  res.coarseIndexBuffer = null;
  safeDestroy(res.farCoarseIndexBuffer);
  res.farCoarseIndexBuffer = null;
  res.indexCount = 0;
  res.prepassMidIndexCount = 0;
  res.coarseIndexCount = 0;
  res.farCoarseIndexCount = 0;
  safeDestroy(res.instanceBuffer);
  res.instanceBuffer = null;
  safeDestroy(res.paramsBuffer);
  res.paramsBuffer = null;
  safeDestroy(res.underwaterBuffer);
  res.underwaterBuffer = null;
  res.sampler = null;
  res.layout = null;
  res.depthLayout = null;
  res.underwaterLayout = null;
  safeDestroy(res.dummyBlack);
  res.dummyBlack = null;
  res.dummyBlackView = null;
  safeDestroy(res.fallbackProbe);
  res.fallbackProbe = null;
  res.fallbackProbeView = null;
  safeDestroy(res.rippleTex);
  res.rippleTex = null;
  res.rippleView = null;
  res.rippleSampler = null;
  res.bindGroup = null;
  for (let i = 0; i < 2; i++) {
    const slot = res.bgSlots[i];
    if (!slot) continue;
    slot.group = null;
    slot.uniforms = null;
    slot.bed = null;
    slot.meta = null;
    slot.sceneCopy = null;
    slot.reflection = null;
    slot.probe = null;
  }
  res.bgNextSlot = 0;
  res.depthBindGroup = null;
  res.boundLitDepth = null;
  res.uwBindGroup = null;
  res.boundUwDepth = null;
  res.pipeline = null;
  res.readOnlyDepthPipeline = null;
  res.litPipelines.fill(null);
  res.litReadOnlyDepthPipelines.fill(null);
  res.litPending.fill(0);
  res.litReadOnlyDepthPending.fill(0);
  res.litDescTemplate = null;
  res.litReadOnlyDepthDescTemplate = null;
  res.litVertexBase = null;
  res.litFragmentBase = null;
  res.prepassPipeline = null;
  res.prepassPipelines.fill(null);
  res.prepassPending.fill(0);
  res.prepassDescTemplate = null;
  res.prepassFragmentBase = null;
  res.underwaterPipeline = null;
  res.underwaterReadOnlyDepthPipeline = null;
  res.resolvedLitDepthless = null;
  res.resolvedLitReadOnlyDepth = null;
  res.usingF16 = false;
  res.lastUsedF16 = false;
}

export interface WaterPassConfig {
  look: WaterLook;
  quality: Quality;
  windWaveGain: number;
  reducedMotion: boolean;
  farFadeStartM: number;
  farFadeEndM: number;
  flowCycleS: number;
  flowStrengthM: number;
  rapidsTuning: RapidsTuning;
  readonly capacityOverride: number | undefined;
  explicitProbeView: GPUTextureView | null;
  explicitUnderwaterDepthM: number | null;
  explicitTimeS: number | null;
}

/** Creates the initial mutable WaterPass configuration from constructor options. */
export function createWaterPassConfig(opts: WaterPassOptions): WaterPassConfig {
  const farFadeStartM =
    opts.farFadeStartM !== undefined && Number.isFinite(opts.farFadeStartM)
      ? Math.max(10, opts.farFadeStartM)
      : 4800;
  const farFadeEndM =
    opts.farFadeEndM !== undefined && Number.isFinite(opts.farFadeEndM)
      ? Math.max(farFadeStartM + 10, opts.farFadeEndM)
      : Math.max(farFadeStartM + 10, 5520);
  return {
    look: opts.look ?? waterLookFor('default'),
    quality: opts.initialQuality ?? 'low',
    windWaveGain:
      opts.windWaveGain !== undefined && Number.isFinite(opts.windWaveGain)
        ? Math.max(0, opts.windWaveGain)
        : 1,
    reducedMotion: Boolean(opts.reducedMotion),
    farFadeStartM,
    farFadeEndM,
    flowCycleS:
      opts.flowCycleS !== undefined && Number.isFinite(opts.flowCycleS)
        ? Math.max(1e-3, opts.flowCycleS)
        : DEFAULT_FLOW_CYCLE_S,
    flowStrengthM:
      opts.flowStrengthM !== undefined && Number.isFinite(opts.flowStrengthM)
        ? Math.max(0, opts.flowStrengthM)
        : DEFAULT_FLOW_STRENGTH_M,
    rapidsTuning: { ...DEFAULT_RAPIDS_TUNING },
    capacityOverride:
      opts.cacheCapacity !== undefined && Number.isFinite(opts.cacheCapacity)
        ? Math.max(1, Math.floor(opts.cacheCapacity))
        : undefined,
    explicitProbeView: null,
    explicitUnderwaterDepthM: null,
    explicitTimeS: null,
  };
}

/** Updates rapids tuning values on `config` from a partial patch without mutating caller objects. */
export function applyRapidsTuningPatch(
  config: WaterPassConfig,
  patch: Partial<RapidsTuning>,
): void {
  const prev = config.rapidsTuning;
  config.rapidsTuning = {
    slopeThreshold:
      patch.slopeThreshold !== undefined && Number.isFinite(patch.slopeThreshold)
        ? Math.max(0, patch.slopeThreshold)
        : prev.slopeThreshold,
    speedThresholdMs:
      patch.speedThresholdMs !== undefined && Number.isFinite(patch.speedThresholdMs)
        ? Math.max(0, patch.speedThresholdMs)
        : prev.speedThresholdMs,
    foamGain:
      patch.foamGain !== undefined && Number.isFinite(patch.foamGain)
        ? Math.max(0, patch.foamGain)
        : prev.foamGain,
    foamBrightness:
      patch.foamBrightness !== undefined && Number.isFinite(patch.foamBrightness)
        ? Math.max(0, patch.foamBrightness)
        : prev.foamBrightness,
  };
}

/** Returns true when `look.emissiveRGB` contributes positive radiance. */
export function hasEmissiveWaterLook(look: WaterLook): boolean {
  const e = look.emissiveRGB;
  const r = Number.isFinite(e[0]) ? Math.max(0, e[0]) : 0;
  const g = Number.isFinite(e[1]) ? Math.max(0, e[1]) : 0;
  const b = Number.isFinite(e[2]) ? Math.max(0, e[2]) : 0;
  return r * r + g * g + b * b > 1e-8;
}

export interface WaterPrepareScratch {
  readonly instanceData: Float32Array;
  readonly nearDiscData: Float32Array;
  readonly nearLitOnlyData: Float32Array;
  readonly midInstanceData: Float32Array;
  readonly midDiscData: Float32Array;
  readonly midLitOnlyData: Float32Array;
  readonly coarsePrepassData: Float32Array;
  readonly coarsePreDiscData: Float32Array;
  readonly coarseInstanceData: Float32Array;
  readonly farCoarseData: Float32Array;
  readonly paramsData: Float32Array;
  readonly lastUploadedParams: Float32Array;
  readonly uwData: Float32Array;
  readonly probeTerrainKey: { level: number; ts: number; tu: number };
  paramsUploaded: boolean;
  lastUploadedBytes: number;
}

/** Allocates long-lived CPU packing scratch arrays owned by WaterPass. */
export function createWaterPrepareScratch(): WaterPrepareScratch {
  return {
    instanceData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    nearDiscData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    nearLitOnlyData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    midInstanceData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    midDiscData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    midLitOnlyData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    coarsePrepassData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    coarsePreDiscData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    coarseInstanceData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    farCoarseData: new Float32Array(MAX_WATER_DRAW_TILES * INSTANCE_FLOATS),
    paramsData: new Float32Array(WATER_PARAMS_FLOATS),
    lastUploadedParams: new Float32Array(WATER_PARAMS_FLOATS),
    uwData: new Float32Array(12),
    probeTerrainKey: { level: 0, ts: 0, tu: 0 },
    paramsUploaded: false,
    lastUploadedBytes: 0,
  };
}
