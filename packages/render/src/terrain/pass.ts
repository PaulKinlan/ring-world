// Terrain render pass (order 200, behind `?flags=render-terrain`): CDLOD quadtree selection,
// tile streaming over JobPool<GenJob, GenResult>, fixed-pool LRU texture-array cache, and
// instanced 65x65 curved-cylinder drawing.
//
// Conventions (docs/decisions/2026-12-08-render-pass-conventions.md):
// - Export `flag = 'render-terrain'` so unflagged Renderer tests stay green.
// - Targets are already cleared by render-core: open render pass with `loadOp: 'load'`,
//   `depthCompare: 'greater'` (reversed Z), `frontFace: 'cw'` (mirrored left-handed view).
// - GPU timing is wrapped by render-core into `obs.hist('gpu.terrain')`.
// - Reuses descriptors, bind groups, and typed-array scratch buffers across frames so
//   `encode()` allocates nothing in steady state.
import type { ProvinceStyleData } from '@arcward/content';
import {
  type CraftTelemetry,
  createSeasonLook,
  deltaPosS,
  type FrameContext,
  floorMod,
  PASS_ORDER,
  type PrepassKind,
  type Quality,
  RENDER_TARGETS,
  type RenderPass,
  type RenderPassFactory,
  type RingKey,
  type RingPos,
  type RingSpec,
  type SeasonLook,
  sanitizeSeasonLook,
  TILE_BASE_M,
  TILE_QUADS,
  type TileData,
  type TileKey,
  tileEdgeM,
  tileKeyString,
  tilesAround,
  type ViewState,
  wrapTs,
} from '@arcward/core';
import { ringKey as computeRingKey } from '@arcward/ringspec';
import { AMBIENT_BIND_GROUP, AmbientResources } from '../ambient/resources.ts';
import {
  CRAFT_LOOKAHEAD_MAX_TILES,
  type CraftPrefetchSlot,
  computeCraftLookaheadInto,
  createCraftLookaheadVector,
  planCraftPrefetchTilesInto,
  resetCraftLookaheadVector,
} from '../craft/lookahead.ts';
import {
  copyCraftTelemetry,
  defaultCraftTelemetry,
  type MutableCraftTelemetry,
} from '../craft/telemetry.ts';
import { applySharedColorViewport, type HifiFrameContext } from '../frame/hifi-hooks.ts';
import type { UniformInputs } from '../frame/uniforms.ts';
import { deltaAlong } from '../frame/view.ts';
import { ShadowResources } from '../shadows/resources.ts';
import { windowBandPairCount } from '../sky/oneill.ts';
import {
  TerrainClipmapAdapter,
  type TerrainClipmapAdapterStats,
} from '../terrain-clipmap/index.ts';
import {
  GpuTileCache,
  qualityTerrainConfig,
  type TerrainQualityConfig,
  TILE_LAYER_FLAG_CANOPY,
  TILE_LAYER_FLAG_SLOPE_20,
  TILE_LAYER_FLAG_SLOPE_28,
  TILE_LAYER_FLAG_SNOW_MAT,
  TILE_LAYER_FLAG_WATER,
  TILE_LAYER_FLAG_WET,
  type TileSlot,
} from './cache.ts';
import {
  type BuildProvinceSurfaceOptions,
  computeEffectiveSnowLineM,
  computeTerrainSnowAltitudeThresholdM,
  createSurfaceLibrary,
  hasSeasonLyingSnow,
  type ProvinceSurfaceSet,
  type SurfaceLibrary,
  type SurfaceLibraryOptions,
  type SurfaceTier,
} from './materials/index.ts';
import {
  DEFAULT_TERRAIN_MATERIALS,
  resolveCoastalFallbackMaterial,
  resolveWaterMaterial,
  type TerrainMaterialColor,
} from './materials.ts';
import {
  buildTerrainCoarseIndices,
  buildTerrainGridMesh,
  GRID_VERTEX_STRIDE_BYTES,
} from './mesh.ts';
import { computeRimSlabDepthM, RimEdgeRenderer } from './rim-edge.ts';
import {
  createSelectScratch,
  MAX_TILE_LEVEL,
  maxTerrainLevelForCircumference,
  type SelectedTile,
  type SelectParams,
  selectTilesInto,
} from './select.ts';
import {
  buildTerrainShaderWgsl,
  TERRAIN_SHADER_F16_WGSL,
  TERRAIN_SHADER_WGSL,
} from './shader-compose.ts';
import {
  buildM1SpecConstants,
  buildM1VertSpecConstants,
  buildPrepassFarSpecConstants,
  buildPrepassFarVertSpecConstants,
  buildPrepassLeanSpecConstants,
  buildPrepassSpecConstants,
  buildPrepassVertSpecConstants,
  buildSurfFarSpecConstants,
  buildSurfFarVertSpecConstants,
  buildSurfSpecConstants,
  buildSurfVertSpecConstants,
} from './spec-constants.ts';
import {
  type CraftTileBiasContext,
  type ResolvedDrawTile,
  type TileJobClient,
  type TileStore,
  TileStreamer,
  type TileStreamStats,
} from './stream.ts';

export { buildTerrainShaderWgsl, TERRAIN_SHADER_F16_WGSL, TERRAIN_SHADER_WGSL };

export const flag = 'render-terrain';

/** Hue-preserving finite HDR output ceiling matching `TERRAIN_HDR_CAP` in `terrain.wgsl`. */
export const TERRAIN_HDR_CAP = 32;

/** Maximum tile instances drawn in a single frame (storage buffer capacity). */
export const MAX_DRAW_TILES = 1024;
/** Bytes per TileInstance struct in terrain.wgsl (4 * vec4 = 64 bytes). */
const TILE_INSTANCE_BYTES = 64;
const TILE_INSTANCE_FLOATS = TILE_INSTANCE_BYTES / 4;
/** TerrainParams uniform buffer size: world + waterMaterial + detail + seabedMaterial = 64 bytes. */
const WATER_LEVEL_M = 0;
const TERRAIN_PARAMS_FLOATS = 16;
const TERRAIN_PARAMS_BYTES = TERRAIN_PARAMS_FLOATS * 4;
/** Maximum active digging cutout boxes uploaded to `TerrainPass` (`digCutouts.boxes`). */
export const MAX_TERRAIN_DIG_CUTOUTS = 256;
/** Uniform header (meta: vec4<u32> + union su bounds: vec4<f32> + union h bounds: vec4<f32>) + 256 * 2 * vec4<f32> = 8,240 B. */
const DIG_CUTOUT_HEADER_FLOATS = 12;
const DIG_CUTOUT_BOX_FLOATS = 8;
const DIG_CUTOUT_BUFFER_FLOATS =
  DIG_CUTOUT_HEADER_FLOATS + MAX_TERRAIN_DIG_CUTOUTS * DIG_CUTOUT_BOX_FLOATS;
const DIG_CUTOUT_BUFFER_BYTES = DIG_CUTOUT_BUFFER_FLOATS * 4;
/**
 * Inward inset (m) on non-adjacent outer cutout faces relative to the dual-grid half-shift
 * (`ds - 0.5 .. ds + 15.5`) so `TerrainPass` overlaps Surface Nets boundary cells (`[-1, 0]` and
 * `[15, 16]`) on arbitrary slopes without opening hairline cracks (`ds + 0.05 .. ds + 14.95`).
 */
const DIG_CUTOUT_OUTER_INSET_M = 0.55;
/** Small overlap margin (m) inside actual meshed `DiggingPass` vertex bounds on outer faces. */
const DIG_CUTOUT_BOUNDS_INSET_M = 0.05;
/** Tolerance (m) for recognizing two edited chunks that share an interior seam (0 inset across shared seams). */
const DIG_CUTOUT_SEAM_EPS_M = 0.05;
/** Distant tile levels >= this switch to the stride-2 33x33 coarse grid index buffer (#1055, #1632, #4722, #6263). */
const COARSE_MESH_MIN_LEVEL_LOW = 3;
const COARSE_MESH_MIN_LEVEL_HIGH = 3;
const FAR_COARSE_MESH_MIN_LEVEL_LOW = 4;
const FAR_COARSE_MESH_MIN_LEVEL_HIGH = 4;
/**
 * 3D distance threshold (m) beyond which fine surface textures (<=160 m), triplanar cliff
 * sampling (<=160 m), and close patch noise (<=145 m) fade strictly to 0 (#4722).
 */
const SURFACES_FINE_MAX_RADIUS_M = 164;
const SURFACES_FINE_MAX_RADIUS_SQ = SURFACES_FINE_MAX_RADIUS_M * SURFACES_FINE_MAX_RADIUS_M;
/**
 * 3D distance threshold (m) matching fsPrepass 225 m normal/surface cutoff and GTAO 220 m range
 * (+3 m pad for cylinder chord margin). Tiles in [164, 228) run fsPrepass near and AO-enabled
 * macro-only color shading (`TER_HAS_FINE=0`, `TER_HAS_TRIPLANAR=0`).
 */
const PREPASS_NEAR_RADIUS_M = 228;
const PREPASS_NEAR_RADIUS_SQ = PREPASS_NEAR_RADIUS_M * PREPASS_NEAR_RADIUS_M;
/**
 * 3D distance threshold (m) beyond which fine (<=160 m), triplanar (<=160 m), macro (<=360 m),
 * CSM cascades (~360 m), and GTAO (<=220 m) have all faded to 0 (#4722).
 */
const SURFACES_FAR_MIN_RADIUS_M = 374;
const SURFACES_FAR_MIN_RADIUS_SQ = SURFACES_FAR_MIN_RADIUS_M * SURFACES_FAR_MIN_RADIUS_M;
/** Aggregated bucket snow flag (either snow/ice texel or maxH above snowLine - 90 m). */
const TILE_BAND_FLAG_SNOW = 1 << 6;
/** Aggregated bucket rim-edge flag (tile touches +/-widthM/2 rim skirt). */
const TILE_BAND_FLAG_RIM_EDGE = 1 << 7;
/** Aggregated bucket Option B window-cutout flag (tile overlaps (0.5125, 0.9875) window strip). */
const TILE_BAND_FLAG_WINDOW_CUTOUT = 1 << 8;
/** Draw partition buckets ordered contiguous by Prepass band (< 228 vs >= 228) and Color band + slope. */
const BUCKET_COUNT = 8;
/** Offset to Option B cutout sub-buckets [8..15] drawn after solid buckets [0..7] for Early-Z (#6263). */
const BUCKET_CUTOUT_OFFSET = BUCKET_COUNT;
const TOTAL_BUCKET_COUNT = BUCKET_COUNT * 2;
const BUCKET_PRE_NEAR_FLAT = 0;
const BUCKET_PRE_NEAR_STEEP = 1;
const BUCKET_RING_NEAR_FLAT = 2;
const BUCKET_RING_NEAR_STEEP = 3;
const BUCKET_MID_FLAT = 4;
const BUCKET_MID_STEEP = 5;
const BUCKET_FAR_FLAT = 6;
const BUCKET_FAR_STEEP = 7;
/** Velocity look-ahead prefetch thresholds (#212: speed > 50 m/s, 2-4 s horizon). */
const LOOKAHEAD_MIN_SPEED_MPS = 50;
const LOOKAHEAD_HORIZON_S = 3.5;
const LOOKAHEAD_MAX_PARENTS = 6;
const TELEPORT_JUMP_M = 50_000;
const TELEPORT_SPEED_MPS = 250_000;

const TERRAIN_COLOR_TARGETS: GPUColorTargetState[] = [{ format: 'rgba16float' }];
const TERRAIN_PREPASS_TARGETS: GPUColorTargetState[] = [
  { format: RENDER_TARGETS.normalRoughness.format },
  { format: RENDER_TARGETS.motion.format },
];
const TERRAIN_PRIMITIVE_STATE: GPUPrimitiveState = {
  topology: 'triangle-list',
  cullMode: 'back',
  frontFace: 'cw',
};
const TERRAIN_DEPTH_GREATER: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: true,
  depthCompare: 'greater',
};
const TERRAIN_DEPTH_EQUAL: GPUDepthStencilState = {
  format: 'depth32float',
  depthWriteEnabled: false,
  depthCompare: 'equal',
};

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

function sanitizeSuppressFlatWaterM(distanceM: number | undefined): number {
  if (distanceM === undefined || Number.isNaN(distanceM) || distanceM <= 0) return 0;
  return Number.isFinite(distanceM)
    ? Math.min(distanceM, MAX_SUPPRESS_FLAT_WATER_M)
    : MAX_SUPPRESS_FLAT_WATER_M;
}

