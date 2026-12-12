// Level-2 (256 m) plant tile selection, nearest-first streaming over JobPool<GenJob, GenResult>,
// fixed-capacity LRU slot pool, uploadBytesPerFrame budgeting, and compact 16-byte GPU packing.
//
// Pure CPU logic so ordering, wrap-seam accuracy, LRU eviction, and upload caps are tested in Node
// without WebGPU. Mirrors render-terrain's level-2 tile coordinates (`PLANT_TILE_LEVEL = 2`).
import {
  floorMod,
  PLANT_FIELD,
  PLANT_INSTANCE_FLOATS,
  PLANT_TILE_LEVEL,
  type PlantTile,
  type Quality,
  type RingKey,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  TREE_VARIANTS,
  tileEdgeM,
  tileKeyString,
  tilesAround,
  tilesMetric,
} from '@arcward/core';
import { obs } from '@arcward/obs';
import { CancelledError } from '@arcward/transport';
import { NEAR_M } from '../frame/camera.ts';
import { deltaAlong } from '../frame/view.ts';
import { isCappedCylinder, isOneillWindowStrip, windowBandPairCount } from '../sky/oneill.ts';
import { UploadBudget } from '../terrain/cache.ts';
import type { TileJobClient } from '../terrain/stream.ts';
import { packPlantTileWasm, selectPlantTilesWasm } from './wasm.ts';

/** Edge length of a level-2 plant tile, metres (256 m). */
export const PLANT_TILE_EDGE_M = tileEdgeM(PLANT_TILE_LEVEL);
/** Level-0 tiles along one edge of a level-2 plant tile (4). */
const LEVEL0_PER_PLANT_TILE = 1 << PLANT_TILE_LEVEL;
/** Hard cap matching worldgen-plants (4,096 instances per 256 m tile). */
export const MAX_INSTANCES_PER_TILE = 4096;
/** Compact GPU encoding per tree instance: 4 x u32 = 16 bytes. */
export const PACKED_TREE_INSTANCE_U32S = 4;
export const PACKED_TREE_INSTANCE_BYTES = PACKED_TREE_INSTANCE_U32S * 4;
/** Maximum uniform scale representable in the u16 packed field (precision ~0.00024). */
export const MAX_PACKED_TREE_SCALE = 16;

const INV_TWO_PI = 1 / (Math.PI * 2);
const TWO_PI = Math.PI * 2;
/** Keep a full 360-degree safety ring near the camera resident so fast turns never expose empty tiles. */
const NEAR_KEEP_RADIUS_M = 512;
/** Delay (ms) before retrying a failed genPlants job. */
const FAILURE_RETRY_MS = 2000;

const _f32 = new Float32Array(1);
const _u32 = new Uint32Array(_f32.buffer);

function floatToU32Bits(v: number): number {
  _f32[0] = v;
  return _u32[0] ?? 0;
}

function u32BitsToFloat(bits: number): number {
  _u32[0] = bits;
  return _f32[0] ?? 0;
}

function clampU16(norm: number): number {
  if (!Number.isFinite(norm) || norm <= 0) return 0;
  if (norm >= 1) return 65535;
  return Math.round(norm * 65535);
}

export interface PackedTileMeta {
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
}

const DEFAULT_BANDED_STRIP = { ends: 'caps', bands: 6 } as const;

/**
 * Number of O'Neill Option B `(land + window)` strip pairs for tree placement and culling.
 * Handles explicit `bands` (`6` -> `3` pairs, odd `3` -> `3` pairs) as well as defaulted
 * `ends: 'caps'` + `generator: 'oneill-banded-v1'` specs where `bands` is omitted (`3` pairs).
 * Returns `0` for open rings and Option A continuous-land cylinders.
 */
export function treeOneillBandPairCount(
  ring:
    | Pick<RingSpec, 'ends' | 'bands' | 'generator'>
    | { readonly ends?: unknown; readonly bands?: unknown; readonly generator?: unknown }
    | null
    | undefined,
): number {
  if (!isCappedCylinder(ring)) return 0;
  const rawBands = ring && 'bands' in ring ? ring.bands : undefined;
  if (
    rawBands === undefined &&
    ring &&
    'generator' in ring &&
    ring.generator === 'oneill-banded-v1'
  ) {
    return windowBandPairCount(DEFAULT_BANDED_STRIP);
  }
  return windowBandPairCount(ring);
}

/**
 * Multi-tile wrap-safe O'Neill Option B glass-bay predicate matching `oneill-banded-v1`
 * (`absS = pos.ts0 * TILE_BASE_M + pos.s`, wrapped over `ring.circumferenceM`).
 */
export function isTreePosInOneillWindow(
  ring: Pick<RingSpec, 'ends' | 'bands' | 'generator' | 'circumferenceM'> | null | undefined,
  pos: Pick<RingPos, 'ts0' | 's'>,
): boolean {
  const pairs = treeOneillBandPairCount(ring);
  if (pairs <= 0 || !ring) return false;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0 || !Number.isFinite(pos.ts0) || !Number.isFinite(pos.s)) {
    return false;
  }
  const absS = pos.ts0 * TILE_BASE_M + pos.s;
  const sNorm = floorMod(absS, C) / C;
  if (ring.bands === undefined && ring.generator === 'oneill-banded-v1') {
    return isOneillWindowStrip(DEFAULT_BANDED_STRIP, sNorm);
  }
  return isOneillWindowStrip(ring, sNorm);
}

/** Optional O'Neill Option B window-strip exclusion parameters for `packPlantTile`. */
export interface PlantOneillWindowFilter {
  readonly circumferenceM: number;
  readonly bandPairs: number;
}

/**
 * True when an entire circumferential span `[s0, s1]` lies strictly inside a single O'Neill
 * Option B transparent window strip (`p = fract(sNorm * bandPairs) >= 0.5`).
 */
