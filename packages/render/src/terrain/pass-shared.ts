// Shared constants, public types, bucket state, param uniforms, and attachment helpers for TerrainPass.
import type { ProvinceStyleData } from '@arcward/content';
import {
  PASS_ORDER,
  type Quality,
  RENDER_TARGETS,
  type RingKey,
  type RingPos,
  type RingSpec,
  type TileKey,
} from '@arcward/core';
import type { AmbientResources } from '../ambient/resources.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import type { TerrainClipmapAdapter } from '../terrain-clipmap/index.ts';
import type { TerrainQualityConfig, TileSlot } from './cache.ts';
import type {
  BuildProvinceSurfaceOptions,
  ProvinceSurfaceSet,
  SurfaceLibrary,
  SurfaceLibraryOptions,
  SurfaceTier,
} from './materials/index.ts';
import type { TerrainMaterialColor } from './materials.ts';
import type { RimEdgeRenderer } from './rim-edge.ts';
import { createSelectScratch, MAX_TILE_LEVEL } from './select.ts';
import type { ResolvedDrawTile, TileJobClient, TileStore, TileStreamStats } from './stream.ts';

export const flag = 'render-terrain';

/** Hue-preserving finite HDR output ceiling matching `TERRAIN_HDR_CAP` in `terrain.wgsl`. */
export const TERRAIN_HDR_CAP = 32;

/** Maximum tile instances drawn in a single frame (storage buffer capacity). */
export const MAX_DRAW_TILES = 1024;
/** Bytes per TileInstance struct in terrain.wgsl (4 * vec4 = 64 bytes). */
export const TILE_INSTANCE_BYTES = 64;
export const TILE_INSTANCE_FLOATS = TILE_INSTANCE_BYTES / 4;

/** TerrainParams uniform buffer size: world + waterMaterial + detail + seabedMaterial + ocean = 80 bytes. */
export const WATER_LEVEL_M = 0;
const TERRAIN_PARAMS_FLOATS = 20;
export const TERRAIN_PARAMS_BYTES = TERRAIN_PARAMS_FLOATS * 4;

/** Maximum active digging cutout boxes uploaded to `TerrainPass` (`digCutouts.boxes`). */
export const MAX_TERRAIN_DIG_CUTOUTS = 256;

export const COARSE_MESH_MIN_LEVEL_LOW = 3;
export const COARSE_MESH_MIN_LEVEL_HIGH = 3;
export const FAR_COARSE_MESH_MIN_LEVEL_LOW = 4;
export const FAR_COARSE_MESH_MIN_LEVEL_HIGH = 4;

const SURFACES_FINE_MAX_RADIUS_M = 164;
export const SURFACES_FINE_MAX_RADIUS_SQ = SURFACES_FINE_MAX_RADIUS_M * SURFACES_FINE_MAX_RADIUS_M;
const PREPASS_NEAR_RADIUS_M = 228;
export const PREPASS_NEAR_RADIUS_SQ = PREPASS_NEAR_RADIUS_M * PREPASS_NEAR_RADIUS_M;
const SURFACES_FAR_MIN_RADIUS_M = 374;
export const SURFACES_FAR_MIN_RADIUS_SQ = SURFACES_FAR_MIN_RADIUS_M * SURFACES_FAR_MIN_RADIUS_M;

/** Aggregated bucket snow flag (either snow/ice texel or maxH above snowLine - 90 m). */
export const TILE_BAND_FLAG_SNOW = 1 << 6;
/** Aggregated bucket rim-edge flag (tile touches +/-widthM/2 rim skirt). */
export const TILE_BAND_FLAG_RIM_EDGE = 1 << 7;
/** Aggregated bucket Option B window-cutout flag (tile overlaps (0.5125, 0.9875) window strip). */
export const TILE_BAND_FLAG_WINDOW_CUTOUT = 1 << 8;

