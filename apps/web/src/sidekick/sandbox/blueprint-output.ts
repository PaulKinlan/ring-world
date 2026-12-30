// Strict validator and deep-cloner for blueprint data a layout script returns (Design 77 §6).
// Shapes and limits come from the `@arcward/core` sidekick-build contract (#7187); this adds the
// sandbox-only rules: plain objects only, no extra keys, tag caps, fresh clones, error codes.
import {
  BLUEPRINT_GRID_M,
  BLUEPRINT_MAX_FOOTPRINT_M,
  BLUEPRINT_MAX_HEIGHT_M,
  BLUEPRINT_MAX_PARTS,
  BLUEPRINT_STEP_H_M,
  type Blueprint,
  type BlueprintPart,
  type BuildingPartKind,
} from '@arcward/core';

/**
 * Core's 20 catalogue kinds, same order. Kept here rather than importing `@arcward/sim` so the
 * layout worker stays small; the check below fails to compile if core adds or drops a kind.
 */
export const BUILDING_PART_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
  'floor',
  'stair',
  'door-frame',
  'window-wall',
  'arch',
  'post',
  'fence',
  'railing',
  'bridge-deck',
  'lamp',
  'roof-ridge',
  'ramp',
  'column',
  'platform',
  'canopy',
] as const satisfies readonly BuildingPartKind[];
const everyKindListed: [Exclude<BuildingPartKind, (typeof BUILDING_PART_KINDS)[number]>] extends [
  never,
]
  ? true
  : never = true;
void everyKindListed;

export type SandboxBlueprintErrorCode = 'part_limit' | 'invalid_output';

export type SandboxBlueprintValidation =
  | { readonly ok: true; readonly blueprint: Blueprint }
  | { readonly ok: false; readonly code: SandboxBlueprintErrorCode; readonly reason: string };

const MAX_TAG_COUNT = 16;
const MAX_TAG_LENGTH = 64;
const MAX_CELL_COORD = BLUEPRINT_MAX_FOOTPRINT_M / BLUEPRINT_GRID_M;
const ALLOWED_BLUEPRINT_KEYS = new Set(['v', 'parts', 'tags', 'footprintM']);
const ALLOWED_PART_KEYS = new Set(['kind', 's', 'u', 'h', 'rot', 'mat']);
const PART_KIND_SET: ReadonlySet<string> = new Set(BUILDING_PART_KINDS);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isFootprintDim(value: unknown): value is number {
  return (
    isNonNegativeInt(value) &&
    value > 0 &&
    value <= BLUEPRINT_MAX_FOOTPRINT_M &&
    value % BLUEPRINT_GRID_M === 0
  );
}

function isBuildingPartKind(value: unknown): value is BuildingPartKind {
  return typeof value === 'string' && PART_KIND_SET.has(value);
}

/**
 * Validates and deep-clones untrusted blueprint data emitted by a layout script.
 * Returns a fresh plain-object `Blueprint` so no getters, proxies, or extra properties escape.
 */
