// Allocation-free cull scratch buffers, variant table sync, tile/chunk packing, and compute dispatch for `TreePass`.
import {
  type FrameContext,
  floorMod,
  type PlantTile,
  type RingKey,
  TILE_BASE_M,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import type { HifiFrameContext } from '../frame/hifi-hooks.ts';
import { type Vec2Tuple, wrapWindOriginSU } from '../vegetation-look/wind.ts';
import {
  BAND_BIT_FULL,
  BAND_BIT_IMPOSTOR,
  BAND_BIT_SIMPLE,
  selectTileBands,
  type TreeBandDistances,
} from './bands.ts';
import { type TreeHiZSource, writeTreeCullConfig } from './hiz-cull.ts';
import { type ImpostorAtlas, impostorBoundingSphere } from './impostors.ts';
import { MAX_TREE_VARIANTS, type TreeMeshCache, type TreeVariantAllocation } from './meshes.ts';
import { MAX_TREE_SPECIES, SPECIES_COLOR_FLOATS } from './palette.ts';
import type { TreePreparedMasks } from './pass-draws.ts';
import {
  BUCKET_COUNT,
  BUCKET_GROUPS,
  CULL_CONFIG_BYTES,
  CULL_TILE_STRIDE_BYTES,
  CULL_TILE_STRIDE_FLOATS,
  MAX_CHUNKS,
  MAX_CULL_TILES,
  MAX_VISIBLE_IMPOSTOR,
  MAX_VISIBLE_MESH,
  PERIODIC_ANCHOR_M,
  TILE_ARRIVAL_FADE_MS,
  TILES_PER_WIND_PERIOD,
  TREE_PARAMS_BYTES,
  type TreeGpuHandles,
  VARIANT_INFO_FLOATS,
  VARIANT_TABLE_BYTES,
  WIND_PERIOD_S,
  WORKGROUP_SIZE,
} from './pass-shared.ts';
import {
  MAX_INSTANCES_PER_TILE,
  PACKED_TREE_INSTANCE_BYTES,
  type PackedTileMeta,
  PLANT_TILE_EDGE_M,
  type PlantTileSlot,
  packPlantTile,
  type ResidentPlantDraw,
  type SelectedPlantTile,
} from './residency.ts';
import type { TreeShadowSources } from './shadow-caster.ts';

/** Allocation-free per-pass staging buffers used during culling and variant sync. */
interface TreeCullScratch {
  readonly cullConfigBuf: ArrayBuffer;
  readonly cullConfigF32: Float32Array;
  readonly cullConfigU32: Uint32Array;
  readonly variantTableBuf: ArrayBuffer;
  readonly variantTableF32: Float32Array;
  readonly variantTableU32: Uint32Array;
  readonly cullTileBuf: ArrayBuffer;
  readonly cullTileF32: Float32Array;
  readonly cullTileU32: Uint32Array;
  readonly chunkData: Uint32Array;
  readonly treeParamsData: Float32Array;
  readonly treeParamsU32: Uint32Array;
  readonly lastUploadedTreeParamsU32: Uint32Array;
  readonly windOrigin: Vec2Tuple;
  readonly variantHeightsM: Float32Array;
  readonly variantDeciduous: Uint8Array;
  bucketStrideBytes: number;
  bucketUniformData: ArrayBuffer;
  bucketUniformF32: Float32Array;
  bucketUniformU32: Uint32Array;
}

/** Allocates persistent CPU staging buffers for cull dispatch and uniform uploads. */
export function createTreeCullScratch(): TreeCullScratch {
  const cullConfigBuf = new ArrayBuffer(CULL_CONFIG_BYTES);
  const variantTableBuf = new ArrayBuffer(VARIANT_TABLE_BYTES);
  const cullTileBuf = new ArrayBuffer(MAX_CULL_TILES * CULL_TILE_STRIDE_BYTES);
  const treeParamsData = new Float32Array(8);
  const bucketStrideBytes = 256;
  const bucketUniformData = new ArrayBuffer(BUCKET_COUNT * bucketStrideBytes);
  return {
    cullConfigBuf,
    cullConfigF32: new Float32Array(cullConfigBuf),
    cullConfigU32: new Uint32Array(cullConfigBuf),
    variantTableBuf,
    variantTableF32: new Float32Array(variantTableBuf),
    variantTableU32: new Uint32Array(variantTableBuf),
    cullTileBuf,
    cullTileF32: new Float32Array(cullTileBuf),
    cullTileU32: new Uint32Array(cullTileBuf),
    chunkData: new Uint32Array(MAX_CHUNKS),
    treeParamsData,
    treeParamsU32: new Uint32Array(
      treeParamsData.buffer,
      treeParamsData.byteOffset,
      treeParamsData.length,
    ),
    lastUploadedTreeParamsU32: new Uint32Array(treeParamsData.length),
    windOrigin: [0, 0],
    variantHeightsM: new Float32Array(MAX_TREE_VARIANTS),
    variantDeciduous: new Uint8Array(MAX_TREE_VARIANTS),
    bucketStrideBytes,
    bucketUniformData,
    bucketUniformF32: new Float32Array(bucketUniformData),
    bucketUniformU32: new Uint32Array(bucketUniformData),
  };
}

/** Resizes the bucket uniform staging buffer when `minUniformBufferOffsetAlignment` exceeds 256 B. */
export function ensureTreeBucketUniformCapacity(
  scratch: TreeCullScratch,
  minUniformAlignment: number,
): void {
  const stride = Math.max(256, minUniformAlignment);
  scratch.bucketStrideBytes = stride;
  if (scratch.bucketUniformData.byteLength !== BUCKET_COUNT * stride) {
    scratch.bucketUniformData = new ArrayBuffer(BUCKET_COUNT * stride);
    scratch.bucketUniformF32 = new Float32Array(scratch.bucketUniformData);
    scratch.bucketUniformU32 = new Uint32Array(scratch.bucketUniformData);
  }
}

/** Synchronizes GPU `variantTableBuffer` and `bucketUniformBuffer` from resident mesh/impostor slots. */
export function syncTreeVariantBuffers(
  device: GPUDevice,
  gpu: TreeGpuHandles,
  scratch: TreeCullScratch,
  meshes: TreeMeshCache,
  impostors: ImpostorAtlas,
  speciesPaletteData: Float32Array,
): void {
  if (!gpu.variantTableBuffer || !gpu.bucketUniformBuffer) return;
  const vf = scratch.variantTableF32;
  const vu = scratch.variantTableU32;
  vu.fill(0);
  const bf = scratch.bucketUniformF32;
  const bu = scratch.bucketUniformU32;
  const strideWords = scratch.bucketStrideBytes / 4;
  const slots = meshes.atlas.slots;

  for (let v = 0; v < slots.length && v < MAX_TREE_VARIANTS; v++) {
    const s = slots[v] as TreeVariantAllocation;
    const flags = (s.ready ? 1 : 0) | (impostors.queue.isReady(v) ? 2 : 0);
    const { halfExtent } = impostorBoundingSphere(s.heightM, s.radiusM);
    const vo = v * VARIANT_INFO_FLOATS;
    vu[vo] = s.species >>> 0;
    vu[vo + 1] = flags >>> 0;
    vu[vo + 2] = s.baseVertex >>> 0;
    vu[vo + 3] = 0;
    vu[vo + 4] = s.lod0FirstIndex >>> 0;
    vu[vo + 5] = s.lod0IndexCount >>> 0;
    vu[vo + 6] = s.lod1FirstIndex >>> 0;
    vu[vo + 7] = s.lod1IndexCount >>> 0;
    vf[vo + 8] = s.heightM;
    vf[vo + 9] = s.radiusM;
    vf[vo + 10] = halfExtent;
    vf[vo + 11] = halfExtent;
    scratch.variantHeightsM[v] = s.heightM;
    const spSlot = Math.min(s.species >>> 0, MAX_TREE_SPECIES - 1);
    scratch.variantDeciduous[v] =
      (speciesPaletteData[spSlot * SPECIES_COLOR_FLOATS + 15] ?? 0) > 0.5 ? 1 : 0;

    for (let group = 0; group < BUCKET_GROUPS; group++) {
      const bucket = group * MAX_TREE_VARIANTS + v;
      const bo = bucket * strideWords;
      bu[bo] = bucket >>> 0;
      bu[bo + 1] = s.species >>> 0;
      bu[bo + 2] = v >>> 0;
      bu[bo + 3] = 0;
      bf[bo + 4] = s.heightM;
      bf[bo + 5] = s.radiusM;
      bf[bo + 6] = halfExtent;
      bf[bo + 7] = 0;
    }
  }

  device.queue.writeBuffer(gpu.variantTableBuffer, 0, scratch.variantTableBuf);
  device.queue.writeBuffer(gpu.bucketUniformBuffer, 0, scratch.bucketUniformData);
  gpu.shadowCaster?.markVariantsDirty();
}

export interface TreeParamsUploadState {
  treeParamsFrameSeq: number;
  hasPrevWind: boolean;
  prevWindTime: number;
  prevWindStrength: number;
  hasUploadedTreeParams: boolean;
  lastParamsUploadedBytes: number;
}

/** Uploads wrapped wind time/origin to `treeParamsBuffer`, skipping unchanged duplicate frames. */
export function writeTreeParamsBuffer(
  device: GPUDevice,
  treeParamsBuffer: GPUBuffer | null,
  scratch: TreeCullScratch,
  ctx: HifiFrameContext,
  reducedMotion: boolean,
  windStrength: number,
  state: TreeParamsUploadState,
): void {
  if (!treeParamsBuffer) return;
  const seq = ctx.frameSeq;
  if (seq !== undefined && seq === state.treeParamsFrameSeq) return;
  const curWindTime = reducedMotion ? 0 : floorMod(ctx.timeS, WIND_PERIOD_S);
  const curWindStrength = reducedMotion ? 0 : windStrength;
  const camWindS = floorMod(ctx.view.ts0, TILES_PER_WIND_PERIOD) * TILE_BASE_M + ctx.view.s;
  const windOrigin = wrapWindOriginSU(camWindS, ctx.view.u, scratch.windOrigin);
  const data = scratch.treeParamsData;
  data[0] = curWindTime;
  data[1] = curWindStrength;
  data[2] = state.hasPrevWind ? state.prevWindTime : curWindTime;
  data[3] = state.hasPrevWind ? state.prevWindStrength : curWindStrength;
  data[4] = windOrigin[0];
  data[5] = windOrigin[1];
  data[6] = reducedMotion ? 0 : 1;
  data[7] = 0;
  state.prevWindTime = curWindTime;
  state.prevWindStrength = curWindStrength;
  state.hasPrevWind = true;
  state.treeParamsFrameSeq = seq ?? -1;
  let unchanged = state.hasUploadedTreeParams;
  if (unchanged) {
    const u32 = scratch.treeParamsU32;
    const prevU32 = scratch.lastUploadedTreeParamsU32;
    for (let i = 0; i < u32.length; i++) {
      if (u32[i] !== prevU32[i]) {
        unchanged = false;
        break;
      }
    }
  }
  if (unchanged) {
    state.lastParamsUploadedBytes = 0;
    return;
  }
  scratch.lastUploadedTreeParamsU32.set(scratch.treeParamsU32);
  state.hasUploadedTreeParams = true;
  state.lastParamsUploadedBytes = TREE_PARAMS_BYTES;
  device.queue.writeBuffer(treeParamsBuffer, 0, data);
}

/** Packs visible resident tile descriptors and 64-instance compute chunk descriptors without allocating. */
export function packVisibleTreeTilesAndChunks(
  residentDraws: readonly ResidentPlantDraw[],
  ringRadiusM: number,
  camH: number,
  bands: TreeBandDistances,
  nowMs: number,
  scratch: TreeCullScratch,
  masksOut: TreePreparedMasks,
  variantCount: number,
): { visibleTileCount: number; chunkCount: number } {
  const R = Math.max(1000, ringRadiusM);
  const tileF32 = scratch.cullTileF32;
  const tileU32 = scratch.cullTileU32;
  const chunkData = scratch.chunkData;
  let visibleTileCount = 0;
  let chunkCount = 0;
  let fullMaskLo = 0;
  let fullMaskHi = 0;
  let simpleMaskLo = 0;
  let simpleMaskHi = 0;
  let impostorMaskLo = 0;
  let impostorMaskHi = 0;
  let frameBandMask = 0;

  const maxTiles = Math.min(residentDraws.length, MAX_CULL_TILES);
  for (let i = 0; i < maxTiles; i++) {
    const draw = residentDraws[i] as ResidentPlantDraw;
    const sel: SelectedPlantTile = draw.selected;
    const slot = draw.slot;
    const dzMin = camH < slot.minH ? slot.minH - camH : camH > slot.maxH ? camH - slot.maxH : 0;
    const dzMax = Math.max(Math.abs(camH - slot.minH), Math.abs(camH - slot.maxH));
    // Conservative ring-curvature sagitta shift over the tile's furthest horizontal corner.
    const sagitta = (sel.maxDistM * sel.maxDistM) / (2 * R);
    const minDist3D = Math.max(0, Math.hypot(sel.minDistM, dzMin) - sagitta);
    const maxDist3D = Math.hypot(sel.maxDistM, dzMax + sagitta);
    const bandSel = selectTileBands(minDist3D, maxDist3D, slot.count, bands);
    if (bandSel.bandMask === 0 || bandSel.activePrefix === 0) continue;

    const tileChunks = Math.ceil(bandSel.activePrefix / WORKGROUP_SIZE);
    if (chunkCount + tileChunks > MAX_CHUNKS) break;

    const tIdx = visibleTileCount++;
    const o = tIdx * CULL_TILE_STRIDE_FLOATS;
    tileF32[o] = sel.originCamRelS;
    tileF32[o + 1] = sel.originCamRelU;
    tileF32[o + 2] = floorMod(sel.key.ts * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
    tileF32[o + 3] = floorMod(sel.key.tu * PLANT_TILE_EDGE_M, PERIODIC_ANCHOR_M);
    tileU32[o + 4] = slot.slot >>> 0;
    tileU32[o + 5] = bandSel.activePrefix >>> 0;
    tileU32[o + 6] = bandSel.bandMask >>> 0;
    let tileFadeU16 = 0;
    if (slot.uploadedAtMs > 0 && nowMs >= slot.uploadedAtMs) {
      const elapsedMs = nowMs - slot.uploadedAtMs;
      if (elapsedMs < TILE_ARRIVAL_FADE_MS) {
        const u = elapsedMs / TILE_ARRIVAL_FADE_MS;
        const frac = 0.12 + 0.88 * u * u * (3 - 2 * u);
        tileFadeU16 = Math.max(1, Math.min(65534, Math.round(frac * 65535)));
      } else {
        slot.uploadedAtMs = 0;
      }
    }
    tileU32[o + 7] = tileFadeU16 >>> 0;

    for (let c = 0; c < tileChunks; c++) {
      chunkData[chunkCount++] = ((c << 16) | tIdx) >>> 0;
    }
    if ((bandSel.bandMask & BAND_BIT_FULL) !== 0) {
      fullMaskLo = (fullMaskLo | slot.variantMaskLo) >>> 0;
      fullMaskHi = (fullMaskHi | slot.variantMaskHi) >>> 0;
    }
    if ((bandSel.bandMask & BAND_BIT_SIMPLE) !== 0) {
      simpleMaskLo = (simpleMaskLo | slot.variantMaskLo) >>> 0;
      simpleMaskHi = (simpleMaskHi | slot.variantMaskHi) >>> 0;
    }
    if ((bandSel.bandMask & BAND_BIT_IMPOSTOR) !== 0) {
      impostorMaskLo = (impostorMaskLo | slot.variantMaskLo) >>> 0;
      impostorMaskHi = (impostorMaskHi | slot.variantMaskHi) >>> 0;
    }
    frameBandMask |= bandSel.bandMask;
  }

  masksOut.bandMask = frameBandMask;
  masksOut.variantCount = variantCount;
  masksOut.fullMaskLo = fullMaskLo;
  masksOut.fullMaskHi = fullMaskHi;
  masksOut.simpleMaskLo = simpleMaskLo;
  masksOut.simpleMaskHi = simpleMaskHi;
  masksOut.impostorMaskLo = impostorMaskLo;
  masksOut.impostorMaskHi = impostorMaskHi;
  return { visibleTileCount, chunkCount };
}

/** Uploads cull uniforms/tile/chunk tables and executes `csClear -> csCount -> csPrefixSum -> csScatter`. */
export function dispatchTreeCullPass(
  device: GPUDevice,
  gpu: TreeGpuHandles,
  scratch: TreeCullScratch,
  ctx: HifiFrameContext,
  computeDesc: GPUComputePassDescriptor,
  aspect: number,
  variantCount: number,
  visibleTileCount: number,
  chunkCount: number,
  bands: TreeBandDistances,
  frustumCull: boolean,
  hizCullEnabled: boolean,
  hizSource: TreeHiZSource | null,
  reducedMotion: boolean,
  windStrength: number,
): boolean {
  if (
    !gpu.cullBindGroup ||
    !gpu.cullConfigBuffer ||
    !gpu.cullTilesBuffer ||
    !gpu.chunksBuffer ||
    !gpu.clearPipeline ||
    !gpu.countPipeline ||
    !gpu.prefixPipeline ||
    !gpu.scatterPipeline
  ) {
    return false;
  }
  const impSkipCloseNormal = bands.simpleFadeStartM > 240.0;
  writeTreeCullConfig(scratch.cullConfigF32, scratch.cullConfigU32, {
    yaw: ctx.view.yaw,
    pitch: ctx.view.pitch,
    fovRad: ctx.view.fovRad,
    aspect,
    nearM: NEAR_M,
    variantCount,
    chunkCount,
    maxVisibleMesh: MAX_VISIBLE_MESH,
    maxVisibleImpostor: MAX_VISIBLE_IMPOSTOR,
    frustumCull,
    bands,
    hizEnabled: hizCullEnabled,
    hizSource,
    windStrength: reducedMotion ? 0 : windStrength,
  });
  device.queue.writeBuffer(gpu.cullConfigBuffer, 0, scratch.cullConfigBuf);
  device.queue.writeBuffer(
    gpu.cullTilesBuffer,
    0,
    scratch.cullTileBuf,
    0,
    visibleTileCount * CULL_TILE_STRIDE_BYTES,
  );
  device.queue.writeBuffer(
    gpu.chunksBuffer,
    0,
    scratch.chunkData.buffer,
    scratch.chunkData.byteOffset,
    chunkCount * 4,
  );

  const cpass = ctx.encoder.beginComputePass(computeDesc);
  try {
    cpass.setBindGroup(0, gpu.cullBindGroup);
    cpass.setPipeline(gpu.clearPipeline);
    cpass.dispatchWorkgroups(Math.ceil(BUCKET_COUNT / WORKGROUP_SIZE));
    cpass.setPipeline(gpu.countPipeline);
    cpass.dispatchWorkgroups(chunkCount);
    cpass.setPipeline(gpu.prefixPipeline);
    cpass.dispatchWorkgroups(1);
    cpass.setPipeline(gpu.scatterPipeline);
    cpass.dispatchWorkgroups(chunkCount);
  } finally {
    cpass.end();
  }
  return impSkipCloseNormal;
}

/** Packs a tile into CPU scratch and uploads it into `slotIndex` in `packedPoolBuffer` if non-empty. */
export function packAndUploadTreeTile(
  device: GPUDevice | null,
  packedPoolBuffer: GPUBuffer | null,
  slotIndex: number,
  tile: PlantTile,
  packScratch: Uint32Array,
  variantSlotLookup: (species: number, variant: number) => number,
  oneillWindowFilter: { circumferenceM: number; bandPairs: number },
): PackedTileMeta {
  const meta = packPlantTile(
    tile,
    packScratch,
    variantSlotLookup,
    oneillWindowFilter.bandPairs > 0 ? oneillWindowFilter : null,
  );
  if (meta.count > 0 && device && packedPoolBuffer) {
    const byteOffset = slotIndex * MAX_INSTANCES_PER_TILE * PACKED_TREE_INSTANCE_BYTES;
    device.queue.writeBuffer(
      packedPoolBuffer,
      byteOffset,
      packScratch.buffer,
      packScratch.byteOffset,
      meta.count * PACKED_TREE_INSTANCE_BYTES,
    );
  }
  return meta;
}

interface MutableTreeShadowSources {
  ringKey: RingKey;
  slots: readonly PlantTileSlot[];
  meshes: TreeMeshCache;
  packedPoolBuffer: GPUBuffer;
  poolGen: number;
  variantTableBuffer: GPUBuffer;
  windTimeS: number;
  windStrength: number;
  variantCount: number;
  bucketHeightsM: Float32Array;
  seasonLeaf: number;
  variantDeciduous: Uint8Array;
}

/** Preallocates a reusable `TreeShadowSources` scratch object tied to `scratch`. */
export function createTreeShadowSourcesScratch(scratch: TreeCullScratch): MutableTreeShadowSources {
  return {
    ringKey: '',
    slots: [],
    meshes: undefined as unknown as TreeMeshCache,
    packedPoolBuffer: undefined as unknown as GPUBuffer,
    poolGen: 0,
    variantTableBuffer: undefined as unknown as GPUBuffer,
    windTimeS: 0,
    windStrength: 0,
    variantCount: 0,
    bucketHeightsM: scratch.variantHeightsM,
    seasonLeaf: 1,
    variantDeciduous: scratch.variantDeciduous,
  };
}

/** Populates reusable `TreeShadowSources` scratch without allocating per shadow pass. */
export function fillTreeShadowSources(
  out: MutableTreeShadowSources,
  baseCtx: FrameContext,
  gpu: TreeGpuHandles,
  scratch: TreeCullScratch,
  ringKey: RingKey,
  slots: readonly PlantTileSlot[],
  reducedMotion: boolean,
  windStrength: number,
  seasonLeaf: number,
  variantCount: number,
): TreeShadowSources | null {
  if (!gpu.meshes || !gpu.packedPoolBuffer || !gpu.variantTableBuffer) return null;
  out.ringKey = ringKey;
  out.slots = slots;
  out.meshes = gpu.meshes;
  out.packedPoolBuffer = gpu.packedPoolBuffer;
  out.poolGen = gpu.poolGen;
  out.variantTableBuffer = gpu.variantTableBuffer;
  out.windTimeS = reducedMotion ? 0 : floorMod(baseCtx.timeS, WIND_PERIOD_S);
  out.windStrength = reducedMotion ? 0 : windStrength;
  out.variantCount = variantCount;
  out.bucketHeightsM = scratch.variantHeightsM;
  out.seasonLeaf = seasonLeaf;
  out.variantDeciduous = scratch.variantDeciduous;
  return out;
}
