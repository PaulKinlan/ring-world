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
  isBlueprint,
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
  if (
    !Array.isArray(rawFootprint) ||
    rawFootprint.length !== 2 ||
    !(0 in rawFootprint) ||
    !(1 in rawFootprint) ||
    !isFootprintDim(rawFootprint[0]) ||
    !isFootprintDim(rawFootprint[1])
  ) {
    return {
      ok: false,
      code: 'invalid_output',
      reason: `footprintM must be [w, d] positive multiples of ${BLUEPRINT_GRID_M} m up to ${BLUEPRINT_MAX_FOOTPRINT_M} m`,
    };
  }
  const footprintM: [number, number] = [rawFootprint[0], rawFootprint[1]];

  let clonedTags: string[] | undefined;
  if (value.tags !== undefined) {
    if (!Array.isArray(value.tags) || value.tags.length > MAX_TAG_COUNT) {
      return {
        ok: false,
        code: 'invalid_output',
        reason: `tags must be an array of at most ${MAX_TAG_COUNT} strings`,
      };
    }
    clonedTags = [];
    for (let i = 0; i < value.tags.length; i++) {
      if (!(i in value.tags)) {
        return { ok: false, code: 'invalid_output', reason: 'tags array must not be sparse' };
      }
      const tag = value.tags[i];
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
  if (!Array.isArray(rawParts) || rawParts.length === 0) {
    return { ok: false, code: 'invalid_output', reason: 'parts must be a non-empty array' };
  }
  if (rawParts.length > BLUEPRINT_MAX_PARTS) {
    return {
      ok: false,
      code: 'part_limit',
      reason: `parts count ${rawParts.length} exceeds cap ${BLUEPRINT_MAX_PARTS}`,
    };
  }

  const clonedParts: BlueprintPart[] = [];
  let minS = Infinity;
  let maxS = -Infinity;
  let minU = Infinity;
  let maxU = -Infinity;
  let minH = Infinity;
  let maxH = -Infinity;

  for (let i = 0; i < rawParts.length; i++) {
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
    if (!isBuildingPartKind(part.kind)) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}] has unknown kind` };
    }
    if (
      typeof part.s !== 'number' ||
      !Number.isSafeInteger(part.s) ||
      Math.abs(part.s) > MAX_CELL_COORD
    ) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].s is out of grid bounds` };
    }
    if (
      typeof part.u !== 'number' ||
      !Number.isSafeInteger(part.u) ||
      Math.abs(part.u) > MAX_CELL_COORD
    ) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].u is out of grid bounds` };
    }
    if (
      typeof part.h !== 'number' ||
      !Number.isSafeInteger(part.h) ||
      Math.abs(part.h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M
    ) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].h exceeds height cap` };
    }
    if (!isNonNegativeInt(part.rot) || part.rot > 3) {
      return { ok: false, code: 'invalid_output', reason: `parts[${i}].rot must be 0, 1, 2, or 3` };
    }
    if (part.mat !== undefined && !isNonNegativeInt(part.mat)) {
      return {
        ok: false,
        code: 'invalid_output',
        reason: `parts[${i}].mat must be a non-negative integer`,
      };
    }

    if (part.s < minS) minS = part.s;
    if (part.s > maxS) maxS = part.s;
    if (part.u < minU) minU = part.u;
    if (part.u > maxU) maxU = part.u;
    if (part.h < minH) minH = part.h;
    if (part.h > maxH) maxH = part.h;

    const cleanPart: BlueprintPart = {
      kind: part.kind,
      s: part.s,
      u: part.u,
      h: part.h,
      rot: part.rot as 0 | 1 | 2 | 3,
      ...(part.mat !== undefined ? { mat: part.mat } : {}),
    };
    clonedParts.push(cleanPart);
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
  // The clone must also pass the shared contract guard the sim applies.
  if (!isBlueprint(blueprint)) {
    return { ok: false, code: 'invalid_output', reason: 'blueprint fails the core contract' };
  }
  return { ok: true, blueprint };
}
