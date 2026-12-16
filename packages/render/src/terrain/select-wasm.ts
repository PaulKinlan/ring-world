// WAT/WASM CDLOD tile selection driver for terrain/select.
import { floorMod, TILE_BASE_M, tilesAround } from '@arcward/core';
import {
  ensureSelectedSlot,
  LEVEL_EDGE_M,
  MAX_TILE_LEVEL,
  type SelectParams,
  type SelectScratch,
} from './select-frustum.ts';
import {
  TERRAIN_SELECT_FLAG_BOUNDS_QUERY,
  TERRAIN_SELECT_FLAG_EXPLICIT_BOUNDS,
  TERRAIN_SELECT_FLAG_FRUSTUM,
  TERRAIN_SELECT_FLAG_HAS_CAP,
  TERRAIN_SELECT_WASM_TILE_STRIDE,
  type TerrainSelectWasmKernel,
} from './wasm.ts';

export function selectTilesIntoWasm(
  wasm: TerrainSelectWasmKernel,
  params: SelectParams,
  C: number,
  R: number,
  halfW: number,
  dz: number,
  focalPx: number,
  baseLodC: number,
  baseDrawDist: number,
  cap: number,
  frustumCull: boolean,
  minPhysH: number,
  maxPhysH: number,
  planes: Float64Array,
  scratch: SelectScratch,
): number {
  const { cam, yaw, pitch, heightBoundsM: explicitBounds, tileHeightBounds } = params;
  const { ts0: camTs0, s: camS, u: camU, h: camH } = cam;
  const rootEdge = LEVEL_EDGE_M[MAX_TILE_LEVEL] as number;
  const nAround = tilesAround(MAX_TILE_LEVEL, C);
  const camRootTs = floorMod(
    Math.floor((camTs0 + Math.floor(camS / TILE_BASE_M)) / (1 << MAX_TILE_LEVEL)),
    nAround,
  );
  const camRootTu = Math.floor(camU / rootEdge);
  const minRimTu = Math.floor(-halfW / rootEdge);
  const maxRimTu = Math.ceil(halfW / rootEdge) - 1;
  const cp = Math.cos(pitch);
  const hasExplicit = explicitBounds !== undefined;
  const hasCap = Number.isFinite(cap);

  let flags = 0;
  if (frustumCull) flags |= TERRAIN_SELECT_FLAG_FRUSTUM;
  if (tileHeightBounds) flags |= TERRAIN_SELECT_FLAG_BOUNDS_QUERY;
  if (hasExplicit) flags |= TERRAIN_SELECT_FLAG_EXPLICIT_BOUNDS;
  if (hasCap) flags |= TERRAIN_SELECT_FLAG_HAS_CAP;

  const cfg = wasm.cfg;
  cfg[0] = C;
  cfg[1] = R;
  cfg[2] = halfW;
  cfg[3] = camTs0;
  cfg[4] = camS;
  cfg[5] = camU;
  cfg[6] = camH;
  cfg[7] = dz;
  cfg[8] = focalPx;
  cfg[9] = cp * Math.cos(yaw);
  cfg[10] = cp * Math.sin(yaw);
  cfg[11] = Math.sin(pitch);
  cfg[12] = baseLodC;
  cfg[13] = baseDrawDist;
  cfg[14] = cap;
  cfg[15] = explicitBounds ? explicitBounds[0] : 0;
  cfg[16] = explicitBounds ? explicitBounds[1] : 0;
  cfg[17] = minPhysH;
  cfg[18] = maxPhysH;
  cfg[19] = rootEdge;
  cfg[20] = nAround;
  cfg[21] = camRootTs;
  cfg[22] = camRootTu;
  cfg[23] = minRimTu;
  cfg[24] = maxRimTu;
  cfg[25] = flags;

  if (frustumCull) {
    wasm.planes.set(planes);
  }

  let status = wasm.selectBegin();
  while (status === 1 && tileHeightBounds) {
    const qLevel = wasm.hdr[2] as number;
    const qTs = wasm.queryCoords[2] as number;
    const qTu = wasm.queryCoords[3] as number;
    const b = tileHeightBounds(qLevel, qTs, qTu);
    status = b ? wasm.selectResume(1, b[0], b[1]) : wasm.selectResume(0, 0, 0);
  }
  if (status !== 0) {
    return status;
  }

  const count = wasm.hdr[1] as number;
  const out = wasm.outTiles;
  const tiles = scratch.tiles;
  const stride = TERRAIN_SELECT_WASM_TILE_STRIDE;
  for (let i = 0; i < count; i++) {
    const o = i * stride;
    const slot = tiles[i] ?? ensureSelectedSlot(tiles, i);
    slot.key.level = out[o] as number;
    slot.key.ts = out[o + 1] as number;
    slot.key.tu = out[o + 2] as number;
    slot.morph = out[o + 3] as number;
    slot.morphStart = out[o + 4] as number;
    slot.morphEnd = out[o + 5] as number;
    slot.distanceM = out[o + 6] as number;
    slot.screenPx = out[o + 7] as number;
    slot.viewDot = out[o + 8] as number;
  }
  scratch.count = count;
  return 0;
}
