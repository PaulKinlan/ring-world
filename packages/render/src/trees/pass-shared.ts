// Shared layout constants, public types, GPU handles, and pure helpers for `TreePass`.
import type { PlantSpecies } from '@arcward/content';
import { memMetric, type Quality, type RingKey, TILE_BASE_M } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { AmbientResources } from '../ambient/resources.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import { WIND_PERIOD_M } from '../vegetation-look/wind.ts';
import { type FloraGrammarInput, syncTreeSpeciesPalettes } from './canopy-archetypes.ts';
import type { FrondCardLibrary } from './frond-cards.ts';
import { TREE_CULL_CONFIG_BYTES } from './hiz-cull.ts';
import type { ImpostorAtlas } from './impostors.ts';
import { MAX_TREE_VARIANTS, type TreeMeshCache } from './meshes.ts';
import {
  MAX_INSTANCES_PER_TILE,
  PACKED_TREE_INSTANCE_BYTES,
  type PlantResidencyStats,
  qualityTreeResidencyConfig,
  type TreeResidencyConfig,
} from './residency.ts';
import type { TreeShadowCaster } from './shadow-caster.ts';

export type FloraGrammarSet =
  | ReadonlyMap<string, FloraGrammarInput>
  | Readonly<Record<string, FloraGrammarInput>>
  | readonly FloraGrammarInput[];

export const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
export const GPU_BUF_COPY_SRC =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
export const GPU_BUF_INDIRECT =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;

export const BUCKET_GROUPS = 5; // 0: full opaque, 1: simple opaque, 2: full fade, 3: simple fade, 4: impostor
export const MESH_BUCKET_COUNT = MAX_TREE_VARIANTS * 4;
export const BUCKET_COUNT = MAX_TREE_VARIANTS * BUCKET_GROUPS;
export const COUNTERS_U32S = BUCKET_COUNT * 3; // counts, cursors, bucketBases
export const CHUNK_MASK_U32S = 512 * (MAX_INSTANCES_PER_TILE / 64) * 2; // 64-lane visibility bitmask per chunk
export const MESH_ARG_STRIDE_BYTES = 20; // 5 x u32 DrawIndexedIndirectArgs
const IMPOSTOR_ARG_BASE_BYTES = MESH_BUCKET_COUNT * MESH_ARG_STRIDE_BYTES; // 5120
const IMPOSTOR_ARG_STRIDE_BYTES = 16; // 4 x u32 DrawIndirectArgs
// Indexed impostor quads (4 unique vertices, 6 indices) draw from a second 5 x u32
// DrawIndexedIndirectArgs block that `csPrefixSum` writes after the non-indexed block.
export const IMPOSTOR_INDEXED_ARG_BASE_BYTES =
  IMPOSTOR_ARG_BASE_BYTES + MAX_TREE_VARIANTS * IMPOSTOR_ARG_STRIDE_BYTES; // 6144
export const IMPOSTOR_INDEXED_ARG_STRIDE_BYTES = 20; // 5 x u32 DrawIndexedIndirectArgs
export const INDIRECT_ARGS_BYTES =
  IMPOSTOR_INDEXED_ARG_BASE_BYTES + MAX_TREE_VARIANTS * IMPOSTOR_INDEXED_ARG_STRIDE_BYTES; // 7424
/** Two triangles over `impostor-draw.wgsl`'s 4 quad corners, in the old 6-vertex order. */
export const IMPOSTOR_QUAD_INDICES = new Uint16Array([0, 1, 2, 0, 2, 3]);