export function validateSandboxBlueprint(value: unknown): SandboxBlueprintValidation {
  if (!isPlainRecord(value)) {
    return { ok: false, code: 'invalid_output', reason: 'blueprint must be a plain object' };
  }
  for (const key of Object.keys(value)) {
    if (!ALLOWED_BLUEPRINT_KEYS.has(key)) {
      return {
        ok: false,
        code: 'invalid_output',
        reason: `blueprint has disallowed property "${key}"`,
      };
    }
  }
  if (value.v !== 1) {
    return { ok: false, code: 'invalid_output', reason: 'blueprint version must be 1' };
  }

  const rawFootprint = value.footprintM;
  let width: unknown;
  let depth: unknown;
  if (
    Array.isArray(rawFootprint) &&
    rawFootprint.length === 2 &&
    0 in rawFootprint &&
    1 in rawFootprint
  ) {
    width = rawFootprint[0];
    depth = rawFootprint[1];
  }
  if (!isFootprintDim(width) || !isFootprintDim(depth)) {
    return {
      ok: false,
      code: 'invalid_output',
      reason: `footprintM must be [w, d] positive multiples of ${BLUEPRINT_GRID_M} m up to ${BLUEPRINT_MAX_FOOTPRINT_M} m`,
    };
  }
  const footprintM: [number, number] = [width, depth];

  let clonedTags: string[] | undefined;
  const tags = value.tags;
  if (tags !== undefined) {
    const tagsAreArray = Array.isArray(tags);
    const tagCount = tagsAreArray ? tags.length : undefined;
    if (!tagsAreArray || !isNonNegativeInt(tagCount) || tagCount > MAX_TAG_COUNT) {
      return {
        ok: false,
        code: 'invalid_output',
        reason: `tags must be an array of at most ${MAX_TAG_COUNT} strings`,
      };
    }
    clonedTags = [];
    for (let i = 0; i < tagCount; i++) {
      if (!(i in tags)) {
        return { ok: false, code: 'invalid_output', reason: 'tags array must not be sparse' };
      }
      const tag = tags[i];
      if (typeof tag !== 'string' || tag.length === 0 || tag.length > MAX_TAG_LENGTH) {
        return {
          ok: false,
          code: 'invalid_output',
          reason: `each tag must be a non-empty string up to ${MAX_TAG_LENGTH} chars`,
        };
      }
      clonedTags.push(tag);
    }
  }

  const rawParts = value.parts;
  const partsAreArray = Array.isArray(rawParts);
  const partCount = partsAreArray ? rawParts.length : undefined;
  if (!partsAreArray || !isNonNegativeInt(partCount) || partCount === 0) {
    return { ok: false, code: 'invalid_output', reason: 'parts must be a non-empty array' };
  }
  if (partCount > BLUEPRINT_MAX_PARTS) {
    return {
      ok: false,
      code: 'part_limit',
      reason: `parts count ${partCount} exceeds cap ${BLUEPRINT_MAX_PARTS}`,
    };
  }

  const clonedParts = new Array<BlueprintPart>(partCount);
  let minS = Infinity;
  let maxS = -Infinity;
  let minU = Infinity;
  let maxU = -Infinity;
  let minH = Infinity;
  let maxH = -Infinity;

  for (let i = 0; i < partCount; i++) {
    if (!(i in rawParts)) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}] is missing (sparse array)` };
    }
    const part = rawParts[i];
    if (!isPlainRecord(part)) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}] must be a plain object` };
    }
    for (const key of Object.keys(part)) {
      if (!ALLOWED_PART_KEYS.has(key)) {
        return {
          ok: false,
          code: 'invalid_output',
          reason: `parts[${i}] has disallowed property "${key}"`,
        };
      }
    }
    // Check the core fields and sandbox bounds on the same values we copy, in one pass.
    const { kind, s, u, h, rot, mat } = part;
    if (!isBuildingPartKind(kind)) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}] has unknown kind` };
    }
    if (typeof s !== 'number' || !Number.isSafeInteger(s) || Math.abs(s) > MAX_CELL_COORD) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].s is out of grid bounds` };
    }
    if (typeof u !== 'number' || !Number.isSafeInteger(u) || Math.abs(u) > MAX_CELL_COORD) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].u is out of grid bounds` };
    }
    if (
      typeof h !== 'number' ||
      !Number.isSafeInteger(h) ||
      Math.abs(h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M
    ) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].h exceeds height cap` };
    }
    if (rot !== 0 && rot !== 1 && rot !== 2 && rot !== 3) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].rot must be 0, 1, 2, or 3` };
    }
    if (mat !== undefined && !isNonNegativeInt(mat)) {
      return {
        ok: false,
        code: 'invalid_output',
        reason: `parts[${i}].mat must be a non-negative integer`,
      };
    }

    if (s < minS) minS = s;
    if (s > maxS) maxS = s;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;

    clonedParts[i] = mat === undefined ? { kind, s, u, h, rot } : { kind, s, u, h, rot, mat };
  }

  const spanSM = (maxS - minS + 1) * BLUEPRINT_GRID_M;
  const spanUM = (maxU - minU + 1) * BLUEPRINT_GRID_M;
  if (spanSM > footprintM[0] || spanUM > footprintM[1]) {
    return {
      ok: false,
      code: 'invalid_output',
      reason: `parts span (${spanSM}x${spanUM} m) exceeds footprintM (${footprintM[0]}x${footprintM[1]} m)`,
    };
  }
  const spanHM = (maxH - minH) * BLUEPRINT_STEP_H_M;
  if (spanHM > BLUEPRINT_MAX_HEIGHT_M) {
    return {
      ok: false,
      code: 'invalid_output',
      reason: `parts vertical span (${spanHM} m) exceeds ${BLUEPRINT_MAX_HEIGHT_M} m`,
    };
  }

  const blueprint: Blueprint = {
    v: 1,
    parts: clonedParts,
    footprintM,
    ...(clonedTags !== undefined ? { tags: clonedTags } : {}),
  };
  return { ok: true, blueprint };
}
