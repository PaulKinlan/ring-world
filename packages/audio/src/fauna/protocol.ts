// Typed Main <-> AudioWorklet message protocol for `'arcward-fauna'` (`#1309`).
import type { FaunaAudioParams } from './types.ts';

export const FAUNA_PROCESSOR = 'arcward-fauna';

export type FaunaCallKind = 'bird' | 'glider' | 'herd';

export interface FaunaWorkletOptions {
  readonly seed: number;
  readonly initialParams: FaunaAudioParams;
  /** Lock-free seqlock parameter buffer when cross-origin isolated, else `null`. */
  readonly paramsBuffer?: SharedArrayBuffer | null;
}

export interface FaunaWorkletStats {
  readonly blocks: number;
  readonly activeVoices: number;
  readonly totalCalls: number;
  readonly sharedParams?: boolean;
}

export type FaunaWorkletIn =
  | { readonly type: 'params'; readonly params: FaunaAudioParams }
  | {
      readonly type: 'trigger';
      readonly kind: FaunaCallKind;
      readonly pan: number;
      readonly intensity: number;
    }
  | { readonly type: 'stats'; readonly id: number }
  | { readonly type: 'stop' };

export type FaunaWorkletOut = {
  readonly type: 'stats';
  readonly id: number;
} & FaunaWorkletStats;
