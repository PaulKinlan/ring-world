// Types and limits for following a migration journey (idea G8 "Follow the migration",
// docs/design/58-follow-the-migration.md, docs/tasks/sim-migration-journey.md, #4947).
import type { RingKey } from '@arcward/core';
import type { Journey, JourneyHerd, JourneyStage } from '@arcward/worldgen';

/** Snapshot schema version for private per-ring persistence. */
export const JOURNEY_SNAPSHOT_VERSION = 1;

/** Past journeys kept per ring, newest last. */
export const MAX_JOURNEY_RECORDS_PER_RING = 16;

/** Journeys held on offer at once. */
export const MAX_JOURNEYS_ON_OFFER = 8;

/** The player was with the herd at a stage, inside its window. Sent once per stage. */
export interface StageWitnessedEvent {
  readonly type: 'stageWitnessed';
  readonly ringKey: RingKey;
  readonly journeyId: string;
  readonly stage: JourneyStage;
  /** Ring time of the moment it counted, seconds. */
  readonly witnessedS: number;
  /** Stages witnessed so far on this journey, this one included. */
  readonly witnessedCount: number;
  readonly stageCount: number;
  /** True when this was the journey's last stage. */
  readonly finished: boolean;
}

/** The joined journey is over: its last stage was witnessed, or its year ended. Sent once. */
export interface JourneyFinishedEvent {
  readonly type: 'journeyFinished';
  readonly ringKey: RingKey;
  readonly journeyId: string;
  readonly witnessedCount: number;
  readonly stageCount: number;
  /** True when every stage was witnessed. */
  readonly completed: boolean;
}

export type JourneyEvent = StageWitnessedEvent | JourneyFinishedEvent;

export type JourneyEventListener = (event: JourneyEvent) => void;

export type JoinJourneyRejectReason =
  | 'unknown-journey'
  | 'already-joined'
  | 'journey-over'
  | 'invalid-time';

/** The journey being followed, as stored. */
export interface JoinedJourney {
  /** The whole journey, so a reload needs no generator and a later generator cannot change it. */
  readonly journey: Journey;
  /** Ring time the player joined, seconds. */
  readonly joinedS: number;
  /** One per stage: the ring time it was witnessed, or null. */
  readonly witnessedS: readonly (number | null)[];
  /** True once `journeyFinished` has been sent. */
  readonly finished: boolean;
}

/** A journey the player followed and left, kept for the journal. */
export interface JourneyRecord {
  readonly journeyId: string;
  readonly speciesId: string;
  readonly year: number;
  readonly stageCount: number;
  readonly witnessedS: readonly (number | null)[];
  /** True when every stage was witnessed. */
  readonly completed: boolean;
}

/** What `journeyState()` returns. */
export interface JourneyState {
  /** The journeys that can be joined now. */
  readonly offered: readonly Journey[];
  readonly joined: JoinedJourney | null;
  /** Where the joined journey's herd is at the last `update`'s time; null when none is joined. */
  readonly herd: JourneyHerd | null;
  /** From the player to the herd's centre, metres along the ground. Infinity when unknown. */
  readonly distanceM: number;
  /** True when the player is within the journey's `withinM` of the herd. */
  readonly withHerd: boolean;
  /** The stage under way or the next to come; -1 when there is none left or none is joined. */
  readonly nextStageIndex: number;
  /** True when the joined journey is over. */
  readonly finished: boolean;
  /** Journeys followed before, oldest first. */
  readonly records: readonly JourneyRecord[];
}

export type JoinJourneyOutcome =
  | { readonly ok: true; readonly state: JourneyState }
  | { readonly ok: false; readonly reason: JoinJourneyRejectReason };

/** Versioned serialisable snapshot persisted privately per `RingKey`. */
export interface JourneySnapshot {
  readonly version: typeof JOURNEY_SNAPSHOT_VERSION;
  readonly ringKey: RingKey;
  readonly circumferenceM: number;
  readonly active: JoinedJourney | null;
  readonly records: readonly JourneyRecord[];
}
