// Messages between `startAudio` (main thread) and the wind processor (audio thread).
// Private to this package: nothing else talks to the worklet.

export const WIND_PROCESSOR = 'arcward-wind';

/** `processorOptions` for the wind node. */
export interface WindOptions {
  /** The sim's view snapshot, or null for a fixed strength. */
  view: SharedArrayBuffer | null;
  /** Strength while there is nothing to read. */
  fixedStrength: number;
}

export type WindIn =
  /** Force a strength (workbench, tests); null returns control to the snapshot. */
  { type: 'override'; strength: number | null } | { type: 'stats'; id: number } | { type: 'stop' };

export interface WindStats {
  /** Render quanta processed. */
  blocks: number;
  /** Snapshot reads attempted, and how many found no consistent copy. */
  reads: number;
  failedReads: number;
  /** Smoothed strength now, in [0, 1]. */
  strength: number;
  /** True if reading shared memory. */
  shared: boolean;
}

export type WindOut = { type: 'stats'; id: number } & WindStats;
