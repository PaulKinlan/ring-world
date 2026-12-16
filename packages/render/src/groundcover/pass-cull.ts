// Allocation-free CPU staging buffers, velocity tracking, uniform packing, and scatter dispatch for `GroundCoverPass`.
import type { GroundcoverSpecies } from '@arcward/content';
import {
  type FrameContext,
  floorMod,
  type Quality,
  type RingKey,
  type RingPos,
  type RingSpec,
  SIM_TICK_MS,
  TILE_BASE_M,
} from '@arcward/core';
import { deltaAlong, ringFraction } from '../frame/view.ts';
import type { TerrainMaterialColor } from '../terrain/materials.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import { type Vec2Tuple, wrapWindOriginSU } from '../vegetation-look/wind.ts';
import {
  CELLS_PER_HA,
  clumpAmplitude,
  computeGridFrameInto,
  computeWindPhasesInto,
  createGridFrame,
  groundCoverOneillBandPairCount,
  isGroundCoverSpanStrictlyInOneillWindow,
} from './cell.ts';
import { packGroundCoverHiZConfig } from './hiz-cull.ts';
import {
  type ClumpMeshData,
  clumpSliceForQuality,
  packRockIndirectResetArgs,
  type RockMeshData,
} from './mesh.ts';
import {
  clearGroundCoverRenderPassViews,
  createGroundCoverRenderPassDescriptors,
  ensureGroundCoverBindGroups,
} from './pass-draws.ts';
import {
  createGroundCoverGpuHandles,
  MAX_CLUMP_INSTANCES,
  PARAMS_BYTES,
  PARAMS_OFF_CAM_FWD,
  PARAMS_OFF_GRID_CELL_INFO,
  PARAMS_OFF_GRID_DIMS,
  PARAMS_OFF_GRID_INFO,
  PARAMS_OFF_HIZ_CONFIG,
  PARAMS_OFF_MAT_META,
  PARAMS_OFF_MATERIALS,
  PARAMS_OFF_ONEILL_WINDOW,
  PARAMS_OFF_PREV_WIND,
  PARAMS_OFF_SPECIES,
  PARAMS_OFF_TILES,
  PARAMS_OFF_WIND,
  PARAMS_OFF_WIND_ORIGIN,
  PARAMS_OFF_WORLD,
  WATER_LEVEL_M,
} from './pass-shared.ts';
import { packMaterialClassifiers, packSpeciesUniforms } from './species.ts';
import {
  FallbackTerrainSource,
  fillTileWindowUniforms,
  type GroundCoverTerrainSource,
} from './terrain-source.ts';