export const BUCKET_COUNT = 8;
export const BUCKET_CUTOUT_OFFSET = BUCKET_COUNT;
export const TOTAL_BUCKET_COUNT = BUCKET_COUNT * 2;
export const BUCKET_PRE_NEAR_FLAT = 0;
export const BUCKET_PRE_NEAR_STEEP = 1;
export const BUCKET_RING_NEAR_FLAT = 2;
export const BUCKET_RING_NEAR_STEEP = 3;
export const BUCKET_MID_FLAT = 4;
export const BUCKET_MID_STEEP = 5;
export const BUCKET_FAR_FLAT = 6;
export const BUCKET_FAR_STEEP = 7;

export const TERRAIN_PASS_ORDER = PASS_ORDER.terrain;

export const TERRAIN_COLOR_TARGETS: GPUColorTargetState[] = [{ format: 'rgba16float' }];
export const TERRAIN_PREPASS_TARGETS: GPUColorTargetState[] = [
  { format: RENDER_TARGETS.normalRoughness.format },
  { format: RENDER_TARGETS.motion.format },
];
export const TERRAIN_PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  cullMode: 'back',
  frontFace: 'cw',
};
export const TERRAIN_DEPTH_GREATER: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: true,
  depthCompare: 'greater',
};
export const TERRAIN_DEPTH_EQUAL: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

/** Returns the O'Neill Option B glass/land band pair count for `ring`, normalizing defaulted `oneill-banded-v1` to `3`. */
export function terrainBandPairCount(ring: RingSpec | null | undefined): number {
  if (ring?.ends !== 'caps') return 0;
  const raw = ring.bands;
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return raw >= 2 ? windowBandPairCount(ring) : 0;
  }
  const gen = typeof ring.generator === 'string' ? ring.generator.trim().toLowerCase() : '';
  return gen === 'oneill-banded-v1' ? 3 : 0;
}

/**
 * Classifies a tile's camera-relative azimuthal span `[dsCam0, dsCam1]` against Option B cylinder
 * glass window strips (`fract(sBandCoord) in (0.5125, 0.9875)`):
 * - `0`: pure land (overlaps zero windows -> `TER_HAS_WINDOW_CUTOUT = 0`, Early-Z & lean prepass ON)
 * - `1`: straddles a window edge (`TER_HAS_WINDOW_CUTOUT = 1`)
 * - `2`: strictly inside a window strip (100% of fragments discard -> skip draw completely, #6263)
 */
export function classifyOptionBWindowTile(
  dsCam0: number,
  dsCam1: number,
  bandPairs: number,
  camNorm: number,
  bandPerM: number,
): 0 | 1 | 2 {
  if (bandPairs <= 0 || bandPerM <= 0) return 0;
  const eps = 2e-4 + bandPerM * 0.5;
  const b0 = bandPairs * camNorm + dsCam0 * bandPerM;
  const b1 = bandPairs * camNorm + dsCam1 * bandPerM;
  const winMinK = Math.ceil(b0 - (0.9875 + eps));
  const winMaxK = Math.floor(b1 - (0.5125 - eps));
  if (winMinK > winMaxK) return 0;
  if (winMinK === winMaxK && b0 >= winMinK + 0.5125 + eps && b1 <= winMinK + 0.9875 - eps) {
    return 2;
  }
  return 1;
}

const MAX_SUPPRESS_FLAT_WATER_M = 1e20;

/** Clamps flat-water suppression distance to `[0, 1e20]`. */
export function sanitizeSuppressFlatWaterM(distanceM: number | undefined): number {
  if (distanceM === undefined || Number.isNaN(distanceM) || distanceM <= 0) return 0;
  return Number.isFinite(distanceM)
    ? Math.min(distanceM, MAX_SUPPRESS_FLAT_WATER_M)
    : MAX_SUPPRESS_FLAT_WATER_M;
}

/** Maps quality + detail toggle into the shader detail factor uniform (`0 | 0.5 | 1`). */
export function detailLevelFor(quality: Quality, enabled: boolean): number {
  if (!enabled) return 0;
  return quality === 'high' ? 1 : 0.5;
}

/**
 * Horizontal terrain footprint carved by an active `DiggingPass` volume chunk.
 * `TerrainPass` discards fragments inside active footprints so carved craters and shafts
 * rendered by `DiggingPass` (`order = 205`) are never occluded by the untouched heightfield lid.
 */