export function isPlantSpanStrictlyInOneillWindow(
  s0: number,
  s1: number,
  circumferenceM: number,
  bandPairs: number,
): boolean {
  if (
    !Number.isFinite(bandPairs) ||
    bandPairs <= 0 ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(s0) ||
    !Number.isFinite(s1)
  ) {
    return false;
  }
  const span = s1 - s0;
  if (!(span >= 0)) return false;
  const stripWidthM = circumferenceM / (2 * bandPairs);
  if (span >= stripWidthM) return false;
  const p0 = floorMod((floorMod(s0, circumferenceM) / circumferenceM) * bandPairs, 1);
  const pSpan = (span / circumferenceM) * bandPairs;
  return p0 >= 0.5 && p0 + pSpan <= 1.0;
}

/**
 * True when an entire circumferential span `[s0, s1]` lies strictly inside a single O'Neill
 * Option B land strip (`p < 0.5`), or when Option B window strips are inactive (`bandPairs <= 0`).
 */
export function isPlantSpanStrictlyInOneillLand(
  s0: number,
  s1: number,
  circumferenceM: number,
  bandPairs: number,
): boolean {
  if (!Number.isFinite(bandPairs) || bandPairs <= 0) return true;
  if (
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0) ||
    !Number.isFinite(s0) ||
    !Number.isFinite(s1)
  ) {
    return false;
  }
  const span = s1 - s0;
  if (!(span >= 0)) return false;
  const stripWidthM = circumferenceM / (2 * bandPairs);
  if (span >= stripWidthM) return false;
  const p0 = floorMod((floorMod(s0, circumferenceM) / circumferenceM) * bandPairs, 1);
  const pSpan = (span / circumferenceM) * bandPairs;
  return p0 < 0.5 && p0 + pSpan <= 0.5;
}

/**
 * Packs a rank-sorted `PlantTile` into 16-byte GPU words in place (zero heap allocation):
 *   word 0: low16 = ds in [0, 256], high16 = du in [0, 256]
 *   word 1: f32 bit pattern of terrain height `h` (metres above datum)
 *   word 2: low16 = yaw in [0, 2pi), high16 = scale in [0, 16]
 *   word 3: bits 0..7 = variantSlot (0..63), bits 8..17 = tint (0..1023),
 *           bits 18..29 = rankIndex (0..4095), bits 30..31 = reserved (0)
 *
 * `variantSlotOf(species, variant)` maps each pair to a compact GPU slot `[0, 63]` or `-1` to skip.
 */