/** Creates preallocated CPU staging buffers, descriptors, and runtime cursors for `GroundCoverPass`. */
export function createGroundCoverRuntimeState(
  meshData: ClumpMeshData,
  rockMeshData: RockMeshData,
  quality: Quality,
  enabled: boolean,
  windStrength: number,
  reducedMotion: boolean,
  hizCull: boolean,
  hizUsePrevViewProj: boolean,
  externalSource: GroundCoverTerrainSource | null,
  pool: TileJobClient | null,
) {
  const paramsBuf = new ArrayBuffer(PARAMS_BYTES);
  const resetLowArgs = new Uint32Array(5);
  const resetHighArgs = new Uint32Array(5);
  const resetRockLowArgs = new Uint32Array(10);
  const resetRockHighArgs = new Uint32Array(10);
  const lowSlice = clumpSliceForQuality(meshData, 'low');
  resetLowArgs[0] = lowSlice.indexCount;
  resetLowArgs[2] = lowSlice.indexOffset;
  const highSlice = clumpSliceForQuality(meshData, 'high');
  resetHighArgs[0] = highSlice.indexCount;
  resetHighArgs[2] = highSlice.indexOffset;
  packRockIndirectResetArgs(resetRockLowArgs, rockMeshData, 'low');
  packRockIndirectResetArgs(resetRockHighArgs, rockMeshData, 'high');

  return {
    gpu: createGroundCoverGpuHandles(),
    descs: createGroundCoverRenderPassDescriptors(),
    paramsBuf,
    paramsF32: new Float32Array(paramsBuf),
    paramsI32: new Int32Array(paramsBuf),
    paramsU32: new Uint32Array(paramsBuf),
    lastUploadedParamsU32: new Uint32Array(PARAMS_BYTES / 4),
    hasUploadedParams: false,
    lastParamsUploadedBytes: 0,
    resetLowArgs,
    resetHighArgs,
    resetRockLowArgs,
    resetRockHighArgs,
    grid: createGridFrame(),
    windowHeightBounds: new Float32Array(2),
    camPos: { ts0: 0, s: 0, u: 0, h: 0 } as RingPos,
    windOrigin: [0, 0] as Vec2Tuple,
    device: null as GPUDevice | null,
    externalSource,
    fallbackSource: null as FallbackTerrainSource | null,
    pool,
    ring: null as RingSpec | null,
    ringKey: '' as RingKey,
    quality,
    enabled,
    windStrength,
    reducedMotion,
    hizCull,
    hizUsePrevViewProj,
    hizView: null as GPUTextureView | null,
    hizMip0W: 0,
    hizMip0H: 0,
    hizMipCount: 0,
    speciesCount: 0,
    maxDensityProb: 0,
    preparedFrameSeq: -1,
    preparedHasDraw: false,
    preparedCells: 0,
    prevWindTimeS: 0,
    prevWindStrength: 0,
    hasPrevWind: false,
    hasPrevSample: false,
    prevViewTick: -1,
    prevTickPrevTs0: 0,
    prevTickPrevS: 0,
    prevTickPrevU: 0,
    prevTickPrevH: 0,
    prevFrameTs0: 0,
    prevFrameS: 0,
    prevFrameU: 0,
    prevFrameH: 0,
    prevFrameNowMs: 0,
    smoothedSpeedMps: 0,
    lastDrawnCells: 0,
    lastResidentTiles: 0,
    lastEncodeCpuMs: 0,
  };
}

type GroundCoverRuntimeState = ReturnType<typeof createGroundCoverRuntimeState>;

export function resetGroundCoverVelocity(state: GroundCoverRuntimeState): void {
  state.hasPrevSample = false;
  state.prevViewTick = -1;
  state.smoothedSpeedMps = 0;
}

export function resetGroundCoverRuntimeOnDestroy(state: GroundCoverRuntimeState): void {
  state.fallbackSource?.destroy();
  state.fallbackSource = null;
  state.hasUploadedParams = false;
  state.lastParamsUploadedBytes = 0;
  state.hasPrevWind = false;
  state.preparedFrameSeq = -1;
  state.preparedHasDraw = false;
  state.preparedCells = 0;
  clearGroundCoverRenderPassViews(state.descs);
  state.device = null;
}

export function ensureGroundCoverFallbackSource(
  state: GroundCoverRuntimeState,
  materials: readonly TerrainMaterialColor[],
): FallbackTerrainSource | null {
  if (!state.device) return null;
  if (!state.fallbackSource) {
    state.fallbackSource = new FallbackTerrainSource(
      state.device,
      state.ringKey,
      state.pool,
      materials,
    );
    state.gpu.computeBindGroup = null;
  }
  return state.fallbackSource;
}

export function packStaticGroundCoverUniforms(
  state: GroundCoverRuntimeState,
  materials: readonly TerrainMaterialColor[],
  speciesList: readonly GroundcoverSpecies[],
): void {
  const matSpec = packMaterialClassifiers(materials, state.paramsF32, PARAMS_OFF_MATERIALS);
  state.speciesCount = packSpeciesUniforms(
    speciesList,
    materials,
    state.paramsF32,
    state.paramsU32,
    PARAMS_OFF_SPECIES,
  );
  state.paramsU32[PARAMS_OFF_GRID_DIMS + 2] = state.speciesCount >>> 0;
  state.paramsU32[PARAMS_OFF_GRID_DIMS + 3] = Math.min(8, matSpec.materialCount) >>> 0;
  state.paramsU32[PARAMS_OFF_MAT_META] = matSpec.waterId >>> 0;
  state.paramsU32[PARAMS_OFF_MAT_META + 3] =
    ((matSpec.rockId & 0xff) |
      ((matSpec.sandId & 0xff) << 8) |
      ((matSpec.snowId & 0xff) << 16) |
      ((matSpec.grassId & 0xff) << 24)) >>>
    0;

  let maxP = 0;
  let maxAmp = 0;
  let minAmp = Number.POSITIVE_INFINITY;
  for (const sp of speciesList) {
    const p = Math.max(0, Math.min(1, sp.densityPerHa / CELLS_PER_HA));
    if (p > maxP) maxP = p;
    const amp = clumpAmplitude(sp.densityPerHa, sp.clumping);
    if (amp > maxAmp) maxAmp = amp;
    if (amp < minAmp) minAmp = amp;
  }
  state.maxDensityProb = maxP;
  state.paramsF32[PARAMS_OFF_MAT_META + 1] = maxAmp;
  state.paramsF32[PARAMS_OFF_MAT_META + 2] = Number.isFinite(minAmp) ? minAmp : 0;
}

