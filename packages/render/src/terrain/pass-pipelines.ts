// Pipeline baseline compilation, specialized variant caching, and bucket pipeline selection for TerrainPass.

import { TILE_LAYER_FLAG_CANOPY, TILE_LAYER_FLAG_WATER, TILE_LAYER_FLAG_WET } from './cache.ts';
import {
  BUCKET_COUNT,
  BUCKET_FAR_FLAT,
  BUCKET_FAR_STEEP,
  BUCKET_MID_FLAT,
  BUCKET_MID_STEEP,
  BUCKET_PRE_NEAR_FLAT,
  BUCKET_PRE_NEAR_STEEP,
  BUCKET_RING_NEAR_FLAT,
  BUCKET_RING_NEAR_STEEP,
  TERRAIN_COLOR_TARGETS,
  TERRAIN_DEPTH_EQUAL,
  TERRAIN_DEPTH_GREATER,
  TERRAIN_PREPASS_TARGETS,
  TERRAIN_PRIMITIVE_STATE,
  type TerrainBucketState,
  type TerrainGpuState,
  TILE_BAND_FLAG_RIM_EDGE,
  TILE_BAND_FLAG_SNOW,
} from './pass-shared.ts';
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

function ensureBasePipeline(
  gpu: TerrainGpuState,
  label: string,
  vertex: GPUVertexState | null,
  entryPoint: string,
  targets: GPUColorTargetState[],
  depthStencil: GPUDepthStencilState,
  assign: (pipe: GPURenderPipeline) => void,
): void {
  if (gpu.lazyBasePending.has(label)) return;
  const device = gpu.device;
  const module = gpu.shaderModule;
  const layout = gpu.pipelineLayout;
  if (!device || !module || !layout || !vertex) return;
  if (typeof device.createRenderPipelineAsync !== 'function') return;
  gpu.lazyBasePending.add(label);
  const token = gpu.initToken;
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
        gpu.pendingSpecPromises.delete(p);
        if (token === gpu.initToken) {
          gpu.lazyBasePending.delete(label);
          assign(compiled);
        }
      },
      () => {
        gpu.pendingSpecPromises.delete(p);
      },
    );
  gpu.pendingSpecPromises.add(p);
}

/** Queues lazy compilation of hybrid surface baseline and depth-equal pipelines. */
export function ensureTerrainSurfaceBaselines(gpu: TerrainGpuState, includeEqual: boolean): void {
  if (!gpu.pipelineSurfaces) {
    ensureBasePipeline(
      gpu,
      'terrain.surfaces',
      gpu.vertexState,
      'fs',
      TERRAIN_COLOR_TARGETS,
      TERRAIN_DEPTH_GREATER,
      (p) => {
        gpu.pipelineSurfaces = p;
      },
    );
  }
  if (!gpu.pipelineSurfacesFar) {
    ensureBasePipeline(
      gpu,
      'terrain.surfaces.far',
      gpu.vertexState,
      'fsSurfacesFar',
      TERRAIN_COLOR_TARGETS,
      TERRAIN_DEPTH_GREATER,
      (p) => {
        gpu.pipelineSurfacesFar = p;
      },
    );
  }
  if (!includeEqual) return;
  if (!gpu.pipelineSurfacesEqual) {
    ensureBasePipeline(
      gpu,
      'terrain.surfaces.equal',
      gpu.vertexState,
      'fs',
      TERRAIN_COLOR_TARGETS,
      TERRAIN_DEPTH_EQUAL,
      (p) => {
        gpu.pipelineSurfacesEqual = p;
      },
    );
  }
  if (!gpu.pipelineSurfacesFarEqual) {
    ensureBasePipeline(
      gpu,
      'terrain.surfaces.far.equal',
      gpu.vertexState,
      'fsSurfacesFar',
      TERRAIN_COLOR_TARGETS,
      TERRAIN_DEPTH_EQUAL,
      (p) => {
        gpu.pipelineSurfacesFarEqual = p;
      },
    );
  }
}

/** Queues lazy compilation of prepass and depth-equal color baseline pipelines. */
export function ensureTerrainPrepassBaselines(
  gpu: TerrainGpuState,
  includeSurfaces: boolean,
): void {
  gpu.prepassRequested = true;
  if (!gpu.prepassPipeline) {
    ensureBasePipeline(
      gpu,
      'terrain.prepass',
      gpu.prepassVertexState,
      'fsPrepass',
      TERRAIN_PREPASS_TARGETS,
      TERRAIN_DEPTH_GREATER,
      (p) => {
        gpu.prepassPipeline = p;
      },
    );
  }
  if (!gpu.prepassFarPipeline) {
    ensureBasePipeline(
      gpu,
      'terrain.prepass.far',
      gpu.prepassFarVertexState,
      'fsPrepassFar',
      TERRAIN_PREPASS_TARGETS,
      TERRAIN_DEPTH_GREATER,
      (p) => {
        gpu.prepassFarPipeline = p;
      },
    );
  }
  if (!gpu.pipelineEqual) {
    ensureBasePipeline(
      gpu,
      'terrain.equal',
      gpu.vertexState,
      'fsM1',
      TERRAIN_COLOR_TARGETS,
      TERRAIN_DEPTH_EQUAL,
      (p) => {
        gpu.pipelineEqual = p;
      },
    );
  }
  if (includeSurfaces) ensureTerrainSurfaceBaselines(gpu, true);
}

