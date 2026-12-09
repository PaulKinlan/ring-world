// Private worker messages between `startChimeAudio` and `'arcward-chimes'` AudioWorklet.
import type { ChimeParams } from './params.ts';

export const CHIME_PROCESSOR = 'arcward-chimes';

export interface ChimeWorkletOptions {
  /** Shared lock-free parameter buffer, or null on postMessage fallback. */
  paramsBuffer: SharedArrayBuffer | null;
  /** Initial sanitized chime synthesis state. */
  initialParams: ChimeParams;
}

export type ChimeIn =
  | { type: 'params'; params: Partial<ChimeParams> }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface ChimeWorkletStats {
  blocks: number;
  paramReads: number;
  failedParamReads: number;
  chimeLevel: number;
  sharedParams: boolean;
}

export type ChimeOut = { type: 'stats'; id: number } & ChimeWorkletStats;