export interface TerrainDigCutoutRect {
  readonly key: string;
  /** Chunk origin in ring coordinates `{ ts0, s, u, h }`. */
  readonly origin: RingPos;
  /** Horizontal footprint span in metres (e.g. `16`). */
  readonly spanM: number;
}

export interface TerrainPassOptions {
  /** Worldgen JobPool<GenJob, GenResult> (or compatible TileJobClient). */
  pool?: TileJobClient | null;
  /** Optional explicit ringKey (overrides @arcward/ringspec ringKey when provided). */
  ringKey?: RingKey;
  /** Optional persistent/worker tile cache seam (OPFS in a follow-up task). */
  store?: TileStore;
  /** Material palette override (defaults to DEFAULT_TERRAIN_MATERIALS from @arcward/content). */
  materials?: readonly TerrainMaterialColor[];
  /** Optional cache config override (for tests or benches). */
  cacheConfig?: Partial<TerrainQualityConfig>;
  /** Initial quality before the first frame (default 'low'). */
  initialQuality?: Quality;
  /** Toggle frustum culling (default true). */
  frustumCull?: boolean;
  /** Enable close-up procedural micro-detail (default true; off switch per design 34). */
  detail?: boolean;
  /**
   * Horizontal distance (m) from the camera within which M1 flat-water clamping and shading are
   * suppressed so submerged carved seabeds render beneath `WaterPass` (#323, #413).
   * Ramps smoothly back to M1 flat water across `[d, d * 1.15]`. Default `0` (M1 flat water).
   */
  suppressFlatWaterBeforeM?: number;
  /** Enable hybrid colour-free terrain surface shading at `@group(3)` (#161). Default `false`. */
  surfaces?: boolean;
  /** Automatically stream surface detail texture arrays on first drawn frame when enabled (default `true`). */
  surfaceAutoStream?: boolean;
  /** Optional configuration forwarded to `createSurfaceLibrary(...)`. */
  surfaceOptions?: Omit<SurfaceLibraryOptions, 'quality' | 'enabled'>;
  /** Enable amortized toroidal material clipmap baking & sampling (#5376). Default `false`. */
  materialClipmap?: boolean;
  clipmapBlocksPerFrame?: number;
}

export interface TerrainPassStats {
  selectedTiles: number;
  drawnTiles: number;
  residentTiles: number;
  cacheCapacity: number;
  stream: TileStreamStats;
  tilesPerSecond: number;
  meanRequestToVisibleMs: number;
  lastEncodeCpuMs: number;
}

/**
 * Read-only view of TerrainPass's resident GPU tile cache and slot lookup for downstream
 * passes (`GroundCoverPass`, `TreesPass`) so they reuse TerrainPass's texture arrays with
 * zero redundant GPU tile memory (#309).
 */
export interface TerrainTileSource {
  readonly ringKey: RingKey;
  readonly heightView: GPUTextureView;
  readonly slopeView: GPUTextureView;
  readonly materialView: GPUTextureView;
  readonly generation: number;
  readonly capacity: number;
  readonly residentTiles: number;
  /** Read-only resident tile lookup (does not alter LRU order). Defaults `ringKey` to current ring. */
  lookupSlot(key: TileKey, ringKey?: RingKey): Readonly<TileSlot> | null;
}

export interface TerrainPassAttachmentDescs {
  readonly color: GPURenderPassColorAttachment;
  readonly depth: GPURenderPassDepthStencilAttachment;
  readonly depthReadOnly: GPURenderPassDepthStencilAttachment;
  readonly passDesc: GPURenderPassDescriptor;
  readonly passDescEqual: GPURenderPassDescriptor;
}

/** Allocates reusable render pass attachment descriptors for standalone TerrainPass color draws. */
export function createTerrainPassAttachmentDescs(): TerrainPassAttachmentDescs {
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
      label: 'terrain',
      colorAttachments: [color],
      depthStencilAttachment: depth,
    },
    passDescEqual: {
      label: 'terrain.equal',
      colorAttachments: [color],
      depthStencilAttachment: depthReadOnly,
    },
  };
}

