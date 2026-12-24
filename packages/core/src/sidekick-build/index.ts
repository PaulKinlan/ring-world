import type { RingPos } from '../coords.ts';
import type { RingKey } from '../ring-spec.ts';
import type { SidekickAddress, SidekickRef } from '../sidekick.ts';

/** Design 77 §3. Match the sim building grid and catalogue without importing layer 1. */
export const BLUEPRINT_GRID_M = 2;
export const BLUEPRINT_STEP_H_M = 1.5;
export const BLUEPRINT_MAX_PARTS = 512;
export const BLUEPRINT_MAX_FOOTPRINT_M = 64;
export const BLUEPRINT_MAX_HEIGHT_M = 32;

/** Design 77 §3: the 20 sim catalogue kinds (`packages/sim/src/building/types.ts`, #7188), same order. */
const partKinds = [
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

const phases = [
  'waiting',
  'thinking',
  'building',
  'checking',
  'done',
  'partial',
  'failed',
  'stopped',
] as const;
export type BuildJobPhase = (typeof phases)[number];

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

/** Design 77 §§1–2: one world edit per message; scripts stay in the sandbox. */
export type SidekickBuildJobMessage = {
  v: 1;
  type: 'sidekickBuildJob';
  job: Pick<BuildJob, 'id' | 'taskId' | 'ownerId' | 'sidekick'>;
  step: Extract<BuildStep, { kind: 'place' | 'modify' }>;
  /** Solo modify only. The page echoes the original build id and current live receipt ids
   * under the same task, with a fresh command id. Sim must match the committed instance
   * or refuse; never resolve @selected for this command. Not a model-supplied step field. */
  readonly refineOf?: { readonly jobId: string; readonly partIds: readonly number[] };
};

/** Design 77 §7. One sim commit delta, with the same identity as its enclosing state.
 * Only accept from the trusted sim for the current session, task, job and ring.
 */
export interface SidekickPlacementReceipt
  extends Pick<BuildJob, 'id' | 'taskId' | 'ownerId' | 'sidekick'> {
  readonly ringKey: RingKey;
  /** Newly live parts only. Unique building ids and bounding spheres in ring metres. */
  readonly parts: readonly (RingPos & { readonly partId: number; readonly radius: number })[];
  /** Invalidate these ids on this ring even if placed by an earlier job. */
  readonly removedPartIds: readonly number[];
}

export type SidekickJobStateMessage = {
  v: 1;
  type: 'sidekickJobState';
  /** Apply once in delivery order. Progress counts alone never authorize capture. */
  readonly receipt?: SidekickPlacementReceipt;
} & Omit<BuildJob, 'request'>;
export type SidekickJobStopMessage = {
  v: 1;
  type: 'sidekickJobStop';
  jobId: string;
} & SidekickAddress;

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function count(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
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

export function isBuildJobPhase(value: unknown): value is BuildJobPhase {
  return phases.some((phase) => phase === value);
}

/** Shape is not authority: receivers still verify the owner and session task. */
export function isBuildJob(value: unknown): value is BuildJob {
  return (
    record(value) &&
    text(value.id) &&
    text(value.taskId) &&
    text(value.ownerId) &&
    text(value.sidekick) &&
    typeof value.request === 'string' &&
    isBuildJobPhase(value.phase) &&
    count(value.partsPlaced) &&
    count(value.stepsSkipped) &&
    (value.reason === undefined || typeof value.reason === 'string')
  );
}

function ref(value: unknown): value is SidekickRef {
  return (
    text(value) &&
    (value === '@player' ||
      value === '@target' ||
      value.startsWith('@place:') ||
      value.startsWith('feature:'))
  );
}

/** Design 77 §2: malformed steps can be skipped independently. */
export function isBuildStep(value: unknown): value is BuildStep {
  if (!record(value)) return false;
  switch (value.kind) {
    case 'place':
      return ref(value.at) && isBlueprint(value.blueprint);
    case 'layout_script':
      return ref(value.at) && text(value.source);
    case 'save':
      return tags(value.tags);
    case 'modify':
      if (value.target !== '@selected') return false;
      switch (value.op) {
        case 'taller':
        case 'shorter':
          return (
            count(value.cells) &&
            value.cells > 0 &&
            value.cells * BLUEPRINT_STEP_H_M <= BLUEPRINT_MAX_HEIGHT_M
          );
        case 'wider':
          return (
            count(value.cells) &&
            value.cells > 0 &&
            value.cells * BLUEPRINT_GRID_M <= BLUEPRINT_MAX_FOOTPRINT_M
          );
        case 'rotate':
          return count(value.turns) && value.turns > 0 && value.turns <= 3;
        case 'swap_material':
          return count(value.mat);
        case 'remove_group':
          return partKind(value.group);
        default:
          return false;
      }
    default:
      return false;
  }
}
