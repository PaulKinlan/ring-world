// Per-frame runtime state transitions, tile selection/residency cull dispatch, and shadow-source sync for `TreePass`.
import {
  createSeasonLook,
  type FrameContext,
  type PlantTile,
  type Quality,
  type RingKey,
  type RingPos,
  type RingSpec,
  VIEW_MODE,
} from '@arcward/core';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import {
  advanceSmoothedAglM,
  FLY_ALTITUDE_START_M,
  type MutableTreeBandDistances,
  treeBandDistances,
  treeBandDistancesInto,
} from './bands.ts';
import { SPECIES_FROND_META_FLOATS } from './canopy-archetypes.ts';
import { startFrondCardStreaming } from './frond-cards.ts';
import type { TreeHiZSource } from './hiz-cull.ts';
import { IMPOSTOR_VIEWS_PER_VARIANT } from './impostors.ts';
import type { TreeVariantAllocation } from './meshes.ts';
import { MAX_TREE_SPECIES, SPECIES_COLOR_FLOATS } from './palette.ts';
import {
  createTreeCullScratch,
  createTreeShadowSourcesScratch,
  dispatchTreeCullPass,
  fillTreeShadowSources,
  packVisibleTreeTilesAndChunks,
  syncTreeVariantBuffers,
  type TreeParamsUploadState,
  writeTreeParamsBuffer,
} from './pass-cull.ts';
import {
  clearTreeRenderPassViews,
  createTreeRenderPassDescriptors,
  ensureTreeBindGroups,
  recordTreeDraws,
  type TreePreparedMasks,
} from './pass-draws.ts';
import {
  createTreeGpuHandles,
  createTreePackedPoolBuffer,
  flushRetiredTreePool,
  MAX_CULL_TILES,
  reportTreeMemory,
  resolveTreeResidencyConfig,
  type TreePassOptions,
} from './pass-shared.ts';
import {
  createPlantSelectScratch,
  MAX_INSTANCES_PER_TILE,
  PACKED_TREE_INSTANCE_U32S,
  type PackedTileMeta,
  type PlantResidency,
  type ResidentPlantDraw,
  selectPlantTilesInto,
  treeOneillBandPairCount,
} from './residency.ts';
import type { TreeShadowSources } from './shadow-caster.ts';

