// Temporary local contract mirror for #7187 (PR #7210) and #7192 (PR #7212).
// Swap these types and guards to `@arcward/core` and `../jobs/index.ts` once those PRs merge.
import type { SidekickAddress, SidekickRef } from '@arcward/core';

/** Design 77 §3: blueprint grid cell size (m), height step (m), and hard caps. */
export const BLUEPRINT_GRID_M = 2;
export const BLUEPRINT_STEP_H_M = 1.5;
export const BLUEPRINT_MAX_PARTS = 512;
export const BLUEPRINT_MAX_FOOTPRINT_M = 64;
export const BLUEPRINT_MAX_HEIGHT_M = 32;

const PART_KINDS = [
  'timber-beam',
  'stone-wall',
  'roof-slate',
  'alloy-strut',
  'shelter-beacon',
] as const;

export type BuildingPartKind = (typeof PART_KINDS)[number];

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

export type BuildJobPhase =
  | 'waiting'
  | 'thinking'
  | 'building'
  | 'checking'
  | 'done'
  | 'partial'
  | 'failed'
  | 'stopped';

/** Design 77 §1: id groups edits for undo; taskId links to the owner's session input. */
export interface BuildJob extends SidekickAddress {
  id: string;
  taskId: string;
  /** Owner's words, local to the panel. */
  request: string;
  phase: BuildJobPhase;
  partsPlaced: number;
  stepsSkipped: number;
  reason?: string;
}

/** Job progress update emitted to job cards (matches `mountSidekickJobs().update` in #7192). */
export type BuildJobUpdate = Omit<BuildJob, 'request'>;

/** Structural sink matching `mountSidekickJobs` from #7192 (`apps/web/src/sidekick/jobs`). */
export interface SidekickJobCardSink {
  update(job: BuildJobUpdate): void;
}

/** Design 77 §2: one streamed instruction. Only place and modify go to the sim. */
export type BuildStep =
  | { kind: 'place'; blueprint: Blueprint; at: SidekickRef }
  | ({ kind: 'modify'; target: '@selected' } & (
      | { op: 'taller' | 'shorter' | 'wider'; cells: number }
      | { op: 'rotate'; turns: 1 | 2 | 3 }
      | { op: 'swap_material'; mat: number }
      | { op: 'remove_group'; group: BuildingPartKind }
    ))
  | { kind: 'layout_script'; source: string; at: SidekickRef }
  | { kind: 'save'; tags?: string[] };

const BLUEPRINT_KEYS = new Set(['v', 'parts', 'tags', 'footprintM']);
const PART_KEYS = new Set(['kind', 's', 'u', 'h', 'rot', 'mat']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonNegativeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isNonEmptyText(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isOptionalTags(value: unknown): value is string[] | undefined {
  if (value === undefined) return true;
  if (!Array.isArray(value)) return false;
  for (let i = 0; i < value.length; i++) {
    if (!(i in value) || typeof value[i] !== 'string') return false;
  }
  return true;
}

function isPartKind(value: unknown): value is BuildingPartKind {
  return PART_KINDS.some((kind) => kind === value);
}

function isFootprintDimension(value: unknown): boolean {
  return (
    isNonNegativeInt(value) &&
    value > 0 &&
    value <= BLUEPRINT_MAX_FOOTPRINT_M &&
    value % BLUEPRINT_GRID_M === 0
  );
}

function isSidekickRef(value: unknown): value is SidekickRef {
  return (
    isNonEmptyText(value) &&
    (value === '@player' ||
      value === '@target' ||
      value === '@selected' ||
      (value.startsWith('@place:') && value.length > '@place:'.length) ||
      (value.startsWith('feature:') && value.length > 'feature:'.length))
  );
}

/** Wire shape and scalar limits only (mirrors `#7187` `isBlueprint`). */
export function isBlueprint(value: unknown): value is Blueprint {
  if (
    !isRecord(value) ||
    value.v !== 1 ||
    !Array.isArray(value.parts) ||
    value.parts.length === 0 ||
    value.parts.length > BLUEPRINT_MAX_PARTS ||
    !Array.isArray(value.footprintM) ||
    value.footprintM.length !== 2 ||
    !isFootprintDimension(value.footprintM[0]) ||
    !isFootprintDimension(value.footprintM[1]) ||
    !isOptionalTags(value.tags) ||
    Object.keys(value).some((key) => !BLUEPRINT_KEYS.has(key))
  ) {
    return false;
  }
  for (let i = 0; i < value.parts.length; i++) {
    if (!(i in value.parts)) return false;
    const part: unknown = value.parts[i];
    if (
      !isRecord(part) ||
      !isPartKind(part.kind) ||
      !Number.isSafeInteger(part.s) ||
      !Number.isSafeInteger(part.u) ||
      typeof part.h !== 'number' ||
      !Number.isSafeInteger(part.h) ||
      Math.abs(part.h) * BLUEPRINT_STEP_H_M > BLUEPRINT_MAX_HEIGHT_M ||
      !isNonNegativeInt(part.rot) ||
      part.rot > 3 ||
      (part.mat !== undefined && !isNonNegativeInt(part.mat)) ||
      Object.keys(part).some((key) => !PART_KEYS.has(key))
    ) {
      return false;
    }
  }
  return true;
}

/** Design 77 §2: malformed steps can be skipped independently (mirrors `#7187` `isBuildStep`). */
export function isBuildStep(value: unknown): value is BuildStep {
  if (!isRecord(value)) return false;
  switch (value.kind) {
    case 'place':
      return isSidekickRef(value.at) && isBlueprint(value.blueprint);
    case 'layout_script':
      return isSidekickRef(value.at) && isNonEmptyText(value.source);
    case 'save':
      return isOptionalTags(value.tags);
    case 'modify':
      if (value.target !== '@selected') return false;
      switch (value.op) {
        case 'taller':
        case 'shorter':
        case 'wider':
          return isNonNegativeInt(value.cells) && value.cells > 0;
        case 'rotate':
          return isNonNegativeInt(value.turns) && value.turns > 0 && value.turns <= 3;
        case 'swap_material':
          return isNonNegativeInt(value.mat);
        case 'remove_group':
          return isPartKind(value.group);
        default:
          return false;
      }
    default:
      return false;
  }
}
