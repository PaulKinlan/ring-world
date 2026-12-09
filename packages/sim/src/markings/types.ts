// Core types, placement limits, and multiplayer-ready op schemas for `?flags=world-markings`
// (docs/tasks/world-markings.md, docs/design/22-multiplayer.md).
import type { MaterialId, RingKey, RingPos } from '@arcward/core';
import type { MarkingPigmentId, MarkingStampId } from './catalog.ts';

/** Feature flag gating world markings (`?flags=world-markings`). */
export const WORLD_MARKINGS_FLAG = 'world-markings';

/** Allowed decal stamp radius range, metres. */
export const MARKING_MIN_RADIUS_M = 0.2;
export const MARKING_MAX_RADIUS_M = 1.5;
export const MARKING_DEFAULT_RADIUS_M = 0.55;

/** Maximum player arm/pole reach for placing surface markings on cliffs and cave ceilings, metres. */
export const MAX_MARKING_REACH_M = 8;

/** Region cell size aligned to the 2 km multiplayer region grid (docs/design/22-multiplayer.md). */
export const MARKING_CELL_SIZE_M = 2000;

/** Density caps preventing spam while rewarding hidden cave art. */
export const MAX_MARKINGS_PER_CELL = 32;
export const MAX_MARKINGS_PER_RING = 256;

/** Protected exclusion radius around spawn vistas and notable landmarks, metres. */
export const MARKING_PROTECTED_RADIUS_M = 25;

/** Minimum simulation ticks between placements (1 s at 60 Hz). */
export const MARKING_PLACE_COOLDOWN_TICKS = 60;

/** Exposed outdoor weathering window (48 sim-hours = 172,800 sim-seconds). */
export const MARKING_EXPOSED_WEATHERING_S = 172_800;

/** Sheltered cave/overhang weathering rate multiplier (10x slower than exposed rock). */
export const MARKING_SHELTER_WEATHERING_SCALE = 0.1;

/** Author tag used for local single-player markings (multiplayer-ready per 22-multiplayer.md). */
export const MARKING_AUTHOR_LOCAL = 'local';

/** Snapshot schema version for OPFS/IndexedDB persistence. */
export const MARKING_SNAPSHOT_VERSION = 1;

/** Upper bound on retained op-log history entries per ring snapshot. */
export const MARKING_MAX_OP_HISTORY = 1024;

export type Vec3 = readonly [number, number, number];

export interface WorldMarkingRecord {
  readonly id: string;
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly radiusM: number;
  readonly stampId: MarkingStampId;
  readonly pigment: MarkingPigmentId;
  readonly sheltered: boolean;
  readonly author: string;
  readonly createdSimS: number;
  readonly seq: number;
}

export type WorldMarkingOp =
  | {
      readonly kind: 'stamp';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
      readonly pos: RingPos;
      readonly normal: Vec3;
      readonly tangent: Vec3;
      readonly radiusM: number;
      readonly stampId: MarkingStampId;
      readonly pigment: MarkingPigmentId;
      readonly sheltered: boolean;
    }
  | {
      readonly kind: 'erase';
      readonly seq: number;
      readonly author: string;
      readonly simTimeS: number;
      readonly id: string;
    };

export interface WorldMarkingSnapshot {
  readonly version: typeof MARKING_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly nextSeq: number;
  readonly markings: readonly WorldMarkingRecord[];
  readonly ops: readonly WorldMarkingOp[];
}

export interface VisibleWorldMarking {
  readonly record: WorldMarkingRecord;
  readonly distM: number;
  readonly weathering: number;
}

export interface MarkingSurfaceSample {
  readonly hit: boolean;
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly distM: number;
  readonly material: MaterialId;
  readonly sheltered: boolean;
  readonly rejectedWater: boolean;
}

export interface StampMarkingRequest {
  readonly pos: RingPos;
  readonly normal: Vec3;
  readonly tangent: Vec3;
  readonly radiusM?: number;
  readonly stampId: MarkingStampId;
  readonly pigment: MarkingPigmentId;
  readonly sheltered: boolean;
  readonly author?: string;
}

export type MarkingRejectReason =
  | 'disabled'
  | 'no-ring'
  | 'invalid-stamp'
  | 'invalid-pigment'
  | 'invalid-pos'
  | 'invalid-frame'
  | 'invalid-radius'
  | 'out-of-reach'
  | 'out-of-bounds'
  | 'protected-zone'
  | 'cell-cap'
  | 'ring-cap'
  | 'cooldown';

export interface StampMarkingOutcome {
  readonly ok: boolean;
  readonly reason: MarkingRejectReason | null;
  readonly marking: WorldMarkingRecord | null;
  readonly op: WorldMarkingOp | null;
}