/** Clears texture view references on reusable pass descriptors so frames do not retain views. */
export function clearTerrainAttachmentViews(descs: TerrainPassAttachmentDescs): void {
  const none = undefined as unknown as GPUTextureView;
  descs.color.view = none;
  descs.depth.view = none;
  descs.depthReadOnly.view = none;
}

export interface TerrainBucketState {
  readonly scratch: ReturnType<typeof createSelectScratch>;
  readonly instanceBufData: ArrayBuffer;
  readonly instanceF32: Float32Array;
  readonly instanceU32: Uint32Array;
  readonly sortedDraws: ResolvedDrawTile[];
  readonly fineBuckets: ResolvedDrawTile[][];
  readonly coarseBuckets: ResolvedDrawTile[][];
  readonly farCoarseBuckets: ResolvedDrawTile[][];
  readonly fineBucketCounts: Uint16Array;
  readonly coarseBucketCounts: Uint16Array;
  readonly farCoarseBucketCounts: Uint16Array;
  readonly clipBucketCounts: Uint16Array;
  readonly clipBucketMetaFlags: Uint8Array;
  readonly bucketMetaFlags: Uint16Array;
  readonly colorBucketPipes: (GPURenderPipeline | null)[];
  hasWindowCutoutTiles: boolean;
  prepassNearBucketLimit: number;
  preparedFrameSeq: number;
  preparedFineCount: number;
  preparedCoarseCount: number;
  preparedFarCoarseCount: number;
}

/** Allocates long-lived CPU bucket arrays and instance packing buffers owned by TerrainPass. */
export function createTerrainBucketState(): TerrainBucketState {
  const instanceBufData = new ArrayBuffer(MAX_DRAW_TILES * TILE_INSTANCE_BYTES);
  return {
    scratch: createSelectScratch(512),
    instanceBufData,
    instanceF32: new Float32Array(instanceBufData),
    instanceU32: new Uint32Array(instanceBufData),
    sortedDraws: [],
    fineBuckets: Array.from({ length: TOTAL_BUCKET_COUNT }, () => []),
    coarseBuckets: Array.from({ length: TOTAL_BUCKET_COUNT }, () => []),
    farCoarseBuckets: Array.from({ length: TOTAL_BUCKET_COUNT }, () => []),
    fineBucketCounts: new Uint16Array(TOTAL_BUCKET_COUNT),
    coarseBucketCounts: new Uint16Array(TOTAL_BUCKET_COUNT),
    farCoarseBucketCounts: new Uint16Array(TOTAL_BUCKET_COUNT),
    clipBucketCounts: new Uint16Array(BUCKET_COUNT),
    clipBucketMetaFlags: new Uint8Array(BUCKET_COUNT),
    bucketMetaFlags: new Uint16Array(TOTAL_BUCKET_COUNT),
    colorBucketPipes: new Array<GPURenderPipeline | null>(TOTAL_BUCKET_COUNT).fill(null),
    hasWindowCutoutTiles: false,
    prepassNearBucketLimit: BUCKET_MID_FLAT,
    preparedFrameSeq: -1,
    preparedFineCount: 0,
    preparedCoarseCount: 0,
    preparedFarCoarseCount: 0,
  };
}

/** Zeroes prepared draw counts and bucket flags on empty/reset frames without allocating. */
export function clearTerrainPreparedBuckets(b: TerrainBucketState): void {
  b.hasWindowCutoutTiles = false;
  b.preparedFineCount = 0;
  b.preparedCoarseCount = 0;
  b.preparedFarCoarseCount = 0;
  b.fineBucketCounts.fill(0);
  b.coarseBucketCounts.fill(0);
  b.farCoarseBucketCounts.fill(0);
  b.bucketMetaFlags.fill(0);
}

export interface TerrainParamsState {
  readonly paramsData: Float32Array;
  readonly paramsU32: Uint32Array;
  readonly lastUploadedParamsU32: Uint32Array;
  hasUploadedParams: boolean;
  lastParamsUploadedBytes: number;
}

