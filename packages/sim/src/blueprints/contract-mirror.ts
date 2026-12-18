// Temporary local mirror of #7210; delete once exported from @arcward/core.
/** Design 77 §3. Match the sim building grid and catalogue without importing layer 1. */
export const BLUEPRINT_GRID_M = 2;
export const BLUEPRINT_STEP_H_M = 1.5;
export const BLUEPRINT_MAX_PARTS = 512;
export const BLUEPRINT_MAX_FOOTPRINT_M = 64;
export const BLUEPRINT_MAX_HEIGHT_M = 32;

const partKinds = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
] as const;
export type BuildingPartKind = (typeof partKinds)[number];

/** Design 77 §3: signed cell offsets from an anchor, not world metres. */
export interface BlueprintPart {
  kind: BuildingPartKind;
  s: number;
  u: number;
  h: number;
  rot: 0 | 1 | 2 | 3;
  mat?: number;
}

/** Design 77 §3: data only. Tags are private to the owner. */
export interface Blueprint {
  v: 1;
  parts: BlueprintPart[];
  tags?: string[];
  footprintM: [number, number];
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function tags(value: unknown): value is string[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (const tag of value) if (typeof tag !== 'string') return false;
  return true;
}

function partKind(value: unknown): value is BuildingPartKind {
  return partKinds.some((kind) => kind === value);
}

function dimension(value: unknown): boolean {
  return (
    count(value) &&
    value > 0 &&
    value <= BLUEPRINT_MAX_FOOTPRINT_M &&
    value % BLUEPRINT_GRID_M === 0
  );
}

/** Wire shape and scalar limits only. Sim checks geometry, material catalogue and site. */
export function isBlueprint(value: unknown): value is Blueprint {
  if (
    !record(value) ||
    value.v !== 1 ||
    !Array.isArray(value.parts) ||
    value.parts.length === 0 ||
    value.parts.length > BLUEPRINT_MAX_PARTS ||
    !Array.isArray(value.footprintM) ||
    value.footprintM.length !== 2 ||
    !dimension(value.footprintM[0]) ||
    !dimension(value.footprintM[1]) ||
    !tags(value.tags) ||
    Object.keys(value).some((key) => !['v', 'parts', 'tags', 'footprintM'].includes(key))
  )
    return false;
  for (const part of value.parts) {
    if (
      !record(part) ||
      !partKind(part.kind) ||
      !Number.isSafeInteger(part.s) ||
      !Number.isSafeInteger(part.u) ||
      typeof part.h !== 'number' ||
      !Number.isSafeInteger(part.h) ||
      Math.abs(part.h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M ||
      !count(part.rot) ||
      part.rot > 3 ||
      (part.mat !== undefined && !count(part.mat)) ||
      Object.keys(part).some((key) => !['kind', 's', 'u', 'h', 'rot', 'mat'].includes(key))
    )
      return false;
  }
  return true;
}
