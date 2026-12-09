// Worker messaging protocol between `startSurvivalAudio` and `'arcward-survival'` worklet.
import type { SurvivalAudioParams, SurvivalCueKind } from './types.ts';

export const SURVIVAL_PROCESSOR = 'arcward-survival';

export interface SurvivalWorkletOptions {
  readonly initialParams: SurvivalAudioParams;
  readonly seed: number;
}

export type SurvivalAudioIn =
  | { type: 'params'; params: Partial<SurvivalAudioParams> }
  | { type: 'trigger'; kind: SurvivalCueKind; pan: number; gain: number }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface SurvivalWorkletStats {
  blocks: number;
  activeTriggers: number;
  totalTriggers: number;
}

export type SurvivalAudioOut = { type: 'stats'; id: number } & SurvivalWorkletStats;
