// Private worker messages between `startSoundscapeAudio` and `'arcward-soundscape'` worklet.
import type { SoundscapeParams } from './params.ts';

export const SOUNDSCAPE_PROCESSOR = 'arcward-soundscape';

export interface SoundscapeWorkletOptions {
  /** Shared sim view snapshot for zero-copy height/speed reads, or null. */
  view: SharedArrayBuffer | null;
  /** Shared lock-free soundscape parameter buffer, or null on postMessage fallback. */
  paramsBuffer: SharedArrayBuffer | null;
  /** Initial sanitized soundscape parameter state. */
  initialParams: SoundscapeParams;
  /** Deterministic uint32 audio seed derived from the ring seed. */
  seed: number;
  /** Fallback wind exposure used before a shared view snapshot arrives. */
  fixedStrength: number;
  /** Optional initial listener altitude above datum (metres). */
  initialHeightM?: number;
  /** Optional initial listener speed (m/s). */
  initialSpeedMps?: number;
}

export type SoundscapeIn =
  | { type: 'params'; params: Partial<SoundscapeParams> }
  | { type: 'motion'; heightM: number; speedMps: number }
  | { type: 'windOverride'; strength: number | null }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface SoundscapeWorkletStats {
  blocks: number;
  viewReads: number;
  failedViewReads: number;
  paramReads: number;
  failedParamReads: number;
  windLevel: number;
  waterLevel: number;
  rimLevel: number;
  caveLevel: number;
  waterfallLevel: number;
  foliageLevel: number;
  craftLevel: number;
  sharedView: boolean;
  sharedParams: boolean;
}

export type SoundscapeOut = { type: 'stats'; id: number } & SoundscapeWorkletStats;