function detailLevelFor(quality: Quality, enabled: boolean): number {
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

interface InternalDigCutout {
  readonly key: string;
  readonly ts0: number;
  readonly s: number;
  readonly u: number;
  readonly h: number;
  readonly spanM: number;
}

interface DiggingCutoutBoxInput {
  ts0: number;
  s: number;
  u: number;
  h: number;
  spanM: number;
  hasBounds: boolean;
  minS: number;
  maxS: number;
  minU: number;
  maxU: number;
  minH: number;
  maxH: number;
}

interface DiggingCutoutProvider {
  collectActiveCutouts(ctx: FrameContext, out: DiggingCutoutBoxInput[]): number;
}

function findDiggingCutoutProvider(
  passes: readonly RenderPass[] | undefined,
): DiggingCutoutProvider | null {
  if (!passes) return null;
  for (let i = 0; i < passes.length; i++) {
    const p = passes[i];
    if (
      p &&
      typeof p === 'object' &&
      typeof (p as Partial<DiggingCutoutProvider>).collectActiveCutouts === 'function'
    ) {
      return p as unknown as DiggingCutoutProvider;
    }
  }
  return null;
}

interface ActiveDigCutoutWork {
  ds: number;
  du: number;
  spanM: number;
  baseS0: number;
  baseS1: number;
  baseU0: number;
  baseU1: number;
  baseH0: number;
  baseH1: number;
  hasBounds: boolean;
  boundMinS: number;
  boundMaxS: number;
  boundMinU: number;
  boundMaxU: number;
  boundMinH: number;
  distSq: number;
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

export class TerrainPass implements RenderPass {
  readonly name = 'terrain';
  readonly order = PASS_ORDER.terrain;
  readonly prepassKind: PrepassKind = 'opaque';

  readonly #opts: TerrainPassOptions;
  readonly #streamer: TileStreamer;
  readonly #waterMaterial: TerrainMaterialColor;
  readonly #scratch = createSelectScratch(512);
  readonly #instanceBufData = new ArrayBuffer(MAX_DRAW_TILES * TILE_INSTANCE_BYTES);
  readonly #instanceF32 = new Float32Array(this.#instanceBufData);
  readonly #instanceU32 = new Uint32Array(this.#instanceBufData);
  readonly #paramsData = new Float32Array(TERRAIN_PARAMS_FLOATS);
  readonly #paramsU32 = new Uint32Array(this.#paramsData.buffer);
  readonly #lastUploadedParamsU32 = new Uint32Array(TERRAIN_PARAMS_FLOATS);
  #hasUploadedParams = false;
  #lastParamsUploadedBytes = 0;
  readonly #camPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #prevCamPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  readonly #lookAheadScratch = createSelectScratch(64);
  readonly #imminentParents: (SelectedTile | null)[] = new Array(LOOKAHEAD_MAX_PARENTS).fill(null);
  readonly #imminentDists = new Float64Array(LOOKAHEAD_MAX_PARENTS);
  readonly #probeKey: TileKey = { level: 0, ts: 0, tu: 0 };
  readonly #boundsScratch: [number, number] = [0, 0];
  readonly #sortedDraws: ResolvedDrawTile[] = [];
  readonly #fineBuckets: ResolvedDrawTile[][] = Array.from(
    { length: TOTAL_BUCKET_COUNT },
    () => [],
  );
  readonly #coarseBuckets: ResolvedDrawTile[][] = Array.from(
    { length: TOTAL_BUCKET_COUNT },
    () => [],
  );
  readonly #farCoarseBuckets: ResolvedDrawTile[][] = Array.from(
    { length: TOTAL_BUCKET_COUNT },
    () => [],
  );
  readonly #fineBucketCounts = new Uint16Array(TOTAL_BUCKET_COUNT);
  readonly #coarseBucketCounts = new Uint16Array(TOTAL_BUCKET_COUNT);
  readonly #farCoarseBucketCounts = new Uint16Array(TOTAL_BUCKET_COUNT);
  readonly #clipBucketCounts = new Uint16Array(BUCKET_COUNT);
  readonly #clipBucketMetaFlags = new Uint8Array(BUCKET_COUNT);
  readonly #bucketMetaFlags = new Uint16Array(TOTAL_BUCKET_COUNT);
  readonly #colorBucketPipes: (GPURenderPipeline | null)[] = new Array<GPURenderPipeline | null>(
    TOTAL_BUCKET_COUNT,
  ).fill(null);
  readonly #selectParams: SelectParams;
  #rootLevel = MAX_TILE_LEVEL;
  #hasPrevCam = false;
  #prevCamTimeS = 0;
  #velS = 0;
  #velU = 0;
  #velH = 0;
  #velSpeedMps = 0;
  #coherentVelFrames = 0;
  readonly #craftTelemetry: MutableCraftTelemetry = defaultCraftTelemetry();
  #craftLookaheadEnabled = false;
  readonly #craftLookahead = createCraftLookaheadVector();
  readonly #craftPrefetchSlots: CraftPrefetchSlot[] = Array.from(
    { length: CRAFT_LOOKAHEAD_MAX_TILES },
    () => ({ level: 0, ts: 0, tu: 0, forwardM: 0 }),
  );
  readonly #craftPrefetchSeen = new Set<string>();
  readonly #craftBiasCtx: CraftTileBiasContext = {
    lookahead: this.#craftLookahead,
    viewPos: this.#camPos,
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
    label: 'terrain',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depth,
  };
  readonly #passDescEqual: GPURenderPassDescriptor = {
    label: 'terrain.equal',
    colorAttachments: [this.#color],
    depthStencilAttachment: this.#depthReadOnly,
  };

  #device: GPUDevice | null = null;
  readonly #rimEdge = new RimEdgeRenderer();
  #rimEdgeInitStarted = false;
  #initToken = 0;
  #useShaderF16 = false;
  #shaderModule: GPUShaderModule | null = null;
  #pipelineLayout: GPUPipelineLayout | null = null;
  #vertexState: GPUVertexState | null = null;
  #prepassVertexState: GPUVertexState | null = null;
  #prepassFarVertexState: GPUVertexState | null = null;
  #prepassLeanVertexState: GPUVertexState | null = null;
  #prepassFarLeanVertexState: GPUVertexState | null = null;
  #pipeline: GPURenderPipeline | null = null;
  #pipelineEqual: GPURenderPipeline | null = null;
  #pipelineSurfaces: GPURenderPipeline | null = null;
  #pipelineSurfacesEqual: GPURenderPipeline | null = null;
  #pipelineSurfacesFar: GPURenderPipeline | null = null;
  #pipelineSurfacesFarEqual: GPURenderPipeline | null = null;
  #prepassPipeline: GPURenderPipeline | null = null;
  #prepassFarPipeline: GPURenderPipeline | null = null;
  readonly #specM1 = new Map<number, GPURenderPipeline>();
  readonly #specM1Pending = new Set<number>();
  readonly #specSurf = new Map<number, GPURenderPipeline>();
  readonly #specSurfPending = new Set<number>();
  readonly #specSurfFar = new Map<number, GPURenderPipeline>();
  readonly #specSurfFarPending = new Set<number>();
  readonly #specPrepass = new Map<number, GPURenderPipeline>();
  readonly #specPrepassPending = new Set<number>();
  readonly #specPrepassFar = new Map<number, GPURenderPipeline>();
  readonly #specPrepassFarPending = new Set<number>();
  readonly #lazyBasePending = new Set<string>();
  #prepassRequested = false;
  #prepassSkippedSeq = -1;
  readonly #pendingSpecPromises = new Set<Promise<void>>();
  #destroyWaiter: Promise<void> | null = null;
  #resolveDestroyWaiter: (() => void) | null = null;
  #preparedFrameSeq = -1;
  #hasWindowCutoutTiles = false;
  #prepassNearBucketLimit = BUCKET_MID_FLAT;
  #preparedFineCount = 0;
  #preparedCoarseCount = 0;
  #preparedFarCoarseCount = 0;
  #prepassCutoutPipeline: GPURenderPipeline | null = null;
  #prepassFarCutoutPipeline: GPURenderPipeline | null = null;
  #bindGroupLayout: GPUBindGroupLayout | null = null;
  #bindGroup: GPUBindGroup | null = null;
  #shadows: ShadowResources | null = null;
  #ambient: AmbientResources | null = null;
  #surfaces: SurfaceLibrary | null = null;
  #surfacesEnabled: boolean;
  #materialClipmapEnabled: boolean;
  #clipmap: TerrainClipmapAdapter | null = null;
  readonly #surfaceAutoStream: boolean;
  #surfaceProvince: string | ProvinceStyleData | ProvinceSurfaceSet | undefined;
  #surfaceProvinceOptions: BuildProvinceSurfaceOptions | undefined;
  #surfaceStreamTier: SurfaceTier | null = null;
  #boundUniforms: GPUBuffer | null = null;
  #boundCacheGen = -1;
  #vertexBuffer: GPUBuffer | null = null;
  #indexBuffer: GPUBuffer | null = null;
  #coarseIndexBuffer: GPUBuffer | null = null;
  #farCoarseIndexBuffer: GPUBuffer | null = null;
  #indexCount = 0;
  #coarseIndexCount = 0;
  #farCoarseIndexCount = 0;
  #instanceBuffer: GPUBuffer | null = null;
  #paramsBuffer: GPUBuffer | null = null;
  #digCutoutBuffer: GPUBuffer | null = null;
  readonly #digCutoutBufData = new ArrayBuffer(DIG_CUTOUT_BUFFER_BYTES);
  readonly #digCutoutF32 = new Float32Array(this.#digCutoutBufData);
  readonly #digCutoutU32 = new Uint32Array(this.#digCutoutBufData);
  readonly #lastDigCutoutU32 = new Uint32Array(DIG_CUTOUT_BUFFER_FLOATS);
  readonly #digCutouts: InternalDigCutout[] = [];
  readonly #liveDigCutouts: DiggingCutoutBoxInput[] = [];
  readonly #digCutoutWork: ActiveDigCutoutWork[] = [];
  readonly #digPosScratch: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  #digCutoutActiveCount = 0;
  #digCutoutUploadedCount = 0;
  #hasUploadedDigCutout = false;
  #sampler: GPUSampler | null = null;
  #cache: GpuTileCache | null = null;
  #tileSource: TerrainTileSource | null = null;
  #ring: RingSpec | null = null;
  #ringKey: RingKey = '';
  #explicitRingKey: RingKey | undefined;
  #quality: Quality;
  readonly #detailEnabled: boolean;
  #suppressFlatWaterBeforeM: number;
  #frame = 0;
  #startTimeMs = 0;
  #lastSelected = 0;
  #lastDrawn = 0;
  #lastEncodeCpuMs = 0;
  #smoothedRefH: number | null = null;
  #refHHadSlot = false;
  #refHRingKey: RingKey = '';
  #refHLastTs0 = 0;
  #refHLastS = 0;
  #refHLastU = 0;
  #refHLastH = 0;
  readonly #preloadedTiles = new Map<string, TileData>();
  readonly #seasonLook: SeasonLook = createSeasonLook();
  readonly #uploadLayer = (layer: number, data: TileData): void => {
    this.#cache?.uploadLayer(layer, data);
    this.#clipmap?.invalidateForTile(data);
  };

  constructor(opts: TerrainPassOptions = {}) {
    this.#opts = opts;
    const materials = opts.materials ?? DEFAULT_TERRAIN_MATERIALS;
    this.#waterMaterial = resolveWaterMaterial(materials);
    const seabedMaterial = resolveCoastalFallbackMaterial(materials);
    this.#detailEnabled = opts.detail ?? true;
    this.#surfacesEnabled = opts.surfaces ?? false;
    this.#materialClipmapEnabled = opts.materialClipmap ?? false;
    this.#surfaceAutoStream = opts.surfaceAutoStream ?? true;
    this.#surfaceProvince = opts.surfaceOptions?.province;
    this.#surfaceProvinceOptions = opts.surfaceOptions?.provinceOptions;
    this.#suppressFlatWaterBeforeM = sanitizeSuppressFlatWaterM(opts.suppressFlatWaterBeforeM);
    this.#quality = opts.initialQuality ?? 'low';
    this.#paramsData[4] = this.#waterMaterial.baseColorRGB[0];
    this.#paramsData[5] = this.#waterMaterial.baseColorRGB[1];
    this.#paramsData[6] = this.#waterMaterial.baseColorRGB[2];
    this.#paramsData[7] = this.#waterMaterial.roughness;
    this.#paramsData[8] = detailLevelFor(this.#quality, this.#detailEnabled);
    this.#paramsData[9] = this.#suppressFlatWaterBeforeM;
    this.#paramsData[12] = seabedMaterial.baseColorRGB[0];
    this.#paramsData[13] = seabedMaterial.baseColorRGB[1];
    this.#paramsData[14] = seabedMaterial.baseColorRGB[2];
    this.#paramsData[15] = seabedMaterial.roughness;
    this.#explicitRingKey = opts.ringKey;
    this.#streamer = new TileStreamer(opts.pool ?? null, { store: opts.store });
    this.#selectParams = {
      ring: undefined as unknown as RingSpec,
      cam: this.#camPos,
      yaw: 0,
      pitch: 0,
      fovRad: 1.2,
      aspect: 16 / 9,
      viewportHeight: 1080,
      quality: this.#quality,
      refH: 0,
      frustumCull: opts.frustumCull ?? true,
      tileHeightBounds: (level, ts, tu) => this.#lookupTileHeightBounds(level, ts, tu),
      tileCurvature: (level, ts, tu) => this.#lookupTileCurvatureM(level, ts, tu),
    };
  }

  /**
   * Synchronises the CPU-side snow altitude threshold and bucket snow flag with `Renderer`'s
   * active `SeasonLook` (62, #5210) before `writeFrameUniforms`, allocating nothing and
   * triggering zero tile re-uploads.
   */
  prepareFrameUniforms(
    _ring: RingSpec,
    _view: Readonly<ViewState>,
    _timeS: number,
    _quality: Quality,
    inputs: UniformInputs,
  ): void {
    if (inputs.season !== undefined) {
      sanitizeSeasonLook(inputs.season, this.#seasonLook);
    }
  }

  /**
   * Updates the pass's CPU-side `SeasonLook` directly (#5210). `null` restores neutral.
   * Allocates nothing and triggers zero tile re-uploads.
   */
  setSeasonLook(look: Readonly<SeasonLook> | null): void {
    sanitizeSeasonLook(look, this.#seasonLook);
  }

  /** Active effective snow line in metres (`province.snowLineM + season.snowLineShiftM`). */
  get effectiveSnowLineM(): number {
    return computeEffectiveSnowLineM(this.#surfaces?.province.snowLineM ?? 420, this.#seasonLook);
  }

  /** Active snow altitude threshold in metres (`effectiveSnowLineM - 90`), matching `surfaceSnowFactor`. */
  get snowAltitudeThresholdM(): number {
    return computeTerrainSnowAltitudeThresholdM(
      this.#surfaces?.province.snowLineM ?? 420,
      this.#seasonLook,
    );
  }

  /** Attaches or replaces the worldgen JobPool<GenJob, GenResult> (workaround for #148). */
  setJobPool(pool: TileJobClient | null, ringKey?: RingKey): void {
    if (ringKey !== undefined) {
      this.#explicitRingKey = ringKey;
      this.#ringKey = ringKey;
    }
    this.#streamer.setPool(pool);
  }

  /**
   * Updates velocity-predictive craft LOD look-ahead telemetry (`#1101`, `?flags=craft`).
   * Strictly inert when `enabled` is false (preserves exact default radial streaming).
   */
  setCraftLookaheadState(state: CraftTelemetry, enabled: boolean): void {
    copyCraftTelemetry(this.#craftTelemetry, state);
    this.#craftLookaheadEnabled = enabled;
    if (!enabled) {
      resetCraftLookaheadVector(this.#craftLookahead);
    }
  }

  /**
   * Synchronously inserts a tile directly into the GPU cache (useful for deterministic
   * rendering tests without async worker timing). Returns false if the device is not ready.
   */
  preloadTile(data: TileData): boolean {
    const cache = this.#cache;
    if (!cache) return false;
    const slot = cache.pool.allocate(data, this.#frame);
    if (!slot) return false;
    this.#uploadLayer(slot.layer, data);
    this.#preloadedTiles.set(tileKeyString(data.key), data);
    return true;
  }

  get shaderF16Enabled(): boolean {
    return this.#useShaderF16;
  }

  /** Standardized cross-pass alias for `shaderF16Enabled` (reset in `init()` and `destroy()`). */
  get usingF16(): boolean {
    return this.#useShaderF16;
  }

  /** Telemetry mirror of `usingF16` (`false` before `init`, after `destroy`, or on `f16 -> f32` fallback). */
  get lastUsedF16(): boolean {
    return this.#useShaderF16;
  }

  /** Byte count uploaded by the most recent `#paramsBuffer` flush (`0` when bit-identical). */
  get lastParamsUploadedBytes(): number {
    return this.#lastParamsUploadedBytes;
  }

  /** Number of specialized render pipelines currently compiling asynchronously. */
  get pendingSpecializedPipelineCount(): number {
    return this.#pendingSpecPromises.size;
  }

  /**
   * Waits for all in-flight specialized render pipeline compilations triggered by prior
   * `encode()` / `prepass()` calls to settle so subsequent frames render deterministically
   * through the compiled specialized pipelines instead of swapping mid-frame (#3014).
   * Resolves promptly if `destroy()` or re-`init()` invalidates the current device generation.
   */
  async waitForPendingPipelines(): Promise<void> {
    const token = this.#initToken;
    while (this.#pendingSpecPromises.size > 0 && token === this.#initToken) {
      if (!this.#destroyWaiter) {
        this.#destroyWaiter = new Promise<void>((resolve) => {
          this.#resolveDestroyWaiter = resolve;
        });
      }
      await Promise.race([Promise.all([...this.#pendingSpecPromises]), this.#destroyWaiter]);
    }
  }

  get suppressFlatWaterBeforeM(): number {
    return this.#suppressFlatWaterBeforeM;
  }

  /** Number of sanitized active digging cutout footprints registered on this pass. */
  get digCutoutCount(): number {
    return this.#digCutouts.length;
  }

  /**
   * Registers active horizontal `DiggingPass` chunk footprints that `TerrainPass` discards
   * across prepass and lit shading passes so carved craters are never occluded by the untouched
   * terrain heightfield. Passing `[]` restores `TER_HAS_DIG_CUTOUT = 0` (zero discard overhead).
   */
  setDigCutouts(rects: readonly TerrainDigCutoutRect[]): void {
    this.#digCutouts.length = 0;
    if (!Array.isArray(rects) || rects.length === 0) {
      return;
    }
    for (let i = 0; i < rects.length; i++) {
      const r = rects[i];
      if (!r || typeof r !== 'object') continue;
      const key = typeof r.key === 'string' ? r.key : '';
      const origin = r.origin;
      const spanM = r.spanM;
      if (
        !key ||
        !origin ||
        typeof origin !== 'object' ||
        !Number.isFinite(origin.ts0) ||
        !Number.isFinite(origin.s) ||
        !Number.isFinite(origin.u) ||
        !Number.isFinite(origin.h) ||
        !Number.isFinite(spanM) ||
        !(spanM > 0)
      ) {
        continue;
      }
      this.#digCutouts.push({
        key,
        ts0: origin.ts0,
        s: origin.s,
        u: origin.u,
        h: origin.h,
        spanM,
      });
    }
  }

  /**
   * Read-only GPU tile cache and slot-lookup handle for downstream passes (`GroundCoverPass`,
   * `TreesPass`), or null before `init()` / after `destroy()`. The returned handle stays live
   * across ring switches and quality reconfigurations (updating `ringKey`, views, and `generation`).
   */
  get terrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /** Active colour-free terrain surface texture library bound at `@group(3)`, or `null` before `init()`. */
  get surfaceLibrary(): SurfaceLibrary | null {
    return this.#surfaces;
  }

  /** Toggles hybrid terrain surface shading (`@group(3)`, #161). Safe before `init()`. */
  setSurfacesEnabled(enabled: boolean): void {
    if (this.#surfacesEnabled === enabled) return;
    this.#surfacesEnabled = enabled;
    this.#clipmap?.invalidateAll();
    if (enabled && this.#pipeline) this.#ensureSurfaceBaselines(this.#prepassRequested);
    const surfaces = this.#surfaces;
    if (!surfaces) return;
    surfaces.setEnabled(enabled);
    if (!enabled) {
      surfaces.abort();
      if (surfaces.state === 'idle') this.#surfaceStreamTier = null;
    }
  }

  /** Selects the province style (and optional ring mutation) tinting the terrain surface library (#161, #6342). */
  setSurfaceProvince(
    styleOrId?: string | ProvinceStyleData | ProvinceSurfaceSet,
    opts?: BuildProvinceSurfaceOptions,
  ): void {
    this.#surfaceProvince = styleOrId;
    this.#surfaceProvinceOptions = opts;
    this.#surfaces?.setProvince(styleOrId, opts);
    this.#clipmap?.invalidateAll();
  }

  get materialClipmapEnabled(): boolean {
    return this.#materialClipmapEnabled;
  }
  get clipmapStats(): TerrainClipmapAdapterStats | null {
    return this.#clipmap?.stats() ?? null;
  }
  setMaterialClipmap(enabled: boolean): void {
    if (this.#materialClipmapEnabled === enabled) return;
    this.#materialClipmapEnabled = enabled;
    if (enabled && this.#device && !this.#clipmap) void this.#initClipmap(this.#initToken);
    else this.#clipmap?.invalidateAll();
  }

  /** Method alias for `terrainTileSource` (for duck-typed pass wiring in `worldgen-link`). */
  getTerrainTileSource(): TerrainTileSource | null {
    return this.#tileSource;
  }

  /**
   * Samples resident CPU terrain elevation (metres) at `(ts0, sOffsetM, uM)` using bilinear
   * interpolation matching `terrain.wgsl`, preferring the finest resident LOD level.
   * Returns `null` when uninitialized/destroyed, out of bounds across `±widthM/2`, or when no
   * resident tile (or ancestor) covers the point. Allocates zero heap objects (`#3153`).
   */
  sampleResidentHeight(ts0: number, sOffsetM: number, uM: number): number | null {
    const cache = this.#cache;
    const ring = this.#ring;
    if (
      !cache ||
      !ring ||
      !Number.isFinite(ts0) ||
      !Number.isFinite(sOffsetM) ||
      !Number.isFinite(uM)
    ) {
      return null;
    }
    const C = ring.circumferenceM;
    const W = ring.widthM;
    if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(W) || W <= 0) {
      return null;
    }
    if (uM < -0.5 * W || uM > 0.5 * W) {
      return null;
    }
    const tilesL0 = C / TILE_BASE_M;
    if (!Number.isInteger(tilesL0) || tilesL0 <= 0) {
      return null;
    }
    const carry = Math.floor(sOffsetM / TILE_BASE_M);
    const sInTile0 = sOffsetM - carry * TILE_BASE_M;
    const wrappedTs0 = floorMod(ts0 + carry, tilesL0);
    const ringKey = this.#ringKey;
    const pool = cache.pool;
    const probe = this.#probeKey;
    const rootLevel = this.#rootLevel;

    for (let level = 0; level <= rootLevel; level++) {
      const edge = tileEdgeM(level);
      const scale = 1 << level;
      const ts = Math.floor(wrappedTs0 / scale);
      const tu = Math.floor(uM / edge);
      probe.level = level;
      probe.ts = wrapTs(ts, level, C);
      probe.tu = tu;
      const slot = pool.get(probe, ringKey);
      if (!slot) continue;

      const subS = wrappedTs0 - ts * scale;
      const normS = (subS * TILE_BASE_M + sInTile0) / edge;
      const normU = (uM - tu * edge) / edge;
      const h = cache.sampleLayerHeight(slot.layer, normS, normU);
      if (h !== null) {
        return h;
      }
    }
    return null;
  }

  /**
   * Updates the horizontal radius (m) inside which submerged carved seabeds stay unclamped for
   * `WaterPass` (#323, #413). Toggling between `0` and `> 0` clears cached GPU tiles so uploaded
   * layers re-bake with matching height/slope preservation.
   */
  setSuppressFlatWaterBeforeM(distanceM: number): void {
    const next = sanitizeSuppressFlatWaterM(distanceM);
    if (next === this.#suppressFlatWaterBeforeM) return;
    this.#suppressFlatWaterBeforeM = next;
    this.#paramsData[9] = next;
    if (this.#device && this.#paramsBuffer) {
      this.#device.queue.writeBuffer(this.#paramsBuffer, 9 * 4, this.#paramsData, 9, 1);
    }
    if (this.#cache?.setPreserveSeabed(next > 0)) {
      this.#streamer.reset();
      this.#cache.clear();
    }
  }

  get stats(): TerrainPassStats {
    const s = this.#streamer.stats;
    const elapsedS = Math.max(0.001, (performance.now() - this.#startTimeMs) / 1000);
    return {
      selectedTiles: this.#lastSelected,
      drawnTiles: this.#lastDrawn,
      residentTiles: this.#cache?.pool.size ?? 0,
      cacheCapacity: this.#cache?.capacity ?? 0,
      stream: s,
      tilesPerSecond: s.uploaded / elapsedS,
      meanRequestToVisibleMs:
        s.visibleSamples > 0 ? s.totalRequestToVisibleMs / s.visibleSamples : 0,
      lastEncodeCpuMs: this.#lastEncodeCpuMs,
    };
  }

  async init(device: GPUDevice, ring: RingSpec): Promise<void> {
    this.destroy();
    const token = ++this.#initToken;
    try {
      this.#device = device;
      this.#ring = ring;
      this.#rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
      this.#ringKey = this.#explicitRingKey ?? computeRingKey(ring);
      this.#startTimeMs = performance.now();

      const cfg = this.#resolveCacheConfig(device, this.#quality);
      const cache = new GpuTileCache(
        device,
        cfg,
        this.#opts.materials ?? DEFAULT_TERRAIN_MATERIALS,
        this.#suppressFlatWaterBeforeM > 0,
      );
      this.#cache = cache;
      this.#tileSource = this.#createTileSource(cache);
      this.#sampler = device.createSampler({
        label: 'terrain linear',
        addressModeU: 'clamp-to-edge',
        addressModeV: 'clamp-to-edge',
        magFilter: 'linear',
        minFilter: 'linear',
      });

      // Build shared 65 x 65 grid + skirt buffers once.
      const bufVertexCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
          : 0x0020 | 0x0008;
      const bufIndexCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
          : 0x0010 | 0x0008;
      const bufStorageCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
          : 0x0080 | 0x0008;
      const bufUniformCopyDst =
        typeof GPUBufferUsage !== 'undefined'
          ? GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
          : 0x0040 | 0x0008;
      const stageVertex = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 0x1;
      const stageFragment = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 0x2;
      const stageVertFrag = stageVertex | stageFragment;

      const mesh = buildTerrainGridMesh(TILE_QUADS);
      this.#indexCount = mesh.indexCount;
      this.#vertexBuffer = device.createBuffer({
        label: 'terrain grid vertices',
        size: mesh.vertices.byteLength,
        usage: bufVertexCopyDst,
      });
      device.queue.writeBuffer(this.#vertexBuffer, 0, mesh.vertices);

      // Pad index buffer byte lengths to a multiple of 4 for WebGPU.
      const idxBytes = Math.ceil(mesh.indices.byteLength / 4) * 4;
      this.#indexBuffer = device.createBuffer({
        label: 'terrain grid indices',
        size: idxBytes,
        usage: bufIndexCopyDst,
      });
      device.queue.writeBuffer(this.#indexBuffer, 0, mesh.indices);

      const coarseIndices = buildTerrainCoarseIndices(TILE_QUADS, 2);
      this.#coarseIndexCount = coarseIndices.length;
      const coarseIdxBytes = Math.ceil(coarseIndices.byteLength / 4) * 4;
      this.#coarseIndexBuffer = device.createBuffer({
        label: 'terrain coarse grid indices',
        size: coarseIdxBytes,
        usage: bufIndexCopyDst,
      });
      device.queue.writeBuffer(this.#coarseIndexBuffer, 0, coarseIndices);

      const farCoarseIndices = buildTerrainCoarseIndices(TILE_QUADS, 4);
      this.#farCoarseIndexCount = farCoarseIndices.length;
      const farCoarseIdxBytes = Math.ceil(farCoarseIndices.byteLength / 4) * 4;
      this.#farCoarseIndexBuffer = device.createBuffer({
        label: 'terrain far coarse grid indices',
        size: farCoarseIdxBytes,
        usage: bufIndexCopyDst,
      });
      device.queue.writeBuffer(this.#farCoarseIndexBuffer, 0, farCoarseIndices);

      this.#instanceBuffer = device.createBuffer({
        label: 'terrain tile instances',
        size: MAX_DRAW_TILES * TILE_INSTANCE_BYTES,
        usage: bufStorageCopyDst,
      });

      this.#paramsBuffer = device.createBuffer({
        label: 'terrain params',
        size: TERRAIN_PARAMS_BYTES,
        usage: bufUniformCopyDst,
      });
      this.#digCutoutBuffer = device.createBuffer({
        label: 'terrain dig cutouts',
        size: DIG_CUTOUT_BUFFER_BYTES,
        usage: bufUniformCopyDst,
      });
      this.#digCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
      this.#lastDigCutoutU32.fill(0);
      this.#digCutoutActiveCount = 0;
      this.#digCutoutUploadedCount = 0;
      this.#hasUploadedDigCutout = true;
      device.queue.writeBuffer(
        this.#digCutoutBuffer,
        0,
        this.#digCutoutBufData,
        0,
        DIG_CUTOUT_HEADER_FLOATS * 4,
      );
      this.#hasUploadedParams = false;
      this.#lastParamsUploadedBytes = 0;
      this.#uploadParams(ring);

      this.#bindGroupLayout = device.createBindGroupLayout({
        label: 'terrain',
        entries: [
          {
            binding: 0,
            visibility: stageVertFrag,
            buffer: { type: 'uniform' },
          },
          {
            binding: 1,
            visibility: stageVertFrag,
            buffer: { type: 'uniform' },
          },
          {
            binding: 2,
            visibility: stageVertex,
            buffer: { type: 'read-only-storage' },
          },
          {
            binding: 3,
            visibility: stageVertex,
            texture: { sampleType: 'unfilterable-float', viewDimension: '2d-array' },
          },
          {
            binding: 4,
            visibility: stageFragment,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 5,
            visibility: stageFragment,
            texture: { sampleType: 'float', viewDimension: '2d-array' },
          },
          {
            binding: 6,
            visibility: stageFragment,
            sampler: { type: 'filtering' },
          },
          {
            binding: 7,
            visibility: stageFragment,
            buffer: { type: 'uniform' },
          },
        ],
      });

      const prevShadows = this.#shadows;
      const shadows = ShadowResources.acquire(device);
      this.#shadows = shadows;
      prevShadows?.release();
      this.#surfaces?.destroy();
      const surfaceOpts: SurfaceLibraryOptions = {
        ...this.#opts.surfaceOptions,
        quality: this.#quality,
        enabled: this.#surfacesEnabled,
        ...(this.#surfaceProvince !== undefined ? { province: this.#surfaceProvince } : {}),
        ...(this.#surfaceProvinceOptions !== undefined
          ? { provinceOptions: this.#surfaceProvinceOptions }
          : {}),
      };
      const surfaces = createSurfaceLibrary(device, surfaceOpts);
      this.#surfaces = surfaces;
      this.#surfaceStreamTier = null;
      const prevAmbient = this.#ambient;
      const ambient = AmbientResources.acquire(device);
      this.#ambient = ambient;
      prevAmbient?.release();
      const pipelineLayout = device.createPipelineLayout({
        bindGroupLayouts: [
          this.#bindGroupLayout,
          shadows.layout,
          ambient.layout,
          surfaces.bindGroupLayout,
        ],
      });
      const primitiveState = TERRAIN_PRIMITIVE_STATE;

      const compileTerrainPipelines = async (shaderF16: boolean) => {
        const mod = device.createShaderModule({
          label: 'terrain',
          code: shaderF16 ? TERRAIN_SHADER_F16_WGSL : TERRAIN_SHADER_WGSL,
        });
        const vState: GPUVertexState = {
          module: mod,
          entryPoint: 'vs',
          buffers: [
            {
              arrayStride: GRID_VERTEX_STRIDE_BYTES,
              attributes: [{ shaderLocation: 0, offset: 0, format: 'float32x4' }],
            },
          ],
        };
        const preVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepass' };
        const preFarVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassFar' };
        const preLeanVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassLean' };
        const preFarLeanVState: GPUVertexState = { ...vState, entryPoint: 'vsPrepassFarLean' };
        // Compile only `fsM1` eagerly during Stage-1 init (#6555); `surfaces`, `.equal`, and
        // `prepass*` baseline pipelines compile lazily once Stage-2 `surfaces`/`prepass` arrive.
        const pipeline = await device.createRenderPipelineAsync({
          label: 'terrain',
          layout: pipelineLayout,
          vertex: vState,
          fragment: {
            module: mod,
            entryPoint: 'fsM1',
            targets: TERRAIN_COLOR_TARGETS,
          },
          primitive: primitiveState,
          depthStencil: TERRAIN_DEPTH_GREATER,
        });
        return { mod, vState, preVState, preFarVState, preLeanVState, preFarLeanVState, pipeline };
      };

      const requestedF16 = Boolean(device.features?.has('shader-f16'));
      let useF16 = requestedF16;
      let compiled: Awaited<ReturnType<typeof compileTerrainPipelines>>;
      if (requestedF16) {
        try {
          compiled = await compileTerrainPipelines(true);
        } catch {
          useF16 = false;
          compiled = await compileTerrainPipelines(false);
        }
      } else {
        compiled = await compileTerrainPipelines(false);
      }
      if (token !== this.#initToken) return;
      const {
        mod: module,
        vState: vertexState,
        preVState: prepassVertexState,
        preFarVState: prepassFarVertexState,
        preLeanVState: prepassLeanVertexState,
        preFarLeanVState: prepassFarLeanVertexState,
        pipeline,
      } = compiled;
      this.#useShaderF16 = useF16;
      this.#shaderModule = module;
      this.#pipelineLayout = pipelineLayout;
      this.#vertexState = vertexState;
      this.#prepassVertexState = prepassVertexState;
      this.#prepassFarVertexState = prepassFarVertexState;
      this.#prepassLeanVertexState = prepassLeanVertexState;
      this.#prepassFarLeanVertexState = prepassFarLeanVertexState;
      this.#pipeline = pipeline;
      this.#pipelineEqual = null;
      this.#pipelineSurfaces = null;
      this.#pipelineSurfacesEqual = null;
      this.#pipelineSurfacesFar = null;
      this.#pipelineSurfacesFarEqual = null;
      this.#prepassPipeline = null;
      this.#prepassFarPipeline = null;
      this.#lazyBasePending.clear();
      this.#prepassRequested = false;
      this.#prepassSkippedSeq = -1;
      this.#rimEdgeInitStarted = false;
      this.#specM1.clear();
      this.#specM1Pending.clear();
      this.#specSurf.clear();
      this.#specSurfPending.clear();
      this.#specSurfFar.clear();
      this.#specSurfFarPending.clear();
      this.#specPrepass.clear();
      this.#specPrepassPending.clear();
      this.#specPrepassFar.clear();
      this.#specPrepassFarPending.clear();
      this.#pendingSpecPromises.clear();
      if (this.#surfacesEnabled) this.#ensureSurfaceBaselines(false);
      if (this.#materialClipmapEnabled) await this.#initClipmap(token);
    } catch (err) {
      if (token === this.#initToken) this.destroy();
      throw err;
    }
  }

  setRing(ring: RingSpec, ringKey?: RingKey): void {
    this.#ring = ring;
    this.#rootLevel = maxTerrainLevelForCircumference(ring.circumferenceM);
    if (ringKey !== undefined) this.#explicitRingKey = ringKey;
    const nextKey = this.#explicitRingKey ?? computeRingKey(ring);
    if (nextKey !== this.#ringKey) {
      this.#ringKey = nextKey;
      this.#streamer.reset();
      this.#resetVelocity();
      this.#cache?.clear();
      this.#preloadedTiles.clear();
      this.#smoothedRefH = null;
      this.#refHHadSlot = false;
      this.#digCutouts.length = 0;
      this.#digCutoutActiveCount = 0;
      this.#clipmap?.invalidateAll();
    }
    this.#uploadParams(ring);
  }

  prepass(ctx: FrameContext, pass: GPURenderPassEncoder): void {
    const device = this.#device;
    const cache = this.#cache;
    const instanceBuffer = this.#instanceBuffer;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    if (
      !pass ||
      !ctx?.encoder ||
      !ctx?.ring ||
      !ctx?.view ||
      !ctx?.origin ||
      !ctx?.frameUniforms ||
      !device ||
      !cache ||
      !instanceBuffer ||
      !vertexBuffer ||
      !indexBuffer
    ) {
      return;
    }
    const seq = (ctx as HifiFrameContext).frameSeq;
    const prepassPipeline = this.#prepassPipeline;
    if (!prepassPipeline) {
      if (this.#pipeline) {
        this.#ensurePrepassBaselines(this.#surfacesEnabled);
        this.#prepassSkippedSeq = seq !== undefined ? seq : -2;
      }
      return;
    }
    this.#prepassSkippedSeq = -1;
    const t0 = performance.now();
    const hasDraws = this.#prepareDraws(ctx, device, cache, instanceBuffer, t0);
    this.#preparedFrameSeq = seq !== undefined ? seq : -2;
    if (hasDraws) {
      const hasDigCutout = this.#digCutoutActiveCount > 0;
      const farFallback = this.#prepassFarPipeline ?? prepassPipeline;
      const nearLimit = this.#prepassNearBucketLimit;
      let solidFlagsAll = 0;
      for (let b = 0; b < BUCKET_COUNT; b++) {
        solidFlagsAll |= this.#bucketMetaFlags[b] ?? 0;
      }
      const solidCutout =
        !this.#hasWindowCutoutTiles && (solidFlagsAll & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0;
      const solidPair = this.#resolvePrepassPair(
        0,
        nearLimit,
        solidCutout,
        hasDigCutout,
        prepassPipeline,
        farFallback,
      );
      if (this.#hasWindowCutoutTiles) {
        const cutoutPair = this.#resolvePrepassPair(
          BUCKET_CUTOUT_OFFSET,
          nearLimit,
          true,
          hasDigCutout,
          prepassPipeline,
          farFallback,
        );
        this.#prepassCutoutPipeline = cutoutPair.near;
        this.#prepassFarCutoutPipeline = cutoutPair.far;
      } else {
        this.#prepassCutoutPipeline = null;
        this.#prepassFarCutoutPipeline = null;
      }
      this.#drawGeometry(pass, solidPair.near, vertexBuffer, indexBuffer, true, solidPair.far);
      this.#rimEdge.draw(pass, 'prepass');
    }
    this.#lastEncodeCpuMs = performance.now() - t0;
  }

  #resolvePrepassPair(
    bucketOffset: number,
    nearLimit: number,
    hasCutout: boolean,
    hasDigCutout: boolean,
    prepassFallback: GPURenderPipeline,
    prepassFarFallback: GPURenderPipeline,
  ): { near: GPURenderPipeline; far: GPURenderPipeline } {
    const fineCounts = this.#fineBucketCounts;
    const coarseCounts = this.#coarseBucketCounts;
    const farCoarseCounts = this.#farCoarseBucketCounts;
    const flagsArr = this.#bucketMetaFlags;
    let preFlags = 0;
    let nearCount = 0;
    for (let b = bucketOffset; b < bucketOffset + nearLimit; b++) {
      preFlags |= flagsArr[b] ?? 0;
      nearCount += (fineCounts[b] ?? 0) + (coarseCounts[b] ?? 0) + (farCoarseCounts[b] ?? 0);
    }
    let preFarFlags = 0;
    let farCount = 0;
    for (let b = bucketOffset + nearLimit; b < bucketOffset + BUCKET_COUNT; b++) {
      preFarFlags |= flagsArr[b] ?? 0;
      farCount += (fineCounts[b] ?? 0) + (coarseCounts[b] ?? 0) + (farCoarseCounts[b] ?? 0);
    }
    const nearPipe =
      nearCount > 0
        ? (() => {
            const preWater = (preFlags & TILE_LAYER_FLAG_WATER) !== 0;
            const preVertSup = this.#suppressFlatWaterBeforeM > 0 && preWater;
            // Prepass normals serve only half-res 1.5-4 m GTAO and < 45 m contact-shadow bias.
            // Without window/dig cutouts or rim-edge tiles the lean entry points drop unused varyings
            // (92 -> 60 B/vertex near, 44 -> 20 B/vertex far) with identical output (#5834, #6263).
            const preRim = (preFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0;
            const preLean = !hasCutout && !hasDigCutout && !preRim;
            const prepassKey =
              (hasCutout ? 2 : 0) |
              (preWater ? 32 : 0) |
              (preVertSup ? 64 : 0) |
              (hasDigCutout ? 128 : 0) |
              (preRim ? 256 : 0);
            return this.#resolveSpecializedPipeline(
              this.#specPrepass,
              this.#specPrepassPending,
              prepassKey,
              prepassFallback,
              preLean ? 'terrain.prepass.lean' : 'terrain.prepass',
              preLean ? 'fsPrepassLean' : 'fsPrepass',
              TERRAIN_PREPASS_TARGETS,
              preLean ? this.#prepassLeanVertexState : this.#prepassVertexState,
              TERRAIN_DEPTH_GREATER,
              preLean ? buildPrepassLeanSpecConstants : buildPrepassSpecConstants,
              buildPrepassVertSpecConstants,
            );
          })()
        : prepassFallback;
    const farPipe =
      farCount > 0
        ? (() => {
            const preFarWater = (preFarFlags & TILE_LAYER_FLAG_WATER) !== 0;
            const preFarVertSup = this.#suppressFlatWaterBeforeM > 0 && preFarWater;
            const preFarRim = (preFarFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0;
            const preFarLean = !hasCutout && !hasDigCutout && !preFarRim;
            const prepassFarKey =
              (hasCutout ? 1 : 0) |
              (preFarWater ? 2 : 0) |
              (preFarVertSup ? 4 : 0) |
              (hasDigCutout ? 8 : 0) |
              (preFarRim ? 16 : 0);
            return this.#resolveSpecializedPipeline(
              this.#specPrepassFar,
              this.#specPrepassFarPending,
              prepassFarKey,
              prepassFarFallback,
              preFarLean ? 'terrain.prepass.far.lean' : 'terrain.prepass.far',
              preFarLean ? 'fsPrepassFarLean' : 'fsPrepassFar',
              TERRAIN_PREPASS_TARGETS,
              preFarLean ? this.#prepassFarLeanVertexState : this.#prepassFarVertexState,
              TERRAIN_DEPTH_GREATER,
              preFarLean ? buildPrepassLeanSpecConstants : buildPrepassFarSpecConstants,
              buildPrepassFarVertSpecConstants,
            );
          })()
        : prepassFarFallback;
    return { near: nearPipe, far: farPipe };
  }

  encode(ctx: FrameContext): void {
    const device = this.#device;
    const pipeline = this.#pipeline;
    const cache = this.#cache;
    const instanceBuffer = this.#instanceBuffer;
    const vertexBuffer = this.#vertexBuffer;
    const indexBuffer = this.#indexBuffer;
    if (
      !ctx?.encoder ||
      !ctx?.colorView ||
      !ctx?.depthView ||
      !ctx?.ring ||
      !ctx?.view ||
      !ctx?.origin ||
      !ctx?.frameUniforms ||
      !device ||
      !pipeline ||
      !cache ||
      !instanceBuffer ||
      !vertexBuffer ||
      !indexBuffer
    ) {
      return;
    }

    const hifiCtx = ctx as HifiFrameContext;
    const seq = hifiCtx.frameSeq;
    const reusedPrepass =
      (seq !== undefined && this.#preparedFrameSeq === seq) ||
      (seq === undefined && this.#preparedFrameSeq === -2);
    this.#preparedFrameSeq = -1;
    const prepassSkipped =
      (seq !== undefined && this.#prepassSkippedSeq === seq) ||
      (seq === undefined && this.#prepassSkippedSeq === -2);
    this.#prepassSkippedSeq = -1;

    const t0 = performance.now();
    const hasDraws = reusedPrepass
      ? this.#preparedFineCount + this.#preparedCoarseCount + this.#preparedFarCoarseCount > 0
      : this.#prepareDraws(ctx, device, cache, instanceBuffer, t0);
    if (!hasDraws) {
      if (!reusedPrepass) this.#lastEncodeCpuMs = performance.now() - t0;
      return;
    }

    if (hifiCtx.prepassRan && !this.#pipelineEqual) {
      this.#ensurePrepassBaselines(this.#surfacesEnabled);
    }
    if (this.#surfacesEnabled) {
      this.#ensureSurfaceBaselines(this.#prepassRequested || !!hifiCtx.prepassRan);
    }
    const useEqual = !!hifiCtx.prepassRan && !prepassSkipped && this.#pipelineEqual !== null;
    const depthState = useEqual ? TERRAIN_DEPTH_EQUAL : TERRAIN_DEPTH_GREATER;
    const hasAo = (this.#ambient?.gtaoStrength ?? 0) > 0;
    const hasDetail = this.#detailEnabled;
    const hasSuppress = this.#suppressFlatWaterBeforeM > 0;
    const hasCutout = (this.#paramsData[10] ?? 0) > 0;
    const hasDigCutout = this.#digCutoutActiveCount > 0;
    const prov = this.#surfaces?.province;
    const hasStrata = prov ? prov.strataStepM > 0 && prov.strataStrength > 0 : true;
    const hasCanopy = prov ? (prov.canopyStrength ?? 0) > 0.001 : true;
    // Lean 2-slot sampler across terrain color buckets halves VGPR pressure on Apple Metal 3 (#4722).
    const max2 = true;
    const isLowQuality = this.#quality === 'low';
    const surfLowBit = isLowQuality ? 65536 : 0;
    const farLowBit = isLowQuality ? 2048 : 0;
    const m1LowBit = isLowQuality ? 256 : 0;

    let activePipeline: GPURenderPipeline;
    let useBucketPipes = false;
    const clip = this.#materialClipmapEnabled && this.#clipmap?.ready ? this.#clipmap : null;
    if (clip && this.#surfaces && this.#sampler) {
      clip.updateAndEncode(
        ctx,
        cache,
        this.#ringKey,
        this.#surfaces,
        this.#paramsData,
        this.#seasonLook,
        this.#surfacesEnabled,
        hasSuppress,
        this.#sampler,
        this.#camPos,
      );
      let clipFlags = 0;
      const clipCoarse = this.#clipBucketCounts;
      const clipMetaFlags = this.#clipBucketMetaFlags;
      for (let b = 0; b < BUCKET_COUNT; b++) {
        clipCoarse[b] = (this.#coarseBucketCounts[b] ?? 0) + (this.#farCoarseBucketCounts[b] ?? 0);
        const f = this.#bucketMetaFlags[b] ?? 0;
        clipFlags |= f;
        clipMetaFlags[b] = f & 0xff;
      }
      const clipCutout = hasCutout && (clipFlags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0;
      const flagsMask =
        (this.#surfacesEnabled ? 1 : 0) |
        (hasDetail ? 2 : 0) |
        (hasAo ? 4 : 0) |
        (hasSuppress ? 8 : 0) |
        (hasStrata ? 16 : 0) |
        (hasCanopy ? 32 : 0) |
        (clipCutout ? 64 : 0) |
        (hasDigCutout ? 128 : 0);
      const r = clip.resolveBuckets({
        useEqual,
        flagsMask,
        fineCounts: this.#fineBucketCounts,
        coarseCounts: clipCoarse,
        bucketMetaFlags: clipMetaFlags,
        colorBucketPipes: this.#colorBucketPipes,
      });
      activePipeline = r.activePipeline;
      useBucketPipes = r.useBucketPipes;
    } else if (this.#surfacesEnabled) {
      useBucketPipes = true;
      const surfFallback = useEqual
        ? (this.#pipelineSurfacesEqual ?? (this.#pipelineEqual as GPURenderPipeline))
        : (this.#pipelineSurfaces ?? pipeline);
      const farFallback = useEqual
        ? (this.#pipelineSurfacesFarEqual ?? surfFallback)
        : (this.#pipelineSurfacesFar ?? surfFallback);
      const equalSurfBit = useEqual ? 2048 : 0;
      const equalFarBit = useEqual ? 64 : 0;
      const strataBit = hasStrata ? 4 : 0;
      const canopyBit = hasCanopy ? 8 : 0;
      const max2Bit = max2 ? 512 : 0;
      const digCutoutSurfBit = hasDigCutout ? 8192 : 0;
      const farStrataBit = hasStrata ? 2 : 0;
      const farDigCutoutBit = hasDigCutout ? 256 : 0;
      activePipeline = this.#resolveSurfaceBucketRange(
        0,
        false,
        useEqual,
        depthState,
        surfFallback,
        farFallback,
        hasAo,
        hasSuppress,
        hasCanopy,
        isLowQuality,
        surfLowBit,
        farLowBit,
        equalSurfBit,
        equalFarBit,
        strataBit,
        canopyBit,
        max2Bit,
        digCutoutSurfBit,
        farStrataBit,
        farDigCutoutBit,
      );
      if (this.#hasWindowCutoutTiles) {
        this.#resolveSurfaceBucketRange(
          BUCKET_CUTOUT_OFFSET,
          true,
          useEqual,
          depthState,
          surfFallback,
          farFallback,
          hasAo,
          hasSuppress,
          hasCanopy,
          isLowQuality,
          surfLowBit,
          farLowBit,
          equalSurfBit,
          equalFarBit,
          strataBit,
          canopyBit,
          max2Bit,
          digCutoutSurfBit,
          farStrataBit,
          farDigCutoutBit,
        );
      }
    } else {
      const m1Fallback = useEqual ? (this.#pipelineEqual as GPURenderPipeline) : pipeline;
      const activeBucketCount = this.#hasWindowCutoutTiles ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
      let allFlags = 0;
      for (let b = 0; b < activeBucketCount; b++) {
        allFlags |= this.#bucketMetaFlags[b] ?? 0;
      }
      const m1Water = (allFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const m1Rim = (allFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0;
      const m1Cutout = (allFlags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0;
      const m1Key =
        (hasAo ? 1 : 0) |
        (hasDetail ? 2 : 0) |
        (hasSuppress ? 4 : 0) |
        (m1Cutout ? 8 : 0) |
        (useEqual ? 16 : 0) |
        (m1Water ? 32 : 0) |
        (hasDigCutout ? 64 : 0) |
        (m1Rim ? 128 : 0) |
        m1LowBit;
      activePipeline = this.#resolveSpecializedPipeline(
        this.#specM1,
        this.#specM1Pending,
        m1Key,
        m1Fallback,
        useEqual ? 'terrain.equal' : 'terrain',
        'fsM1',
        TERRAIN_COLOR_TARGETS,
        this.#vertexState,
        depthState,
        buildM1SpecConstants,
        buildM1VertSpecConstants,
      );
    }
    this.#color.view = ctx.colorView;
    const desc = useEqual ? this.#passDescEqual : this.#passDesc;
    if (useEqual) {
      this.#depthReadOnly.view = ctx.depthView;
    } else {
      this.#depth.view = ctx.depthView;
    }
    const targets = (ctx as HifiFrameContext).targets;
    try {
      const pass = ctx.encoder.beginRenderPass(desc);
      try {
        applySharedColorViewport(
          pass,
          targets?.internalWidth,
          targets?.internalHeight,
          ctx.width,
          ctx.height,
        );
        this.#drawGeometry(
          pass,
          activePipeline,
          vertexBuffer,
          indexBuffer,
          false,
          null,
          useBucketPipes ? this.#colorBucketPipes : null,
          clip?.sampleBindGroup ?? null,
        );
        this.#rimEdge.draw(pass, useEqual ? 'color-equal' : 'color');
      } finally {
        pass.end();
      }
    } finally {
      const none = undefined as unknown as GPUTextureView;
      this.#color.view = none;
      this.#depth.view = none;
      this.#depthReadOnly.view = none;
    }

    const elapsed = performance.now() - t0;
    this.#lastEncodeCpuMs = reusedPrepass ? this.#lastEncodeCpuMs + elapsed : elapsed;
  }

  #resolveSurfaceBucketRange(
    bucketOffset: number,
    hasCutout: boolean,
    useEqual: boolean,
    depthState: GPUDepthStencilState,
    surfFallback: GPURenderPipeline,
    farFallback: GPURenderPipeline,
    hasAo: boolean,
    hasSuppress: boolean,
    hasCanopy: boolean,
    isLowQuality: boolean,
    surfLowBit: number,
    farLowBit: number,
    equalSurfBit: number,
    equalFarBit: number,
    strataBit: number,
    canopyBit: number,
    max2Bit: number,
    digCutoutSurfBit: number,
    farStrataBit: number,
    farDigCutoutBit: number,
  ): GPURenderPipeline {
    const fineCounts = this.#fineBucketCounts;
    const coarseCounts = this.#coarseBucketCounts;
    const farCoarseCounts = this.#farCoarseBucketCounts;
    const flagsArr = this.#bucketMetaFlags;
    const bucketPipes = this.#colorBucketPipes;
    const cutoutSurfBit = hasCutout ? 1024 : 0;
    const farCutoutBit = hasCutout ? 32 : 0;
    const isBucketActive = (idx: number): boolean =>
      (fineCounts[idx] ?? 0) + (coarseCounts[idx] ?? 0) + (farCoarseCounts[idx] ?? 0) > 0;

    const nearFlatIdx = bucketOffset + BUCKET_PRE_NEAR_FLAT;
    const nearSteepIdx = bucketOffset + BUCKET_PRE_NEAR_STEEP;
    const nearFlatActive = isBucketActive(nearFlatIdx);
    const nearSteepActive = isBucketActive(nearSteepIdx);
    const flatNearFlags = flagsArr[nearFlatIdx] ?? 0;
    const steepNearFlags = flagsArr[nearSteepIdx] ?? 0;
    const nearFlags = flatNearFlags | steepNearFlags;
    const nearSup = hasSuppress && (nearFlags & TILE_LAYER_FLAG_WATER) !== 0;
    const nearSnow = (nearFlags & TILE_BAND_FLAG_SNOW) !== 0;
    const nearWet = (nearFlags & TILE_LAYER_FLAG_WET) !== 0;
    const nearCanopy = hasCanopy && (nearFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
    const nearBaseKey =
      (hasAo ? 1 : 0) |
      (nearSup ? 2 : 0) |
      strataBit |
      (nearCanopy ? canopyBit : 0) |
      (nearSnow ? 16 : 0) |
      (nearWet ? 32 : 0) |
      256 | // TER_HAS_FINE (< 164 m 3D)
      32768 | // TER_HAS_NEAR_SHADOW (< 164 m 3D; ring/mid >= 164 m use shadowAtFar)
      max2Bit |
      cutoutSurfBit |
      digCutoutSurfBit |
      equalSurfBit |
      surfLowBit;
    const flatNearWaterBit = (flatNearFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
    const steepNearWaterBit = (steepNearFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
    const nearFlatRim = (flatNearFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
    const nearSteepRim = (steepNearFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
    const nearFlatPipe = nearFlatActive
      ? this.#resolveSpecializedPipeline(
          this.#specSurf,
          this.#specSurfPending,
          nearBaseKey | flatNearWaterBit | nearFlatRim,
          surfFallback,
          useEqual ? 'terrain.surfaces.equal' : 'terrain.surfaces',
          'fs',
          TERRAIN_COLOR_TARGETS,
          this.#vertexState,
          depthState,
          buildSurfSpecConstants,
          buildSurfVertSpecConstants,
        )
      : surfFallback;
    const nearSteepPipe = nearSteepActive
      ? this.#resolveSpecializedPipeline(
          this.#specSurf,
          this.#specSurfPending,
          nearBaseKey | 64 | 128 | steepNearWaterBit | nearSteepRim, // TER_HAS_TRIPLANAR | TER_HAS_GEOLOGY
          surfFallback,
          useEqual ? 'terrain.surfaces.equal' : 'terrain.surfaces',
          'fs',
          TERRAIN_COLOR_TARGETS,
          this.#vertexState,
          depthState,
          buildSurfSpecConstants,
          buildSurfVertSpecConstants,
        )
      : surfFallback;
    bucketPipes[nearFlatIdx] = nearFlatPipe;
    bucketPipes[nearSteepIdx] = nearSteepPipe;

    const ringFlatIdx = bucketOffset + BUCKET_RING_NEAR_FLAT;
    const ringSteepIdx = bucketOffset + BUCKET_RING_NEAR_STEEP;
    const ringNearFlatActive = isBucketActive(ringFlatIdx);
    const ringNearSteepActive = isBucketActive(ringSteepIdx);
    if (ringNearFlatActive || ringNearSteepActive) {
      const ringFlatFlags = flagsArr[ringFlatIdx] ?? 0;
      const ringSteepFlags = flagsArr[ringSteepIdx] ?? 0;
      const ringFlags = ringFlatFlags | ringSteepFlags;
      const ringSup = hasSuppress && (ringFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const ringSnow = (ringFlags & TILE_BAND_FLAG_SNOW) !== 0;
      const ringWet = (ringFlags & TILE_LAYER_FLAG_WET) !== 0;
      const ringCanopy = hasCanopy && (ringFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
      const ringBaseKey =
        (hasAo ? 1 : 0) |
        (ringSup ? 2 : 0) |
        strataBit |
        (ringCanopy ? canopyBit : 0) |
        (ringSnow ? 16 : 0) |
        (ringWet ? 32 : 0) |
        max2Bit |
        cutoutSurfBit |
        digCutoutSurfBit |
        equalSurfBit |
        surfLowBit |
        (isLowQuality ? 131072 : 0); // keep smooth C1 slopes active on high quality (#6278)
      const ringFlatWaterBit = (ringFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const ringSteepWaterBit = (ringSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const ringFlatRim = (ringFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      const ringSteepRim = (ringSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      bucketPipes[ringFlatIdx] = ringNearFlatActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            ringBaseKey | ringFlatWaterBit | ringFlatRim,
            surfFallback,
            useEqual ? 'terrain.surfaces.ring.equal' : 'terrain.surfaces.ring',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
      bucketPipes[ringSteepIdx] = ringNearSteepActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            ringBaseKey | 128 | ringSteepWaterBit | ringSteepRim, // TER_HAS_GEOLOGY
            surfFallback,
            useEqual ? 'terrain.surfaces.ring.equal' : 'terrain.surfaces.ring',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
    } else {
      bucketPipes[ringFlatIdx] = surfFallback;
      bucketPipes[ringSteepIdx] = surfFallback;
    }

    const midFlatIdx = bucketOffset + BUCKET_MID_FLAT;
    const midSteepIdx = bucketOffset + BUCKET_MID_STEEP;
    const midFlatActive = isBucketActive(midFlatIdx);
    const midSteepActive = isBucketActive(midSteepIdx);
    if (midFlatActive || midSteepActive) {
      const midFlatFlags = flagsArr[midFlatIdx] ?? 0;
      const midSteepFlags = flagsArr[midSteepIdx] ?? 0;
      const midFlags = midFlatFlags | midSteepFlags;
      const midSup = hasSuppress && (midFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const midSnow = (midFlags & TILE_BAND_FLAG_SNOW) !== 0;
      const midWet = (midFlags & TILE_LAYER_FLAG_WET) !== 0;
      const midCanopy = hasCanopy && (midFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
      const midBaseKey =
        (midSup ? 2 : 0) |
        strataBit |
        (midCanopy ? canopyBit : 0) |
        (midSnow ? 16 : 0) |
        (midWet ? 32 : 0) |
        max2Bit |
        cutoutSurfBit |
        digCutoutSurfBit |
        equalSurfBit |
        surfLowBit |
        (isLowQuality ? 131072 : 0); // keep smooth C1 slopes active on high quality (#6278)
      const midFlatWaterBit = (midFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const midSteepWaterBit = (midSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 4096 : 0;
      const midFlatRim = (midFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      const midSteepRim = (midSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 16384 : 0;
      const midGeoBit = 128; // keep cliff geology continuous between ring (164..228 m) and far (>= 530 m) (#6278)
      bucketPipes[midFlatIdx] = midFlatActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            midBaseKey | midFlatWaterBit | midFlatRim,
            surfFallback,
            useEqual ? 'terrain.surfaces.mid.equal' : 'terrain.surfaces.mid',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
      bucketPipes[midSteepIdx] = midSteepActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurf,
            this.#specSurfPending,
            midBaseKey | midGeoBit | midSteepWaterBit | midSteepRim, // TER_HAS_GEOLOGY on high
            surfFallback,
            useEqual ? 'terrain.surfaces.mid.equal' : 'terrain.surfaces.mid',
            'fs',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfSpecConstants,
            buildSurfVertSpecConstants,
          )
        : surfFallback;
    } else {
      bucketPipes[midFlatIdx] = surfFallback;
      bucketPipes[midSteepIdx] = surfFallback;
    }

    const farFlatIdx = bucketOffset + BUCKET_FAR_FLAT;
    const farSteepIdx = bucketOffset + BUCKET_FAR_STEEP;
    const farFlatActive = isBucketActive(farFlatIdx);
    const farSteepActive = isBucketActive(farSteepIdx);
    if (farFlatActive || farSteepActive) {
      const farFlatFlags = flagsArr[farFlatIdx] ?? 0;
      const farSteepFlags = flagsArr[farSteepIdx] ?? 0;
      const farFlags = farFlatFlags | farSteepFlags;
      const farSup = hasSuppress && (farFlags & TILE_LAYER_FLAG_WATER) !== 0;
      const farSnow = (farFlags & TILE_BAND_FLAG_SNOW) !== 0;
      const farWet = (farFlags & TILE_LAYER_FLAG_WET) !== 0;
      const farCanopy = hasCanopy && (farFlags & TILE_LAYER_FLAG_CANOPY) !== 0;
      const farBaseKey =
        (farSup ? 1 : 0) |
        farStrataBit |
        (farCanopy ? 4 : 0) |
        (farSnow ? 8 : 0) |
        farCutoutBit |
        farDigCutoutBit |
        (farWet ? 512 : 0) |
        equalFarBit |
        farLowBit;
      const farFlatWaterBit = (farFlatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 128 : 0;
      const farSteepWaterBit = (farSteepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? 128 : 0;
      const farFlatRim = (farFlatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 1024 : 0;
      const farSteepRim = (farSteepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? 1024 : 0;
      bucketPipes[farFlatIdx] = farFlatActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurfFar,
            this.#specSurfFarPending,
            farBaseKey | farFlatWaterBit | farFlatRim,
            farFallback,
            useEqual ? 'terrain.surfaces.far.equal' : 'terrain.surfaces.far',
            'fsSurfacesFar',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfFarSpecConstants,
            buildSurfFarVertSpecConstants,
          )
        : farFallback;
      bucketPipes[farSteepIdx] = farSteepActive
        ? this.#resolveSpecializedPipeline(
            this.#specSurfFar,
            this.#specSurfFarPending,
            farBaseKey | 16 | farSteepWaterBit | farSteepRim, // TER_HAS_GEOLOGY
            farFallback,
            useEqual ? 'terrain.surfaces.far.equal' : 'terrain.surfaces.far',
            'fsSurfacesFar',
            TERRAIN_COLOR_TARGETS,
            this.#vertexState,
            depthState,
            buildSurfFarSpecConstants,
            buildSurfFarVertSpecConstants,
          )
        : farFallback;
    } else {
      bucketPipes[farFlatIdx] = farFallback;
      bucketPipes[farSteepIdx] = farFallback;
    }
    return nearFlatPipe;
  }

  #drawGeometry(
    pass: GPURenderPassEncoder,
    pipeline: GPURenderPipeline,
    vertexBuffer: GPUBuffer,
    indexBuffer: GPUBuffer,
    isPrepass = false,
    prepassFarPipeline: GPURenderPipeline | null = null,
    colorBucketPipes: (GPURenderPipeline | null)[] | null = null,
    clipSampleBindGroup: GPUBindGroup | null = null,
  ): void {
    const shadows = this.#shadows;
    const ambient = this.#ambient;
    const surfaces = this.#surfaces;
    if (!shadows || !ambient || !surfaces) return;
    shadows.flush();
    pass.setBindGroup(0, this.#bindGroup);
    pass.setBindGroup(1, shadows.bindGroup);
    // Prepass runs before AmbientPass and never samples ambientAt; bind the permanent fallback so
    // AmbientPass resizing/destroying history textures later in the same encoder never invalidates submit.
    pass.setBindGroup(
      AMBIENT_BIND_GROUP,
      isPrepass ? ambient.fallbackBindGroup : ambient.bindGroup,
    );
    pass.setBindGroup(
      3,
      !isPrepass && clipSampleBindGroup ? clipSampleBindGroup : surfaces.bindGroup,
    );
    pass.setVertexBuffer(0, vertexBuffer);

    const fineCount = this.#preparedFineCount;
    const coarseCount = this.#preparedCoarseCount;
    const farCoarseCount = this.#preparedFarCoarseCount;

    if (!isPrepass) {
      if (!colorBucketPipes) {
        pass.setPipeline(pipeline);
        if (fineCount > 0) {
          pass.setIndexBuffer(indexBuffer, 'uint16');
          pass.drawIndexed(this.#indexCount, fineCount, 0, 0, 0);
        }
        if (coarseCount > 0 && this.#coarseIndexBuffer) {
          pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
          pass.drawIndexed(this.#coarseIndexCount, coarseCount, 0, 0, fineCount);
        }
        if (farCoarseCount > 0 && this.#farCoarseIndexBuffer) {
          pass.setIndexBuffer(this.#farCoarseIndexBuffer, 'uint16');
          pass.drawIndexed(
            this.#farCoarseIndexCount,
            farCoarseCount,
            0,
            0,
            fineCount + coarseCount,
          );
        }
        return;
      }

      const bucketLimit = this.#hasWindowCutoutTiles ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
      let boundColor: GPURenderPipeline | null = null;
      const drawCoalesced = (counts: Uint16Array, idxCount: number, baseInst: number): void => {
        let off = baseInst;
        let b = 0;
        while (b < bucketLimit) {
          const cnt = counts[b] ?? 0;
          if (cnt === 0) {
            b++;
            continue;
          }
          const pipe = (colorBucketPipes[b] as GPURenderPipeline | null) ?? pipeline;
          let runCnt = cnt;
          let next = b + 1;
          while (next < bucketLimit) {
            const nextCnt = counts[next] ?? 0;
            if (
              nextCnt > 0 &&
              ((colorBucketPipes[next] as GPURenderPipeline | null) ?? pipeline) !== pipe
            ) {
              break;
            }
            runCnt += nextCnt;
            next++;
          }
          if (boundColor !== pipe) {
            pass.setPipeline(pipe);
            boundColor = pipe;
          }
          pass.drawIndexed(idxCount, runCnt, 0, 0, off);
          off += runCnt;
          b = next;
        }
      };

      if (fineCount > 0) {
        pass.setIndexBuffer(indexBuffer, 'uint16');
        drawCoalesced(this.#fineBucketCounts, this.#indexCount, 0);
      }
      if (coarseCount > 0 && this.#coarseIndexBuffer) {
        pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
        drawCoalesced(this.#coarseBucketCounts, this.#coarseIndexCount, fineCount);
      }
      if (farCoarseCount > 0 && this.#farCoarseIndexBuffer) {
        pass.setIndexBuffer(this.#farCoarseIndexBuffer, 'uint16');
        drawCoalesced(
          this.#farCoarseBucketCounts,
          this.#farCoarseIndexCount,
          fineCount + coarseCount,
        );
      }
      return;
    }

    const farPipeline = prepassFarPipeline ?? this.#prepassFarPipeline ?? pipeline;
    const hasCutoutTiles = this.#hasWindowCutoutTiles;
    const cutoutNearPipe = this.#prepassCutoutPipeline ?? pipeline;
    const cutoutFarPipe = this.#prepassFarCutoutPipeline ?? farPipeline;
    const nearLimit = this.#prepassNearBucketLimit;
    let boundPipeline: GPURenderPipeline | null = null;
    const bindPrepass = (next: GPURenderPipeline): void => {
      if (boundPipeline !== next) {
        pass.setPipeline(next);
        boundPipeline = next;
      }
    };
    const drawPrepassTier = (counts: Uint16Array, idxCount: number, baseInst: number): void => {
      let solidNear = 0;
      for (let b = 0; b < nearLimit; b++) solidNear += counts[b] ?? 0;
      let solidFar = 0;
      for (let b = nearLimit; b < BUCKET_COUNT; b++) solidFar += counts[b] ?? 0;
      let off = baseInst;
      if (solidNear > 0) {
        bindPrepass(pipeline);
        pass.drawIndexed(idxCount, solidNear, 0, 0, off);
        off += solidNear;
      }
      if (solidFar > 0) {
        bindPrepass(farPipeline);
        pass.drawIndexed(idxCount, solidFar, 0, 0, off);
        off += solidFar;
      }
      if (!hasCutoutTiles) return;
      let cutoutNear = 0;
      for (let b = BUCKET_CUTOUT_OFFSET; b < BUCKET_CUTOUT_OFFSET + nearLimit; b++) {
        cutoutNear += counts[b] ?? 0;
      }
      let cutoutFar = 0;
      for (let b = BUCKET_CUTOUT_OFFSET + nearLimit; b < TOTAL_BUCKET_COUNT; b++) {
        cutoutFar += counts[b] ?? 0;
      }
      if (cutoutNear > 0) {
        bindPrepass(cutoutNearPipe);
        pass.drawIndexed(idxCount, cutoutNear, 0, 0, off);
        off += cutoutNear;
      }
      if (cutoutFar > 0) {
        bindPrepass(cutoutFarPipe);
        pass.drawIndexed(idxCount, cutoutFar, 0, 0, off);
      }
    };

    if (fineCount > 0) {
      pass.setIndexBuffer(indexBuffer, 'uint16');
      drawPrepassTier(this.#fineBucketCounts, this.#indexCount, 0);
    }
    if (coarseCount > 0 && this.#coarseIndexBuffer) {
      pass.setIndexBuffer(this.#coarseIndexBuffer, 'uint16');
      drawPrepassTier(this.#coarseBucketCounts, this.#coarseIndexCount, fineCount);
    }
    if (farCoarseCount > 0 && this.#farCoarseIndexBuffer) {
      pass.setIndexBuffer(this.#farCoarseIndexBuffer, 'uint16');
      drawPrepassTier(
        this.#farCoarseBucketCounts,
        this.#farCoarseIndexCount,
        fineCount + coarseCount,
      );
    }
  }

  #prepareDraws(
    ctx: FrameContext,
    device: GPUDevice,
    cache: GpuTileCache,
    instanceBuffer: GPUBuffer,
    t0: number,
  ): boolean {
    this.#frame++;
    cache.flushRetired(ctx.encoder);
    this.#surfaces?.flushRetired();

    // React to quality changes without reallocating unless texture-array capacity changed.
    if (ctx.quality !== this.#quality) {
      this.#quality = ctx.quality;
      this.#paramsData[8] = detailLevelFor(ctx.quality, this.#detailEnabled);
      this.#surfaces?.setQuality(ctx.quality);
      const prevGen = cache.generation;
      cache.reconfigure(this.#resolveCacheConfig(device, ctx.quality));
      if (cache.generation !== prevGen && this.#preloadedTiles.size > 0) {
        for (const tile of this.#preloadedTiles.values()) {
          if (tile.ringKey && this.#ringKey && tile.ringKey !== this.#ringKey) continue;
          const slot = cache.pool.allocate(tile, this.#frame);
          if (slot) this.#uploadLayer(slot.layer, tile);
        }
      }
    }
    const surfaces = this.#surfaces;
    if (
      surfaces &&
      this.#surfacesEnabled &&
      this.#surfaceAutoStream &&
      (surfaces.state === 'idle' || surfaces.state === 'error') &&
      this.#surfaceStreamTier !== surfaces.tier
    ) {
      this.#surfaceStreamTier = surfaces.tier;
      void surfaces.startStreaming();
    }

    // Keep ring params synchronized if ring object changed.
    if (this.#ring !== ctx.ring) {
      this.setRing(ctx.ring);
    }

    this.#ensureBindGroup(device, ctx.frameUniforms, cache);

    const C = ctx.ring.circumferenceM;
    const v = ctx.view;
    if (
      !Number.isFinite(C) ||
      !(C > 0) ||
      !Number.isFinite(ctx.ring.widthM) ||
      !(ctx.ring.widthM > 0) ||
      !Number.isFinite(ctx.origin.absS) ||
      !Number.isFinite(ctx.origin.u) ||
      !Number.isFinite(v.ts0) ||
      !Number.isFinite(v.s) ||
      !Number.isFinite(v.u) ||
      !Number.isFinite(v.h) ||
      !Number.isFinite(v.yaw) ||
      !Number.isFinite(v.pitch) ||
      !Number.isFinite(v.fovRad)
    ) {
      this.#lastSelected = 0;
      this.#lastDrawn = 0;
      this.#hasWindowCutoutTiles = false;
      this.#preparedFineCount = 0;
      this.#preparedCoarseCount = 0;
      this.#preparedFarCoarseCount = 0;
      this.#fineBucketCounts.fill(0);
      this.#coarseBucketCounts.fill(0);
      this.#farCoarseBucketCounts.fill(0);
      this.#bucketMetaFlags.fill(0);
      return false;
    }

    // Copy camera view into reusable RingPos (zero allocation).
    const cam = this.#camPos;
    cam.ts0 = v.ts0;
    cam.s = v.s;
    cam.u = v.u;
    cam.h = v.h;

    this.#uploadDigCutouts(ctx, device, cam, C);
    this.#ensureRimEdge(device, ctx.ring.widthM, cam.u);
    this.#rimEdge.prepare(ctx);

    // Estimate ground elevation directly under the camera from the finest resident tile
    // so standing 2 m above a high mountain still selects level 0 underfoot.
    const refH = this.#sampleReferenceHeight(cam, C, cache);

    const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
    const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
    const sp = this.#selectParams;
    sp.ring = ctx.ring;
    sp.yaw = v.yaw;
    sp.pitch = v.pitch;
    sp.fovRad = v.fovRad;
    sp.aspect = safeW / safeH;
    sp.viewportHeight = safeH;
    sp.quality = ctx.quality;
    sp.refH = refH;
    sp.maxTiles = cache.capacity;

    const selectedCount = selectTilesInto(sp, this.#scratch);
    this.#lastSelected = selectedCount;

    const prefetchCount = this.#updateLookAhead(ctx, cam, cache, selectedCount);

    const draws = this.#streamer.update(
      this.#scratch.tiles,
      cache.pool,
      ctx.ring,
      this.#ringKey,
      this.#frame,
      t0,
      cache.budget.limitBytes,
      this.#uploadLayer,
      selectedCount,
      this.#lookAheadScratch.tiles,
      prefetchCount,
      this.#craftLookahead.active ? this.#craftBiasCtx : null,
    );

    const drawCount = Math.min(draws.length, MAX_DRAW_TILES);
    this.#lastDrawn = drawCount;
    if (drawCount === 0) {
      this.#hasWindowCutoutTiles = false;
      this.#preparedFineCount = 0;
      this.#preparedCoarseCount = 0;
      this.#preparedFarCoarseCount = 0;
      this.#fineBucketCounts.fill(0);
      this.#coarseBucketCounts.fill(0);
      this.#farCoarseBucketCounts.fill(0);
      this.#bucketMetaFlags.fill(0);
      return false;
    }

    // Update camera-relative rim limits in float64 on CPU so terrain.wgsl never adds/subtracts
    // large absolute camera u in float32 (preserves sub-mm precision even at u = 4e8 m).
    const bandPairs = terrainBandPairCount(ctx.ring);
    const bandPerM = bandPairs > 0 && C > 0 ? bandPairs / C : 0;
    const camNorm = bandPairs > 0 && C > 0 ? floorMod(cam.ts0 * TILE_BASE_M + cam.s, C) / C : 0;
    if (this.#paramsBuffer) {
      const halfW = ctx.ring.widthM * 0.5;
      this.#paramsData[0] = -halfW - ctx.view.u;
      this.#paramsData[1] = halfW - ctx.view.u;
      this.#paramsData[2] = ctx.ring.rimWallHeightM;
      this.#paramsData[3] = WATER_LEVEL_M;
      this.#paramsData[10] = bandPairs;
      this.#paramsData[11] = bandPerM;
      this.#flushParams(device);
    }

    // Sort front-to-back by distanceM (allocation-free once warm) and partition into fine
    // (65x65, level < coarseMinLevel), coarse (33x33, level < farCoarseMinLevel), and
    // farCoarse (17x17, level >= farCoarseMinLevel).
    const sorted = this.#sortedDraws;
    const nDraws = draws.length;
    for (let i = 0; i < nDraws; i++) {
      sorted[i] = draws[i] as ResolvedDrawTile;
    }
    for (let i = 1; i < nDraws; i++) {
      const cur = sorted[i] as ResolvedDrawTile;
      const curDist = cur.selected.distanceM;
      let j = i - 1;
      while (j >= 0 && (sorted[j] as ResolvedDrawTile).selected.distanceM > curDist) {
        sorted[j + 1] = sorted[j] as ResolvedDrawTile;
        j--;
      }
      sorted[j + 1] = cur;
    }
    const isCappedCylinder = ctx.ring.ends === 'caps';
    const rootLevelPre = maxTerrainLevelForCircumference(C);
    // Keep coarse/farCoarse mesh decimation relative to the camera's finest active LOD level so
    // ground-level GPU budgets stay unchanged (finestActiveLevel = 0) while high-altitude flight
    // preserves crisp 65x65 geometry directly beneath the camera instead of blocky 17x17 grids (#6278).
    let finestActiveLevel = drawCount > 0 ? rootLevelPre : 0;
    for (let i = 0; i < drawCount; i++) {
      const lv = (sorted[i] as ResolvedDrawTile).selected.key.level;
      if (lv < finestActiveLevel) finestActiveLevel = lv;
    }
    const baseCoarseMinLevel = isCappedCylinder
      ? 2
      : this.#quality === 'high'
        ? COARSE_MESH_MIN_LEVEL_HIGH
        : COARSE_MESH_MIN_LEVEL_LOW;
    const baseFarCoarseMinLevel = isCappedCylinder
      ? 3
      : this.#quality === 'high'
        ? FAR_COARSE_MESH_MIN_LEVEL_HIGH
        : FAR_COARSE_MESH_MIN_LEVEL_LOW;
    const altShift = finestActiveLevel >= 3 ? finestActiveLevel - 2 : 0;
    const coarseMinLevel = baseCoarseMinLevel + altShift;
    const farCoarseMinLevel = baseFarCoarseMinLevel + altShift;
    const surfacesFarMinSq =
      isCappedCylinder && this.#quality === 'low'
        ? PREPASS_NEAR_RADIUS_SQ
        : SURFACES_FAR_MIN_RADIUS_SQ;
    const fineBuckets = this.#fineBuckets;
    const coarseBuckets = this.#coarseBuckets;
    const farCoarseBuckets = this.#farCoarseBuckets;
    const fineCounts = this.#fineBucketCounts;
    const coarseCounts = this.#coarseBucketCounts;
    const farCoarseCounts = this.#farCoarseBucketCounts;
    const bucketFlags = this.#bucketMetaFlags;
    fineCounts.fill(0);
    coarseCounts.fill(0);
    farCoarseCounts.fill(0);
    bucketFlags.fill(0);
    const probePre = this.#probeKey;
    const snowLineM = this.#surfaces?.province.snowLineM ?? 420;
    const snowAltThresholdM = computeTerrainSnowAltitudeThresholdM(snowLineM, this.#seasonLook);
    const seasonLyingSnow = hasSeasonLyingSnow(this.#seasonLook);

    const invTwoR = 0.5 / Math.max(1000, ctx.ring.radiusM);
    const halfWidthM = ctx.ring.widthM * 0.5;
    const southRimRel = -halfWidthM - cam.u;
    const northRimRel = halfWidthM - cam.u;
    const useSeparateCutoutBuckets = !(this.#materialClipmapEnabled && this.#clipmap?.ready);
    let hasCutoutTiles = false;

    for (let i = 0; i < drawCount; i++) {
      const d = sorted[i] as ResolvedDrawTile;
      const sel = d.selected;
      const k = sel.key;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCam0 = deltaAlong(cam.ts0, cam.s, centerTs0, centerS, C) - edgeM * 0.5;
      const dsCam1 = dsCam0 + edgeM;
      const duCam0 = k.tu * edgeM - cam.u;
      const duCam1 = duCam0 + edgeM;
      let flags = cache.layerMetaFlags(d.residentLayer);
      if (bandPairs > 0) {
        const winClass = classifyOptionBWindowTile(dsCam0, dsCam1, bandPairs, camNorm, bandPerM);
        if (winClass === 2) continue;
        if (winClass === 1) {
          flags |= TILE_BAND_FLAG_WINDOW_CUTOUT;
          hasCutoutTiles = true;
        }
      }
      const minCamS = dsCam0 > 0 ? dsCam0 : Math.min(dsCam1, 0);
      const minCamU = duCam0 > 0 ? duCam0 : Math.min(duCam1, 0);
      const minDistSq = minCamS * minCamS + minCamU * minCamU;

      let maxH = cache.layerMaxH(d.residentLayer);
      if (
        d.residentLevel === k.level &&
        k.level < rootLevelPre &&
        sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
      ) {
        probePre.level = k.level + 1;
        probePre.ts = Math.floor(k.ts / 2);
        probePre.tu = Math.floor(k.tu / 2);
        const parentSlot = cache.pool.get(probePre, this.#ringKey);
        if (parentSlot) {
          flags |= cache.layerMetaFlags(parentSlot.layer);
          if (parentSlot.maxH > maxH) maxH = parentSlot.maxH;
        }
      }
      if (seasonLyingSnow || (flags & TILE_LAYER_FLAG_SNOW_MAT) !== 0 || maxH > snowAltThresholdM) {
        flags |= TILE_BAND_FLAG_SNOW;
      }
      if (duCam1 >= northRimRel - 1 || duCam0 <= southRimRel + 1) {
        flags |= TILE_BAND_FLAG_RIM_EDGE;
      }

      // Conservative 3D lower bound when the camera flies above a curved cylinder tile so elevated
      // views skip fine/triplanar/macro buckets once vertical clearance exceeds shader cutoffs (#4722).
      let dz = 0;
      if (Number.isFinite(maxH)) {
        const effMaxH =
          (flags & TILE_LAYER_FLAG_WATER) !== 0 ? Math.max(maxH, WATER_LEVEL_M) : maxH;
        const maxAbsS = Math.max(Math.abs(dsCam0), Math.abs(dsCam1));
        const sagittaM = maxAbsS * maxAbsS * invTwoR;
        if (cam.h > effMaxH + sagittaM) {
          dz = cam.h - (effMaxH + sagittaM);
        }
      }
      const minDist3DSq = minDistSq + dz * dz;

      let bucket: number;
      if (minDist3DSq < SURFACES_FINE_MAX_RADIUS_SQ) {
        bucket =
          (flags & TILE_LAYER_FLAG_SLOPE_20) !== 0 ? BUCKET_PRE_NEAR_STEEP : BUCKET_PRE_NEAR_FLAT;
      } else if (minDist3DSq < PREPASS_NEAR_RADIUS_SQ) {
        bucket =
          (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_RING_NEAR_STEEP : BUCKET_RING_NEAR_FLAT;
      } else if (minDist3DSq < surfacesFarMinSq) {
        bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_MID_STEEP : BUCKET_MID_FLAT;
      } else {
        bucket = (flags & TILE_LAYER_FLAG_SLOPE_28) !== 0 ? BUCKET_FAR_STEEP : BUCKET_FAR_FLAT;
      }
      if ((flags & TILE_BAND_FLAG_WINDOW_CUTOUT) !== 0 && useSeparateCutoutBuckets) {
        bucket += BUCKET_CUTOUT_OFFSET;
      }

      bucketFlags[bucket] = (bucketFlags[bucket] ?? 0) | flags;
      if (k.level >= farCoarseMinLevel) {
        const idx = farCoarseCounts[bucket] ?? 0;
        (farCoarseBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
        farCoarseCounts[bucket] = idx + 1;
      } else if (k.level >= coarseMinLevel) {
        const idx = coarseCounts[bucket] ?? 0;
        (coarseBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
        coarseCounts[bucket] = idx + 1;
      } else {
        const idx = fineCounts[bucket] ?? 0;
        (fineBuckets[bucket] as ResolvedDrawTile[])[idx] = d;
        fineCounts[bucket] = idx + 1;
      }
    }

    const separateCutout = hasCutoutTiles && useSeparateCutoutBuckets;
    const totalBuckets = separateCutout ? TOTAL_BUCKET_COUNT : BUCKET_COUNT;
    this.#hasWindowCutoutTiles = separateCutout;

    let writeIdx = 0;
    let fineCount = 0;
    for (let b = 0; b < totalBuckets; b++) {
      const cnt = fineCounts[b] ?? 0;
      const list = fineBuckets[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) {
        sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      }
      fineCount += cnt;
    }
    let coarseCount = 0;
    for (let b = 0; b < totalBuckets; b++) {
      const cnt = coarseCounts[b] ?? 0;
      const list = coarseBuckets[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) {
        sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      }
      coarseCount += cnt;
    }
    let farCoarseCount = 0;
    for (let b = 0; b < totalBuckets; b++) {
      const cnt = farCoarseCounts[b] ?? 0;
      const list = farCoarseBuckets[b] as ResolvedDrawTile[];
      for (let i = 0; i < cnt; i++) {
        sorted[writeIdx++] = list[i] as ResolvedDrawTile;
      }
      farCoarseCount += cnt;
    }
    const activeDrawCount = fineCount + coarseCount + farCoarseCount;
    this.#lastDrawn = activeDrawCount;
    if (activeDrawCount === 0) {
      this.#hasWindowCutoutTiles = false;
      this.#preparedFineCount = 0;
      this.#preparedCoarseCount = 0;
      this.#preparedFarCoarseCount = 0;
      return false;
    }
    const coarseEnd = fineCount + coarseCount;

    // Compute float64 tile corner offsets from the floating origin (exact wrap via tile center, zero alloc).
    const origX = floorMod(ctx.origin.absS, C);
    const origTs0 = Math.floor(origX / TILE_BASE_M);
    const origS = origX - origTs0 * TILE_BASE_M;
    const origU = ctx.origin.u;
    const f32 = this.#instanceF32;
    const u32 = this.#instanceU32;
    const probe = this.#probeKey;
    const keepParentWarm = cache.pool.size < Math.max(16, cache.capacity - 24);

    for (let i = 0; i < activeDrawCount; i++) {
      const isFarCoarseBatch = i >= coarseEnd;
      const isCoarseBatch = !isFarCoarseBatch && i >= fineCount;
      const d = sorted[i];
      if (!d) continue;
      const sel = d.selected;
      const k = sel.key;
      const edgeM = tileEdgeM(k.level);
      const scale0 = 1 << k.level;
      const tileTs0 = k.ts * scale0;
      const centerTs0 = k.level === 0 ? tileTs0 : tileTs0 + (scale0 >> 1);
      const centerS = k.level === 0 ? TILE_BASE_M * 0.5 : 0;
      const dsCenter = deltaAlong(origTs0, origS, centerTs0, centerS, C);
      const tileOriginS = dsCenter - edgeM * 0.5;
      const tileOriginU = k.tu * edgeM - origU;
      const skirtDepthM = Math.max(4, edgeM * 0.04);
      // Periodic 4096 m (64 level-0 tiles) origin anchor keeps procedural close-up detail
      // bit-exact across floating-origin rebases on great rings (9.6e11 m).
      const detailOriginS = floorMod(tileTs0, 64) * TILE_BASE_M;
      const detailOriginU = floorMod(k.tu * scale0, 64) * TILE_BASE_M;

      // Opportunistically pass the resident parent layer only when the tile reaches the morph zone.
      const isCoarseFlag = isFarCoarseBatch ? 0x04000000 : isCoarseBatch ? 0x40000000 : 0;
      const parentIsCoarseFlag =
        k.level + 1 >= farCoarseMinLevel
          ? 0x08000000
          : k.level + 1 >= coarseMinLevel
            ? 0x20000000
            : 0;
      const residentIsCoarseFlag =
        d.residentLevel >= farCoarseMinLevel
          ? 0x02000000
          : d.residentLevel >= coarseMinLevel
            ? 0x10000000
            : 0;
      let packedParent = (isCoarseFlag | parentIsCoarseFlag | residentIsCoarseFlag) >>> 0;
      const rootLevel = maxTerrainLevelForCircumference(C);
      if (
        d.residentLevel === k.level &&
        k.level < rootLevel &&
        sel.distanceM + edgeM * Math.SQRT2 >= sel.morphStart
      ) {
        probe.level = k.level + 1;
        probe.ts = Math.floor(k.ts / 2);
        probe.tu = Math.floor(k.tu / 2);
        const parentSlot = keepParentWarm
          ? cache.pool.touch(probe, this.#ringKey, this.#frame)
          : cache.pool.get(probe, this.#ringKey);
        if (parentSlot) {
          const subS = k.ts & 1;
          const subU = k.tu & 1;
          packedParent =
            (packedParent |
              0x80000000 |
              ((parentSlot.layer & 0x007fffff) << 2) |
              (subU << 1) |
              subS) >>>
            0;
        }
      }

      const o = i * TILE_INSTANCE_FLOATS;
      f32[o] = tileOriginS;
      f32[o + 1] = tileOriginU;
      f32[o + 2] = edgeM;
      f32[o + 3] = skirtDepthM;

      f32[o + 4] = d.uvOffsetS;
      f32[o + 5] = d.uvOffsetU;
      f32[o + 6] = d.uvScale;
      f32[o + 7] = detailOriginS;

      f32[o + 8] = sel.morphStart;
      f32[o + 9] = sel.morphEnd;
      f32[o + 10] = refH;
      f32[o + 11] = detailOriginU;

      u32[o + 12] = d.residentLayer >>> 0;
      u32[o + 13] = k.level >>> 0;
      u32[o + 14] = d.residentLevel >>> 0;
      u32[o + 15] = packedParent;
    }

    device.queue.writeBuffer(
      instanceBuffer,
      0,
      this.#instanceBufData,
      0,
      activeDrawCount * TILE_INSTANCE_BYTES,
    );
    this.#prepassNearBucketLimit =
      this.#quality === 'low' ? BUCKET_RING_NEAR_FLAT : BUCKET_MID_FLAT;
    this.#preparedFineCount = fineCount;
    this.#preparedCoarseCount = coarseCount;
    this.#preparedFarCoarseCount = farCoarseCount;
    return true;
  }

  destroy(): void {
    this.#hasWindowCutoutTiles = false;
    this.#prepassCutoutPipeline = null;
    this.#prepassFarCutoutPipeline = null;
    this.#initToken++;
    this.#streamer.reset();
    this.#resetVelocity();
    resetCraftLookaheadVector(this.#craftLookahead);
    this.#craftPrefetchSeen.clear();
    this.#tileSource = null;
    this.#clipmap?.destroy();
    this.#clipmap = null;
    this.#rimEdge.destroy();
    this.#rimEdgeInitStarted = false;
    this.#cache?.destroy();
    this.#preloadedTiles.clear();
    this.#smoothedRefH = null;
    this.#refHHadSlot = false;
    this.#cache = null;
    this.#vertexBuffer?.destroy();
    this.#vertexBuffer = null;
    this.#indexBuffer?.destroy();
    this.#indexBuffer = null;
    this.#coarseIndexBuffer?.destroy();
    this.#coarseIndexBuffer = null;
    this.#farCoarseIndexBuffer?.destroy();
    this.#farCoarseIndexBuffer = null;
    this.#instanceBuffer?.destroy();
    this.#instanceBuffer = null;
    this.#paramsBuffer?.destroy();
    this.#paramsBuffer = null;
    this.#digCutoutBuffer?.destroy();
    this.#digCutoutBuffer = null;
    this.#digCutouts.length = 0;
    this.#digCutoutWork.length = 0;
    this.#digCutoutActiveCount = 0;
    this.#digCutoutUploadedCount = 0;
    this.#hasUploadedDigCutout = false;
    this.#lastDigCutoutU32.fill(0);
    this.#sampler = null;
    this.#ring = null;
    this.#color.view = undefined as unknown as GPUTextureView;
    this.#depth.view = undefined as unknown as GPUTextureView;
    this.#depthReadOnly.view = undefined as unknown as GPUTextureView;
    this.#pipeline = null;
    this.#pipelineEqual = null;
    this.#pipelineSurfaces = null;
    this.#pipelineSurfacesEqual = null;
    this.#pipelineSurfacesFar = null;
    this.#pipelineSurfacesFarEqual = null;
    this.#prepassPipeline = null;
    this.#prepassFarPipeline = null;
    this.#useShaderF16 = false;
    this.#hasUploadedParams = false;
    this.#lastParamsUploadedBytes = 0;
    this.#shaderModule = null;
    this.#pipelineLayout = null;
    this.#vertexState = null;
    this.#prepassVertexState = null;
    this.#prepassFarVertexState = null;
    this.#prepassLeanVertexState = null;
    this.#prepassFarLeanVertexState = null;
    this.#specM1.clear();
    this.#specM1Pending.clear();
    this.#specSurf.clear();
    this.#specSurfPending.clear();
    this.#specSurfFar.clear();
    this.#specSurfFarPending.clear();
    this.#specPrepass.clear();
    this.#specPrepassPending.clear();
    this.#specPrepassFar.clear();
    this.#specPrepassFarPending.clear();
    this.#lazyBasePending.clear();
    this.#prepassRequested = false;
    this.#prepassSkippedSeq = -1;
    this.#pendingSpecPromises.clear();
    this.#resolveDestroyWaiter?.();
    this.#resolveDestroyWaiter = null;
    this.#destroyWaiter = null;
    this.#colorBucketPipes.fill(null);
    this.#fineBucketCounts.fill(0);
    this.#coarseBucketCounts.fill(0);
    this.#farCoarseBucketCounts.fill(0);
    this.#clipBucketCounts.fill(0);
    this.#clipBucketMetaFlags.fill(0);
    this.#bucketMetaFlags.fill(0);
    this.#preparedFrameSeq = -1;
    this.#preparedFineCount = 0;
    this.#preparedCoarseCount = 0;
    this.#preparedFarCoarseCount = 0;
    this.#bindGroupLayout = null;
    this.#bindGroup = null;
    this.#shadows?.release();
    this.#shadows = null;
    this.#ambient?.release();
    this.#ambient = null;
    this.#surfaces?.destroy();
    this.#surfaces = null;
    this.#surfaceStreamTier = null;
    this.#boundUniforms = null;
    this.#boundCacheGen = -1;
    this.#device = null;
  }

  #ensureRimEdge(device: GPUDevice, widthM: number, camU: number): void {
    if (this.#rimEdgeInitStarted || !this.#rimEdge.isVisibleAt(widthM, camU)) return;
    this.#rimEdgeInitStarted = true;
    // RimEdgeRenderer self-fences via its own #initToken; TerrainPass.destroy() invalidates it.
    const p: Promise<void> = this.#rimEdge.init(device).then(
      () => {
        this.#pendingSpecPromises.delete(p);
      },
      () => {
        this.#pendingSpecPromises.delete(p);
      },
    );
    this.#pendingSpecPromises.add(p);
  }

  #ensureBasePipeline(
    label: string,
    vertex: GPUVertexState | null,
    entryPoint: string,
    targets: GPUColorTargetState[],
    depthStencil: GPUDepthStencilState,
    assign: (pipe: GPURenderPipeline) => void,
  ): void {
    if (this.#lazyBasePending.has(label)) return;
    const device = this.#device;
    const module = this.#shaderModule;
    const layout = this.#pipelineLayout;
    if (!device || !module || !layout || !vertex) return;
    if (typeof device.createRenderPipelineAsync !== 'function') return;
    this.#lazyBasePending.add(label);
    const token = this.#initToken;
    const p: Promise<void> = device
      .createRenderPipelineAsync({
        label,
        layout,
        vertex,
        fragment: { module, entryPoint, targets },
        primitive: TERRAIN_PRIMITIVE_STATE,
        depthStencil,
      })
      .then(
        (compiled) => {
          this.#pendingSpecPromises.delete(p);
          if (token === this.#initToken) {
            this.#lazyBasePending.delete(label);
            assign(compiled);
          }
        },
        () => {
          this.#pendingSpecPromises.delete(p);
          // Keep label marked attempted (matching #resolveSpecializedPipeline) so a rejected
          // variant never retries compilation every frame.
        },
      );
    this.#pendingSpecPromises.add(p);
  }

  #ensureSurfaceBaselines(includeEqual: boolean): void {
    if (!this.#pipelineSurfaces) {
      this.#ensureBasePipeline(
        'terrain.surfaces',
        this.#vertexState,
        'fs',
        TERRAIN_COLOR_TARGETS,
        TERRAIN_DEPTH_GREATER,
        (p) => {
          this.#pipelineSurfaces = p;
        },
      );
    }
    if (!this.#pipelineSurfacesFar) {
      this.#ensureBasePipeline(
        'terrain.surfaces.far',
        this.#vertexState,
        'fsSurfacesFar',
        TERRAIN_COLOR_TARGETS,
        TERRAIN_DEPTH_GREATER,
        (p) => {
          this.#pipelineSurfacesFar = p;
        },
      );
    }
    if (!includeEqual) return;
    if (!this.#pipelineSurfacesEqual) {
      this.#ensureBasePipeline(
        'terrain.surfaces.equal',
        this.#vertexState,
        'fs',
        TERRAIN_COLOR_TARGETS,
        TERRAIN_DEPTH_EQUAL,
        (p) => {
          this.#pipelineSurfacesEqual = p;
        },
      );
    }
    if (!this.#pipelineSurfacesFarEqual) {
      this.#ensureBasePipeline(
        'terrain.surfaces.far.equal',
        this.#vertexState,
        'fsSurfacesFar',
        TERRAIN_COLOR_TARGETS,
        TERRAIN_DEPTH_EQUAL,
        (p) => {
          this.#pipelineSurfacesFarEqual = p;
        },
      );
    }
  }

  #ensurePrepassBaselines(includeSurfaces: boolean): void {
    this.#prepassRequested = true;
    if (!this.#prepassPipeline) {
      this.#ensureBasePipeline(
        'terrain.prepass',
        this.#prepassVertexState,
        'fsPrepass',
        TERRAIN_PREPASS_TARGETS,
        TERRAIN_DEPTH_GREATER,
        (p) => {
          this.#prepassPipeline = p;
        },
      );
    }
    if (!this.#prepassFarPipeline) {
      this.#ensureBasePipeline(
        'terrain.prepass.far',
        this.#prepassFarVertexState,
        'fsPrepassFar',
        TERRAIN_PREPASS_TARGETS,
        TERRAIN_DEPTH_GREATER,
        (p) => {
          this.#prepassFarPipeline = p;
        },
      );
    }
    if (!this.#pipelineEqual) {
      this.#ensureBasePipeline(
        'terrain.equal',
        this.#vertexState,
        'fsM1',
        TERRAIN_COLOR_TARGETS,
        TERRAIN_DEPTH_EQUAL,
        (p) => {
          this.#pipelineEqual = p;
        },
      );
    }
    if (includeSurfaces) this.#ensureSurfaceBaselines(true);
  }

  #resolveSpecializedPipeline(
    cache: Map<number, GPURenderPipeline>,
    pending: Set<number>,
    key: number,
    fallback: GPURenderPipeline,
    label: string,
    entryPoint: string,
    targets: GPUColorTargetState[],
    vertexState: GPUVertexState | null,
    depthStencil: GPUDepthStencilState,
    buildConstants: (k: number) => Record<string, number>,
    buildVertexConstants?: (k: number) => Record<string, number>,
  ): GPURenderPipeline {
    const cached = cache.get(key);
    if (cached) return cached;
    const device = this.#device;
    const module = this.#shaderModule;
    const layout = this.#pipelineLayout;
    if (
      !pending.has(key) &&
      device &&
      module &&
      layout &&
      vertexState &&
      typeof device.createRenderPipelineAsync === 'function'
    ) {
      pending.add(key);
      const token = this.#initToken;
      const vConstants = buildVertexConstants ? buildVertexConstants(key) : undefined;
      const compilePromise: Promise<void> = device
        .createRenderPipelineAsync({
          label,
          layout,
          vertex: vConstants ? { ...vertexState, constants: vConstants } : vertexState,
          fragment: {
            module,
            entryPoint,
            targets,
            constants: buildConstants(key),
          },
          primitive: TERRAIN_PRIMITIVE_STATE,
          depthStencil,
        })
        .then(
          (compiled) => {
            this.#pendingSpecPromises.delete(compilePromise);
            if (token === this.#initToken) {
              cache.set(key, compiled);
            }
          },
          () => {
            this.#pendingSpecPromises.delete(compilePromise);
            // Keep baseline pipeline if specialized async compilation fails.
          },
        );
      this.#pendingSpecPromises.add(compilePromise);
    }
    return fallback;
  }

  #initClipmap(token: number): Promise<void> {
    if (
      !this.#device ||
      !this.#bindGroupLayout ||
      !this.#shadows ||
      !this.#ambient ||
      !this.#surfaces ||
      !this.#vertexState
    ) {
      return Promise.resolve();
    }
    const adapter =
      this.#clipmap ?? new TerrainClipmapAdapter(this.#quality, this.#opts.clipmapBlocksPerFrame);
    this.#clipmap = adapter;
    const p = adapter
      .init({
        device: this.#device,
        quality: this.#quality,
        useShaderF16: this.#useShaderF16,
        terrainBindGroupLayout: this.#bindGroupLayout,
        shadowLayout: this.#shadows.layout,
        ambientLayout: this.#ambient.layout,
        surfaceUniformBuffer: this.#surfaces.uniformBuffer,
        vertexState: this.#vertexState,
        pendingSpecPromises: this.#pendingSpecPromises,
        isAlive: () => token === this.#initToken,
      })
      .finally(() => {
        this.#pendingSpecPromises.delete(p);
      });
    this.#pendingSpecPromises.add(p);
    return p;
  }

  #createTileSource(cache: GpuTileCache): TerrainTileSource {
    const pass = this;
    return {
      get ringKey(): RingKey {
        return pass.#ringKey;
      },
      get heightView(): GPUTextureView {
        return cache.heightView;
      },
      get slopeView(): GPUTextureView {
        return cache.slopeView;
      },
      get materialView(): GPUTextureView {
        return cache.materialView;
      },
      get generation(): number {
        return cache.generation;
      },
      get capacity(): number {
        return cache.capacity;
      },
      get residentTiles(): number {
        return pass.#cache === cache ? cache.pool.size : 0;
      },
      lookupSlot(key: TileKey, ringKey?: RingKey): Readonly<TileSlot> | null {
        if (pass.#cache !== cache) return null;
        return cache.pool.get(key, ringKey ?? pass.#ringKey);
      },
    };
  }

  #resolveCacheConfig(device: GPUDevice, quality: Quality): TerrainQualityConfig {
    const maxLayers = device.limits.maxTextureArrayLayers;
    const base = qualityTerrainConfig(quality, maxLayers);
    const ov = this.#opts.cacheConfig;
    const capacity =
      ov?.capacity !== undefined && Number.isFinite(ov.capacity) && ov.capacity >= 1
        ? Math.min(Math.floor(ov.capacity), maxLayers)
        : base.capacity;
    const uploadBytesPerFrame =
      ov?.uploadBytesPerFrame !== undefined &&
      Number.isFinite(ov.uploadBytesPerFrame) &&
      ov.uploadBytesPerFrame >= 0
        ? ov.uploadBytesPerFrame
        : base.uploadBytesPerFrame;
    return { capacity, uploadBytesPerFrame };
  }

  #uploadParams(ring: RingSpec): void {
    const halfW = ring.widthM * 0.5;
    const bandPairs = terrainBandPairCount(ring);
    const circ = ring.circumferenceM;
    this.#paramsData[0] = -halfW;
    this.#paramsData[1] = halfW;
    this.#paramsData[2] = ring.rimWallHeightM;
    this.#paramsData[3] = WATER_LEVEL_M;
    this.#paramsData[10] = bandPairs;
    this.#paramsData[11] =
      bandPairs > 0 && Number.isFinite(circ) && circ > 0 ? bandPairs / circ : 0;
    if (this.#device) {
      this.#flushParams(this.#device);
    }
  }

  #flushParams(device: GPUDevice): void {
    const paramsBuf = this.#paramsBuffer;
    if (!paramsBuf) {
      this.#lastParamsUploadedBytes = 0;
      return;
    }
    const cur = this.#paramsU32;
    const prev = this.#lastUploadedParamsU32;
    let changed = !this.#hasUploadedParams;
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
      this.#hasUploadedParams = true;
      this.#lastParamsUploadedBytes = TERRAIN_PARAMS_BYTES;
      device.queue.writeBuffer(paramsBuf, 0, this.#paramsData);
    } else {
      this.#lastParamsUploadedBytes = 0;
    }
  }

  #clearUploadedDigCutouts(device: GPUDevice, buf: GPUBuffer | null): void {
    this.#digCutoutActiveCount = 0;
    if (buf && (this.#digCutoutUploadedCount > 0 || !this.#hasUploadedDigCutout)) {
      this.#digCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
      this.#lastDigCutoutU32.fill(0, 0, DIG_CUTOUT_HEADER_FLOATS);
      this.#digCutoutUploadedCount = 0;
      this.#hasUploadedDigCutout = true;
      device.queue.writeBuffer(buf, 0, this.#digCutoutBufData, 0, DIG_CUTOUT_HEADER_FLOATS * 4);
    }
  }

  #uploadDigCutouts(ctx: FrameContext, device: GPUDevice, cam: RingPos, circ: number): void {
    const buf = this.#digCutoutBuffer;
    const rawList = this.#digCutouts;
    if (rawList.length === 0) {
      this.#clearUploadedDigCutouts(device, buf);
      return;
    }

    const provider = findDiggingCutoutProvider((ctx as HifiFrameContext).passes);
    const liveList = this.#liveDigCutouts;
    const useLive = provider !== null;
    const sourceCount = useLive ? provider.collectActiveCutouts(ctx, liveList) : rawList.length;
    if (sourceCount === 0) {
      this.#clearUploadedDigCutouts(device, buf);
      return;
    }

    const work = this.#digCutoutWork;
    let workCount = 0;
    for (let i = 0; i < sourceCount; i++) {
      let ts0: number;
      let s: number;
      let u: number;
      let h: number;
      let spanM: number;
      let hasBounds = false;
      let boundMinS = 0;
      let boundMaxS = 0;
      let boundMinU = 0;
      let boundMaxU = 0;
      let boundMinH = 0;
      if (useLive) {
        const item = liveList[i] as DiggingCutoutBoxInput;
        ts0 = item.ts0;
        s = item.s;
        u = item.u;
        h = item.h;
        spanM = item.spanM;
        hasBounds = item.hasBounds;
        if (hasBounds) {
          boundMinS = item.minS;
          boundMaxS = item.maxS;
          boundMinU = item.minU;
          boundMaxU = item.maxU;
          boundMinH = h + item.minH;
        }
      } else {
        const r = rawList[i] as InternalDigCutout;
        ts0 = r.ts0;
        s = r.s;
        u = r.u;
        h = r.h;
        spanM = r.spanM;
      }

      const posRef = this.#digPosScratch;
      posRef.ts0 = ts0;
      posRef.s = s;
      posRef.u = u;
      posRef.h = h;
      let ds = deltaPosS(cam, posRef, circ);
      if (!Number.isFinite(ds)) {
        ds = deltaAlong(cam.ts0, cam.s, ts0, s, circ);
      }
      const du = u - cam.u;
      if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(h)) continue;

      const halfShift = Math.min(0.5, spanM * 0.25);
      const baseS0 = ds - halfShift;
      const baseS1 = baseS0 + spanM;
      const baseU0 = du - halfShift;
      const baseU1 = baseU0 + spanM;
      const baseH0 = h - halfShift;
      const baseH1 = baseH0 + spanM;

      // Merge vertically contiguous chunks sharing the same horizontal (s, u, spanM) column into
      // a single 3D box while keeping vertically disjoint chunks distinct.
      let mergedIdx = -1;
      for (let j = 0; j < workCount; j++) {
        const w = work[j] as ActiveDigCutoutWork;
        if (
          Math.abs(w.baseS0 - baseS0) < 1e-3 &&
          Math.abs(w.baseU0 - baseU0) < 1e-3 &&
          Math.abs(w.spanM - spanM) < 1e-3 &&
          Math.max(w.baseH0, baseH0) <= Math.min(w.baseH1, baseH1) + DIG_CUTOUT_SEAM_EPS_M
        ) {
          if (baseH0 < w.baseH0) w.baseH0 = baseH0;
          if (baseH1 > w.baseH1) w.baseH1 = baseH1;
          if (w.hasBounds && hasBounds) {
            if (boundMinS < w.boundMinS) w.boundMinS = boundMinS;
            if (boundMaxS > w.boundMaxS) w.boundMaxS = boundMaxS;
            if (boundMinU < w.boundMinU) w.boundMinU = boundMinU;
            if (boundMaxU > w.boundMaxU) w.boundMaxU = boundMaxU;
            if (boundMinH < w.boundMinH) w.boundMinH = boundMinH;
          } else {
            w.hasBounds = false;
          }
          const cs = 0.5 * (w.baseS0 + w.baseS1);
          const cu = 0.5 * (w.baseU0 + w.baseU1);
          const ch = 0.5 * (w.baseH0 + w.baseH1) - cam.h;
          w.distSq = cs * cs + cu * cu + ch * ch;
          mergedIdx = j;
          break;
        }
      }
      if (mergedIdx >= 0) {
        // Collapse any second stack interval in the same column now bridged by the merged span.
        const w = work[mergedIdx] as ActiveDigCutoutWork;
        for (let k = workCount - 1; k >= 0; k--) {
          if (k === mergedIdx) continue;
          const other = work[k] as ActiveDigCutoutWork;
          if (
            Math.abs(other.baseS0 - w.baseS0) < 1e-3 &&
            Math.abs(other.baseU0 - w.baseU0) < 1e-3 &&
            Math.abs(other.spanM - w.spanM) < 1e-3 &&
            Math.max(w.baseH0, other.baseH0) <=
              Math.min(w.baseH1, other.baseH1) + DIG_CUTOUT_SEAM_EPS_M
          ) {
            if (other.baseH0 < w.baseH0) w.baseH0 = other.baseH0;
            if (other.baseH1 > w.baseH1) w.baseH1 = other.baseH1;
            if (w.hasBounds && other.hasBounds) {
              if (other.boundMinS < w.boundMinS) w.boundMinS = other.boundMinS;
              if (other.boundMaxS > w.boundMaxS) w.boundMaxS = other.boundMaxS;
              if (other.boundMinU < w.boundMinU) w.boundMinU = other.boundMinU;
              if (other.boundMaxU > w.boundMaxU) w.boundMaxU = other.boundMaxU;
              if (other.boundMinH < w.boundMinH) w.boundMinH = other.boundMinH;
            } else {
              w.hasBounds = false;
            }
            const cs = 0.5 * (w.baseS0 + w.baseS1);
            const cu = 0.5 * (w.baseU0 + w.baseU1);
            const ch = 0.5 * (w.baseH0 + w.baseH1) - cam.h;
            w.distSq = cs * cs + cu * cu + ch * ch;
            const last = work[workCount - 1] as ActiveDigCutoutWork;
            work[k] = last;
            work[workCount - 1] = other;
            if (mergedIdx === workCount - 1) mergedIdx = k;
            workCount -= 1;
          }
        }
        continue;
      }

      const cs = 0.5 * (baseS0 + baseS1);
      const cu = 0.5 * (baseU0 + baseU1);
      const ch = 0.5 * (baseH0 + baseH1) - cam.h;
      const distSq = cs * cs + cu * cu + ch * ch;
      let entry = work[workCount];
      if (!entry) {
        entry = {
          ds,
          du,
          spanM,
          baseS0,
          baseS1,
          baseU0,
          baseU1,
          baseH0,
          baseH1,
          hasBounds,
          boundMinS,
          boundMaxS,
          boundMinU,
          boundMaxU,
          boundMinH,
          distSq,
        };
        work[workCount] = entry;
      } else {
        entry.ds = ds;
        entry.du = du;
        entry.spanM = spanM;
        entry.baseS0 = baseS0;
        entry.baseS1 = baseS1;
        entry.baseU0 = baseU0;
        entry.baseU1 = baseU1;
        entry.baseH0 = baseH0;
        entry.baseH1 = baseH1;
        entry.hasBounds = hasBounds;
        entry.boundMinS = boundMinS;
        entry.boundMaxS = boundMaxS;
        entry.boundMinU = boundMinU;
        entry.boundMaxU = boundMaxU;
        entry.boundMinH = boundMinH;
        entry.distSq = distSq;
      }
      workCount++;
    }

    if (workCount > MAX_TERRAIN_DIG_CUTOUTS) {
      // Partial selection keeps the nearest MAX_TERRAIN_DIG_CUTOUTS boxes in O(N * K).
      for (let i = 0; i < MAX_TERRAIN_DIG_CUTOUTS; i++) {
        let bestIdx = i;
        let bestDist = (work[i] as ActiveDigCutoutWork).distSq;
        for (let j = i + 1; j < workCount; j++) {
          const d = (work[j] as ActiveDigCutoutWork).distSq;
          if (d < bestDist) {
            bestDist = d;
            bestIdx = j;
          }
        }
        if (bestIdx !== i) {
          const tmp = work[i] as ActiveDigCutoutWork;
          work[i] = work[bestIdx] as ActiveDigCutoutWork;
          work[bestIdx] = tmp;
        }
      }
      workCount = MAX_TERRAIN_DIG_CUTOUTS;
    }

    if (workCount === 0) {
      this.#clearUploadedDigCutouts(device, buf);
      return;
    }

    const f32 = this.#digCutoutF32;
    const u32 = this.#digCutoutU32;
    let allSMin = Number.POSITIVE_INFINITY;
    let allUMin = Number.POSITIVE_INFINITY;
    let allSMax = Number.NEGATIVE_INFINITY;
    let allUMax = Number.NEGATIVE_INFINITY;
    let allHMin = Number.POSITIVE_INFINITY;
    let allHMax = Number.NEGATIVE_INFINITY;
    let outCount = 0;

    for (let i = 0; i < workCount; i++) {
      const wi = work[i] as ActiveDigCutoutWork;
      let adjNegS = false;
      let adjPosS = false;
      let adjNegU = false;
      let adjPosU = false;
      let adjNegH = false;
      let adjPosH = false;
      for (let j = 0; j < workCount; j++) {
        if (j === i) continue;
        const wj = work[j] as ActiveDigCutoutWork;
        const hCovers =
          wj.baseH0 <= wi.baseH0 + DIG_CUTOUT_SEAM_EPS_M &&
          wj.baseH1 >= wi.baseH1 - DIG_CUTOUT_SEAM_EPS_M;
        const uCovers =
          wj.baseU0 <= wi.baseU0 + DIG_CUTOUT_SEAM_EPS_M &&
          wj.baseU1 >= wi.baseU1 - DIG_CUTOUT_SEAM_EPS_M;
        const sCovers =
          wj.baseS0 <= wi.baseS0 + DIG_CUTOUT_SEAM_EPS_M &&
          wj.baseS1 >= wi.baseS1 - DIG_CUTOUT_SEAM_EPS_M;
        if (uCovers && hCovers) {
          if (Math.abs(wj.baseS1 - wi.baseS0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegS = true;
          if (Math.abs(wj.baseS0 - wi.baseS1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosS = true;
        }
        if (sCovers && hCovers) {
          if (Math.abs(wj.baseU1 - wi.baseU0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegU = true;
          if (Math.abs(wj.baseU0 - wi.baseU1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosU = true;
        }
        if (sCovers && uCovers) {
          if (Math.abs(wj.baseH1 - wi.baseH0) <= DIG_CUTOUT_SEAM_EPS_M) adjNegH = true;
          if (Math.abs(wj.baseH0 - wi.baseH1) <= DIG_CUTOUT_SEAM_EPS_M) adjPosH = true;
        }
      }
      const inset = Math.min(DIG_CUTOUT_OUTER_INSET_M, wi.spanM * 0.125);
      let sMin = wi.baseS0 + (adjNegS ? 0 : inset);
      let sMax = wi.baseS1 - (adjPosS ? 0 : inset);
      let uMin = wi.baseU0 + (adjNegU ? 0 : inset);
      let uMax = wi.baseU1 - (adjPosU ? 0 : inset);
      let hMin = wi.baseH0 + (adjNegH ? 0 : inset);
      const hMax = wi.baseH1 - (adjPosH ? 0 : inset);

      if (wi.hasBounds) {
        if (!adjNegS) sMin = Math.max(sMin, wi.ds + wi.boundMinS + DIG_CUTOUT_BOUNDS_INSET_M);
        if (!adjPosS) sMax = Math.min(sMax, wi.ds + wi.boundMaxS - DIG_CUTOUT_BOUNDS_INSET_M);
        if (!adjNegU) uMin = Math.max(uMin, wi.du + wi.boundMinU + DIG_CUTOUT_BOUNDS_INSET_M);
        if (!adjPosU) uMax = Math.min(uMax, wi.du + wi.boundMaxU - DIG_CUTOUT_BOUNDS_INSET_M);
        if (!adjNegH) hMin = Math.max(hMin, wi.boundMinH + DIG_CUTOUT_BOUNDS_INSET_M);
      }

      if (!(sMax > sMin && uMax > uMin && hMax > hMin)) {
        continue;
      }

      const o = DIG_CUTOUT_HEADER_FLOATS + outCount * DIG_CUTOUT_BOX_FLOATS;
      f32[o] = sMin;
      f32[o + 1] = uMin;
      f32[o + 2] = sMax;
      f32[o + 3] = uMax;
      f32[o + 4] = hMin;
      f32[o + 5] = hMax;
      f32[o + 6] = 0;
      f32[o + 7] = 0;
      outCount += 1;

      if (sMin < allSMin) allSMin = sMin;
      if (uMin < allUMin) allUMin = uMin;
      if (sMax > allSMax) allSMax = sMax;
      if (uMax > allUMax) allUMax = uMax;
      if (hMin < allHMin) allHMin = hMin;
      if (hMax > allHMax) allHMax = hMax;
    }

    if (outCount === 0) {
      this.#clearUploadedDigCutouts(device, buf);
      return;
    }

    u32[0] = outCount >>> 0;
    u32[1] = 0;
    u32[2] = 0;
    u32[3] = 0;
    f32[4] = allSMin;
    f32[5] = allUMin;
    f32[6] = allSMax;
    f32[7] = allUMax;
    f32[8] = allHMin;
    f32[9] = allHMax;
    f32[10] = 0;
    f32[11] = 0;
    this.#digCutoutActiveCount = outCount;

    if (!buf) return;
    const wordCount = DIG_CUTOUT_HEADER_FLOATS + outCount * DIG_CUTOUT_BOX_FLOATS;
    const prev = this.#lastDigCutoutU32;
    let changed = !this.#hasUploadedDigCutout || this.#digCutoutUploadedCount !== outCount;
    if (!changed) {
      for (let i = 0; i < wordCount; i++) {
        if (u32[i] !== prev[i]) {
          changed = true;
          break;
        }
      }
    }
    if (changed) {
      prev.set(u32.subarray(0, wordCount));
      this.#digCutoutUploadedCount = outCount;
      this.#hasUploadedDigCutout = true;
      device.queue.writeBuffer(buf, 0, this.#digCutoutBufData, 0, wordCount * 4);
    }
  }

  /**
   * Derives conservative per-tile height bounds from resident tile / ancestor metadata.
   * Clamps rendered heights up to WATER_LEVEL_M so flattened open-water tiles are never
   * frustum-culled using raw negative seabed bounds.
   * Returns null when neither the tile nor any ancestor is resident so select.ts skips
   * height-based frustum rejection until true bounds are known.
   */
  #lookupTileHeightBounds(level: number, ts: number, tu: number): readonly [number, number] | null {
    const cache = this.#cache;
    if (!cache) return null;
    const pool = cache.pool;
    const ringKey = this.#ringKey;
    let curLevel = level;
    let curTs = ts;
    let curTu = tu;
    const rootLevel = this.#rootLevel;
    while (curLevel <= rootLevel) {
      if (pool.getKnownHeightBoundsByCoords(curLevel, curTs, curTu, ringKey, this.#boundsScratch)) {
        // Exact tile pads for skirts/morph variance so steep coastal/ridge tiles near frustum
        // edges are never falsely culled (#1055); coarser ancestor adds a margin for omitted octaves.
        const exactMargin = Math.max(32, Math.min(500, tileEdgeM(level) * 0.05));
        const margin =
          curLevel === level ? exactMargin : Math.min(2500, tileEdgeM(curLevel) * 0.05) + 128;
        this.#boundsScratch[0] =
          this.#suppressFlatWaterBeforeM > 0
            ? this.#boundsScratch[0] - margin
            : Math.max(WATER_LEVEL_M, this.#boundsScratch[0] - margin);
        const wM = this.#ring?.widthM ?? 0;
        const eM = tileEdgeM(level);
        if (wM > 0 && (tu * eM <= -0.5 * wM || (tu + 1) * eM >= 0.5 * wM)) {
          this.#boundsScratch[0] = Math.min(this.#boundsScratch[0], -computeRimSlabDepthM(wM));
        }
        this.#boundsScratch[1] = Math.max(WATER_LEVEL_M, this.#boundsScratch[1] + margin);
        return this.#boundsScratch;
      }
      curLevel++;
      curTs = Math.floor(curTs / 2);
      curTu = Math.floor(curTu / 2);
    }
    return null;
  }

  #lookupTileCurvatureM(level: number, ts: number, tu: number): number | null {
    const cache = this.#cache;
    if (!cache) return null;
    const pool = cache.pool;
    const ringKey = this.#ringKey;
    let curLevel = level;
    let curTs = ts;
    let curTu = tu;
    const rootLevel = this.#rootLevel;
    while (curLevel <= rootLevel) {
      const c = pool.getKnownCurvatureByCoords(curLevel, curTs, curTu, ringKey);
      if (c !== null) return c;
      curLevel++;
      curTs = Math.floor(curTs / 2);
      curTu = Math.floor(curTu / 2);
    }
    return null;
  }

  #ensureBindGroup(device: GPUDevice, frameUniforms: GPUBuffer, cache: GpuTileCache): void {
    if (
      this.#bindGroup &&
      this.#boundUniforms === frameUniforms &&
      this.#boundCacheGen === cache.generation
    ) {
      return;
    }
    if (
      !this.#bindGroupLayout ||
      !this.#paramsBuffer ||
      !this.#digCutoutBuffer ||
      !this.#instanceBuffer ||
      !this.#sampler
    ) {
      return;
    }
    this.#bindGroup = device.createBindGroup({
      label: 'terrain',
      layout: this.#bindGroupLayout,
      entries: [
        { binding: 0, resource: { buffer: frameUniforms } },
        { binding: 1, resource: { buffer: this.#paramsBuffer } },
        { binding: 2, resource: { buffer: this.#instanceBuffer } },
        { binding: 3, resource: cache.heightView },
        { binding: 4, resource: cache.slopeView },
        { binding: 5, resource: cache.materialView },
        { binding: 6, resource: this.#sampler },
        { binding: 7, resource: { buffer: this.#digCutoutBuffer } },
      ],
    });
    this.#boundUniforms = frameUniforms;
    this.#boundCacheGen = cache.generation;
  }

  #resetVelocity(): void {
    this.#hasPrevCam = false;
    this.#prevCamTimeS = 0;
    this.#velS = 0;
    this.#velU = 0;
    this.#velH = 0;
    this.#velSpeedMps = 0;
    this.#coherentVelFrames = 0;
  }

  #emitCraftLookahead(
    ctx: FrameContext,
    cam: RingPos,
    cache: GpuTileCache,
    selectedCount: number,
    outCount: number,
  ): number {
    if (!this.#craftLookahead.active || cache.capacity <= selectedCount) {
      return outCount;
    }
    const out = this.#lookAheadScratch.tiles;
    const room = Math.min(
      CRAFT_LOOKAHEAD_MAX_TILES,
      out.length - outCount,
      cache.capacity - selectedCount - outCount,
    );
    if (room <= 0) return outCount;
    const planned = planCraftPrefetchTilesInto(
      cam,
      this.#craftLookahead,
      ctx.ring,
      this.#craftPrefetchSlots,
      room,
      this.#craftPrefetchSeen,
    );
    for (let i = 0; i < planned; i++) {
      const pSlot = this.#craftPrefetchSlots[i] as CraftPrefetchSlot;
      const slot = out[outCount] as SelectedTile;
      slot.key.level = pSlot.level;
      slot.key.ts = pSlot.ts;
      slot.key.tu = pSlot.tu;
      slot.distanceM = Math.max(10, pSlot.forwardM);
      slot.screenPx = 400;
      slot.viewDot = 1;
      outCount++;
    }
    return outCount;
  }

  /**
   * Tracks floating-origin camera velocity in float64 across frames (rejecting teleports)
   * and populates zero-alloc look-ahead prefetch tiles when `speed > 50 m/s`:
   * 1) surrounding MAX_TILE_LEVEL horizon roots so rapid camera whips never uncover missing roots,
   * 2) children (`level - 1`) of the closest forward-corridor tiles expected to split within 2-4 s.
   * When `?flags=craft` is active and flying >= 25 m/s (#1101), also appends bounded craft
   * corridor prefetch tiles along the craft velocity vector.
   */
  #updateLookAhead(
    ctx: FrameContext,
    cam: RingPos,
    cache: GpuTileCache,
    selectedCount: number,
  ): number {
    computeCraftLookaheadInto(
      this.#craftTelemetry,
      ctx.ring,
      this.#craftLookaheadEnabled,
      this.#craftLookahead,
    );
    if (
      !Number.isFinite(cam.ts0) ||
      !Number.isFinite(cam.s) ||
      !Number.isFinite(cam.u) ||
      !Number.isFinite(cam.h)
    ) {
      this.#resetVelocity();
      return 0;
    }
    const timeS = Number.isFinite(ctx.timeS) ? ctx.timeS : this.#prevCamTimeS;
    const prev = this.#prevCamPos;
    if (!this.#hasPrevCam) {
      prev.ts0 = cam.ts0;
      prev.s = cam.s;
      prev.u = cam.u;
      prev.h = cam.h;
      this.#prevCamTimeS = Number.isFinite(ctx.timeS) ? ctx.timeS : 0;
      this.#hasPrevCam = true;
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, 0);
    }

    const simDt = timeS - this.#prevCamTimeS;
    const hifiDt = (ctx as HifiFrameContext).dtS;
    const dt =
      simDt > 1e-4 && simDt <= 1.0
        ? simDt
        : Math.abs(simDt) < 1e-9 &&
            hifiDt !== undefined &&
            Number.isFinite(hifiDt) &&
            hifiDt > 1e-4 &&
            hifiDt <= 1.0
          ? hifiDt
          : 0;
    const ds = deltaAlong(prev.ts0, prev.s, cam.ts0, cam.s, ctx.ring.circumferenceM);
    const du = cam.u - prev.u;
    const dh = cam.h - prev.h;
    prev.ts0 = cam.ts0;
    prev.s = cam.s;
    prev.u = cam.u;
    prev.h = cam.h;
    this.#prevCamTimeS = timeS;

    const stepDist = Math.hypot(ds, du, dh);
    if (
      dt <= 0 ||
      !Number.isFinite(stepDist) ||
      stepDist > TELEPORT_JUMP_M ||
      stepDist / dt > TELEPORT_SPEED_MPS
    ) {
      this.#velS = 0;
      this.#velU = 0;
      this.#velH = 0;
      this.#velSpeedMps = 0;
      this.#coherentVelFrames = 0;
      return 0;
    }

    if (stepDist < 1e-4) {
      this.#velS = 0;
      this.#velU = 0;
      this.#velH = 0;
      this.#velSpeedMps = 0;
      this.#coherentVelFrames = 0;
      return 0;
    }

    const instVs = ds / dt;
    const instVu = du / dt;
    const instVh = dh / dt;
    if (this.#coherentVelFrames === 0) {
      this.#velS = instVs;
      this.#velU = instVu;
      this.#velH = instVh;
      this.#coherentVelFrames = 1;
    } else {
      const prevSpeed = Math.max(1e-6, this.#velSpeedMps);
      const instSpeed = Math.max(1e-6, stepDist / dt);
      const cosDir =
        (this.#velS * instVs + this.#velU * instVu + this.#velH * instVh) / (prevSpeed * instSpeed);
      if (cosDir < 0.2) {
        this.#velS = instVs;
        this.#velU = instVu;
        this.#velH = instVh;
        this.#coherentVelFrames = 1;
      } else {
        const alpha = 0.5;
        this.#velS += (instVs - this.#velS) * alpha;
        this.#velU += (instVu - this.#velU) * alpha;
        this.#velH += (instVh - this.#velH) * alpha;
        this.#coherentVelFrames++;
      }
    }

    const speed = Math.hypot(this.#velS, this.#velU, this.#velH);
    this.#velSpeedMps = speed;
    if (speed <= LOOKAHEAD_MIN_SPEED_MPS || this.#coherentVelFrames < 2) {
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, 0);
    }
    if (cache.capacity <= selectedCount) {
      return 0;
    }

    const out = this.#lookAheadScratch.tiles;
    let outCount = 0;
    const emit = (
      level: number,
      ts: number,
      tu: number,
      distanceM: number,
      screenPx: number,
      viewDot: number,
    ): void => {
      if (outCount >= out.length) return;
      const slot = out[outCount] as SelectedTile;
      slot.key.level = level;
      slot.key.ts = ts;
      slot.key.tu = tu;
      slot.distanceM = distanceM;
      slot.screenPx = screenPx;
      slot.viewDot = viewDot;
      outCount++;
    };

    // 1. Pre-seed surrounding root-level tiles so rapid 90/180-deg whips never show holes.
    const C = ctx.ring.circumferenceM;
    const halfW = ctx.ring.widthM * 0.5;
    const rootLevel = maxTerrainLevelForCircumference(C);
    const rootEdge = tileEdgeM(rootLevel);
    const nRootAround = tilesAround(rootLevel, C);
    const camRootTs = wrapTs(
      Math.floor((cam.ts0 + Math.floor(cam.s / TILE_BASE_M)) / (1 << rootLevel)),
      rootLevel,
      C,
    );
    const camRootTu = Math.floor(cam.u / rootEdge);
    const minRimTu = Math.floor(-halfW / rootEdge);
    const maxRimTu = Math.ceil(halfW / rootEdge) - 1;
    const spanTuStart = Math.max(minRimTu, camRootTu - 2);
    const spanTuEnd = Math.min(maxRimTu, camRootTu + 2);
    const spanTs = Math.min(2, Math.floor((nRootAround - 1) * 0.5));
    for (let dts = -spanTs; dts <= spanTs; dts++) {
      const rts = wrapTs(camRootTs + dts, rootLevel, C);
      for (let rtu = spanTuStart; rtu <= spanTuEnd; rtu++) {
        emit(rootLevel, rts, rtu, 1 + Math.abs(dts) * 100, 1_000, 1);
      }
    }

    // 2. Pick the closest forward-corridor parent tiles expected to split within 2-4 s.
    const horizSpeed = Math.hypot(this.#velS, this.#velU);
    if (horizSpeed <= 1e-3) {
      return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, outCount);
    }
    const hDirS = this.#velS / horizSpeed;
    const hDirU = this.#velU / horizSpeed;
    const aheadHorizonM = speed * LOOKAHEAD_HORIZON_S;
    const parents = this.#imminentParents;
    const parentDists = this.#imminentDists;
    let pCount = 0;
    for (let i = 0; i < LOOKAHEAD_MAX_PARENTS; i++) {
      parents[i] = null;
      parentDists[i] = Number.POSITIVE_INFINITY;
    }

    const selTiles = this.#scratch.tiles;
    for (let i = 0; i < selectedCount; i++) {
      const sel = selTiles[i] as SelectedTile;
      const lvl = sel.key.level;
      if (lvl <= 0 || sel.distanceM > aheadHorizonM + tileEdgeM(lvl)) continue;
      if (Math.max(1, sel.distanceM - aheadHorizonM) > sel.morphEnd * 0.5) continue;

      const edgeM = tileEdgeM(lvl);
      const scale0 = 1 << lvl;
      const centerTs0 = sel.key.ts * scale0 + (scale0 >> 1);
      const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, 0, C);
      const duCenter = (sel.key.tu + 0.5) * edgeM - cam.u;
      const fwdDist = dsCenter * hDirS + duCenter * hDirU;
      if (fwdDist <= -edgeM * 0.5 || fwdDist > aheadHorizonM + edgeM) continue;
      const latDist = Math.abs(-dsCenter * hDirU + duCenter * hDirS);
      if (latDist > Math.max(edgeM, speed * 1.5)) continue;

      const scoreDist = Math.max(1, sel.distanceM);
      if (pCount < LOOKAHEAD_MAX_PARENTS || scoreDist < (parentDists[pCount - 1] ?? 0)) {
        let pos = pCount < LOOKAHEAD_MAX_PARENTS ? pCount++ : LOOKAHEAD_MAX_PARENTS - 1;
        while (pos > 0 && scoreDist < (parentDists[pos - 1] as number)) {
          parents[pos] = parents[pos - 1] ?? null;
          parentDists[pos] = parentDists[pos - 1] as number;
          pos--;
        }
        parents[pos] = sel;
        parentDists[pos] = scoreDist;
      }
    }

    const childCountLimit = Math.max(0, cache.capacity - selectedCount - outCount);
    let childrenEmitted = 0;
    for (let i = 0; i < pCount && childrenEmitted + 4 <= childCountLimit; i++) {
      const p = parents[i];
      if (!p) continue;
      const childLevel = p.key.level - 1;
      const childEdge = tileEdgeM(childLevel);
      const nAroundChild = tilesAround(childLevel, C);
      const ctsBase = p.key.ts * 2;
      const ctuBase = p.key.tu * 2;
      const childDist = Math.max(10, p.distanceM - speed * 2.5);
      for (let dts = 0; dts <= 1; dts++) {
        const cts = floorMod(ctsBase + dts, nAroundChild);
        for (let dtu = 0; dtu <= 1; dtu++) {
          const ctu = ctuBase + dtu;
          const cu0 = ctu * childEdge;
          if (cu0 + childEdge <= -halfW || cu0 >= halfW) continue;
          emit(childLevel, cts, ctu, childDist, p.screenPx, p.viewDot ?? 1);
          childrenEmitted++;
        }
      }
    }

    return this.#emitCraftLookahead(ctx, cam, cache, selectedCount, outCount);
  }

  #sampleReferenceHeight(cam: RingPos, circumferenceM: number, cache: GpuTileCache): number {
    const carry = Math.floor(cam.s / TILE_BASE_M);
    const baseTs0 = cam.ts0 + carry;
    const probe = this.#probeKey;
    const rootLevel = maxTerrainLevelForCircumference(circumferenceM);
    let rawRefH = 0;
    let foundSlot = false;
    for (let level = 0; level <= rootLevel; level++) {
      const edge = tileEdgeM(level);
      probe.level = level;
      probe.ts = wrapTs(Math.floor(baseTs0 / (1 << level)), level, circumferenceM);
      probe.tu = Math.floor(cam.u / edge);
      const slot = cache.pool.get(probe, this.#ringKey);
      if (slot) {
        rawRefH = Math.min(cam.h, Math.max(WATER_LEVEL_M, slot.centerH));
        foundSlot = true;
        break;
      }
    }
    const jumped =
      this.#smoothedRefH === null ||
      (!this.#refHHadSlot && foundSlot) ||
      this.#refHRingKey !== this.#ringKey ||
      Math.abs(deltaAlong(this.#refHLastTs0, this.#refHLastS, cam.ts0, cam.s, circumferenceM)) >
        500 ||
      Math.abs(cam.u - this.#refHLastU) > 500 ||
      Math.abs(cam.h - this.#refHLastH) > 500;
    this.#refHHadSlot = foundSlot;
    this.#refHRingKey = this.#ringKey;
    this.#refHLastTs0 = cam.ts0;
    this.#refHLastS = cam.s;
    this.#refHLastU = cam.u;
    this.#refHLastH = cam.h;
    if (jumped) {
      this.#smoothedRefH = rawRefH;
    } else {
      const cur = this.#smoothedRefH as number;
      this.#smoothedRefH = Math.min(cam.h, cur + (rawRefH - cur) * 0.18);
    }
    return this.#smoothedRefH;
  }
}

const factory: RenderPassFactory = () => new TerrainPass();
export default factory;