/** Allocates dirty-checked TerrainParams uniform staging buffers. */
export function createTerrainParamsState(): TerrainParamsState {
  const paramsData = new Float32Array(TERRAIN_PARAMS_FLOATS);
  return {
    paramsData,
    paramsU32: new Uint32Array(paramsData.buffer),
    lastUploadedParamsU32: new Uint32Array(TERRAIN_PARAMS_FLOATS),
    hasUploadedParams: false,
    lastParamsUploadedBytes: 0,
  };
}

/** Uploads `paramsData` into `paramsBuffer` only when its uint32 representation changed. */
export function flushTerrainParams(
  state: TerrainParamsState,
  device: GPUDevice,
  paramsBuffer: GPUBuffer | null,
): void {
  if (!paramsBuffer) {
    state.lastParamsUploadedBytes = 0;
    return;
  }
  const cur = state.paramsU32;
  const prev = state.lastUploadedParamsU32;
  let changed = !state.hasUploadedParams;
  if (!changed) {
    for (let i = 0; i < cur.length; i++) {
      if (cur[i] !== prev[i]) {
        changed = true;
        break;
      }
    }
  }
  if (changed) {
    prev.set(cur);
    state.hasUploadedParams = true;
    state.lastParamsUploadedBytes = TERRAIN_PARAMS_BYTES;
    device.queue.writeBuffer(paramsBuffer, 0, state.paramsData);
  } else {
    state.lastParamsUploadedBytes = 0;
  }
}

export interface TerrainGpuState {
  device: GPUDevice | null;
  initToken: number;
  useShaderF16: boolean;
  shaderModule: GPUShaderModule | null;
  pipelineLayout: GPUPipelineLayout | null;
  vertexState: GPUVertexState | null;
  prepassVertexState: GPUVertexState | null;
  prepassFarVertexState: GPUVertexState | null;
  prepassLeanVertexState: GPUVertexState | null;
  prepassFarLeanVertexState: GPUVertexState | null;
  pipeline: GPURenderPipeline | null;
  pipelineEqual: GPURenderPipeline | null;
  pipelineSurfaces: GPURenderPipeline | null;
  pipelineSurfacesEqual: GPURenderPipeline | null;
  pipelineSurfacesFar: GPURenderPipeline | null;
  pipelineSurfacesFarEqual: GPURenderPipeline | null;
  prepassPipeline: GPURenderPipeline | null;
  prepassFarPipeline: GPURenderPipeline | null;
  prepassCutoutPipeline: GPURenderPipeline | null;
  prepassFarCutoutPipeline: GPURenderPipeline | null;
  readonly specM1: Map<number, GPURenderPipeline>;
  readonly specM1Pending: Set<number>;
  readonly specSurf: Map<number, GPURenderPipeline>;
  readonly specSurfPending: Set<number>;
  readonly specSurfFar: Map<number, GPURenderPipeline>;
  readonly specSurfFarPending: Set<number>;
  readonly specPrepass: Map<number, GPURenderPipeline>;
  readonly specPrepassPending: Set<number>;
  readonly specPrepassFar: Map<number, GPURenderPipeline>;
  readonly specPrepassFarPending: Set<number>;
  readonly lazyBasePending: Set<string>;
  prepassRequested: boolean;
  prepassSkippedSeq: number;
  readonly pendingSpecPromises: Set<Promise<void>>;
  destroyWaiter: Promise<void> | null;
  resolveDestroyWaiter: (() => void) | null;
  bindGroupLayout: GPUBindGroupLayout | null;
  bindGroup: GPUBindGroup | null;
  shadows: ShadowResources | null;
  ambient: AmbientResources | null;
  surfaces: SurfaceLibrary | null;
  surfacesEnabled: boolean;
  materialClipmapEnabled: boolean;
  clipmap: TerrainClipmapAdapter | null;
  readonly surfaceAutoStream: boolean;
  surfaceProvince: string | ProvinceStyleData | ProvinceSurfaceSet | undefined;
  surfaceProvinceOptions: BuildProvinceSurfaceOptions | undefined;
  surfaceStreamTier: SurfaceTier | null;
  boundUniforms: GPUBuffer | null;
  boundCacheGen: number;
  boundOceanProbeView: GPUTextureView | null;
  boundOceanProbeSampler: GPUSampler | null;
  fallbackOceanProbeTex: GPUTexture | null;
  fallbackOceanProbeView: GPUTextureView | null;
  fallbackOceanProbeSampler: GPUSampler | null;
  vertexBuffer: GPUBuffer | null;
  indexBuffer: GPUBuffer | null;
  coarseIndexBuffer: GPUBuffer | null;
  farCoarseIndexBuffer: GPUBuffer | null;
  indexCount: number;
  coarseIndexCount: number;
  farCoarseIndexCount: number;
  instanceBuffer: GPUBuffer | null;
  paramsBuffer: GPUBuffer | null;
  sampler: GPUSampler | null;
  readonly rimEdge: RimEdgeRenderer;
  rimEdgeInitStarted: boolean;
  rootLevel: number;
  ringKey: RingKey;
}

