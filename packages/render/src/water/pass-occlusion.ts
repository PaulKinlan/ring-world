// Terrain-height occlusion culling along sightline cones for resident water tiles.
import { floorMod, TILE_BASE_M, TILE_LEVELS } from '@arcward/core';
import type { TerrainTileSourceProvider } from './shaders.ts';

const OCCLUSION_RAY_FRACTIONS = [0.15, 0.22, 0.3, 0.4, 0.52, 0.65, 0.8] as const;

function isCellOutsideWedge(
  ts: number,
  tu: number,
  edge: number,
  C: number,
  camAbsS: number,
  camU: number,
  lAx: number,
  lAy: number,
  rAx: number,
  rAy: number,
): boolean {
  const centerS = floorMod(ts * edge + edge * 0.5, C);
  const dsCenter = floorMod(centerS - camAbsS + 0.5 * C, C) - 0.5 * C;
  const cd0 = dsCenter - 0.5 * edge;
  const cd1 = cd0 + edge;
  const cu0 = tu * edge - camU;
  const cu1 = cu0 + edge;
  const cMaxL = (lAx >= 0 ? cd1 : cd0) * lAx + (lAy >= 0 ? cu1 : cu0) * lAy + 4;
  if (cMaxL < 0) return true;
  const cMaxR = (rAx >= 0 ? cd1 : cd0) * rAx + (rAy >= 0 ? cu1 : cu0) * rAy + 4;
  return cMaxR < 0;
}

/**
 * Returns true when every terrain cell intersecting at least one intermediate ray-cone cross
 * section sits strictly above the highest possible sightline to the water tile's bounding box.
 */
export function isWaterTileOccludedByTerrain(
  terrainSource: TerrainTileSourceProvider,
  probe: { level: number; ts: number; tu: number },
  C: number,
  R: number,
  camAbsS: number,
  camU: number,
  camH: number,
  camDs0: number,
  camDs1: number,
  camDu0: number,
  camDu1: number,
  maxSurfaceM: number,
  wedgeActive: boolean,
  lAx: number,
  lAy: number,
  rAx: number,
  rAy: number,
): boolean {
  const spanS = camDs1 - camDs0;
  const spanU = camDu1 - camDu0;
  const spanMax = Math.max(spanS, spanU);
  if (!(spanMax > 0) || spanMax >= 0.25 * C) return false;
  const maxAbsDs = Math.max(Math.abs(camDs0), Math.abs(camDs1));
  const maxWaterH = maxSurfaceM + 3;

  for (let fIdx = 0; fIdx < OCCLUSION_RAY_FRACTIONS.length; fIdx++) {
    const t = OCCLUSION_RAY_FRACTIONS[fIdx] as number;
    const coneSpan = Math.max(TILE_BASE_M, t * spanMax);
    let level = 0;
    let tileEdge = TILE_BASE_M;
    while (level < TILE_LEVELS - 1 && tileEdge < coneSpan) {
      level++;
      tileEdge <<= 1;
    }
    const sStart = floorMod(camAbsS + t * camDs0, C);
    const sSpan = t * spanS;
    if (sStart + sSpan >= C) continue;
    const uStart = camU + t * camDu0;
    const uEnd = camU + t * camDu1;
    const tsMin = Math.floor(sStart / tileEdge);
    const tsMax = Math.floor((sStart + sSpan) / tileEdge);
    const tuMin = Math.floor(uStart / tileEdge);
    const tuMax = Math.floor(uEnd / tileEdge);
    const curvPad = (t * (1 - t) * maxAbsDs * maxAbsDs) / (2 * R) + 3;
    const rayMaxH = camH + t * (maxWaterH - camH) + curvPad;

    let allBlocked = true;
    let inWedgeChecked = 0;
    const tilesAround0 = Math.max(1, Math.round(C / tileEdge));
    for (let ts = tsMin; ts <= tsMax && allBlocked; ts++) {
      for (let tu = tuMin; tu <= tuMax; tu++) {
        const baseTs = floorMod(ts, tilesAround0);
        let l = level;
        let curTs = baseTs;
        let curTu = tu;
        probe.level = l;
        probe.ts = curTs;
        probe.tu = curTu;
        let tSlot = terrainSource.lookupSlot(probe);
        while (!tSlot && l < TILE_LEVELS - 1) {
          l++;
          curTs = floorMod(Math.floor(curTs / 2), Math.max(1, Math.round(C / (TILE_BASE_M << l))));
          curTu = Math.floor(curTu / 2);
          probe.level = l;
          probe.ts = curTs;
          probe.tu = curTu;
          tSlot = terrainSource.lookupSlot(probe);
        }
        if (tSlot && Number.isFinite(tSlot.minH) && tSlot.minH > rayMaxH) {
          inWedgeChecked++;
          continue;
        }
        // When TerrainPass refined to finer children (level - 1) at close range, check the
        // 2x2 child slots before giving up on occlusion.
        if (!tSlot && level > 0) {
          const childEdge = tileEdge >> 1;
          const childAround = Math.max(1, Math.round(C / childEdge));
          let childrenOk = true;
          let childrenChecked = 0;
          for (let ds = 0; ds < 2 && childrenOk; ds++) {
            for (let du = 0; du < 2; du++) {
              const cs = floorMod(baseTs * 2 + ds, childAround);
              const cu = tu * 2 + du;
              probe.level = level - 1;
              probe.ts = cs;
              probe.tu = cu;
              const cSlot = terrainSource.lookupSlot(probe);
              if (cSlot && Number.isFinite(cSlot.minH) && cSlot.minH > rayMaxH) {
                childrenChecked++;
                continue;
              }
              if (
                !cSlot &&
                wedgeActive &&
                isCellOutsideWedge(cs, cu, childEdge, C, camAbsS, camU, lAx, lAy, rAx, rAy)
              ) {
                continue;
              }
              childrenOk = false;
              break;
            }
          }
          if (childrenOk && childrenChecked > 0) {
            inWedgeChecked++;
            continue;
          }
        }
        // Any ray to a visible point of a convex water box stays inside the frustum wedge,
        // so missing terrain cells strictly outside the wedge cannot pass unoccluded rays.
        if (
          !tSlot &&
          wedgeActive &&
          isCellOutsideWedge(baseTs, tu, tileEdge, C, camAbsS, camU, lAx, lAy, rAx, rAy)
        ) {
          continue;
        }
        allBlocked = false;
        break;
      }
    }
    if (allBlocked && inWedgeChecked > 0) return true;
  }
  return false;
}