export const MAX_CULL_TILES = 512;
export const TILE_ARRIVAL_FADE_MS = 250;
export const CULL_TILE_STRIDE_FLOATS = 8; // 2 x vec4 = 32 bytes
export const CULL_TILE_STRIDE_BYTES = CULL_TILE_STRIDE_FLOATS * 4;
export const WORKGROUP_SIZE = 64;
export const MAX_CHUNKS = MAX_CULL_TILES * (MAX_INSTANCES_PER_TILE / WORKGROUP_SIZE); // 32,768
export const CULL_CONFIG_BYTES = TREE_CULL_CONFIG_BYTES; // 12 x vec4 (includes Hi-Z controls)
export const VARIANT_INFO_FLOATS = 12; // 3 x vec4 = 48 bytes
export const VARIANT_TABLE_BYTES = MAX_TREE_VARIANTS * VARIANT_INFO_FLOATS * 4; // 3072
export const DRAW_BUCKET_BYTES = 32; // ids: vec4<u32>, dims: vec4<f32>
export const VISIBLE_TREE_BYTES = 32; // 2 x vec4<f32>
export const MAX_VISIBLE_MESH = 32_768;
export const MAX_VISIBLE_IMPOSTOR = 131_072;
const MESH_AUX_STRIDE_VEC4 = 2;
const IMP_AUX_STRIDE_VEC4 = 1;
export const VISIBLE_AUX_BYTES =
  (MAX_VISIBLE_MESH * MESH_AUX_STRIDE_VEC4 + MAX_VISIBLE_IMPOSTOR * IMP_AUX_STRIDE_VEC4) * 16;
export const TREE_PARAMS_BYTES = 32;
export const WIND_PERIOD_S = 1024;
export const PERIODIC_ANCHOR_M = 4096;
export const TILES_PER_WIND_PERIOD = WIND_PERIOD_M / TILE_BASE_M;

export interface TreePassOptions {
  /** Worldgen `JobPool<GenJob, GenResult>` (or compatible `TileJobClient`). */
  pool?: TileJobClient | null;
  /** Optional explicit ringKey override (defaults to `@arcward/ringspec` `ringKey`). */
  ringKey?: RingKey;
  /** Species colour/kind definitions (defaults to `plantSpecies()` from `@arcward/content`). */
  species?: readonly PlantSpecies[];
  /** Optional residency pool sizing override. */
  residencyConfig?: Partial<TreeResidencyConfig>;
  /** Initial quality tier before the first `encode()` call (default `'low'`). */
  initialQuality?: Quality;
  /** Impostor atlas tile views rendered per frame during warmup (default `4`). */
  bakeViewsPerFrame?: number;
  /** Enable frustum culling (default `true`). */
  frustumCull?: boolean;
  /** Enable conservative Hi-Z occlusion culling when a Hi-Z pyramid is attached (default `true`). */
  hizCull?: boolean;
  /** Wind sway amplitude multiplier (default `1`, `0` disables sway). */
  windStrength?: number;
  /** Initial `prefers-reduced-motion` state freezing foliage wind sway & leaf flutter cleanly. */
  reducedMotion?: boolean;
  /** Optional ring-seeded `FloraGrammar` overrides for pigments, frond card layers, and dusk glow. */
  floraGrammars?: FloraGrammarSet | null;
  /** Lazily stream colour-free frond relief cards post-first-view (default `true`). */
  frondStreaming?: boolean;
}

export interface TreePassStats {
  selectedTiles: number;
  visibleTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  activeChunks: number;
  loadedVariants: number;
  inFlightMeshes: number;
  bakedVariants: number;
  pendingBakeViews: number;
  maxDistM: number;
  lastEncodeCpuMs: number;
  stream: PlantResidencyStats;
}

