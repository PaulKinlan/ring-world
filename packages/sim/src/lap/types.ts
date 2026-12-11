// Types and limits for lap tracking (idea G3 "First lap", docs/design/53-first-lap.md,
// docs/tasks/sim-first-lap.md, #4928). A lap is one full turn of the ring (or of a cylinder,
// around its axis) from a lap cairn and back to it.
import type { RingKey, RingPos } from '@arcward/core';

/** Feature flag that gates everything the player sees of laps (`?flags=first-lap`). */
export const FIRST_LAP_FLAG = 'first-lap';

/** Snapshot schema version for private per-ring persistence. */
export const LAP_SNAPSHOT_VERSION = 1;

/** The player must be back within this distance of the lap cairn to finish (design 53). */
export const LAP_FINISH_RADIUS_M = 50;

/** Net travel below this is shown as no direction yet, metres. */
export const LAP_DIRECTION_DEADBAND_M = 1;

/** Completed laps kept per ring; the first lap is always kept. */
export const MAX_LAP_RECORDS_PER_RING = 32;

/**
 * How a lap was made, slowest first. `other` is anything that is not honest travel across the
 * ground or through the air: the fly camera, fast travel, a teleport. Choice FL1 (design 53):
 * any travel completes a lap and the record says how.
 */
export const LAP_MODES = ['foot', 'glider', 'craft', 'other'] as const;

export type LapMode = (typeof LAP_MODES)[number];

/** `+s` is spinward (`@arcward/core` spin.ts). `none` until the player has moved a metre. */
export type LapDirection = 'spinward' | 'antispinward' | 'none';

/** What `lapProgress()` returns while a lap is under way. */
export interface LapProgress {
  readonly cairnId: string;
  /** Net share of the full turn done, 0 to 1. Doubling back takes it down again. */
  readonly fraction: number;
  readonly direction: LapDirection;
  /** The fastest means used so far on this lap. */
  readonly mode: LapMode;
  /** Metres still to go round the ring in the current direction, 0 when the turn is done. */
  readonly distanceLeftM: number;
  /** Straight-surface distance back to the cairn by the shorter way, metres. */
  readonly cairnDistanceM: number;
  /** Where the cairn sits relative to the player around the ring, radians in (-pi, pi], + spinward. */
  readonly cairnBearingRad: number;
  readonly startedSimS: number;
}

/** A finished lap. Also the payload of the `lapComplete` event. */
export interface LapRecord {
  readonly cairnId: string;
  readonly cairnPos: RingPos;
  readonly direction: Exclude<LapDirection, 'none'>;
  readonly mode: LapMode;
  readonly lapLengthM: number;
  readonly startedSimS: number;
  readonly completedSimS: number;
  /** True for the first lap recorded on this ring. */
  readonly first: boolean;
  /** True for the first lap on this ring made on foot (the honour, design 53). */
  readonly firstOnFoot: boolean;
}

export interface LapCompleteEvent {
  readonly type: 'lapComplete';
  readonly ringKey: RingKey;
  readonly lap: LapRecord;
}

export type LapCompleteListener = (event: LapCompleteEvent) => void;

export type StartLapRejectReason = 'lap-active' | 'invalid-cairn' | 'invalid-pos' | 'invalid-time';

export type StartLapOutcome =
  | { readonly ok: true; readonly progress: LapProgress }
  | { readonly ok: false; readonly reason: StartLapRejectReason };

/** The lap under way, as stored. `netM` is signed metres round the ring, + spinward. */
export interface ActiveLapSnapshot {
  readonly cairnId: string;
  readonly cairnPos: RingPos;
  readonly lastPos: RingPos;
  readonly netM: number;
  readonly mode: LapMode;
  readonly startedSimS: number;
}

/** Versioned serialisable snapshot persisted privately per `RingKey`. */
export interface LapSnapshot {
  readonly version: typeof LAP_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly circumferenceM: number;
  readonly active: ActiveLapSnapshot | null;
  readonly laps: readonly LapRecord[];
}

/** What the caller knows about how the player is moving this step. */
export interface LapTravelState {
  readonly viewMode?: 'walk' | 'fly';
  /** Active craft tier (`@arcward/core` `CraftTier`); anything but `none` is a craft. */
  readonly craftTier?: string | null;
  readonly gliding?: boolean;
  /** True on a step that was a teleport or fast travel. */
  readonly teleported?: boolean;
}
