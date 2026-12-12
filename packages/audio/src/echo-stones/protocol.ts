// Message protocol between main-thread `createEchoStonePlayer` and `EchoStoneProcessor` worklet.
import type { EchoCadence, EchoStonePlaybackParams, EchoTimbre } from './types.ts';

export const ECHO_STONE_PROCESSOR = 'arcward-echo-stones';

export interface EchoStoneWorkletTrigger {
  readonly timbre: EchoTimbre;
  readonly cadence: EchoCadence;
  readonly seed: number;
  readonly patina: number;
}

export interface EchoStoneWorkletStrike {
  readonly noteId: number;
  readonly timbre: EchoTimbre;
  readonly hz: number;
  readonly velocity: number;
  readonly patina: number;
  readonly seed: number;
  readonly pan?: number;
}

export interface EchoStoneWorkletOptions {
  initialParams?: Partial<EchoStonePlaybackParams>;
  initialTrigger?: EchoStoneWorkletTrigger;
  initialStrikes?: readonly EchoStoneWorkletStrike[];
}

export type EchoStoneWorkletIn =
  | { type: 'params'; params: Partial<EchoStonePlaybackParams> }
  | { type: 'trigger'; timbre: EchoTimbre; cadence: EchoCadence; seed: number; patina: number }
  | { type: 'strike'; strike: EchoStoneWorkletStrike }
  | { type: 'releaseStrike'; noteId: number }
  | { type: 'fadeStop' }
  | { type: 'stop' };
