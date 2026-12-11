// Types for the season preview (idea G9 "Watch a year pass", docs/design/59-watch-a-year-pass.md,
// task render-season-preview #4949).
//
// The preview draws the current view as it would be at another day of the year. It does not
// move any clock: it holds the season inputs of the passes at prepared keyframes and fades
// between two of them. A "channel" is one such input (the ecology state, the weather sample).

/** Feature flag the web app uses for the year ring (`?flags=year-scrub`). */
export const YEAR_SCRUB_FLAG = 'year-scrub' as const;

/** Where a channel keeps one keyframe's state, and unfinished work between slices. */
export interface SeasonSlot<S> {
  /** The prepared state. `null` means "this input has no state on that day". */
  state: S | null;
  /** Anything the channel needs to carry on a half-made keyframe in the next slice. */
  work?: unknown;
}

/** One season-dependent input of the renderer. */
export interface SeasonChannel<S = unknown> {
  readonly name: string;
  /**
   * Works on the keyframe for `dayOfYear`, writing the result to `slot.state`. Returns true
   * when the keyframe is complete. A channel with a lot to do stops once `now() >= deadlineMs`
   * and returns false; it is called again next frame with the same slot.
   */
  prepare(dayOfYear: number, slot: SeasonSlot<S>, deadlineMs: number): boolean;
  /** Makes the passes draw the blend of two prepared states: `mix` 0 is `a`, 1 is `b`. */
  show(a: S | null, b: S | null, mix: number): void;
  /** Ends the preview for this input: the passes get their normal state back. */
  restore(): void;
  /** Lets go of the passes for good. */
  dispose?(): void;
}

export interface SeasonPreviewOptions {
  /** biome-ignore lint/suspicious/noExplicitAny: channels of different state types sit in one list. */
  readonly channels: readonly SeasonChannel<any>[];
  /** Days in one year (one full season cycle). */
  readonly daysPerYear: number;
  /** Milliseconds one `pump()` may spend. Default 2. */
  readonly sliceBudgetMs?: number;
  /** Most keyframes kept at once. Default 48. */
  readonly maxKeyframes?: number;
  /** Clock in milliseconds, for tests. Default `performance.now`. */
  readonly now?: () => number;
}

export interface SeasonPreviewStats {
  /** Keyframes finished since the preview was made. */
  prepared: number;
  /** Time spent on the last finished keyframe, summed over its slices, ms. */
  lastPrepareMs: number;
  /** The longest any keyframe took, ms. */
  maxPrepareMs: number;
  /** The longest single slice, ms. */
  maxSliceMs: number;
  /** Keyframes held now. */
  held: number;
  /** Keyframes waiting or in progress. */
  pending: number;
}

/** Budgets of the task file, for tests and the workbench read-out. */
export const SEASON_PREPARE_BUDGET_MS = 150;
export const SEASON_SLICE_BUDGET_MS = 2;
export const SEASON_SHOW_GPU_BUDGET_MS = 0.3;
export const SEASON_MAX_KEYFRAMES = 48;
