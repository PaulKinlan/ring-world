// Message protocol between main-thread `createCraftAudioController` and `CraftAudioProcessor`.
import type { CraftAudioParams } from './types.ts';

export const CRAFT_AUDIO_PROCESSOR = 'arcward-craft';

export interface CraftWorkletOptions {
  initialParams?: Partial<CraftAudioParams>;
}

export type CraftWorkletIn =
  | { type: 'params'; params: Partial<CraftAudioParams> }
  | { type: 'stop' };