function resolveSpecializedPipeline(
  gpu: TerrainGpuState,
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
  const device = gpu.device;
  const module = gpu.shaderModule;
  const layout = gpu.pipelineLayout;
  if (
    !pending.has(key) &&
    device &&
    module &&
    layout &&
    vertexState &&
    typeof device.createRenderPipelineAsync === 'function'
  ) {
    pending.add(key);
    const token = gpu.initToken;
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
          gpu.pendingSpecPromises.delete(compilePromise);
          if (token === gpu.initToken) {
            cache.set(key, compiled);
          }
        },
        () => {
          gpu.pendingSpecPromises.delete(compilePromise);
        },
      );
    gpu.pendingSpecPromises.add(compilePromise);
  }
  return fallback;
}

function resolvePrepassTier(
  gpu: TerrainGpuState,
  flags: number,
  suppressFlatWaterBeforeM: number,
  hasCutout: boolean,
  hasDigCutout: boolean,
  fallback: GPURenderPipeline,
  isFar: boolean,
): GPURenderPipeline {
  const water = (flags & TILE_LAYER_FLAG_WATER) !== 0;
  const vertSup = suppressFlatWaterBeforeM > 0 && water;
  const rim = (flags & TILE_BAND_FLAG_RIM_EDGE) !== 0;
  const lean = !hasCutout && !hasDigCutout && !rim;
  const key = isFar
    ? (hasCutout ? 1 : 0) |
      (water ? 2 : 0) |
      (vertSup ? 4 : 0) |
      (hasDigCutout ? 8 : 0) |
      (rim ? 16 : 0)
    : (hasCutout ? 2 : 0) |
      (water ? 32 : 0) |
      (vertSup ? 64 : 0) |
      (hasDigCutout ? 128 : 0) |
      (rim ? 256 : 0);
  const label = isFar
    ? lean
      ? 'terrain.prepass.far.lean'
      : 'terrain.prepass.far'
    : lean
      ? 'terrain.prepass.lean'
      : 'terrain.prepass';
  const entryPoint = isFar
    ? lean
      ? 'fsPrepassFarLean'
      : 'fsPrepassFar'
    : lean
      ? 'fsPrepassLean'
      : 'fsPrepass';
  const vState = isFar
    ? lean
      ? gpu.prepassFarLeanVertexState
      : gpu.prepassFarVertexState
    : lean
      ? gpu.prepassLeanVertexState
      : gpu.prepassVertexState;
  const buildFrag = lean
    ? buildPrepassLeanSpecConstants
    : isFar
      ? buildPrepassFarSpecConstants
      : buildPrepassSpecConstants;
  return resolveSpecializedPipeline(
    gpu,
    isFar ? gpu.specPrepassFar : gpu.specPrepass,
    isFar ? gpu.specPrepassFarPending : gpu.specPrepassPending,
    key,
    fallback,
    label,
    entryPoint,
    TERRAIN_PREPASS_TARGETS,
    vState,
    TERRAIN_DEPTH_GREATER,
    buildFrag,
    isFar ? buildPrepassFarVertSpecConstants : buildPrepassVertSpecConstants,
  );
}