function measureSpeedMps(state: GroundCoverRuntimeState, ctx: FrameContext, nowMs: number): number {
  const v = ctx.view;
  const C = ctx.ring.circumferenceM;
  if (
    !Number.isFinite(C) ||
    !(C > 0) ||
    !Number.isFinite(v.ts0) ||
    !Number.isFinite(v.s) ||
    !Number.isFinite(v.u) ||
    !Number.isFinite(v.h) ||
    !Number.isFinite(nowMs)
  ) {
    resetGroundCoverVelocity(state);
    return 0;
  }
  const tickDtS = SIM_TICK_MS / 1000;

  const prevFinite =
    Number.isFinite(v.prevTs0) &&
    Number.isFinite(v.prevS) &&
    Number.isFinite(v.prevU) &&
    Number.isFinite(v.prevH);
  const interpDs = prevFinite ? deltaAlong(v.prevTs0, v.prevS, v.ts0, v.s, C) : Number.NaN;
  const interpDist = prevFinite ? Math.hypot(interpDs, v.u - v.prevU, v.h - v.prevH) : Number.NaN;
  if (interpDist === 0) {
    state.prevViewTick = v.tick;
    state.prevTickPrevTs0 = v.prevTs0;
    state.prevTickPrevS = v.prevS;
    state.prevTickPrevU = v.prevU;
    state.prevTickPrevH = v.prevH;
    state.prevFrameTs0 = v.ts0;
    state.prevFrameS = v.s;
    state.prevFrameU = v.u;
    state.prevFrameH = v.h;
    state.prevFrameNowMs = nowMs;
    state.hasPrevSample = true;
    state.smoothedSpeedMps = 0;
    return 0;
  }

  let measuredSpeed = 0;
  if (prevFinite && state.hasPrevSample && v.tick > state.prevViewTick) {
    const dTicks = v.tick - state.prevViewTick;
    const tickDs = deltaAlong(state.prevTickPrevTs0, state.prevTickPrevS, v.prevTs0, v.prevS, C);
    const tickDist = Math.hypot(
      tickDs,
      v.prevU - state.prevTickPrevU,
      v.prevH - state.prevTickPrevH,
    );
    if (Number.isFinite(tickDist) && tickDist > 0 && tickDist < 500 * dTicks) {
      measuredSpeed = tickDist / (dTicks * tickDtS);
    }
    state.prevViewTick = v.tick;
    state.prevTickPrevTs0 = v.prevTs0;
    state.prevTickPrevS = v.prevS;
    state.prevTickPrevU = v.prevU;
    state.prevTickPrevH = v.prevH;
  } else if (prevFinite && !state.hasPrevSample) {
    state.prevViewTick = v.tick;
    state.prevTickPrevTs0 = v.prevTs0;
    state.prevTickPrevS = v.prevS;
    state.prevTickPrevU = v.prevU;
    state.prevTickPrevH = v.prevH;
  }

  if (measuredSpeed === 0 && state.hasPrevSample) {
    const dtS = (nowMs - state.prevFrameNowMs) / 1000;
    if (dtS > 0.002 && dtS < 0.5) {
      const frameDs = deltaAlong(state.prevFrameTs0, state.prevFrameS, v.ts0, v.s, C);
      const frameDist = Math.hypot(frameDs, v.u - state.prevFrameU, v.h - state.prevFrameH);
      if (Number.isFinite(frameDist) && frameDist < 500) {
        measuredSpeed = frameDist / dtS;
      }
    }
  }

  state.hasPrevSample = true;
  state.prevFrameTs0 = v.ts0;
  state.prevFrameS = v.s;
  state.prevFrameU = v.u;
  state.prevFrameH = v.h;
  state.prevFrameNowMs = nowMs;

  if (Number.isFinite(measuredSpeed) && measuredSpeed > 0) {
    state.smoothedSpeedMps =
      state.smoothedSpeedMps === 0
        ? measuredSpeed
        : state.smoothedSpeedMps * 0.35 + measuredSpeed * 0.65;
  }
  return state.smoothedSpeedMps;
}