/** Creates all mutable runtime scratches, upload cursors, and counters owned by a `TreePass`. */
export function createTreeRuntimeState(opts: TreePassOptions, residency: PlantResidency) {
  const scratch = createTreeCullScratch();
  return {
    opts,
    residency,
    gpu: createTreeGpuHandles(),
    scratch,
    descs: createTreeRenderPassDescriptors(),
    selectScratch: createPlantSelectScratch(MAX_CULL_TILES),
    packScratch: new Uint32Array(MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_U32S),
    speciesPaletteData: new Float32Array(MAX_TREE_SPECIES * SPECIES_COLOR_FLOATS),
    speciesFrondMetaData: new Float32Array(MAX_TREE_SPECIES * SPECIES_FROND_META_FLOATS),
    camPos: { ts0: 0, s: 0, u: 0, h: 0 } as RingPos,
    bandsScratch: {
      fullFadeStartM: 0,
      fullEndM: 0,
      simpleFadeStartM: 0,
      simpleEndM: 0,
      impostorDenseFadeStartM: 0,
      impostorDenseEndM: 0,
      impostorMidFadeStartM: 0,
      impostorMidEndM: 0,
      impostorUltraFadeStartM: 0,
      impostorUltraEndM: 0,
      impostorFadeStartM: 0,
      impostorEndM: 0,
    } as MutableTreeBandDistances,
    uploadState: {
      treeParamsFrameSeq: -1,
      hasPrevWind: false,
      prevWindTime: 0,
      prevWindStrength: 0,
      hasUploadedTreeParams: false,
      lastParamsUploadedBytes: 0,
    } as TreeParamsUploadState,
    masks: {
      bandMask: 0,
      variantCount: 0,
      fullMaskLo: 0,
      fullMaskHi: 0,
      simpleMaskLo: 0,
      simpleMaskHi: 0,
      impostorMaskLo: 0,
      impostorMaskHi: 0,
    } as TreePreparedMasks,
    seasonLook: createSeasonLook(),
    oneillWindowFilter: { circumferenceM: 0, bandPairs: 0 },
    shadowSourcesScratch: createTreeShadowSourcesScratch(scratch),
    device: null as GPUDevice | null,
    ring: null as RingSpec | null,
    ringKey: '' as RingKey,
    quality: (opts.initialQuality ?? 'low') as Quality,
    frustumCull: opts.frustumCull ?? true,
    hizCullEnabled: opts.hizCull ?? true,
    hizSource: null as TreeHiZSource | null,
    windStrength:
      opts.windStrength !== undefined && Number.isFinite(opts.windStrength)
        ? Math.max(0, opts.windStrength)
        : 1,
    reducedMotion: Boolean(opts.reducedMotion),
    bakeViewsPerFrame: 4,
    flushImpostors: false,
    poolCapacity: 0,
    uploadBytesPerFrame: 0,
    variantsDirty: true,
    paletteDirty: true,
    frame: 0,
    lastSelected: 0,
    lastVisible: 0,
    lastChunks: 0,
    lastEncodeCpuMs: 0,
    lastLocalGroundH: Number.NaN,
    hasNearbyGround: false,
    smoothedAglM: 0,
    hasSmoothedAgl: false,
    lastMaxDistM: 0,
    preparedImpSkipCloseNormal: false,
    preparedFrameSeq: -1,
    opaquePrepassFrameSeq: -1,
    preparedReady: false,
  };
}

type TreeRuntimeState = ReturnType<typeof createTreeRuntimeState>;

export function syncTreeOneillWindowFilter(state: TreeRuntimeState, ring: RingSpec): void {
  const pairs = treeOneillBandPairCount(ring);
  state.oneillWindowFilter.bandPairs = pairs;
  state.oneillWindowFilter.circumferenceM =
    pairs > 0 && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 0;
}

export function resetTreeRuntimeState(
  state: TreeRuntimeState,
  opts: { clearDevice: boolean; nextRingKey?: RingKey },
): void {
  if (opts.nextRingKey !== undefined) state.ringKey = opts.nextRingKey;
  state.residency.reset();
  if (!opts.clearDevice) {
    state.gpu.meshes?.reset(state.ringKey);
    state.gpu.impostors?.reset();
    state.variantsDirty = true;
  } else {
    state.uploadState.hasUploadedTreeParams = false;
    state.uploadState.lastParamsUploadedBytes = 0;
    clearTreeRenderPassViews(state.descs);
    state.device = null;
    state.lastSelected = 0;
    state.lastVisible = 0;
    state.lastChunks = 0;
  }
  state.preparedImpSkipCloseNormal = false;
  state.preparedFrameSeq = -1;
  state.opaquePrepassFrameSeq = -1;
  state.preparedReady = false;
  state.uploadState.hasPrevWind = false;
  state.uploadState.treeParamsFrameSeq = -1;
  state.lastLocalGroundH = Number.NaN;
  state.hasNearbyGround = false;
  state.smoothedAglM = 0;
  state.hasSmoothedAgl = false;
  state.lastMaxDistM = treeBandDistances(state.quality).impostorEndM;
}

export interface TreeCullStageCallbacks {
  setRing: (ring: RingSpec) => void;
  handleTileUpload: (slotIndex: number, tile: PlantTile) => PackedTileMeta;
  handleMeshReady: (alloc: TreeVariantAllocation) => void;
  handleImpostorReady: (slot: number) => void;
}

