// Shared types and constants for Wave M4-C Modular Building (`?flags=building`, #1370).
// Structurally zero-copy compatible with `@arcward/render` `render-building` (#1366).
import type { RingPos } from '@arcward/core';

/** Feature flag enabling opt-in M4 modular building (`?flags=building`). */
export const BUILDING_FLAG = 'building';

/** Real per-tick CPU budget target for `building/system.ts` in milliseconds. */
export const BUDGET_BUILDING_TICK_MS = 0.2;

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
] as const;

export type BuildingPartKind = (typeof BUILDING_PART_KINDS)[number];

export const BUILDING_PART_KIND_ID: Readonly<Record<BuildingPartKind, number>> = {
  'timber-beam': 0,
  'stone-wall': 1,
  'roof-slate': 2,
  'alloy-strut': 3,
  'shelter-beacon': 4,
  floor: 5,
  stair: 6,
  'door-frame': 7,
  'window-wall': 8,
  arch: 9,
  post: 10,
  fence: 11,
  railing: 12,
  'bridge-deck': 13,
  lamp: 14,
  'roof-ridge': 15,
  ramp: 16,
  column: 17,
  platform: 18,
  canopy: 19,
};

export const BUILDING_MAX_PARTS = 512;
export const BUILDING_GRID_M = 2.0;
export const BUILDING_STEP_H_M = 1.5;
export const MAX_BUILDING_PLACE_REACH_M = 28;
export const BUILDING_MAX_SLOPE_RAD = (40 * Math.PI) / 180;
export const BUILDING_SHELTER_RADIUS_M = 8.0;
export const BUILDING_SNAPSHOT_VERSION = 1;
/** Default author identifier recorded for single-player / local building ops (design 22). */
export const BUILDING_AUTHOR_LOCAL = 'local';
/** Maximum length of a sanitized building author identifier. */
export const BUILDING_MAX_AUTHOR_LEN = 64;
/** Default bounded op-log depth retained alongside compacted baseline parts. */
export const BUILDING_DEFAULT_MAX_OPS = 1024;

export type BuildingAuthorKind = 'human' | 'agent';

export interface BuildingPartSpec {
  readonly kind: BuildingPartKind;
  readonly materials: readonly string[];
  readonly kindId: number;
  readonly label: string;
  readonly sizeS: number;
  readonly sizeU: number;
  readonly heightM: number;
  readonly wallSupport: boolean;
  readonly roofCover: boolean;
  readonly shelterAnchor: boolean;
}

export interface BuildingPartRecord {
  readonly id: number;
  readonly kind: BuildingPartKind;
  readonly mat?: number;
  readonly kindId: number;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  enclosed: boolean;
  patina: number;
  /** Optional additive weathering/repair offset persisted across 600-tick `syncToBuffer` refreshes. */
  patinaOffset?: number;
  readonly seed: number;
  readonly createdTick: number;
  /** Optional author identifier (`'local'` in single-player, design 22). */
  readonly author?: string;
  /** Optional author kind (`'human'` or `'agent'`). */
  readonly authorKind?: BuildingAuthorKind;
  /** Monotonic op sequence number that placed this part. */
  readonly seq?: number;
}

export interface BuildingPlaceRequest {
  readonly kind: BuildingPartKind;
  readonly mat?: number;
  readonly pos: Readonly<RingPos>;
  readonly yawRad?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly scaleZ?: number;
  readonly seed?: number;
  /** Optional author identifier recorded on the placed part and op-log entry (defaults to `'local'`). */
  readonly author?: string;
  /** Optional author kind (`'human'` or `'agent'`, defaults to `'human'`). */
  readonly authorKind?: BuildingAuthorKind;
}

export interface BuildingRemoveOptions {
  /** Author performing the removal (defaults to `'local'`). */
  readonly author?: string;
  /** Author kind (`'human'` or `'agent'`, defaults to `'human'`). */
  readonly authorKind?: BuildingAuthorKind;
  /** Simulation tick recorded on the removal op (defaults to `0`). */
  readonly tick?: number;
}

export type BuildingRejectReason =
  | 'ok'
  | 'inactive'
  | 'invalid-part'
  | 'invalid-pos'
  | 'out-of-reach'
  | 'out-of-bounds'
  | 'steep-slope'
  | 'unsupported'
  | 'occupied'
  | 'capacity-full';

export interface BuildingPlaceOutcome {
  readonly placed: boolean;
  readonly reason: BuildingRejectReason;
  readonly part?: BuildingPartRecord;
}

/** Zero-copy fixed-capacity SoA buffer consumed directly by `render-building` (#1366). */
export interface BuildingPartInstanceBuffer {
  readonly capacity: number;
  count: number;
  readonly ts0: Float64Array;
  readonly s: Float32Array;
  readonly u: Float64Array;
  readonly h: Float32Array;
  readonly yawRad: Float32Array;
  readonly partKindId: Uint8Array;
  readonly mat?: Uint8Array;
  readonly scaleX: Float32Array;
  readonly scaleY: Float32Array;
  readonly scaleZ: Float32Array;
  readonly enclosed: Uint8Array;
  readonly patina: Float32Array;
  readonly seed: Uint32Array;
}

export interface BuildingShelterEvaluation {
  sheltered: boolean;
  shelterCenter: RingPos | null;
  radiusM: number;
  wallCount: number;
  roofCount: number;
}

export interface BuildingStateSnapshot {
  active: boolean;
  ringKey: string;
  count: number;
  readonly enclosedShelter: BuildingShelterEvaluation;
  readonly parts: BuildingPartInstanceBuffer;
}

export interface BuildingSerializedPart {
  readonly id: number;
  readonly kind: BuildingPartKind;
  readonly mat?: number;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly patina: number;
  readonly seed: number;
  readonly createdTick: number;
  readonly author?: string;
  readonly authorKind?: BuildingAuthorKind;
  readonly seq?: number;
}

export interface BuildingPlaceOp {
  readonly kind: 'place';
  readonly seq: number;
  readonly tick: number;
  readonly author: string;
  readonly authorKind: BuildingAuthorKind;
  readonly part: BuildingSerializedPart;
}

export interface BuildingRemoveOp {
  readonly kind: 'remove';
  readonly seq: number;
  readonly tick: number;
  readonly author: string;
  readonly authorKind: BuildingAuthorKind;
  readonly partId: number;
}

export type BuildingOp = BuildingPlaceOp | BuildingRemoveOp;

export interface BuildingRollbackResult {
  readonly author: string;
  readonly removedOps: number;
  readonly removedParts: number;
  readonly restoredParts: number;
}

export interface ReplayBuildingOpsOptions {
  /** Skip all ops authored by this author during replay (and baseline parts by this author). */
  readonly excludeAuthor?: string;
  /** Maximum active part cap (defaults to `BUILDING_MAX_PARTS`). */
  readonly maxParts?: number;
  /** Optional lateral half-width clamp `|u| <= maxAbsUM`. */
  readonly maxAbsUM?: number;
  /** Optional baseline parts compacted before the op sequence. */
  readonly baseline?: readonly BuildingSerializedPart[];
}

export interface BuildingSnapshot {
  readonly v: typeof BUILDING_SNAPSHOT_VERSION;
  readonly nextId: number;
  readonly parts: readonly BuildingSerializedPart[];
  /** Monotonic op sequence counter (optional for v1 backward compatibility). */
  readonly nextSeq?: number;
  /** Bounded op-log tail for deterministic replay & rollback-by-author (optional for v1 compatibility). */
  readonly ops?: readonly BuildingOp[];
}
