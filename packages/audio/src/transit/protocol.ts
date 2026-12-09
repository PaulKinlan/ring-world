// Private worker protocol between `startTransitAudio` and `'arcward-transit'` worklet (#1598).
import type { TransitAudioCueKind, TransitAudioParams, TransitStationAudioKind } from './types.ts';

export const TRANSIT_PROCESSOR = 'arcward-transit';

export interface TransitWorkletOptions {
  readonly initialParams: TransitAudioParams;
  readonly seed: number;
}

export type TransitAudioIn =
  | { type: 'params'; params: Partial<TransitAudioParams> }
  | {
      type: 'trigger';
      kind: TransitAudioCueKind;
      pan: number;
      gain: number;
      stationKind?: TransitStationAudioKind;
    }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface TransitWorkletStats {
  blocks: number;
  activeTriggers: number;
  totalTriggers: number;
}

export type TransitAudioOut = { type: 'stats'; id: number } & TransitWorkletStats;