/** Runs residency updates, mesh/impostor uploads, compute tile/chunk packing, and cull dispatch. */
export function runTreePrepareCull(
  state: TreeRuntimeState,
  ctx: HifiFrameContext,
  nowMs: number,
  cb: TreeCullStageCallbacks,
): boolean {
  state.preparedReady = false;
  state.preparedFrameSeq = ctx.frameSeq ?? -2;
  const device = state.device;
  const g = state.gpu;
  const meshes = g.meshes;
  const impostors = g.impostors;
  if (
    !device ||
    !meshes ||
    !impostors ||
    !g.clearPipeline ||
    !g.countPipeline ||
    !g.prefixPipeline ||
    !g.scatterPipeline ||
    !g.meshOpaquePipeline ||
    !g.meshFadePipeline ||
    !g.impostorPipeline ||
    !g.bucketBindGroup ||
    !g.indirectArgsBuffer ||
    !g.cullConfigBuffer ||
    !g.cullTilesBuffer ||
    !g.chunksBuffer ||
    !g.treeParamsBuffer ||
    !g.speciesPaletteBuffer
  ) {
    return false;
  }

  state.frame++;
  if (!g.frondStreamAc && state.frame > 1 && g.frondCards && state.opts.frondStreaming !== false) {
    g.frondStreamAc = startFrondCardStreaming(g.frondCards);
  }
  flushRetiredTreePool(g);

  if (ctx.quality !== state.quality) {
    state.quality = ctx.quality;
    const cfg = resolveTreeResidencyConfig(ctx.quality, state.opts.residencyConfig);
    state.uploadBytesPerFrame = cfg.uploadBytesPerFrame;
    if (state.residency.reconfigure(cfg.capacity, cfg.maxOutstanding)) {
      state.poolCapacity = cfg.capacity;
      createTreePackedPoolBuffer(device, g, cfg.capacity);
      reportTreeMemory(state.poolCapacity, g.meshes, g.impostors);
    }
  }
  if (state.ring !== ctx.ring) cb.setRing(ctx.ring);

  if (state.paletteDirty) {
    device.queue.writeBuffer(g.speciesPaletteBuffer, 0, state.speciesPaletteData);
    if (g.speciesFrondMetaBuffer) {
      device.queue.writeBuffer(g.speciesFrondMetaBuffer, 0, state.speciesFrondMetaData);
    }
    state.paletteDirty = false;
    impostors.reset();
    for (const s of meshes.atlas.slots) {
      if (s?.ready) impostors.queue.enqueue(s.slot);
    }
    state.variantsDirty = true;
  }

  const cam = state.camPos;
  cam.ts0 = ctx.view.ts0;
  cam.s = ctx.view.s;
  cam.u = ctx.view.u;
  cam.h = ctx.view.h;

  const safeCamH = Number.isFinite(cam.h) ? cam.h : 0;
  const localGroundH = Number.isFinite(state.lastLocalGroundH) ? state.lastLocalGroundH : 0;
  const keepAerialFallback =
    ctx.view.mode !== VIEW_MODE.walk ||
    (state.hasSmoothedAgl && state.smoothedAglM > FLY_ALTITUDE_START_M);
  const rawAglM =
    state.hasNearbyGround || keepAerialFallback ? Math.max(0, safeCamH - localGroundH) : 0;
  state.smoothedAglM = advanceSmoothedAglM(state.smoothedAglM, state.hasSmoothedAgl, rawAglM);
  state.hasSmoothedAgl = true;
  const bands = treeBandDistancesInto(ctx.quality, state.smoothedAglM, state.bandsScratch);
  state.lastMaxDistM = bands.impostorEndM;

  const aspect = Math.max(1, ctx.width) / Math.max(1, ctx.height);
  const selectedCount = selectPlantTilesInto(
    {
      ring: ctx.ring,
      cam,
      maxDistM: bands.impostorEndM,
      yaw: ctx.view.yaw,
      pitch: ctx.view.pitch,
      fovRad: ctx.view.fovRad,
      aspect,
      frustumCull: state.frustumCull,
    },
    state.selectScratch,
  );
  state.lastSelected = selectedCount;

  const residentDraws = state.residency.update(
    state.selectScratch.tiles,
    selectedCount,
    state.ringKey,
    state.frame,
    nowMs,
    state.uploadBytesPerFrame,
    cb.handleTileUpload,
  );

  let nearGroundSum = 0;
  let nearGroundCount = 0;
  for (let i = 0; i < residentDraws.length && nearGroundCount < 6; i++) {
    const draw = residentDraws[i] as ResidentPlantDraw;
    if (draw.selected.minDistM > 1024) break;
    if (draw.slot.count <= 0) continue;
    nearGroundSum += 0.5 * (draw.slot.minH + draw.slot.maxH);
    nearGroundCount++;
  }
  state.hasNearbyGround = nearGroundCount > 0;
  if (nearGroundCount > 0) state.lastLocalGroundH = nearGroundSum / nearGroundCount;

  meshes.retryPending(nowMs);
  const prevMeshBytes = meshes.byteLength;
  meshes.flushUploads(ctx.encoder, cb.handleMeshReady);
  if (meshes.byteLength !== prevMeshBytes)
    reportTreeMemory(state.poolCapacity, g.meshes, g.impostors);

  impostors.retireSubmitted(ctx.encoder);
  if (impostors.queue.pendingViews > 0) {
    const budget = state.flushImpostors ? IMPOSTOR_VIEWS_PER_VARIANT : state.bakeViewsPerFrame;
    impostors.encodePending(
      ctx.encoder,
      meshes.vertexBuffer,
      meshes.indexBuffer,
      (slot) => meshes.atlas.getSlot(slot),
      budget,
      cb.handleImpostorReady,
    );
    if (impostors.queue.pendingViews === 0) state.flushImpostors = false;
  } else {
    state.flushImpostors = false;
  }

  if (state.variantsDirty) {
    syncTreeVariantBuffers(device, g, state.scratch, meshes, impostors, state.speciesPaletteData);
    state.variantsDirty = false;
    reportTreeMemory(state.poolCapacity, g.meshes, g.impostors);
  }

  const variantCount = meshes.atlas.slotCount;
  if (residentDraws.length === 0 || variantCount === 0 || meshes.loadedCount === 0) {
    state.lastVisible = 0;
    state.lastChunks = 0;
    return true;
  }

  const { visibleTileCount, chunkCount } = packVisibleTreeTilesAndChunks(
    residentDraws,
    ctx.ring.radiusM,
    cam.h,
    bands,
    nowMs,
    state.scratch,
    state.masks,
    variantCount,
  );
  state.lastVisible = visibleTileCount;
  state.lastChunks = chunkCount;
  if (visibleTileCount === 0 || chunkCount === 0) return true;

  ensureTreeBindGroups(
    device,
    g,
    ctx.frameUniforms,
    impostors,
    state.hizCullEnabled,
    state.hizSource,
  );
  if (!g.cullBindGroup || !g.meshBindGroup || !g.impostorBindGroup) return true;

  writeTreeParamsBuffer(
    device,
    g.treeParamsBuffer,
    state.scratch,
    ctx,
    state.reducedMotion,
    state.windStrength,
    state.uploadState,
  );
  state.preparedImpSkipCloseNormal = dispatchTreeCullPass(
    device,
    g,
    state.scratch,
    ctx,
    state.descs.computeDesc,
    aspect,
    variantCount,
    visibleTileCount,
    chunkCount,
    bands,
    state.frustumCull,
    state.hizCullEnabled,
    state.hizSource,
    state.reducedMotion,
    state.windStrength,
  );
  state.preparedReady = true;
  return true;
}