/** Mutable GPU resources, bind groups, pipelines, and binding-generation cursors for `TreePass`. */
export interface TreeGpuHandles {
  meshes: TreeMeshCache | null;
  impostors: ImpostorAtlas | null;
  packedPoolBuffer: GPUBuffer | null;
  retirePoolPrev: GPUBuffer | null;
  retirePoolNow: GPUBuffer | null;
  cullConfigBuffer: GPUBuffer | null;
  variantTableBuffer: GPUBuffer | null;
  cullTilesBuffer: GPUBuffer | null;
  chunksBuffer: GPUBuffer | null;
  countersBuffer: GPUBuffer | null;
  indirectArgsBuffer: GPUBuffer | null;
  impostorIndexBuffer: GPUBuffer | null;
  visibleInstancesBuffer: GPUBuffer | null;
  visibleAuxBuffer: GPUBuffer | null;
  speciesPaletteBuffer: GPUBuffer | null;
  speciesFrondMetaBuffer: GPUBuffer | null;
  frondCards: FrondCardLibrary | null;
  frondStreamAc: AbortController | null;
  boundFrondGen: number;
  treeParamsBuffer: GPUBuffer | null;
  bucketUniformBuffer: GPUBuffer | null;
  fallbackHiZTex: GPUTexture | null;
  fallbackHiZView: GPUTextureView | null;
  boundHiZView: GPUTextureView | null;
  sampler: GPUSampler | null;
  cullBgl: GPUBindGroupLayout | null;
  meshBgl: GPUBindGroupLayout | null;
  impostorBgl: GPUBindGroupLayout | null;
  bucketBgl: GPUBindGroupLayout | null;
  cullBindGroup: GPUBindGroup | null;
  meshBindGroup: GPUBindGroup | null;
  impostorBindGroup: GPUBindGroup | null;
  bucketBindGroup: GPUBindGroup | null;
  shadows: ShadowResources | null;
  ambient: AmbientResources | null;
  shadowCaster: TreeShadowCaster | null;
  unregisterShadowCaster: (() => void) | null;
  clearPipeline: GPUComputePipeline | null;
  countPipeline: GPUComputePipeline | null;
  prefixPipeline: GPUComputePipeline | null;
  scatterPipeline: GPUComputePipeline | null;
  meshOpaquePipeline: GPURenderPipeline | null;
  meshFadePipeline: GPURenderPipeline | null;
  impostorPipeline: GPURenderPipeline | null;
  meshOpaqueEqualPipeline: GPURenderPipeline | null;
  impostorEqualPipeline: GPURenderPipeline | null;
  meshOpaquePrepassPipeline: GPURenderPipeline | null;
  meshFadePrepassPipeline: GPURenderPipeline | null;
  impostorPrepassPipeline: GPURenderPipeline | null;
  impostorPrepassFarPipeline: GPURenderPipeline | null;
  usingF16: boolean;
  cullUsingF16: boolean;
  poolGen: number;
  boundUniforms: GPUBuffer | null;
  boundPoolGen: number;
  boundAtlasGen: number;
}

/** Creates an empty `TreeGpuHandles` record initialized to disconnected nulls and generation `-1`. */
export function createTreeGpuHandles(): TreeGpuHandles {
  return {
    meshes: null,
    impostors: null,
    packedPoolBuffer: null,
    retirePoolPrev: null,
    retirePoolNow: null,
    cullConfigBuffer: null,
    variantTableBuffer: null,
    cullTilesBuffer: null,
    chunksBuffer: null,
    countersBuffer: null,
    indirectArgsBuffer: null,
    impostorIndexBuffer: null,
    visibleInstancesBuffer: null,
    visibleAuxBuffer: null,
    speciesPaletteBuffer: null,
    speciesFrondMetaBuffer: null,
    frondCards: null,
    frondStreamAc: null,
    boundFrondGen: -1,
    treeParamsBuffer: null,
    bucketUniformBuffer: null,
    fallbackHiZTex: null,
    fallbackHiZView: null,
    boundHiZView: null,
    sampler: null,
    cullBgl: null,
    meshBgl: null,
    impostorBgl: null,
    bucketBgl: null,
    cullBindGroup: null,
    meshBindGroup: null,
    impostorBindGroup: null,
    bucketBindGroup: null,
    shadows: null,
    ambient: null,
    shadowCaster: null,
    unregisterShadowCaster: null,
    clearPipeline: null,
    countPipeline: null,
    prefixPipeline: null,
    scatterPipeline: null,
    meshOpaquePipeline: null,
    meshFadePipeline: null,
    impostorPipeline: null,
    meshOpaqueEqualPipeline: null,
    impostorEqualPipeline: null,
    meshOpaquePrepassPipeline: null,
    meshFadePrepassPipeline: null,
    impostorPrepassPipeline: null,
    impostorPrepassFarPipeline: null,
    usingF16: false,
    cullUsingF16: false,
    poolGen: 0,
    boundUniforms: null,
    boundPoolGen: -1,
    boundAtlasGen: -1,
  };
}

