// Shapes the web side of the hull walk reads (task web-hull-walk, design 60, idea G10).
//
// `HullWalkViewState` and `HullWalkEventLike` mirror the parts of `@arcward/sim`'s
// `HullWalkSnapshot` / `HullWalkEvent` (task sim-hull-walk, #4952) that the page shows. They are
// local until #4952 lands on main; then the source adapter reads the sim's own types.

/** Feature flag gating idea G10 (shared with `@arcward/sim` and `@arcward/render`). */
export const HULL_WALK_FLAG = 'hull-walk';

export type HullWalkPhaseLike = 'walking' | 'drifting' | 'tether-returning';

export type HullReleaseReasonLike = 'jump' | 'speed' | 'gap' | 'overload' | 'manual';

/** What the page needs each frame from the sim's hull-walk state. */
export interface HullWalkViewState {
  readonly active: boolean;
  readonly phase: HullWalkPhaseLike;
  readonly driftElapsedS: number;
  readonly driftDistanceM: number;
  readonly radialSeparationM: number;
  /** 0..1 while the tether reels the player back to the last hatch. */
  readonly tetherProgress: number;
  readonly lastReleaseReason: HullReleaseReasonLike | null;
  readonly canExitAtHatch: boolean;
  readonly outwardGravityG: number;
  /** 0 unloaded .. >= 1 boots let go. */
  readonly holdLoad: number;
  readonly lastHatchId: string | null;
  readonly surfaceMaterial: string;
}

export interface HullReleasedEventLike {
  readonly type: 'released';
  readonly reason: HullReleaseReasonLike;
  readonly hatchId: string;
  readonly timeS: number;
}

export interface HullTetherReturnEventLike {
  readonly type: 'tetherReturn';
  readonly stage: 'engaged' | 'arrived';
  readonly hatchId: string;
  readonly timeS: number;
  readonly maxDriftDistanceM: number;
  readonly driftDurationS: number;
  readonly reducedMotion: boolean;
}

export type HullWalkEventLike = HullReleasedEventLike | HullTetherReturnEventLike;

/** Comfort settings (design 60 "Limits and risks"). */
export interface HullWalkComfortSettings {
  /** Shortens the fall and removes camera roll. */
  readonly reducedMotion: boolean;
  /** Keeps a visible floor grid on the hull while outside. */
  readonly showFloorGrid: boolean;
  /** Keeps a fixed artificial horizon: the camera never rolls. */
  readonly fixedHorizon: boolean;
}

/**
 * Where the page reads the hull walk from and sends its requests to. The live game wires this
 * to the sim worker; tests and the walk-through use `createScriptedHullWalkSource`.
 */
export interface HullWalkSource {
  /** Current state while outside the ring, or null while inside. */
  read(): HullWalkViewState | null;
  subscribe(listener: (event: HullWalkEventLike) => void): () => void;
  /** Cycle out through the nearest undercroft hatch onto the hull. */
  enter(): boolean;
  /** Cycle back in through the last hatch (only while standing at it). */
  exit(): boolean;
  /** Ask the tether to reel the player in now. */
  recall(): boolean;
  setComfort(comfort: HullWalkComfortSettings): void;
  dispose?(): void;
}
