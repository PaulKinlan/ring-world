// AudioWorklet MessagePort protocol for `'arcward-system-space'`.
import type { SystemSpaceAudioEventKind, SystemSpaceAudioParams } from './types.ts';

export const SYSTEM_SPACE_PROCESSOR = 'arcward-system-space';

export interface SystemSpaceWorkletOptions {
  readonly seed: number;
  readonly initialParams: SystemSpaceAudioParams;
}

export type SystemSpaceWorkletIn =
  | { readonly type: 'params'; readonly params: SystemSpaceAudioParams }
  | {
      readonly type: 'trigger';
      readonly kind: SystemSpaceAudioEventKind;
      readonly pan?: number;
      readonly intensity?: number;
    }
  | { readonly type: 'seed'; readonly seed: number }
  | { readonly type: 'stats'; readonly id: number }
  | { readonly type: 'stop' };

export interface SystemSpaceWorkletStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly totalEvents: number;
}

export type SystemSpaceWorkletOut = {
  readonly type: 'stats';
  readonly id: number;
} & SystemSpaceWorkletStats;
