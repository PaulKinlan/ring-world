// Private worker protocol between `startBuildingAudio` and `'arcward-building'` worklet.
import type {
  BuildingAudioParams,
  BuildingAudioTriggerAction,
  BuildingPartAudioKind,
} from './types.ts';

export const BUILDING_PROCESSOR = 'arcward-building';

export interface BuildingWorkletOptions {
  readonly initialParams: BuildingAudioParams;
  readonly seed: number;
}

export type BuildingAudioIn =
  | { type: 'params'; params: Partial<BuildingAudioParams> }
  | {
      type: 'trigger';
      kind: BuildingPartAudioKind;
      action: BuildingAudioTriggerAction;
      pan: number;
      gain: number;
    }
  | { type: 'stats'; id: number }
  | { type: 'stop' };

export interface BuildingWorkletStats {
  blocks: number;
  activeTriggers: number;
  totalTriggers: number;
}

export type BuildingAudioOut = { type: 'stats'; id: number } & BuildingWorkletStats;
