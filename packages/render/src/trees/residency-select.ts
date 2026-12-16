// Nearest-first level-2 plant tile selection, horizontal frustum wedge culling, and scratch pool.
import {
  floorMod,
  PLANT_TILE_LEVEL,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  type TileKey,
  tilesAround,
} from '@arcward/core';
import { NEAR_M } from '../frame/camera.ts';
import { deltaAlong } from '../frame/view.ts';
import {
  isPlantSpanStrictlyInOneillWindow,
  LEVEL0_PER_PLANT_TILE,
  NEAR_KEEP_RADIUS_M,
  PLANT_TILE_EDGE_M,
  treeOneillBandPairCount,
} from './residency-shared.ts';
import { selectPlantTilesWasm } from './wasm.ts';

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

interface PreparedPlantSelect {
  readonly C: number;
  readonly halfW: number;
  readonly nAround: number;
  readonly camTs2: number;
  readonly span: number;
  readonly tuStart: number;
  readonly tuEnd: number;
  readonly cy: number;
  readonly sy: number;
  readonly useWedge: boolean;
  readonly lNx: number;
  readonly lNy: number;
  readonly rNx: number;
  readonly rNy: number;
  readonly behindCut: number;
  readonly maxDistSq: number;
}

function preparePlantSelect(
  params: PlantSelectParams,
  scratch: PlantSelectScratch,
): PreparedPlantSelect | null {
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
    return null;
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
  return {
    C,
    halfW,
    nAround,
    camTs2,
    span,
    tuStart,
    tuEnd,
    cy,
    sy,
    useWedge,
    lNx: cy + denom * fa * rx,
    lNy: sy + denom * fa * ry,
    rNx: cy - denom * fa * rx,
    rNy: sy - denom * fa * ry,
    behindCut: denom * NEAR_M,
    maxDistSq: maxDistM * maxDistM,
  };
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
  const prep = preparePlantSelect(params, scratch);
  if (!prep) return 0;
  if (prep.tuEnd < prep.tuStart) {
    scratch.count = 0;
    return 0;
  }

  const bandPairs = treeOneillBandPairCount(params.ring);
  if (bandPairs === 0 && params.maxDistM <= 1e6 && Number.isFinite(prep.maxDistSq)) {
    const wasmCount = selectPlantTilesWasm(
      {
        camTs0: params.cam.ts0,
        camS: params.cam.s,
        camU: params.cam.u,
        circ: prep.C,
        halfW: prep.halfW,
        maxDistSq: prep.maxDistSq,
        cy: prep.cy,
        sy: prep.sy,
        lNx: prep.lNx,
        lNy: prep.lNy,
        rNx: prep.rNx,
        rNy: prep.rNy,
        behindCut: prep.behindCut,
        camTs2: prep.camTs2,
        nAround: prep.nAround,
        span: prep.span,
        tuStart: prep.tuStart,
        tuEnd: prep.tuEnd,
        useWedge: prep.useWedge,
      },
      scratch,
    );
    if (wasmCount >= 0) return wasmCount;
  }

  return selectPlantTilesTsPrepared(params, prep, scratch);
}

/** Pure TypeScript reference implementation / fallback (`workerd` / CSP-safe). */
export function selectPlantTilesTs(params: PlantSelectParams, scratch: PlantSelectScratch): number {
  const prep = preparePlantSelect(params, scratch);
  if (!prep) return 0;
  return selectPlantTilesTsPrepared(params, prep, scratch);
}

function selectPlantTilesTsPrepared(
  params: PlantSelectParams,
  prep: PreparedPlantSelect,
  scratch: PlantSelectScratch,
): number {
  const { ring, cam } = params;
  const {
    C,
    halfW,
    nAround,
    camTs2,
    span,
    tuStart,
    tuEnd,
    cy,
    sy,
    useWedge,
    lNx,
    lNy,
    rNx,
    rNy,
    behindCut,
    maxDistSq,
  } = prep;
  const edge = PLANT_TILE_EDGE_M;
  const halfEdge = edge * 0.5;
  const padM = 36;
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