/** Allocates the GPU handle container owned by a TerrainPass instance. */
export function createTerrainGpuState(
  opts: TerrainPassOptions,
  rimEdge: RimEdgeRenderer,
): TerrainGpuState {
  return {
    device: null,
    initToken: 0,
    useShaderF16: false,
    shaderModule: null,
    pipelineLayout: null,
    vertexState: null,
    prepassVertexState: null,
    prepassFarVertexState: null,
    prepassLeanVertexState: null,
    prepassFarLeanVertexState: null,
    pipeline: null,
    pipelineEqual: null,
    pipelineSurfaces: null,
    pipelineSurfacesEqual: null,
    pipelineSurfacesFar: null,
    pipelineSurfacesFarEqual: null,
    prepassPipeline: null,
    prepassFarPipeline: null,
    prepassCutoutPipeline: null,
    prepassFarCutoutPipeline: null,
    specM1: new Map<number, GPURenderPipeline>(),
    specM1Pending: new Set<number>(),
    specSurf: new Map<number, GPURenderPipeline>(),
    specSurfPending: new Set<number>(),
    specSurfFar: new Map<number, GPURenderPipeline>(),
    specSurfFarPending: new Set<number>(),
    specPrepass: new Map<number, GPURenderPipeline>(),
    specPrepassPending: new Set<number>(),
    specPrepassFar: new Map<number, GPURenderPipeline>(),
    specPrepassFarPending: new Set<number>(),
    lazyBasePending: new Set<string>(),
    prepassRequested: false,
    prepassSkippedSeq: -1,
    pendingSpecPromises: new Set<Promise<void>>(),
    destroyWaiter: null,
    resolveDestroyWaiter: null,
    bindGroupLayout: null,
    bindGroup: null,
    shadows: null,
    ambient: null,
    surfaces: null,
    surfacesEnabled: opts.surfaces ?? false,
    materialClipmapEnabled: opts.materialClipmap ?? false,
    clipmap: null,
    surfaceAutoStream: opts.surfaceAutoStream ?? true,
    surfaceProvince: opts.surfaceOptions?.province,
    surfaceProvinceOptions: opts.surfaceOptions?.provinceOptions,
    surfaceStreamTier: null,
    boundUniforms: null,
    boundCacheGen: -1,
    boundOceanProbeView: null,
    boundOceanProbeSampler: null,
    fallbackOceanProbeTex: null,
    fallbackOceanProbeView: null,
    fallbackOceanProbeSampler: null,
    vertexBuffer: null,
    indexBuffer: null,
    coarseIndexBuffer: null,
    farCoarseIndexBuffer: null,
    indexCount: 0,
    coarseIndexCount: 0,
    farCoarseIndexCount: 0,
    instanceBuffer: null,
    paramsBuffer: null,
    sampler: null,
    rimEdge,
    rimEdgeInitStarted: false,
    rootLevel: MAX_TILE_LEVEL,
    ringKey: '',
  };
}
