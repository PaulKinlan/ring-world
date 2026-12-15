// Zero-worldgen hook so `survey/survey.ts` delegates edited-volume raycasts only when `digging` loads.
import type { RingPos } from '@arcward/core';
import type { RingContext, raycastGround, VolumeStore } from '@arcward/worldgen';

type VolumeRaycastFn = (
  ctx: RingContext,
  store: VolumeStore,
  startPos: RingPos,
  dir: readonly [number, number, number],
  maxDistM: number,
) => ReturnType<typeof raycastGround>;

let activeVolumeRaycast: VolumeRaycastFn | null = null;

/** Registers `@arcward/worldgen`'s `raycastVolume` once `digging/state.ts` loads. */
export function registerSurveyVolumeRaycast(fn: VolumeRaycastFn): void {
  activeVolumeRaycast = fn;
}

/** Returns the registered `raycastVolume` implementation, if loaded. */
export function getSurveyVolumeRaycast(): VolumeRaycastFn | null {
  return activeVolumeRaycast;
}
