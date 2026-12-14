// Types for "what happens next at a place" (`docs/tasks/sim-upcoming-events.md`, #4904,
// design 46 "The ring keeps time while you are away").
import type { RingPos } from '@arcward/core';
import type { EcologyGrid, RingContext } from '@arcward/worldgen';

/** The kinds of event the search knows, in the order they are listed when two start together. */
export type UpcomingKind =
  | 'eclipse'
  | 'first-light'
  | 'shadow-edge'
  | 'season-turn'
  | 'storm'
  | 'migration'
  | 'flowering';

/** Every kind, in tie-break order. */
export const UPCOMING_KINDS: readonly UpcomingKind[] = [
  'eclipse',
  'first-light',
  'shadow-edge',
  'season-turn',
  'storm',
  'migration',
  'flowering',
];

/** Confidence level attached to a predicted occurrence. */
export type UpcomingConfidence = 'high' | 'medium' | 'low';

/** One notable thing that happens at a place. Times are game seconds, like the sim clock. */
export interface UpcomingEvent {
  readonly kind: UpcomingKind;
  /** When it begins. Earlier than the window's start for an event already in progress. */
  readonly startS: number;
  /** When it ends; equal to `startS` for a moment (a season turn). */
  readonly endS: number;
  /** How strong, 0..1: darkness, storm rate, terminator intensity, migration density, bloom peak. */
  readonly strength: number;
  /** The place it happens at (a copy of the place asked about). */
  readonly where: RingPos;
  /**
   * A generated word for the line of text: the new season (`summer-peak`), the precipitation
   * (`rain`), the migrating species id, terminator phase (`dawn` / `dusk`), bloom level
   * (`full-bloom` / `light-bloom`), or the light kind for eclipses and first light.
   */
  readonly detail: string;
}

/** The ecology grid as it stands, and the game time its `stepIndex` corresponds to. */
export interface UpcomingEcologySource {
  readonly grid: Readonly<EcologyGrid>;
  readonly timeS: number;
}

/** What the search reads. Only `ring` is needed; a kind whose source is missing finds nothing. */
export interface UpcomingContext {
  readonly ring: RingContext;
  /** Needed for `migration`. Without it that kind returns nothing. */
  readonly ecology?: UpcomingEcologySource;
  /** Optional repaired artificial light segment bitmask (matches `stepTerminatorWeather`). */
  readonly repairedMask?: number;
}

export interface UpcomingOptions {
  /** Most events returned per kind (default 32, 1..256). The earliest are kept. */
  readonly maxPerKind?: number;
}

/** What a provider is given. `fromS < toS`, both finite. */
export interface UpcomingQuery {
  readonly ctx: UpcomingContext;
  readonly place: RingPos;
  readonly fromS: number;
  readonly toS: number;
  readonly maxPerKind: number;
  /** Work shared between providers inside one call (the light scan feeds two kinds). */
  readonly shared: Map<string, unknown>;
}

/** Finds one kind's events overlapping the window, earliest first. */
export type UpcomingProvider = (query: UpcomingQuery) => UpcomingEvent[];
