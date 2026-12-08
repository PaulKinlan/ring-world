// Private messages between `startAmbienceAudio` (main thread) and `'arcward-ambience'` worklet.
import type { AmbienceParams } from './params.ts';

export const AMBIENCE_PROCESSOR = 'arcward-ambience';

export interface AmbienceWorkletOptions {
  /** Shared sim view snapshot for zero-copy height/speed reads, or null. */
  view: SharedArrayBuffer | null;
  /** Shared lock-free ambience parameter buffer, or null when using postMessage fallback. */
  paramsBuffer: SharedArrayBuffer | null;
  /** Initial sanitized environment parameters. */
  initialParams: AmbienceParams;
  /** Deterministic uint32 audio seed derived from the ring seed. */
  seed: number;
  /** Wind exposure used before a shared view snapshot is available. */
  fixedStrength: number;
}

export type AmbienceIn =
  | { type: 'params'; params: Partial<AmbienceParams> }
  | { type: 'windOverride'; strength: number | null }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface AmbienceWorkletStats {
  blocks: number;
  viewReads: number;
  failedViewReads: number;
  paramReads: number;
  failedParamReads: number;
  windLevel: number;
  waterLevel: number;
  sharedView: boolean;
  sharedParams: boolean;
}

export type AmbienceOut = { type: 'stats'; id: number } & AmbienceWorkletStats;