/** Updates terrain window, params uniform buffer, indirect args resets, and executes compute scatter. */
export function dispatchGroundCoverScatter(
  state: GroundCoverRuntimeState,
  materials: readonly TerrainMaterialColor[],
  ctx: FrameContext,
  nowMs: number,
  setRing: (ring: RingSpec) => void,
): boolean {
  const device = state.device;
  const g = state.gpu;
  const computePipeline = g.computePipeline;
  const paramsBuffer = g.paramsBuffer;
  const indirectBuffer = g.indirectBuffer;
  if (!device || !computePipeline || !paramsBuffer || !indirectBuffer) return false;

  state.quality = ctx.quality;
  if (state.ring !== ctx.ring) setRing(ctx.ring);

  const source = state.externalSource ?? ensureGroundCoverFallbackSource(state, materials);
  if (!source) {
    state.lastDrawnCells = 0;
    state.preparedCells = 0;
    return false;
  }

  const cam = state.camPos;
  cam.ts0 = ctx.view.ts0;
  cam.s = ctx.view.s;
  cam.u = ctx.view.u;
  cam.h = ctx.view.h;
  if (!Number.isFinite(cam.h)) {
    state.lastDrawnCells = 0;
    state.lastResidentTiles = 0;
    state.preparedCells = 0;
    return false;
  }

  const speedMps = measureSpeedMps(state, ctx, nowMs);
  const safeW = Number.isFinite(ctx.width) && ctx.width >= 1 ? ctx.width : 1;
  const safeH = Number.isFinite(ctx.height) && ctx.height >= 1 ? ctx.height : 1;
  const aspect = Math.max(0.25, safeW / safeH);
  const safeYaw = Number.isFinite(ctx.view.yaw) ? ctx.view.yaw : 0;
  const safePitch = Number.isFinite(ctx.view.pitch) ? ctx.view.pitch : 0;
  const safeFov = Number.isFinite(ctx.view.fovRad) && ctx.view.fovRad > 0 ? ctx.view.fovRad : 1.0;
  const grid = computeGridFrameInto(
    cam,
    ctx.origin,
    ctx.ring.circumferenceM,
    safeYaw,
    safePitch,
    safeFov,
    aspect,
    ctx.quality,
    speedMps,
    state.enabled,
    state.grid,
  );

  if (!grid.enabled || grid.instanceCount <= 0) {
    state.lastDrawnCells = 0;
    state.lastResidentTiles = 0;
    state.preparedCells = 0;
    return false;
  }

  const oneillBandPairs = groundCoverOneillBandPairCount(ctx.ring);
  const circM = ctx.ring.circumferenceM;
  if (oneillBandPairs > 0 && Number.isFinite(circM) && circM > 0) {
    const camAbsS = cam.ts0 * TILE_BASE_M + cam.s;
    if (
      isGroundCoverSpanStrictlyInOneillWindow(
        camAbsS - grid.maxRangeM,
        camAbsS + grid.maxRangeM,
        circM,
        oneillBandPairs,
      )
    ) {
      state.lastDrawnCells = 0;
      state.lastResidentTiles = 0;
      state.preparedCells = 0;
      return false;
    }
  }

  if (!state.externalSource && state.fallbackSource) {
    state.fallbackSource.updateForWindow(
      ctx.ring,
      grid.tableTileTs0,
      grid.tableTileTu,
      ctx.quality,
      nowMs,
    );
  }

  const residentTiles = fillTileWindowUniforms(
    source,
    grid.tableTileTs0,
    grid.tableTileTu,
    ctx.ring.circumferenceM,
    state.paramsF32,
    PARAMS_OFF_TILES,
    state.windowHeightBounds,
  );
  state.lastResidentTiles = residentTiles;
  if (residentTiles === 0) {
    state.lastDrawnCells = 0;
    state.preparedCells = 0;
    return false;
  }

  const minTileH = state.windowHeightBounds[0] as number;
  const maxTileH = state.windowHeightBounds[1] as number;
  const altRangeLimit = grid.maxRangeM + 1;
  if (
    (Number.isFinite(maxTileH) && cam.h - maxTileH > altRangeLimit) ||
    (Number.isFinite(minTileH) && minTileH - cam.h > altRangeLimit)
  ) {
    state.lastDrawnCells = 0;
    state.preparedCells = 0;
    return false;
  }

  const f32 = state.paramsF32;
  const i32 = state.paramsI32;
  const u32 = state.paramsU32;
  f32[PARAMS_OFF_GRID_INFO] = grid.tableOriginDs;
  f32[PARAMS_OFF_GRID_INFO + 1] = grid.tableOriginDu;
  f32[PARAMS_OFF_GRID_INFO + 2] = grid.maxRangeM;
  f32[PARAMS_OFF_GRID_INFO + 3] = grid.fadeStartM;
  i32[PARAMS_OFF_GRID_CELL_INFO] = grid.tableWrapCellS;
  i32[PARAMS_OFF_GRID_CELL_INFO + 1] = grid.tableWrapCellU;
  i32[PARAMS_OFF_GRID_CELL_INFO + 2] = grid.minRelCellS;
  i32[PARAMS_OFF_GRID_CELL_INFO + 3] = grid.minRelCellU;
  u32[PARAMS_OFF_GRID_DIMS] = grid.cols >>> 0;
  u32[PARAMS_OFF_GRID_DIMS + 1] = grid.rows >>> 0;

  const timeS = Number.isFinite(ctx.timeS)
    ? ctx.timeS
    : state.hasPrevWind
      ? state.prevWindTimeS
      : 0;
  const prevTimeS = state.hasPrevWind ? state.prevWindTimeS : timeS;
  const effectiveWindStr = state.reducedMotion ? 0 : state.windStrength;
  const prevWindStr = state.hasPrevWind ? state.prevWindStrength : effectiveWindStr;
  const motionScale = state.reducedMotion ? 0 : 1;
  const microTimeS = state.reducedMotion ? 0 : ((timeS % 628.31853) + 628.31853) % 628.31853;
  f32[PARAMS_OFF_WORLD] = WATER_LEVEL_M;
  f32[PARAMS_OFF_WORLD + 1] = effectiveWindStr;
  f32[PARAMS_OFF_WORLD + 2] = state.maxDensityProb;
  f32[PARAMS_OFF_WORLD + 3] = state.reducedMotion ? 0 : timeS - prevTimeS;
  const phaseTimeS = state.reducedMotion ? 0 : timeS;
  const prevPhaseTimeS = state.reducedMotion ? 0 : prevTimeS;
  computeWindPhasesInto(phaseTimeS, ctx.origin.absS, ctx.origin.u, f32, PARAMS_OFF_WIND);
  computeWindPhasesInto(prevPhaseTimeS, ctx.origin.absS, ctx.origin.u, f32, PARAMS_OFF_PREV_WIND);
  f32[PARAMS_OFF_PREV_WIND + 3] = prevWindStr;
  const windOrigin = wrapWindOriginSU(ctx.origin.absS, ctx.origin.u, state.windOrigin);
  f32[PARAMS_OFF_WIND_ORIGIN] = windOrigin[0];
  f32[PARAMS_OFF_WIND_ORIGIN + 1] = windOrigin[1];
  f32[PARAMS_OFF_WIND_ORIGIN + 2] = motionScale;
  f32[PARAMS_OFF_WIND_ORIGIN + 3] = microTimeS;
  const validOneillWindow = oneillBandPairs > 0 && Number.isFinite(circM) && circM > 0;
  f32[PARAMS_OFF_ONEILL_WINDOW] = validOneillWindow ? oneillBandPairs : 0;
  f32[PARAMS_OFF_ONEILL_WINDOW + 1] = validOneillWindow ? oneillBandPairs / circM : 0;
  f32[PARAMS_OFF_ONEILL_WINDOW + 2] = validOneillWindow
    ? floorMod(ringFraction(cam.ts0, cam.s, circM) * oneillBandPairs, 1)
    : 0;
  f32[PARAMS_OFF_ONEILL_WINDOW + 3] = ctx.quality === 'high' ? 1 : 0;

  const ctxHiZ = ctx.targets as
    | {
        hizMinView?: GPUTextureView;
        hizMip0Width?: number;
        hizMip0Height?: number;
        hizMipCount?: number;
      }
    | undefined;
  const hizView =
    state.hizCull && state.hizView
      ? state.hizView
      : state.hizCull && ctxHiZ?.hizMinView
        ? ctxHiZ.hizMinView
        : null;
  const hizMip0W = state.hizView ? state.hizMip0W : (ctxHiZ?.hizMip0Width ?? 0);
  const hizMip0H = state.hizView ? state.hizMip0H : (ctxHiZ?.hizMip0Height ?? 0);
  const hizMipCount = state.hizView ? state.hizMipCount : (ctxHiZ?.hizMipCount ?? 0);
  packGroundCoverHiZConfig(
    f32,
    PARAMS_OFF_HIZ_CONFIG,
    state.hizCull && hizView !== null,
    state.hizUsePrevViewProj,
    hizMip0W,
    hizMip0H,
    hizMipCount,
  );
  state.prevWindTimeS = timeS;
  state.prevWindStrength = effectiveWindStr;
  state.hasPrevWind = true;

  f32[PARAMS_OFF_CAM_FWD] = Math.cos(safeYaw);
  f32[PARAMS_OFF_CAM_FWD + 1] = Math.sin(safeYaw);
  f32[PARAMS_OFF_CAM_FWD + 2] = MAX_CLUMP_INSTANCES;
  f32[PARAMS_OFF_CAM_FWD + 3] = grid.coneCos;

  let paramsUnchanged = state.hasUploadedParams;
  if (paramsUnchanged) {
    for (let i = 0; i < state.paramsU32.length; i++) {
      if (state.paramsU32[i] !== state.lastUploadedParamsU32[i]) {
        paramsUnchanged = false;
        break;
      }
    }
  }
  if (paramsUnchanged) {
    state.lastParamsUploadedBytes = 0;
  } else {
    state.lastUploadedParamsU32.set(state.paramsU32);
    state.hasUploadedParams = true;
    state.lastParamsUploadedBytes = PARAMS_BYTES;
    device.queue.writeBuffer(paramsBuffer, 0, state.paramsBuf, 0, PARAMS_BYTES);
  }
  device.queue.writeBuffer(
    indirectBuffer,
    0,
    ctx.quality === 'high' ? state.resetHighArgs : state.resetLowArgs,
  );
  if (g.rockIndirectBuffer) {
    device.queue.writeBuffer(
      g.rockIndirectBuffer,
      0,
      ctx.quality === 'high' ? state.resetRockHighArgs : state.resetRockLowArgs,
    );
  }

  ensureGroundCoverBindGroups(device, g, ctx.frameUniforms, source, hizView ?? g.fallbackHiZView);
  if (!g.computeBindGroup || !g.renderBindGroup) {
    state.lastDrawnCells = 0;
    state.preparedCells = 0;
    return false;
  }

  const cpass = ctx.encoder.beginComputePass(state.descs.computePassDesc);
  try {
    cpass.setPipeline(computePipeline);
    cpass.setBindGroup(0, g.computeBindGroup);
    cpass.dispatchWorkgroups(Math.ceil(grid.cols / 8), Math.ceil(grid.rows / 8), 1);
  } finally {
    cpass.end();
  }
  state.preparedCells = grid.instanceCount;
  return true;
}
