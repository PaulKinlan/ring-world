import { deltaPosS, type RingPos, TILE_BASE_M } from '@arcward/core';
import { BUILDING_GRID_M } from '../building/types.ts';
import type { World } from './types.ts';

/** Install the verified viewer's GET /_/w/:ringKey/edits/claims response. Call with
 * null on disconnect, identity change or failed refresh. Never retain a partial map. */
export function setLandPermissions(world: World, ringKey: string, snapshot: unknown): boolean {
  delete world.canBuildOnLand;
  const ring = world.ring;
  if (!ring || !ringKey || !snapshot || typeof snapshot !== 'object') return false;
  const { owner, denied, ringKey: key } = snapshot as Record<string, unknown>;
  if (
    key !== ringKey ||
    typeof owner !== 'string' ||
    !owner ||
    !Array.isArray(denied) ||
    denied.length > 1024
  )
    return false;
  const parcels: (RingPos & { reach: number })[] = [];
  for (const entry of denied) {
    if (!entry || typeof entry !== 'object') return false;
    const { ts0, s, u, halfM } = entry;
    if (
      !Number.isSafeInteger(ts0) ||
      !Number.isFinite(s) ||
      s < 0 ||
      s >= TILE_BASE_M ||
      !Number.isFinite(u) ||
      !Number.isFinite(halfM) ||
      halfM <= 0 ||
      halfM > 32
    )
      return false;
    parcels.push({ ts0, s, u, h: 0, reach: halfM + BUILDING_GRID_M / 2 });
  }
  const canBuild = (cell: Readonly<RingPos>, player: string): boolean => {
    if (
      world.canBuildOnLand !== canBuild ||
      world.ring !== ring ||
      player !== owner ||
      !Number.isSafeInteger(cell.ts0) ||
      !Number.isFinite(cell.s) ||
      !Number.isFinite(cell.u)
    )
      return false;
    for (const parcel of parcels) {
      if (
        Math.abs(parcel.u - cell.u) <= parcel.reach &&
        Math.abs(deltaPosS(parcel, cell, ring.circumferenceM)) <= parcel.reach
      )
        return false;
    }
    return true;
  };
  world.canBuildOnLand = canBuild;
  return true;
}