/** Resolves near/far specialized prepass pipelines for either solid or window-cutout buckets. */
export function resolveTerrainPrepassPair(
  gpu: TerrainGpuState,
  buckets: TerrainBucketState,
  suppressFlatWaterBeforeM: number,
  bucketOffset: number,
  nearLimit: number,
  hasCutout: boolean,
  hasDigCutout: boolean,
  prepassFallback: GPURenderPipeline,
  prepassFarFallback: GPURenderPipeline,
): { near: GPURenderPipeline; far: GPURenderPipeline } {
  const { fineBucketCounts, coarseBucketCounts, farCoarseBucketCounts, bucketMetaFlags } = buckets;
  let preFlags = 0;
  let nearCount = 0;
  for (let b = bucketOffset; b < bucketOffset + nearLimit; b++) {
    preFlags |= bucketMetaFlags[b] ?? 0;
    nearCount +=
      (fineBucketCounts[b] ?? 0) + (coarseBucketCounts[b] ?? 0) + (farCoarseBucketCounts[b] ?? 0);
  }
  let preFarFlags = 0;
  let farCount = 0;
  for (let b = bucketOffset + nearLimit; b < bucketOffset + BUCKET_COUNT; b++) {
    preFarFlags |= bucketMetaFlags[b] ?? 0;
    farCount +=
      (fineBucketCounts[b] ?? 0) + (coarseBucketCounts[b] ?? 0) + (farCoarseBucketCounts[b] ?? 0);
  }
  const near =
    nearCount > 0
      ? resolvePrepassTier(
          gpu,
          preFlags,
          suppressFlatWaterBeforeM,
          hasCutout,
          hasDigCutout,
          prepassFallback,
          false,
        )
      : prepassFallback;
  const far =
    farCount > 0
      ? resolvePrepassTier(
          gpu,
          preFarFlags,
          suppressFlatWaterBeforeM,
          hasCutout,
          hasDigCutout,
          prepassFarFallback,
          true,
        )
      : prepassFarFallback;
  return { near, far };
}

/** Resolves specialized color pipeline for M1 non-surfaces mode across active tile flags. */
export function resolveTerrainM1Pipeline(
  gpu: TerrainGpuState,
  m1Key: number,
  m1Fallback: GPURenderPipeline,
  useEqual: boolean,
  depthState: GPUDepthStencilState,
): GPURenderPipeline {
  return resolveSpecializedPipeline(
    gpu,
    gpu.specM1,
    gpu.specM1Pending,
    m1Key,
    m1Fallback,
    useEqual ? 'terrain.equal' : 'terrain',
    'fsM1',
    TERRAIN_COLOR_TARGETS,
    gpu.vertexState,
    depthState,
    buildM1SpecConstants,
    buildM1VertSpecConstants,
  );
}

interface SurfPairParams {
  readonly flatIdx: number;
  readonly steepIdx: number;
  readonly fallback: GPURenderPipeline;
  readonly label: string;
  readonly entryPoint: string;
  readonly specCache: Map<number, GPURenderPipeline>;
  readonly specPending: Set<number>;
  readonly buildFrag: (k: number) => Record<string, number>;
  readonly buildVert: (k: number) => Record<string, number>;
  readonly snowBit: number;
  readonly wetBit: number;
  readonly waterBit: number;
  readonly rimBit: number;
  readonly steepBit: number;
  readonly staticKeyBits: number;
  readonly suppressBit: number;
  readonly canopyBitVal: number;
}