/** Ensures meshes and variant tables are uploaded before the shadow caster builds draws. */
export function syncTreeForShadowStage(
  state: TreeRuntimeState,
  baseCtx: FrameContext,
  setRing: (ring: RingSpec) => void,
  handleMeshReady: (alloc: TreeVariantAllocation) => void,
): TreeShadowSources | null {
  const device = state.device;
  const g = state.gpu;
  const meshes = g.meshes;
  const impostors = g.impostors;
  if (
    !device ||
    !meshes ||
    !impostors ||
    !g.packedPoolBuffer ||
    !g.variantTableBuffer ||
    !g.treeParamsBuffer
  ) {
    return null;
  }
  if (state.ring !== baseCtx.ring) setRing(baseCtx.ring);
  const prevMeshBytes = meshes.byteLength;
  meshes.flushUploads(baseCtx.encoder, handleMeshReady);
  if (meshes.byteLength !== prevMeshBytes) {
    reportTreeMemory(state.poolCapacity, g.meshes, g.impostors);
  }
  if (state.variantsDirty) {
    syncTreeVariantBuffers(device, g, state.scratch, meshes, impostors, state.speciesPaletteData);
    state.variantsDirty = false;
    reportTreeMemory(state.poolCapacity, g.meshes, g.impostors);
  }
  const variantCount = meshes.atlas.slotCount;
  if (variantCount <= 0 || meshes.loadedCount <= 0 || state.residency.pool.size <= 0) return null;
  return fillTreeShadowSources(
    state.shadowSourcesScratch,
    baseCtx,
    g,
    state.scratch,
    state.ringKey,
    state.residency.pool.slots,
    state.reducedMotion,
    state.windStrength,
    state.seasonLook.leaf,
    variantCount,
  );
}

