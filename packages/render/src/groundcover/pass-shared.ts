// Shared GPU constants, public option/stat interfaces, and GPU handles for `GroundCoverPass`.
import type { GroundcoverSpecies } from '@arcward/content';
import type { Quality, RingKey } from '@arcward/core';
import type { AmbientResources } from '../ambient/resources.ts';
import type { ShadowResources } from '../shadows/resources.ts';
import type { TerrainMaterialColor } from '../terrain/materials.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import type { RockPipelineBundle } from './mesh.ts';
import { SPECIES_BLOCK_FLOATS } from './species.ts';
import type { GroundCoverTerrainSource } from './terrain-source.ts';

export const GPU_STAGE_VERTEX = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.VERTEX : 1;
export const GPU_STAGE_FRAGMENT =
  typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.FRAGMENT : 2;
export const GPU_STAGE_COMPUTE = typeof GPUShaderStage !== 'undefined' ? GPUShaderStage.COMPUTE : 4;
export const GPU_BUF_MAP_READ =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.MAP_READ : 0x0001;
export const GPU_BUF_COPY_SRC =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_SRC : 0x0004;
export const GPU_BUF_COPY_DST =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.COPY_DST : 0x0008;
export const GPU_BUF_INDEX = typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDEX : 0x0010;
export const GPU_BUF_VERTEX =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.VERTEX : 0x0020;
export const GPU_BUF_UNIFORM =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.UNIFORM : 0x0040;
export const GPU_BUF_STORAGE =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.STORAGE : 0x0080;
export const GPU_BUF_INDIRECT =
  typeof GPUBufferUsage !== 'undefined' ? GPUBufferUsage.INDIRECT : 0x0100;
export const GPU_MAP_READ = typeof GPUMapMode !== 'undefined' ? GPUMapMode.READ : 1;

/** Max surviving clump instances compacted per frame (`65,536 * 48 B = 3.0 MB`). */
export const MAX_CLUMP_INSTANCES = 65_536;
export const CLUMP_INSTANCE_BYTES = 48;
export const ROCK_INSTANCE_BYTES = 48;
export const INDIRECT_ARGS_BYTES = 20;

export const PARAMS_OFF_GRID_INFO = 0;
export const PARAMS_OFF_GRID_CELL_INFO = 4;
export const PARAMS_OFF_GRID_DIMS = 8;
export const PARAMS_OFF_WORLD = 12;
export const PARAMS_OFF_CAM_FWD = 16;
export const PARAMS_OFF_TILES = 20;
export const PARAMS_OFF_MATERIALS = PARAMS_OFF_TILES + 25 * 4; // 120 (5x5 tile window)
export const PARAMS_OFF_MAT_META = PARAMS_OFF_MATERIALS + 32; // 152
export const PARAMS_OFF_SPECIES = PARAMS_OFF_MAT_META + 4; // 156
export const PARAMS_OFF_WIND = PARAMS_OFF_SPECIES + SPECIES_BLOCK_FLOATS; // 316
export const PARAMS_OFF_PREV_WIND = PARAMS_OFF_WIND + 4; // 320
export const PARAMS_OFF_WIND_ORIGIN = PARAMS_OFF_PREV_WIND + 4; // 324
export const PARAMS_OFF_ONEILL_WINDOW = PARAMS_OFF_WIND_ORIGIN + 4; // 328
export const PARAMS_OFF_HIZ_CONFIG = PARAMS_OFF_ONEILL_WINDOW + 4; // 332
const PARAMS_FLOATS = PARAMS_OFF_HIZ_CONFIG + 4; // 336
export const PARAMS_BYTES = PARAMS_FLOATS * 4; // 1344
export const WATER_LEVEL_M = 0;

