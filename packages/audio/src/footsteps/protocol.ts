// Private worker protocol between `startFootstepAudio` and `'arcward-footsteps'` AudioWorklet.
import type { FootstepKind, FootstepMaterial, FootstepParams } from './types.ts';

export const FOOTSTEP_PROCESSOR = 'arcward-footsteps';

export interface FootstepWorkletOptions {
  readonly initialParams: FootstepParams;
  readonly seed: number;
}

export type FootstepIn =
  | {
      type: 'trigger';
      material: FootstepMaterial;
      kind: FootstepKind;
      intensity: number;
      pan: number;
    }
  | { type: 'params'; params: Partial<FootstepParams> }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface FootstepWorkletStats {
  blocks: number;
  activeVoices: number;
  totalTriggered: number;
}

export type FootstepOut = { type: 'stats'; id: number } & FootstepWorkletStats;
