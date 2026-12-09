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
] as const;

export type BuildingPartKind = (typeof BUILDING_PART_KINDS)[number];

export const BUILDING_PART_KIND_ID: Readonly<Record<BuildingPartKind, number>> = {
  'timber-beam': 0,
  'stone-wall': 1,
  'roof-slate': 2,
  'alloy-strut': 3,
  'shelter-beacon': 4,
};

export const BUILDING_MAX_PARTS = 512;
export const BUILDING_GRID_M = 2.0;
export const BUILDING_STEP_H_M = 1.5;
export const MAX_BUILDING_PLACE_REACH_M = 28;
export const BUILDING_MAX_SLOPE_RAD = (40 * Math.PI) / 180;
export const BUILDING_SHELTER_RADIUS_M = 8.0;
export const BUILDING_SNAPSHOT_VERSION = 1;

export interface BuildingPartSpec {
  readonly kind: BuildingPartKind;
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
  readonly kindId: number;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  enclosed: boolean;
  patina: number;
  readonly seed: number;
  readonly createdTick: number;
}

export interface BuildingPlaceRequest {
  readonly kind: BuildingPartKind;
  readonly pos: Readonly<RingPos>;
  readonly yawRad?: number;
  readonly scaleX?: number;
  readonly scaleY?: number;
  readonly scaleZ?: number;
  readonly seed?: number;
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
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly scaleZ: number;
  readonly patina: number;
  readonly seed: number;
  readonly createdTick: number;
}

export interface BuildingSnapshot {
  readonly v: typeof BUILDING_SNAPSHOT_VERSION;
  readonly nextId: number;
  readonly parts: readonly BuildingSerializedPart[];
}