/** Resolves per-bucket hybrid-surfaces color pipelines for a solid or cutout bucket range. */
export function resolveTerrainSurfaceBucketRange(
  gpu: TerrainGpuState,
  buckets: TerrainBucketState,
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
  const { fineBucketCounts, coarseBucketCounts, farCoarseBucketCounts, bucketMetaFlags } = buckets;
  const bucketPipes = buckets.colorBucketPipes;
  const cutoutSurfBit = hasCutout ? 1024 : 0;
  const farCutoutBit = hasCutout ? 32 : 0;
  const isBucketActive = (idx: number): boolean =>
    (fineBucketCounts[idx] ?? 0) +
      (coarseBucketCounts[idx] ?? 0) +
      (farCoarseBucketCounts[idx] ?? 0) >
    0;

  const resolvePair = (spec: SurfPairParams): GPURenderPipeline => {
    const flatActive = isBucketActive(spec.flatIdx);
    const steepActive = isBucketActive(spec.steepIdx);
    if (!flatActive && !steepActive) {
      bucketPipes[spec.flatIdx] = spec.fallback;
      bucketPipes[spec.steepIdx] = spec.fallback;
      return spec.fallback;
    }
    const flatFlags = bucketMetaFlags[spec.flatIdx] ?? 0;
    const steepFlags = bucketMetaFlags[spec.steepIdx] ?? 0;
    const merged = flatFlags | steepFlags;
    const baseKey =
      spec.staticKeyBits |
      (hasSuppress && (merged & TILE_LAYER_FLAG_WATER) !== 0 ? spec.suppressBit : 0) |
      (hasCanopy && (merged & TILE_LAYER_FLAG_CANOPY) !== 0 ? spec.canopyBitVal : 0) |
      ((merged & TILE_BAND_FLAG_SNOW) !== 0 ? spec.snowBit : 0) |
      ((merged & TILE_LAYER_FLAG_WET) !== 0 ? spec.wetBit : 0);
    const flatExtras =
      ((flatFlags & TILE_LAYER_FLAG_WATER) !== 0 ? spec.waterBit : 0) |
      ((flatFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? spec.rimBit : 0);
    const steepExtras =
      spec.steepBit |
      ((steepFlags & TILE_LAYER_FLAG_WATER) !== 0 ? spec.waterBit : 0) |
      ((steepFlags & TILE_BAND_FLAG_RIM_EDGE) !== 0 ? spec.rimBit : 0);
    const flatPipe = flatActive
      ? resolveSpecializedPipeline(
          gpu,
          spec.specCache,
          spec.specPending,
          baseKey | flatExtras,
          spec.fallback,
          spec.label,
          spec.entryPoint,
          TERRAIN_COLOR_TARGETS,
          gpu.vertexState,
          depthState,
          spec.buildFrag,
          spec.buildVert,
        )
      : spec.fallback;
    bucketPipes[spec.flatIdx] = flatPipe;
    bucketPipes[spec.steepIdx] = steepActive
      ? resolveSpecializedPipeline(
          gpu,
          spec.specCache,
          spec.specPending,
          baseKey | steepExtras,
          spec.fallback,
          spec.label,
          spec.entryPoint,
          TERRAIN_COLOR_TARGETS,
          gpu.vertexState,
          depthState,
          spec.buildFrag,
          spec.buildVert,
        )
      : spec.fallback;
    return flatPipe;
  };

  const sharedSurfBits =
    strataBit | max2Bit | cutoutSurfBit | digCutoutSurfBit | equalSurfBit | surfLowBit;
  const nearFlatPipe = resolvePair({
    flatIdx: bucketOffset + BUCKET_PRE_NEAR_FLAT,
    steepIdx: bucketOffset + BUCKET_PRE_NEAR_STEEP,
    fallback: surfFallback,
    label: useEqual ? 'terrain.surfaces.equal' : 'terrain.surfaces',
    entryPoint: 'fs',
    specCache: gpu.specSurf,
    specPending: gpu.specSurfPending,
    buildFrag: buildSurfSpecConstants,
    buildVert: buildSurfVertSpecConstants,
    snowBit: 16,
    wetBit: 32,
    waterBit: 4096,
    rimBit: 16384,
    steepBit: 64 | 128,
    staticKeyBits: (hasAo ? 1 : 0) | 256 | 32768 | sharedSurfBits,
    suppressBit: 2,
    canopyBitVal: canopyBit,
  });

  resolvePair({
    flatIdx: bucketOffset + BUCKET_RING_NEAR_FLAT,
    steepIdx: bucketOffset + BUCKET_RING_NEAR_STEEP,
    fallback: surfFallback,
    label: useEqual ? 'terrain.surfaces.ring.equal' : 'terrain.surfaces.ring',
    entryPoint: 'fs',
    specCache: gpu.specSurf,
    specPending: gpu.specSurfPending,
    buildFrag: buildSurfSpecConstants,
    buildVert: buildSurfVertSpecConstants,
    snowBit: 16,
    wetBit: 32,
    waterBit: 4096,
    rimBit: 16384,
    steepBit: 128,
    staticKeyBits: (hasAo ? 1 : 0) | sharedSurfBits | (isLowQuality ? 131072 : 0),
    suppressBit: 2,
    canopyBitVal: canopyBit,
  });

  resolvePair({
    flatIdx: bucketOffset + BUCKET_MID_FLAT,
    steepIdx: bucketOffset + BUCKET_MID_STEEP,
    fallback: surfFallback,
    label: useEqual ? 'terrain.surfaces.mid.equal' : 'terrain.surfaces.mid',
    entryPoint: 'fs',
    specCache: gpu.specSurf,
    specPending: gpu.specSurfPending,
    buildFrag: buildSurfSpecConstants,
    buildVert: buildSurfVertSpecConstants,
    snowBit: 16,
    wetBit: 32,
    waterBit: 4096,
    rimBit: 16384,
    steepBit: 128,
    staticKeyBits: sharedSurfBits | (isLowQuality ? 131072 : 0),
    suppressBit: 2,
    canopyBitVal: canopyBit,
  });

  resolvePair({
    flatIdx: bucketOffset + BUCKET_FAR_FLAT,
    steepIdx: bucketOffset + BUCKET_FAR_STEEP,
    fallback: farFallback,
    label: useEqual ? 'terrain.surfaces.far.equal' : 'terrain.surfaces.far',
    entryPoint: 'fsSurfacesFar',
    specCache: gpu.specSurfFar,
    specPending: gpu.specSurfFarPending,
    buildFrag: buildSurfFarSpecConstants,
    buildVert: buildSurfFarVertSpecConstants,
    snowBit: 8,
    wetBit: 512,
    waterBit: 128,
    rimBit: 1024,
    steepBit: 16,
    staticKeyBits: farStrataBit | farCutoutBit | farDigCutoutBit | equalFarBit | farLowBit,
    suppressBit: 1,
    canopyBitVal: 4,
  });

  return nearFlatPipe;
}