export function packPlantTile(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null = null,
): PackedTileMeta {
  return packPlantTileCore(tile, out, variantSlotOf, true, oneillWindowFilter);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function packPlantTileTs(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null = null,
): PackedTileMeta {
  return packPlantTileCore(tile, out, variantSlotOf, false, oneillWindowFilter);
}

function packPlantTileCore(
  tile: PlantTile,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  useWasm: boolean,
  oneillWindowFilter: PlantOneillWindowFilter | null,
): PackedTileMeta {
  const src = tile.instances;
  const maxBySrc = Math.floor(src.length / PLANT_INSTANCE_FLOATS);
  const maxByOut = Math.floor(out.length / PACKED_TREE_INSTANCE_U32S);
  const rawCount = Math.min(tile.count, maxBySrc, MAX_INSTANCES_PER_TILE);
  if (rawCount <= 0 || maxByOut <= 0) {
    return { count: 0, minH: 0, maxH: 0, variantMaskLo: 0, variantMaskHi: 0 };
  }

  let activeFilter: PlantOneillWindowFilter | null = null;
  if (
    oneillWindowFilter &&
    Number.isFinite(oneillWindowFilter.bandPairs) &&
    oneillWindowFilter.bandPairs > 0 &&
    Number.isFinite(oneillWindowFilter.circumferenceM) &&
    oneillWindowFilter.circumferenceM > 0
  ) {
    const tileS0 = tile.key.ts * PLANT_TILE_EDGE_M;
    const tileS1 = tileS0 + PLANT_TILE_EDGE_M;
    if (
      isPlantSpanStrictlyInOneillWindow(
        tileS0,
        tileS1,
        oneillWindowFilter.circumferenceM,
        oneillWindowFilter.bandPairs,
      )
    ) {
      return { count: 0, minH: 0, maxH: 0, variantMaskLo: 0, variantMaskHi: 0 };
    }
    if (
      !isPlantSpanStrictlyInOneillLand(
        tileS0,
        tileS1,
        oneillWindowFilter.circumferenceM,
        oneillWindowFilter.bandPairs,
      )
    ) {
      activeFilter = oneillWindowFilter;
    }
  }

  if (useWasm && activeFilter === null) {
    const wasmMeta = packPlantTileWasm(tile, rawCount, maxByOut, out, variantSlotOf);
    if (wasmMeta !== null) return wasmMeta;
  }

  return packPlantTileValidatedTs(tile, rawCount, maxByOut, out, variantSlotOf, activeFilter);
}

function packPlantTileValidatedTs(
  tile: PlantTile,
  rawCount: number,
  maxByOut: number,
  out: Uint32Array,
  variantSlotOf: (species: number, variant: number) => number,
  oneillWindowFilter: PlantOneillWindowFilter | null,
): PackedTileMeta {
  const src = tile.instances;
  const invEdge = 1 / PLANT_TILE_EDGE_M;
  const invScale = 1 / MAX_PACKED_TREE_SCALE;
  const tileS0 = tile.key.ts * PLANT_TILE_EDGE_M;
  const filterC = oneillWindowFilter?.circumferenceM ?? 0;
  const filterPairs = oneillWindowFilter?.bandPairs ?? 0;

  let written = 0;
  let minH = Number.POSITIVE_INFINITY;
  let maxH = Number.NEGATIVE_INFINITY;
  let maskLo = 0;
  let maskHi = 0;

  for (let i = 0; i < rawCount && written < maxByOut; i++) {
    const so = i * PLANT_INSTANCE_FLOATS;
    const species = Math.round(src[so + PLANT_FIELD.species] ?? -1);
    const variant = Math.round(src[so + PLANT_FIELD.variant] ?? -1);
    if (species < 0 || variant < 0 || variant >= TREE_VARIANTS) continue;
    const vSlot = variantSlotOf(species, variant);
    if (vSlot < 0 || vSlot >= 64) continue;

    const ds = src[so + PLANT_FIELD.ds] ?? 0;
    const du = src[so + PLANT_FIELD.du] ?? 0;
    const h = src[so + PLANT_FIELD.h] ?? 0;
    const rawYaw = src[so + PLANT_FIELD.yaw] ?? 0;
    const scale = src[so + PLANT_FIELD.scale] ?? 1;
    const rawTint = src[so + PLANT_FIELD.tint] ?? 0;
    if (
      !Number.isFinite(ds) ||
      !Number.isFinite(du) ||
      !Number.isFinite(h) ||
      !Number.isFinite(rawYaw) ||
      !Number.isFinite(scale) ||
      scale <= 0
    ) {
      continue;
    }
    if (filterPairs > 0) {
      const worldS = tileS0 + ds;
      const phase = floorMod((floorMod(worldS, filterC) / filterC) * filterPairs, 1);
      if (phase >= 0.5) continue;
    }
    const yaw = floorMod(rawYaw, TWO_PI);
    const tint = Number.isFinite(rawTint) ? rawTint : 0;

    const qDs = clampU16(ds * invEdge);
    const qDu = clampU16(du * invEdge);
    const qYaw = clampU16(yaw * INV_TWO_PI);
    const qScale = clampU16(scale * invScale);
    const qTint = tint <= 0 ? 0 : tint >= 1 ? 1023 : Math.round(tint * 1023);
    // Encode normalized rank into 0..4095 so distant prefix boundaries stay accurate even if some
    // source rows were filtered out.
    const rank12 = rawCount > 0 ? Math.min(4095, Math.floor((i * 4096) / rawCount)) : 0;

    const dst = written * PACKED_TREE_INSTANCE_U32S;
    out[dst] = (qDs | (qDu << 16)) >>> 0;
    out[dst + 1] = floatToU32Bits(h);
    out[dst + 2] = (qYaw | (qScale << 16)) >>> 0;
    out[dst + 3] = ((vSlot & 0xff) | ((qTint & 0x3ff) << 8) | ((rank12 & 0xfff) << 18)) >>> 0;

    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    if (vSlot < 32) maskLo = (maskLo | (1 << vSlot)) >>> 0;
    else maskHi = (maskHi | (1 << (vSlot - 32))) >>> 0;
    written++;
  }

  return {
    count: written,
    minH: written > 0 ? minH : 0,
    maxH: written > 0 ? maxH : 0,
    variantMaskLo: maskLo,
    variantMaskHi: maskHi,
  };
}

export interface UnpackedPlantInstance {
  ds: number;
  du: number;
  h: number;
  yaw: number;
  scale: number;
  variantSlot: number;
  tint: number;
  rankNorm: number;
}

/** Pure inverse of `packPlantTile` (matching the bit unpacking in `cull.wgsl`). */
export function unpackPlantInstance(packed: Uint32Array, index: number): UnpackedPlantInstance {
  const o = index * PACKED_TREE_INSTANCE_U32S;
  const w0 = packed[o] ?? 0;
  const w1 = packed[o + 1] ?? 0;
  const w2 = packed[o + 2] ?? 0;
  const w3 = packed[o + 3] ?? 0;
  return {
    ds: ((w0 & 0xffff) / 65535) * PLANT_TILE_EDGE_M,
    du: (((w0 >>> 16) & 0xffff) / 65535) * PLANT_TILE_EDGE_M,
    h: u32BitsToFloat(w1),
    yaw: ((w2 & 0xffff) / 65535) * TWO_PI,
    scale: (((w2 >>> 16) & 0xffff) / 65535) * MAX_PACKED_TREE_SCALE,
    variantSlot: w3 & 0xff,
    tint: ((w3 >>> 8) & 0x3ff) / 1023,
    rankNorm: ((w3 >>> 18) & 0xfff) / 4096,
  };
}

export interface SelectedPlantTile {
  key: TileKey;
  keyStr: string;
  /** Exact camera-relative corner offset along s, metres (computed in float64). */
  originCamRelS: number;
  /** Exact camera-relative corner offset across u, metres (computed in float64). */
  originCamRelU: number;
  /** Closest horizontal distance from camera to tile footprint, metres. */
  minDistM: number;
  /** Farthest horizontal distance from camera to tile footprint, metres. */
  maxDistM: number;
  /** True if the tile lies inside the camera's horizontal wedge (or near safety disc). */
  inView: boolean;
}

export interface PlantSelectScratch {
  tiles: SelectedPlantTile[];
  count: number;
}

export function createPlantSelectScratch(initialCapacity = 512): PlantSelectScratch {
  const tiles: SelectedPlantTile[] = new Array(initialCapacity);
  for (let i = 0; i < initialCapacity; i++) {
    tiles[i] = {
      key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
      keyStr: '',
      originCamRelS: 0,
      originCamRelU: 0,
      minDistM: 0,
      maxDistM: 0,
      inView: true,
    };
  }
  return { tiles, count: 0 };
}

export interface PlantSelectParams {
  ring: RingSpec;
  cam: RingPos;
  maxDistM: number;
  yaw: number;
  pitch: number;
  fovRad: number;
  aspect: number;
  frustumCull?: boolean;
}

/**
 * Collects every level-2 plant tile within horizontal radius `maxDistM` of `cam`, respecting
 * ring width `[-W/2, +W/2]` and exact wrap modulo `tilesAround(2, C)` (safe on great rings),
 * marks `inView` against height-independent horizontal frustum wedge planes, and sorts strictly
 * nearest-first by `minDistM`.
 */
export function selectPlantTilesInto(
  params: PlantSelectParams,
  scratch: PlantSelectScratch,
): number {
  const { ring, cam, maxDistM, yaw, pitch, fovRad, aspect } = params;
  const frustumCull = params.frustumCull ?? true;
  if (
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(fovRad) ||
    !Number.isFinite(aspect)
  ) {
    scratch.count = 0;
    return 0;
  }

  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const edge = PLANT_TILE_EDGE_M;
  const nAround = tilesAround(PLANT_TILE_LEVEL, C);

  const carry0 = Math.floor(cam.s / TILE_BASE_M);
  const camTs0 = cam.ts0 + carry0;
  const camTs2 = floorMod(Math.floor(camTs0 / LEVEL0_PER_PLANT_TILE), nAround);
  const camTu2 = Math.floor(cam.u / edge);
  const span = Math.ceil(maxDistM / edge) + 1;

  const minRimTu = Math.floor(-halfW / edge);
  const maxRimTu = Math.ceil(halfW / edge) - 1;
  const tuStart = Math.max(minRimTu, camTu2 - span);
  const tuEnd = Math.min(maxRimTu, camTu2 + span);

  // Height-independent horizontal wedge planes matching terrain/select.ts.
  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const rx = -sy;
  const ry = cy;
  const f = 1 / Math.tan(Math.max(0.1, fovRad) * 0.5);
  const fa = f / Math.max(0.1, aspect);
  const denom = cp - Math.abs(sp) / f;
  const useWedge = frustumCull && denom > 1e-4;
  const lNx = cy + denom * fa * rx;
  const lNy = sy + denom * fa * ry;
  const rNx = cy - denom * fa * rx;
  const rNy = sy - denom * fa * ry;
  const behindCut = denom * NEAR_M;

  // Pad horizontal test slightly for wide tree crowns and enlarged distant impostors.
  const maxDistSq = maxDistM * maxDistM;

  if (tuEnd < tuStart) {
    scratch.count = 0;
    return 0;
  }

  const bandPairs = treeOneillBandPairCount(ring);
  if (bandPairs === 0 && maxDistM <= 1e6 && Number.isFinite(maxDistSq)) {
    const wasmCount = selectPlantTilesWasm(
      {
        camTs0: cam.ts0,
        camS: cam.s,
        camU: cam.u,
        circ: C,
        halfW,
        maxDistSq,
        cy,
        sy,
        lNx,
        lNy,
        rNx,
        rNy,
        behindCut,
        camTs2,
        nAround,
        span,
        tuStart,
        tuEnd,
        useWedge,
      },
      scratch,
    );
    if (wasmCount >= 0) return wasmCount;
  }

  return selectPlantTilesTs(params, scratch);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function selectPlantTilesTs(params: PlantSelectParams, scratch: PlantSelectScratch): number {
  const { ring, cam, maxDistM, yaw, pitch, fovRad, aspect } = params;
  const frustumCull = params.frustumCull ?? true;
  if (
    !Number.isFinite(maxDistM) ||
    maxDistM <= 0 ||
    !Number.isFinite(cam.ts0) ||
    !Number.isFinite(cam.s) ||
    !Number.isFinite(cam.u) ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    ring.widthM <= 0 ||
    !Number.isFinite(yaw) ||
    !Number.isFinite(pitch) ||
    !Number.isFinite(fovRad) ||
    !Number.isFinite(aspect)
  ) {
    scratch.count = 0;
    return 0;
  }

  const C = ring.circumferenceM;
  const halfW = ring.widthM * 0.5;
  const edge = PLANT_TILE_EDGE_M;
  const halfEdge = edge * 0.5;
  const nAround = tilesAround(PLANT_TILE_LEVEL, C);

  const carry0 = Math.floor(cam.s / TILE_BASE_M);
  const camTs0 = cam.ts0 + carry0;
  const camTs2 = floorMod(Math.floor(camTs0 / LEVEL0_PER_PLANT_TILE), nAround);
  const camTu2 = Math.floor(cam.u / edge);
  const span = Math.ceil(maxDistM / edge) + 1;

  const minRimTu = Math.floor(-halfW / edge);
  const maxRimTu = Math.ceil(halfW / edge) - 1;
  const tuStart = Math.max(minRimTu, camTu2 - span);
  const tuEnd = Math.min(maxRimTu, camTu2 + span);

  const cy = Math.cos(yaw);
  const sy = Math.sin(yaw);
  const cp = Math.cos(pitch);
  const sp = Math.sin(pitch);
  const rx = -sy;
  const ry = cy;
  const f = 1 / Math.tan(Math.max(0.1, fovRad) * 0.5);
  const fa = f / Math.max(0.1, aspect);
  const denom = cp - Math.abs(sp) / f;
  const useWedge = frustumCull && denom > 1e-4;
  const lNx = cy + denom * fa * rx;
  const lNy = sy + denom * fa * ry;
  const rNx = cy - denom * fa * rx;
  const rNy = sy - denom * fa * ry;
  const behindCut = denom * NEAR_M;

  const padM = 36;
  const maxDistSq = maxDistM * maxDistM;
  const bandPairs = treeOneillBandPairCount(ring);

  let count = 0;
  const visit = (ts: number, tu: number): void => {
    const u0 = tu * edge;
    const u1 = u0 + edge;
    if (u1 <= -halfW || u0 >= halfW) return;
    if (
      bandPairs > 0 &&
      isPlantSpanStrictlyInOneillWindow(ts * edge, (ts + 1) * edge, C, bandPairs)
    ) {
      return;
    }

    const centerTs0 = ts * LEVEL0_PER_PLANT_TILE + (LEVEL0_PER_PLANT_TILE >> 1);
    const dsCenter = deltaAlong(cam.ts0, cam.s, centerTs0, 0, C);
    const ds0 = dsCenter - halfEdge;
    const ds1 = dsCenter + halfEdge;
    const du0 = u0 - cam.u;
    const du1 = u1 - cam.u;

    const clampS = ds0 > 0 ? ds0 : Math.min(0, ds1);
    const clampU = du0 > 0 ? du0 : Math.min(0, du1);
    const minDistSq = clampS * clampS + clampU * clampU;
    if (minDistSq > maxDistSq) return;

    const minDistM = Math.sqrt(minDistSq);
    let inView = true;
    if (useWedge && minDistM > NEAR_KEEP_RADIUS_M) {
      const pDs0 = ds0 - padM;
      const pDs1 = ds1 + padM;
      const pDu0 = du0 - padM;
      const pDu1 = du1 + padM;
      const fwdMax = (cy >= 0 ? pDs1 : pDs0) * cy + (sy >= 0 ? pDu1 : pDu0) * sy;
      const leftMax = (lNx >= 0 ? pDs1 : pDs0) * lNx + (lNy >= 0 ? pDu1 : pDu0) * lNy;
      const rightMax = (rNx >= 0 ? pDs1 : pDs0) * rNx + (rNy >= 0 ? pDu1 : pDu0) * rNy;
      if (fwdMax < behindCut || leftMax < 0 || rightMax < 0) {
        inView = false;
      }
    }

    const farS = Math.max(Math.abs(ds0), Math.abs(ds1));
    const farU = Math.max(Math.abs(du0), Math.abs(du1));
    const maxDistCorner = Math.hypot(farS, farU);

    let slot = scratch.tiles[count];
    if (!slot) {
      slot = {
        key: { level: PLANT_TILE_LEVEL, ts: 0, tu: 0 },
        keyStr: '',
        originCamRelS: 0,
        originCamRelU: 0,
        minDistM: 0,
        maxDistM: 0,
        inView: true,
      };
      scratch.tiles[count] = slot;
    }
    if (slot.key.ts !== ts || slot.key.tu !== tu || slot.keyStr === '') {
      slot.key.ts = ts;
      slot.key.tu = tu;
      slot.keyStr = `2/${ts}/${tu}`;
    }
    slot.originCamRelS = ds0;
    slot.originCamRelU = du0;
    slot.minDistM = minDistM;
    slot.maxDistM = maxDistCorner;
    slot.inView = inView;
    count++;
  };

  if (span * 2 + 1 >= nAround) {
    for (let i = 0; i < nAround; i++) {
      const ts = floorMod(camTs2 + i, nAround);
      for (let tu = tuStart; tu <= tuEnd; tu++) visit(ts, tu);
    }
  } else {
    for (let dts = -span; dts <= span; dts++) {
      const ts = floorMod(camTs2 + dts, nAround);
      for (let tu = tuStart; tu <= tuEnd; tu++) visit(ts, tu);
    }
  }

  // Insertion sort on tile slice (at most ~485 items, allocation-free).
  const arr = scratch.tiles;
  for (let i = 1; i < count; i++) {
    const cur = arr[i] as SelectedPlantTile;
    const d = cur.minDistM;
    let j = i - 1;
    while (j >= 0 && (arr[j] as SelectedPlantTile).minDistM > d) {
      arr[j + 1] = arr[j] as SelectedPlantTile;
      j--;
    }
    arr[j + 1] = cur;
  }

  scratch.count = count;
  return count;
}

export interface TreeResidencyConfig {
  capacity: number;
  uploadBytesPerFrame: number;
  maxOutstanding: number;
}

/** Fixed pool capacity and upload cap sized so the full flying view wedge fits without thrashing. */
export function qualityTreeResidencyConfig(quality: Quality): TreeResidencyConfig {
  if (quality === 'high') {
    return {
      capacity: 512,
      uploadBytesPerFrame: 1024 * 1024,
      maxOutstanding: 128,
    };
  }
  return {
    capacity: 224,
    uploadBytesPerFrame: 384 * 1024,
    maxOutstanding: 64,
  };
}

export interface PlantTileSlot {
  readonly slot: number;
  occupied: boolean;
  keyStr: string;
  ringKey: RingKey;
  ts: number;
  tu: number;
  count: number;
  minH: number;
  maxH: number;
  variantMaskLo: number;
  variantMaskHi: number;
  lastUsedFrame: number;
  prev: number;
  next: number;
}

/**
 * Fixed-capacity O(1) LRU pool of plant tile storage slots with same-frame pin protection so
 * incoming uploads never overwrite a tile already active during the current frame.
 */
export class PlantTilePool {
  readonly capacity: number;
  readonly #slots: PlantTileSlot[];
  readonly #byKey = new Map<string, number>();
  readonly #free: number[];
  #head = -1;
  #tail = -1;
  #size = 0;
  #evictions = 0;

  constructor(capacity: number) {
    const cap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    this.capacity = cap;
    this.#slots = new Array(cap);
    this.#free = new Array(cap);
    for (let i = 0; i < cap; i++) {
      this.#slots[i] = {
        slot: i,
        occupied: false,
        keyStr: '',
        ringKey: '',
        ts: 0,
        tu: 0,
        count: 0,
        minH: 0,
        maxH: 0,
        variantMaskLo: 0,
        variantMaskHi: 0,
        lastUsedFrame: -1,
        prev: -1,
        next: -1,
      };
      this.#free[i] = cap - 1 - i;
    }
  }

  get size(): number {
    return this.#size;
  }

  get evictions(): number {
    return this.#evictions;
  }

  /** Fixed-capacity slot array for zero-allocation iteration over occupied tiles. */
  get slots(): readonly PlantTileSlot[] {
    return this.#slots;
  }

  get(key: TileKey, ringKey: RingKey): PlantTileSlot | null {
    return this.getByString(tileKeyString(key), ringKey);
  }

  getByString(keyStr: string, ringKey: RingKey): PlantTileSlot | null {
    const idx = this.#byKey.get(keyStr);
    if (idx === undefined) return null;
    const s = this.#slots[idx] as PlantTileSlot;
    return s.occupied && s.ringKey === ringKey ? s : null;
  }

  touch(key: TileKey, ringKey: RingKey, frame: number): PlantTileSlot | null {
    return this.touchByString(tileKeyString(key), ringKey, frame);
  }

  touchByString(keyStr: string, ringKey: RingKey, frame: number): PlantTileSlot | null {
    const s = this.getByString(keyStr, ringKey);
    if (!s) return null;
    s.lastUsedFrame = frame;
    this.#moveToHead(s.slot);
    return s;
  }

  allocate(
    key: TileKey,
    ringKey: RingKey,
    count: number,
    minH: number,
    maxH: number,
    variantMaskLo: number,
    variantMaskHi: number,
    frame: number,
    keyStr: string = tileKeyString(key),
  ): PlantTileSlot | null {
    const existing = this.#byKey.get(keyStr);
    let slot: PlantTileSlot;
    if (existing !== undefined) {
      slot = this.#slots[existing] as PlantTileSlot;
      this.#moveToHead(slot.slot);
    } else if (this.#free.length > 0) {
      const idx = this.#free.pop() as number;
      slot = this.#slots[idx] as PlantTileSlot;
      this.#size++;
      this.#insertHead(idx);
    } else {
      let victim = this.#tail;
      while (victim !== -1) {
        const cand = this.#slots[victim] as PlantTileSlot;
        if (cand.lastUsedFrame < frame) break;
        victim = cand.prev;
      }
      if (victim === -1) return null;
      slot = this.#slots[victim] as PlantTileSlot;
      this.#byKey.delete(slot.keyStr);
      this.#evictions++;
      this.#moveToHead(victim);
    }

    slot.occupied = true;
    slot.keyStr = keyStr;
    slot.ringKey = ringKey;
    slot.ts = key.ts;
    slot.tu = key.tu;
    slot.count = count;
    slot.minH = minH;
    slot.maxH = maxH;
    slot.variantMaskLo = variantMaskLo >>> 0;
    slot.variantMaskHi = variantMaskHi >>> 0;
    slot.lastUsedFrame = frame;
    this.#byKey.set(keyStr, slot.slot);
    return slot;
  }

  clear(): void {
    this.#byKey.clear();
    this.#free.length = 0;
    this.#head = -1;
    this.#tail = -1;
    this.#size = 0;
    for (let i = 0; i < this.capacity; i++) {
      const s = this.#slots[i] as PlantTileSlot;
      s.occupied = false;
      s.keyStr = '';
      s.ringKey = '';
      s.count = 0;
      s.variantMaskLo = 0;
      s.variantMaskHi = 0;
      s.lastUsedFrame = -1;
      s.prev = -1;
      s.next = -1;
      this.#free.push(this.capacity - 1 - i);
    }
  }

  #insertHead(idx: number): void {
    const s = this.#slots[idx] as PlantTileSlot;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as PlantTileSlot).prev = idx;
    else this.#tail = idx;
    this.#head = idx;
  }

  #moveToHead(idx: number): void {
    if (idx === this.#head) return;
    const s = this.#slots[idx] as PlantTileSlot;
    if (s.prev !== -1) (this.#slots[s.prev] as PlantTileSlot).next = s.next;
    if (s.next !== -1) (this.#slots[s.next] as PlantTileSlot).prev = s.prev;
    if (idx === this.#tail) this.#tail = s.prev;
    s.prev = -1;
    s.next = this.#head;
    if (this.#head !== -1) (this.#slots[this.#head] as PlantTileSlot).prev = idx;
    else this.#tail = idx;
    this.#head = idx;
  }
}

export interface PlantResidencyStats {
  requested: number;
  completed: number;
  cancelled: number;
  failed: number;
  uploaded: number;
  uploadedBytes: number;
  evictions: number;
  inFlight: number;
  readyQueue: number;
  missingTiles: number;
}

export interface ResidentPlantDraw {
  selected: SelectedPlantTile;
  slot: PlantTileSlot;
}

interface PendingPlantJob {
  id: number;
  key: TileKey;
  keyStr: string;
  ringKey: RingKey;
  priority: number;
  cancelled: boolean;
}

interface ReadyPlantTile {
  data: PlantTile;
  keyStr: string;
  priority: number;
  byteLength: number;
}

export interface PlantResidencyOptions {
  capacity?: number;
  maxOutstanding?: number;
}

/**
 * Streams level-2 `genPlants` tiles nearest-first into a fixed-capacity `PlantTilePool`,
 * throttling uploads to `uploadBytesPerFrame` and cancelling stale or out-of-range requests.
 */
export class PlantResidency {
  #pool: TileJobClient | null;
  #tilePool: PlantTilePool;
  #maxOutstanding: number;
  readonly #inFlight = new Map<string, PendingPlantJob>();
  readonly #ready = new Map<string, ReadyPlantTile>();
  readonly #wantedPriority = new Map<string, number>();
  readonly #readyList: ReadyPlantTile[] = [];
  readonly #draws: ResidentPlantDraw[] = [];
  readonly #uploadBudget = new UploadBudget(0);
  readonly #failedUntil = new Map<string, number>();
  /** Resident tiles whose content changed (planted groves): fetched again, drawn meanwhile. */
  readonly #stale = new Set<string>();
  #ringKey: RingKey = '';
  #epoch = 0;

  readonly stats: PlantResidencyStats = {
    requested: 0,
    completed: 0,
    cancelled: 0,
    failed: 0,
    uploaded: 0,
    uploadedBytes: 0,
    evictions: 0,
    inFlight: 0,
    readyQueue: 0,
    missingTiles: 0,
  };

  constructor(pool: TileJobClient | null, opts: PlantResidencyOptions = {}) {
    this.#pool = pool;
    this.#tilePool = new PlantTilePool(opts.capacity ?? 192);
    this.#maxOutstanding = Math.max(4, opts.maxOutstanding ?? 48);
  }

  get pool(): PlantTilePool {
    return this.#tilePool;
  }

  get jobClient(): TileJobClient | null {
    return this.#pool;
  }

  setJobClient(pool: TileJobClient | null): void {
    if (pool === this.#pool) return;
    this.cancelPending();
    this.#pool = pool;
  }

  reconfigure(capacity: number, maxOutstanding: number): boolean {
    this.#maxOutstanding = Number.isFinite(maxOutstanding) ? Math.max(4, maxOutstanding) : 48;
    const nextCap = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 1;
    if (nextCap === this.#tilePool.capacity) return false;
    this.reset();
    this.#tilePool = new PlantTilePool(nextCap);
    return true;
  }

  /** Cancels in-flight and queued uploads without clearing already-resident slots. */
  cancelPending(): void {
    this.#epoch++;
    for (const req of this.#inFlight.values()) {
      req.cancelled = true;
      if (this.#pool) this.#pool.cancel(req.id);
      this.stats.cancelled++;
    }
    this.#inFlight.clear();
    this.#ready.clear();
    this.#failedUntil.clear();
    this.stats.inFlight = 0;
    this.stats.readyQueue = 0;
  }

  /** Cancels all pending jobs and empties every resident slot (ring change or destroy). */
  reset(): void {
    this.cancelPending();
    this.#stale.clear();
    this.#tilePool.clear();
  }

  /**
   * Fetches the tiles `keyStrs` (`tileKeyString`) of ring `ringKey` again because what they
   * hold changed (planted groves, #5133). A resident tile keeps drawing its old plants until
   * the new ones upload into the same slot; requests already in flight are cancelled and sent
   * again; tiles not resident are untouched (they will be asked for fresh when wanted).
   */
  refreshTiles(ringKey: RingKey, keyStrs: Iterable<string>): void {
    if (ringKey !== this.#ringKey) return;
    for (const k of keyStrs) {
      const req = this.#inFlight.get(k);
      if (req) {
        req.cancelled = true;
        if (this.#pool) this.#pool.cancel(req.id);
        this.#inFlight.delete(k);
        this.stats.cancelled++;
      }
      this.#ready.delete(k);
      this.#failedUntil.delete(k);
      if (this.#tilePool.getByString(k, ringKey)) this.#stale.add(k);
    }
  }

  /**
   * Synchronously inserts a `PlantTile` into the LRU pool (for deterministic tests/workbenches).
   */
  preload(tile: PlantTile, meta: PackedTileMeta, frame: number): PlantTileSlot | null {
    if (this.#ringKey !== tile.ringKey) {
      this.reset();
      this.#ringKey = tile.ringKey;
    }
    return this.#tilePool.allocate(
      tile.key,
      tile.ringKey,
      meta.count,
      meta.minH,
      meta.maxH,
      meta.variantMaskLo,
      meta.variantMaskHi,
      frame,
    );
  }

  /**
   * One frame of residency maintenance. `selected[0..selectedCount-1]` must be sorted nearest-first.
   * `onUpload(slotIndex, tile)` packs and copies instance bytes to the GPU and returns `PackedTileMeta`.
   */
  update(
    selected: readonly SelectedPlantTile[],
    selectedCount: number,
    ringKey: RingKey,
    frame: number,
    nowMs: number,
    uploadBytesPerFrame: number,
    onUpload: (slotIndex: number, tile: PlantTile) => PackedTileMeta | undefined,
  ): readonly ResidentPlantDraw[] {
    if (this.#ringKey !== ringKey) {
      this.reset();
      this.#ringKey = ringKey;
    }

    const wantedPriority = this.#wantedPriority;
    wantedPriority.clear();

    // 1. Touch only in-view resident tiles (which already include the 512 m 360-deg near
    //    safety ring) so behind-camera distant tiles stay LRU-cached when slots are free but
    //    never pin out forward tiles at extended flying draw distances (> 3 km).
    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedPlantTile;
      if (!sel.inView) continue;
      const hit = this.#tilePool.touchByString(sel.keyStr, ringKey, frame);
      if (hit && (this.#stale.size === 0 || !this.#stale.has(sel.keyStr))) continue;
      // Yield to near/mid terrain refinement on the shared JobPool so ground directly under trees
      // finishes tessellating before distant level-2 plant tiles stream in.
      const prio = sel.minDistM + 2000;
      wantedPriority.set(sel.keyStr, prio);
    }

    // 2. Cancel in-flight requests for other rings or tiles that left the wanted set.
    for (const [k, req] of this.#inFlight) {
      if (req.ringKey !== ringKey || !wantedPriority.has(k)) {
        req.cancelled = true;
        if (this.#pool) this.#pool.cancel(req.id);
        this.#inFlight.delete(k);
        this.stats.cancelled++;
      }
    }

    for (const [k, item] of this.#ready) {
      const nextPrio = wantedPriority.get(k);
      if (item.data.ringKey !== ringKey || nextPrio === undefined) {
        this.#ready.delete(k);
      } else {
        item.priority = nextPrio;
      }
    }

    // 3. Upload completed tiles nearest-first within uploadBytesPerFrame.
    let uploadedThisFrame = 0;
    if (this.#ready.size > 0) {
      this.#readyList.length = 0;
      for (const item of this.#ready.values()) this.#readyList.push(item);
      this.#readyList.sort((a, b) => a.priority - b.priority);

      this.#uploadBudget.setLimit(uploadBytesPerFrame);
      this.#uploadBudget.beginFrame();

      for (let i = 0; i < this.#readyList.length; i++) {
        const item = this.#readyList[i] as ReadyPlantTile;
        // Empty tiles consume 0 upload bytes so clearing regions retire immediately.
        const cost = item.byteLength;
        if (cost > 0 && !this.#uploadBudget.canConsume(cost)) {
          // Ensure a single oversized tile larger than the frame cap can still land on an empty frame.
          if (this.#uploadBudget.usedBytes > 0) break;
        }
        const slot = this.#tilePool.allocate(
          item.data.key,
          item.data.ringKey,
          0,
          0,
          0,
          0,
          0,
          frame,
          item.keyStr,
        );
        if (!slot) break;
        const meta = onUpload(slot.slot, item.data);
        if (meta) {
          slot.count = meta.count;
          slot.minH = meta.minH;
          slot.maxH = meta.maxH;
          slot.variantMaskLo = meta.variantMaskLo >>> 0;
          slot.variantMaskHi = meta.variantMaskHi >>> 0;
        } else {
          slot.count = Math.min(item.data.count, MAX_INSTANCES_PER_TILE);
        }
        if (cost > 0) this.#uploadBudget.tryConsume(cost);
        this.#ready.delete(item.keyStr);
        if (this.#stale.size > 0) this.#stale.delete(item.keyStr);
        wantedPriority.delete(item.keyStr);
        uploadedThisFrame++;
        this.stats.uploaded++;
        this.stats.uploadedBytes += cost;
      }
      this.#readyList.length = 0;
    }

    // 4. Submit missing visible tiles nearest-first (selected is already sorted by minDistM).
    if (this.#pool) {
      for (let i = 0; i < selectedCount; i++) {
        const sel = selected[i] as SelectedPlantTile;
        if (!sel.inView) continue;
        const prio = wantedPriority.get(sel.keyStr);
        if (prio === undefined) continue;
        if (this.#ready.has(sel.keyStr)) continue;

        const existing = this.#inFlight.get(sel.keyStr);
        if (existing) {
          if (Math.abs(existing.priority - prio) > 16) {
            existing.priority = prio;
            this.#pool.reprioritise(existing.id, prio);
          }
          continue;
        }

        if (this.#inFlight.size >= this.#maxOutstanding) {
          if (!this.#evictWorseInFlight(prio + 64)) break;
        }

        const retryAt = this.#failedUntil.get(sel.keyStr);
        if (retryAt !== undefined && nowMs < retryAt) continue;

        this.#submit(sel.key, sel.keyStr, ringKey, prio);
      }
    }

    // 5. Build resident visible draw list (reusing objects for zero steady-state GC).
    let drawCount = 0;
    let missing = 0;
    for (let i = 0; i < selectedCount; i++) {
      const sel = selected[i] as SelectedPlantTile;
      if (!sel.inView) continue;
      const slot = this.#tilePool.getByString(sel.keyStr, ringKey);
      if (!slot) {
        missing++;
        continue;
      }
      if (slot.count === 0) continue;
      let entry = this.#draws[drawCount];
      if (!entry) {
        entry = { selected: sel, slot };
        this.#draws[drawCount] = entry;
      } else {
        entry.selected = sel;
        entry.slot = slot;
      }
      drawCount++;
    }
    this.#draws.length = drawCount;

    this.stats.evictions = this.#tilePool.evictions;
    this.stats.inFlight = this.#inFlight.size;
    this.stats.readyQueue = this.#ready.size;
    this.stats.missingTiles = missing;

    if (uploadedThisFrame > 0) obs.count(tilesMetric('trees.uploaded'), uploadedThisFrame);
    obs.gauge(tilesMetric('trees.resident'), this.#tilePool.size);
    obs.gauge(tilesMetric('trees.queued'), this.#inFlight.size);

    return this.#draws;
  }

  #evictWorseInFlight(minPriority: number): boolean {
    let worst: PendingPlantJob | null = null;
    for (const req of this.#inFlight.values()) {
      if (req.priority > minPriority && (!worst || req.priority > worst.priority)) {
        worst = req;
      }
    }
    if (!worst) return false;
    worst.cancelled = true;
    if (this.#pool) this.#pool.cancel(worst.id);
    this.#inFlight.delete(worst.keyStr);
    this.stats.cancelled++;
    return true;
  }

  #submit(key: TileKey, keyStr: string, ringKey: RingKey, priority: number): void {
    const pool = this.#pool;
    if (!pool) return;
    const epoch = this.#epoch;
    const jobKey: TileKey = { level: key.level, ts: key.ts, tu: key.tu };
    const { id, result } = pool.submit({ kind: 'genPlants', ringKey, key: jobKey }, priority);
    const req: PendingPlantJob = {
      id,
      key: jobKey,
      keyStr,
      ringKey,
      priority,
      cancelled: false,
    };
    this.#inFlight.set(keyStr, req);
    this.stats.requested++;

    result.then(
      (res) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(keyStr);
        if (res.kind !== 'plants') return;
        this.stats.completed++;
        const clampedCount = Math.min(res.data.count, MAX_INSTANCES_PER_TILE);
        this.#ready.set(keyStr, {
          data: res.data,
          keyStr,
          priority: req.priority,
          byteLength: clampedCount * PACKED_TREE_INSTANCE_BYTES,
        });
      },
      (err) => {
        if (req.cancelled || epoch !== this.#epoch) return;
        this.#inFlight.delete(keyStr);
        if (err instanceof CancelledError) return;
        this.stats.failed++;
        this.#failedUntil.set(keyStr, performance.now() + FAILURE_RETRY_MS);
        obs.error(err, { kind: 'trees.tile', key: keyStr });
      },
    );
  }
}