/** Encodes either Phase (a) discard-free opaque prepass or Phase (c) fading/impostor prepass. */
export function runTreePrepassStage(
  state: TreeRuntimeState,
  baseCtx: FrameContext,
  rpass: GPURenderPassEncoder,
  opaquePhaseOnly: boolean,
): void {
  const ctx = baseCtx as HifiFrameContext;
  const g = state.gpu;
  if (ctx.frameSeq !== undefined && state.preparedFrameSeq !== ctx.frameSeq) return;
  if (
    !state.preparedReady ||
    !g.meshOpaquePrepassPipeline ||
    !g.meshFadePrepassPipeline ||
    !g.impostorPrepassPipeline
  ) {
    return;
  }
  const thinningActive = state.seasonLook.leaf < 0.999;
  if (opaquePhaseOnly && (thinningActive || (g.frondCards?.state().loadedLayers ?? 0) > 0)) {
    return;
  }
  const impPrepass =
    state.preparedImpSkipCloseNormal && g.impostorPrepassFarPipeline
      ? g.impostorPrepassFarPipeline
      : g.impostorPrepassPipeline;
  const seq = ctx.frameSeq;
  if (opaquePhaseOnly) {
    state.opaquePrepassFrameSeq = seq !== undefined ? seq : -2;
    recordTreeDraws(
      rpass,
      g,
      state.masks,
      state.scratch.bucketStrideBytes,
      state.descs.dynOffset,
      g.meshOpaquePrepassPipeline,
      g.meshFadePrepassPipeline,
      impPrepass,
      true,
      true,
      false,
    );
    return;
  }
  const opaqueAlreadyRan =
    (seq !== undefined && state.opaquePrepassFrameSeq === seq) ||
    (seq === undefined && state.opaquePrepassFrameSeq === -2);
  state.opaquePrepassFrameSeq = -1;
  recordTreeDraws(
    rpass,
    g,
    state.masks,
    state.scratch.bucketStrideBytes,
    state.descs.dynOffset,
    thinningActive ? g.meshFadePrepassPipeline : g.meshOpaquePrepassPipeline,
    g.meshFadePrepassPipeline,
    impPrepass,
    true,
    !opaqueAlreadyRan,
    true,
  );
}
