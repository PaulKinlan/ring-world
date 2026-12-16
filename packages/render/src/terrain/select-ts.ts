// Pure TypeScript CDLOD quadtree tile selection fallback and cap search for terrain/select.
import { floorMod, TILE_BASE_M, tilesAround } from '@arcward/core';
import { deltaAlong } from '../frame/view.ts';
import {
  computeMorphStartRatio,
  ensureSelectedSlot,
  LEVEL_EDGE_M,
  LEVEL_HALF_SCALE0,
  MIN_LOD_MULTIPLIER,
  type SelectedTile,
  type SelectParams,
  type SelectScratch,
  tileIntersectsFrustum,
} from './select-frustum.ts';

const LOD_CAP_SEARCH_STEPS = 6;
const DIST_CAP_SEARCH_STEPS = 16;

export function selectTilesIntoTs(
  params: SelectParams,
  scratch: SelectScratch,
  resolved: {
    readonly C: number;
    readonly R: number;
    readonly halfW: number;
    readonly rootLevel: number;
    readonly fovRad: number;
    readonly aspect: number;
    readonly viewportHeight: number;
    readonly refH: number;
    readonly frustumCull: boolean;
    readonly baseDrawDist: number;
    readonly cap: number;
    readonly baseLodC: number;
    readonly focalPx: number;
    readonly dz: number;
    readonly minPhysH: number;
    readonly maxPhysH: number;
  },
): number {
  const { cam, yaw, pitch } = params;
  const {
    C,
    R,
    halfW,
    rootLevel,
    frustumCull,
    baseDrawDist,
    cap,
    baseLodC,
    focalPx,
    dz,
    minPhysH,
    maxPhysH,
  } = resolved;
  const explicitBounds = params.heightBoundsM;
  const tileHeightBounds = params.tileHeightBounds;
  let lodC = baseLodC;
  let morphStartRatio = computeMorphStartRatio(lodC);
  let maxDrawDist = baseDrawDist;
  let countOnly = false;
  let stopAtCap = false;
  let overflowed = false;
  const planes = scratch.planes;
  const cp = Math.cos(pitch);
  const fwdX = cp * Math.cos(yaw);
  const fwdY = cp * Math.sin(yaw);
  const fwdZ = Math.sin(pitch);
  const invR = 1 / R;
  const circTiles = C / TILE_BASE_M;
  const halfCircTiles = circTiles * 0.5;
  const halfC = C * 0.5;
  const dzSq = dz * dz;
  const camTs0 = cam.ts0;
  const camS = cam.s;
  const camU = cam.u;
  const camH = cam.h;
  const halfBase = TILE_BASE_M * 0.5;

  const pushTile = (
    level: number,
    ts: number,
    tu: number,
    minDist: number,
    morphStart: number,
    morphEnd: number,
    edgeM: number,
    viewDot: number,
  ): void => {
    const idx = scratch.count++;
    if (stopAtCap && scratch.count > cap) {
      overflowed = true;
      return;
    }
    if (countOnly) return;
    const slot = scratch.tiles[idx] ?? ensureSelectedSlot(scratch.tiles, idx);
    slot.key.level = level;
    slot.key.ts = ts;
    slot.key.tu = tu;
    const rawMorph = (minDist - morphStart) / Math.max(1e-6, morphEnd - morphStart);
    slot.morph = rawMorph <= 0 ? 0 : Math.min(rawMorph, 1);
    slot.morphStart = morphStart;
    slot.morphEnd = morphEnd;
    slot.distanceM = minDist;
    slot.screenPx = (edgeM * focalPx) / Math.max(1, minDist);
    slot.viewDot = viewDot;
  };

  const visit = (level: number, ts: number, tu: number): void => {
    if (overflowed) return;
    const edgeM = LEVEL_EDGE_M[level] as number;
    const u0 = tu * edgeM;
    const u1 = u0 + edgeM;
    // Respect rim walls +-W/2: skip tiles entirely outside the ring width.
    if (u1 <= -halfW || u0 >= halfW) return;

    // Exact shortest signed distance from camera to tile center along s (exact wrap on any ring).
    const scale0 = 1 << level;
    const tileTs0 = ts * scale0;
    const centerTs0 = level === 0 ? tileTs0 : tileTs0 + (LEVEL_HALF_SCALE0[level] as number);
    const centerS = level === 0 ? halfBase : 0;
    let dt = (centerTs0 - camTs0) % circTiles;
    if (dt > halfCircTiles) dt -= circTiles;
    else if (dt < -halfCircTiles) dt += circTiles;
    let d = (dt * TILE_BASE_M + (centerS - camS)) % C;
    if (d > halfC) d -= C;
    else if (d <= -halfC) d += C;
    const dsCenter = Number.isFinite(d) ? d : deltaAlong(camTs0, camS, centerTs0, centerS, C);
    const halfEdge = edgeM * 0.5;
    const ds0 = dsCenter - halfEdge;
    const ds1 = dsCenter + halfEdge;
    const du0 = u0 - camU;
    const du1 = u1 - camU;

    // Exact 3D Euclidean distance from camera to the tile's reference footprint at h = refH.
    const clampS = ds0 > 0 ? ds0 : Math.min(ds1, 0);
    const clampU = du0 > 0 ? du0 : Math.min(du1, 0);
    const minDist = Math.sqrt(clampS * clampS + clampU * clampU + dzSq);

    if (minDist > maxDrawDist) return;

    if (frustumCull && minDist > Math.min(edgeM, 256)) {
      const bounds = tileHeightBounds?.(level, ts, tu) ?? explicitBounds ?? null;
      const clampedDu0 = Math.max(du0, -halfW - camU);
      const clampedDu1 = Math.min(du1, halfW - camU);
      const startPlane = bounds !== null ? 0 : 5;
      const h0 = bounds !== null ? bounds[0] : minPhysH;
      const h1 = bounds !== null ? bounds[1] : maxPhysH;
      if (
        !tileIntersectsFrustum(
          ds0,
          ds1,
          clampedDu0,
          clampedDu1,
          h0,
          h1,
          camH,
          R,
          invR,
          planes,
          startPlane,
          8,
        )
      ) {
        return;
      }
    }

    const morphEnd = lodC * edgeM;
    const childRange = morphEnd * 0.5; // === lodC * edge(level - 1)
    if (level > 0 && minDist <= childRange) {
      const childLevel = level - 1;
      const cts = ts * 2;
      const ctu = tu * 2;
      visit(childLevel, cts, ctu);
      if (overflowed) return;
      visit(childLevel, cts + 1, ctu);
      if (overflowed) return;
      visit(childLevel, cts, ctu + 1);
      if (overflowed) return;
      visit(childLevel, cts + 1, ctu + 1);
      return;
    }

    const morphStart = morphStartRatio * morphEnd;
    const viewDot =
      clampS === 0 && clampU === 0
        ? 1
        : Math.max(
            -1,
            Math.min(1, (clampS * fwdX + clampU * fwdY - dz * fwdZ) / Math.max(1e-6, minDist)),
          );
    pushTile(level, ts, tu, minDist, morphStart, morphEnd, edgeM, viewDot);
  };

  // Seed quadtree roots at `rootLevel` around the camera, handling small-ring wrap without duplicates.
  const rootEdge = LEVEL_EDGE_M[rootLevel] as number;
  const nAround = tilesAround(rootLevel, C);
  const camRootTs = floorMod(
    Math.floor((camTs0 + Math.floor(camS / TILE_BASE_M)) / (1 << rootLevel)),
    nAround,
  );
  const camRootTu = Math.floor(camU / rootEdge);
  const minRimTu = Math.floor(-halfW / rootEdge);
  const maxRimTu = Math.ceil(halfW / rootEdge) - 1;

  const traverse = (
    nextLodC: number,
    nextDrawDist: number,
    probeOnly: boolean,
    abortOnCap: boolean,
  ): number => {
    lodC = nextLodC;
    morphStartRatio = computeMorphStartRatio(nextLodC);
    maxDrawDist = nextDrawDist;
    countOnly = probeOnly;
    stopAtCap = abortOnCap;
    overflowed = false;
    scratch.count = 0;

    const span = Math.ceil(nextDrawDist / rootEdge) + 1;
    const tuStart = Math.max(minRimTu, camRootTu - span);
    const tuEnd = Math.min(maxRimTu, camRootTu + span);

    if (span * 2 + 1 >= nAround) {
      // Visit every root round the ring once in deterministic order relative to camera.
      for (let i = 0; i < nAround && !overflowed; i++) {
        const ts = floorMod(camRootTs + i, nAround);
        for (let tu = tuStart; tu <= tuEnd && !overflowed; tu++) {
          visit(rootLevel, ts, tu);
        }
      }
    } else {
      for (let dts = -span; dts <= span && !overflowed; dts++) {
        const ts = floorMod(camRootTs + dts, nAround);
        for (let tu = tuStart; tu <= tuEnd && !overflowed; tu++) {
          visit(rootLevel, ts, tu);
        }
      }
    }
    return scratch.count;
  };

  const hasCap = Number.isFinite(cap);
  if (traverse(baseLodC, baseDrawDist, false, hasCap) <= cap) {
    return scratch.count;
  }

  // First lower the split multiplier toward MIN_LOD_MULTIPLIER so the full horizon stays visible
  // while preserving strict 2:1 balance (C > 2 * sqrt(2)) and aligned morph ranges.
  if (
    baseLodC > MIN_LOD_MULTIPLIER &&
    traverse(MIN_LOD_MULTIPLIER, baseDrawDist, true, true) <= cap
  ) {
    let lo = MIN_LOD_MULTIPLIER;
    let hi = baseLodC;
    for (let i = 0; i < LOD_CAP_SEARCH_STEPS; i++) {
      const mid = 0.5 * (lo + hi);
      if (traverse(mid, baseDrawDist, true, true) <= cap) {
        lo = mid;
      } else {
        hi = mid;
      }
    }
    traverse(lo, baseDrawDist, false, false);
    return scratch.count;
  }

  // If even MIN_LOD_MULTIPLIER exceeds cap (e.g. tight cache capacity or wide unculled view),
  // shorten the effective draw distance instead of overflowing and pinning every cache layer.
  // Seed the lower bound at the camera-to-reference distance (clamped to the requested horizon)
  // so small positive caps still retain the underfoot tile.
  const floorLod = Math.min(baseLodC, MIN_LOD_MULTIPLIER);
  let hi = Math.max(0, baseDrawDist);
  const rimDistU = Math.max(0, Math.abs(cam.u) - halfW);
  let lo = Math.min(hi, Math.hypot(rimDistU, dz));
  for (let i = 0; i < DIST_CAP_SEARCH_STEPS; i++) {
    const mid = 0.5 * (lo + hi);
    if (traverse(floorLod, mid, true, true) <= cap) {
      lo = mid;
    } else {
      hi = mid;
    }
  }
  traverse(floorLod, lo, false, false);
  if (scratch.count > cap) {
    // Keep the closest `cap` tiles instead of truncating in traversal order, which would chop
    // one quadrant of the horizon into an asymmetric void (#1055).
    const n = scratch.count;
    for (let i = 1; i < n; i++) {
      const cur = scratch.tiles[i] as SelectedTile;
      let j = i - 1;
      while (j >= 0 && (scratch.tiles[j] as SelectedTile).distanceM > cur.distanceM) {
        scratch.tiles[j + 1] = scratch.tiles[j] as SelectedTile;
        j--;
      }
      scratch.tiles[j + 1] = cur;
    }
    scratch.count = cap;
  }
  return scratch.count;
}