export interface GroundCoverPassOptions {
  /** Shared terrain texture/lookup source (from TerrainPass via #309 once wired). */
  terrainSource?: GroundCoverTerrainSource | null;
  /** Worldgen pool for compact local tile fallback when `terrainSource` is not provided. */
  pool?: TileJobClient | null;
  /** Explicit ringKey override matching TerrainPass when needed. */
  ringKey?: RingKey;
  /** Optional province style id to scope content groundcover species. */
  provinceStyleId?: string;
  /** Optional custom groundcover species list. */
  species?: readonly GroundcoverSpecies[];
  /** Terrain material palette override (must match terrain textures). */
  materials?: readonly TerrainMaterialColor[];
  /** Initial quality (default 'low'). */
  initialQuality?: Quality;
  /** Toggle rendering on/off cleanly (design 34 off switch). Default true. */
  enabled?: boolean;
  /** Wind sway multiplier (default 1.0). */
  windStrength?: number;
  /** Freeze blade sway & floating sunlit pollen drift for `prefers-reduced-motion` (default false). */
  reducedMotion?: boolean;
  /** Enable conservative reversed-Z Hi-Z occlusion culling during compute scatter (default false). */
  hizCull?: boolean;
  /** Project Hi-Z occlusion against `frame.prevViewProj` instead of `frame.viewProj` (default false). */
  hizUsePrevViewProj?: boolean;
}

export interface GroundCoverPassStats {
  enabled: boolean;
  speedMps: number;
  maxRangeM: number;
  drawnCells: number;
  residentWindowTiles: number;
  usingSharedTerrainSource: boolean;
  quality: Quality;
  lastEncodeCpuMs: number;
}

/** Mutable GPU pipelines, buffers, bind groups, and binding cursors for `GroundCoverPass`. */
export interface GroundCoverGpuHandles {
  computePipeline: GPUComputePipeline | null;
  computeLayout: GPUBindGroupLayout | null;
  computeBindGroup: GPUBindGroup | null;
  renderPipeline: GPURenderPipeline | null;
  renderPipelineEqual: GPURenderPipeline | null;
  prepassPipeline: GPURenderPipeline | null;
  rockPipelines: RockPipelineBundle | null;
  renderLayout: GPUBindGroupLayout | null;
  renderBindGroup: GPUBindGroup | null;
  rockRenderLayout: GPUBindGroupLayout | null;
  rockRenderBindGroup: GPUBindGroup | null;
  rockPebbleRenderBindGroup: GPUBindGroup | null;
  shadows: ShadowResources | null;
  ambient: AmbientResources | null;
  boundUniforms: GPUBuffer | null;
  boundSource: GroundCoverTerrainSource | null;
  boundGen: number;
  boundHiZView: GPUTextureView | null;
  fallbackHiZTex: GPUTexture | null;
  fallbackHiZView: GPUTextureView | null;
  vertexBuffer: GPUBuffer | null;
  indexBuffer: GPUBuffer | null;
  rockVertexBuffer: GPUBuffer | null;
  rockIndexBuffer: GPUBuffer | null;
  paramsBuffer: GPUBuffer | null;
  clumpBuffer: GPUBuffer | null;
  indirectBuffer: GPUBuffer | null;
  rockBuffer: GPUBuffer | null;
  rockIndirectBuffer: GPUBuffer | null;
  sampler: GPUSampler | null;
  usingF16: boolean;
  usingSubgroupScatter: boolean;
}

/** Creates an empty `GroundCoverGpuHandles` record initialized to disconnected nulls. */
export function createGroundCoverGpuHandles(): GroundCoverGpuHandles {
  return {
    computePipeline: null,
    computeLayout: null,
    computeBindGroup: null,
    renderPipeline: null,
    renderPipelineEqual: null,
    prepassPipeline: null,
    rockPipelines: null,
    renderLayout: null,
    renderBindGroup: null,
    rockRenderLayout: null,
    rockRenderBindGroup: null,
    rockPebbleRenderBindGroup: null,
    shadows: null,
    ambient: null,
    boundUniforms: null,
    boundSource: null,
    boundGen: -1,
    boundHiZView: null,
    fallbackHiZTex: null,
    fallbackHiZView: null,
    vertexBuffer: null,
    indexBuffer: null,
    rockVertexBuffer: null,
    rockIndexBuffer: null,
    paramsBuffer: null,
    clumpBuffer: null,
    indirectBuffer: null,
    rockBuffer: null,
    rockIndirectBuffer: null,
    sampler: null,
    usingF16: false,
    usingSubgroupScatter: false,
  };
}
