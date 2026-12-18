import type { RingPos } from '@arcward/core';
import { BUILDING_PART_SPECS, isValidBuildingPartKind } from '../building/catalog.ts';
import { isPosFinite, snapBuildingGridPos } from '../building/log-shared.ts';
import {
  BUILDING_GRID_M,
  BUILDING_STEP_H_M,
  type BuildingPlaceRequest,
} from '../building/types.ts';
import { BLUEPRINT_MAX_HEIGHT_M, type Blueprint, isBlueprint } from './contract-mirror.ts';

export type Rejection = { ok: false; reason: string };
export function reject(reason: string): Rejection {
  return { ok: false, reason };
}

/** Signed offsets include the anchor cell. Any spare footprint extends towards +s/+u. */
export function validateBlueprint(value: unknown) {
  if (!isBlueprint(value)) return reject('invalid-blueprint');
  let minS = 0,
    minU = 0,
    maxS = 0,
    maxU = 0,
    bottom = 0,
    top = 0;
  for (const { kind, s, u, h, mat } of value.parts) {
    if (!isValidBuildingPartKind(kind)) return reject('invalid-part');
    // The current five specs have only their default material (slot zero).
    if (mat !== undefined && mat !== 0) return reject('invalid-material');
    minS = Math.min(minS, s);
    minU = Math.min(minU, u);
    maxS = Math.max(maxS, s);
    maxU = Math.max(maxU, u);
    bottom = Math.min(bottom, h * BUILDING_STEP_H_M);
    top = Math.max(top, h * BUILDING_STEP_H_M + BUILDING_PART_SPECS[kind].heightM);
  }
  if (top - bottom > BLUEPRINT_MAX_HEIGHT_M) return reject('height');
  if (
    (maxS - minS + 1) * BUILDING_GRID_M > value.footprintM[0] ||
    (maxU - minU + 1) * BUILDING_GRID_M > value.footprintM[1]
  )
    return reject('footprint');
  return { ok: true as const, blueprint: value, minS, minU };
}

export function gridPosition(
  origin: RingPos,
  s: number,
  u: number,
  h: number,
  circumferenceM: number,
) {
  return snapBuildingGridPos(
    {
      ts0: origin.ts0,
      s: origin.s + s * BUILDING_GRID_M,
      u: origin.u + u * BUILDING_GRID_M,
      h: origin.h + h * BUILDING_STEP_H_M,
    },
    circumferenceM,
  );
}

export function requests(
  bp: Blueprint,
  origin: RingPos,
  circumferenceM: number,
  author: string,
): BuildingPlaceRequest[] {
  return [...bp.parts]
    .sort((a, b) => a.h - b.h)
    .map((part) => ({
      kind: part.kind,
      pos: gridPosition(origin, part.s, part.u, part.h, circumferenceM),
      yawRad: (part.rot * Math.PI) / 2,
      author,
      authorKind: 'agent',
    }));
}

/** Data-only conversion for previews. Use checkSite's checked requests for placement. */
export function instantiateBlueprint(
  value: unknown,
  anchor: RingPos,
  circumferenceM: number,
  author: string,
): BuildingPlaceRequest[] {
  const result = validateBlueprint(value);
  if (!result.ok || !isPosFinite(anchor) || !Number.isFinite(circumferenceM) || circumferenceM <= 0)
    return [];
  return requests(
    result.blueprint,
    snapBuildingGridPos(anchor, circumferenceM),
    circumferenceM,
    author,
  );
}