export function variantActive(slot: number, maskLo: number, maskHi: number): boolean {
  if (slot < 32) return (maskLo & (1 << slot)) !== 0;
  return (maskHi & (1 << (slot - 32))) !== 0;
}

export function resolveTreeResidencyConfig(
  quality: Quality,
  override?: Partial<TreeResidencyConfig>,
): TreeResidencyConfig {
  const base = qualityTreeResidencyConfig(quality);
  return {
    capacity: Math.max(
      1,
      Math.min(MAX_CULL_TILES, Math.floor(override?.capacity ?? base.capacity)),
    ),
    uploadBytesPerFrame: override?.uploadBytesPerFrame ?? base.uploadBytesPerFrame,
    maxOutstanding: override?.maxOutstanding ?? base.maxOutstanding,
  };
}

export function applyTreeFloraGrammars(
  species: readonly PlantSpecies[],
  grammars: FloraGrammarSet | null,
  speciesPaletteData: Float32Array,
  speciesFrondMetaData: Float32Array,
): FloraGrammarSet | null {
  let resolved:
    | ReadonlyMap<string, FloraGrammarInput>
    | Readonly<Record<string, FloraGrammarInput>>
    | null = null;
  let stored: FloraGrammarSet | null;
  if (Array.isArray(grammars)) {
    if (grammars.length > 0) {
      const rec: Record<string, FloraGrammarInput> = {};
      let treeSlot = 0;
      for (let i = 0; i < species.length; i++) {
        const sp = species[i];
        if (sp?.kind === 'tree') {
          rec[sp.id] = grammars[treeSlot % grammars.length] as FloraGrammarInput;
          treeSlot++;
        }
      }
      resolved = rec;
    }
    stored = grammars.length > 0 ? grammars : null;
  } else {
    stored = grammars;
    resolved = grammars as
      | ReadonlyMap<string, FloraGrammarInput>
      | Readonly<Record<string, FloraGrammarInput>>
      | null;
  }
  syncTreeSpeciesPalettes(species, resolved, speciesPaletteData, speciesFrondMetaData);
  return stored;
}

export function createTreePackedPoolBuffer(
  device: GPUDevice,
  gpu: TreeGpuHandles,
  capacity: number,
): void {
  const next = device.createBuffer({
    label: `trees plant pool (${capacity})`,
    size: capacity * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES,
    usage: GPU_BUF_STORAGE | GPU_BUF_COPY_DST,
  });
  const prev = gpu.packedPoolBuffer;
  if (prev) {
    if (gpu.retirePoolNow) {
      gpu.retirePoolPrev?.destroy();
      gpu.retirePoolPrev = gpu.retirePoolNow;
    }
    gpu.retirePoolNow = prev;
  }
  gpu.packedPoolBuffer = next;
  gpu.poolGen++;
}

export function flushRetiredTreePool(gpu: TreeGpuHandles): void {
  gpu.retirePoolPrev?.destroy();
  gpu.retirePoolPrev = gpu.retirePoolNow;
  gpu.retirePoolNow = null;
}

export function reportTreeMemory(
  poolCapacity: number,
  meshes: TreeMeshCache | null,
  impostors: ImpostorAtlas | null,
): void {
  const poolBytes = poolCapacity * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES;
  const meshBytes = meshes?.byteLength ?? 0;
  const impBytes = impostors?.byteLength ?? 0;
  const scratchBytes =
    (MAX_VISIBLE_MESH + MAX_VISIBLE_IMPOSTOR) * VISIBLE_TREE_BYTES + VISIBLE_AUX_BYTES;
  obs.gauge(memMetric('trees'), poolBytes + meshBytes + impBytes + scratchBytes);
}
