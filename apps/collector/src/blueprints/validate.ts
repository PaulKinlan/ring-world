import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BuildingPartKind,
  isBlueprint,
} from '@arcward/core';

// Match sim/building/catalog.ts and sim/blueprints/validate.ts. Collector cannot import sim.
const heights: Record<BuildingPartKind, number> = {
  'timber-beam': 1.5,
  'stone-wall': 2.4,
  'roof-slate': 0.25,
  'alloy-strut': 3,
  'shelter-beacon': 1.8,
  floor: 0.18,
  stair: 1.5,
  'door-frame': 2.4,
  'window-wall': 2.4,
  arch: 2.4,
  post: 2.4,
  fence: 1.2,
  railing: 1,
  'bridge-deck': 0.32,
  lamp: 1.8,
  'roof-ridge': 0.36,
  ramp: 1.5,
  column: 3,
  platform: 1.5,
  canopy: 2.4,
};
// Every catalogue kind has three material slots (Original, Verdigris, Red sandstone).
const MATERIALS = 3;

export function validBlueprint(value: unknown): value is Blueprint {
  if (!isBlueprint(value)) return false;
  // Bound the metadata returned in one list as well as the individual file.
  if (value.tags && (value.tags.length > 32 || value.tags.some((tag) => tag.length > 64)))
    return false;
  // Include the anchor cell in the occupied span, even for all-negative offsets.
  let left = 0,
    right = 0,
    back = 0,
    front = 0,
    bottom = 0,
    top = 0;
  for (const { kind, mat, s, u, h } of value.parts) {
    if (mat !== undefined && mat >= MATERIALS) return false;
    left = Math.min(left, s);
    right = Math.max(right, s);
    back = Math.min(back, u);
    front = Math.max(front, u);
    bottom = Math.min(bottom, h * BLUEPRINT_STEP_H_M);
    top = Math.max(top, h * BLUEPRINT_STEP_H_M + heights[kind]);
  }
  return (
    top - bottom <= BLUEPRINT_MAX_HEIGHT_M &&
    (right - left + 1) * BLUEPRINT_GRID_M <= value.footprintM[0] &&
    (front - back + 1) * BLUEPRINT_GRID_M <= value.footprintM[1]
  );
}
