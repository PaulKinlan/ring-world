// Raw WGSL export and bind-group rebinding helper for `terrain-material.wgsl` (#161).
import terrainMaterialRaw from '../terrain-material.wgsl?raw';

/** Default bind group reserved for terrain surface material bindings alongside groups 0..2. */
export const DEFAULT_SURFACE_BIND_GROUP = 3;

/** Raw `terrain-material.wgsl` shader snippet bound at `@group(3)`. */
export const TERRAIN_MATERIAL_WGSL: string = terrainMaterialRaw;

const DEFAULT_GROUP_RE = /@group\(3\)\s+@binding\(/g;

/**
 * Returns `terrain-material.wgsl` with its four bindings relocated to `@group(group)` (`0..3`),
 * avoiding collisions across both the full M1.5 terrain pass (group 3) and standalone harnesses.
 */
export function terrainMaterialWgsl(group: number = DEFAULT_SURFACE_BIND_GROUP): string {
  if (!Number.isInteger(group) || group < 0 || group > 3) {
    throw new RangeError(`terrainMaterialWgsl: group must be an integer in 0..3, got ${group}`);
  }
  if (group === DEFAULT_SURFACE_BIND_GROUP) return terrainMaterialRaw;
  return terrainMaterialRaw.replace(DEFAULT_GROUP_RE, `@group(${group}) @binding(`);
}
