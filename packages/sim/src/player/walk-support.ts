// Orchestrates one walk-mode capsule + under-terrain safety step with stationary support caching (#6088).
import type { Ground } from '@arcward/core';
import type { World } from '../core/types.ts';
import { getWaterState } from '../water/state.ts';
import {
  type CapsuleState,
  didLastStepUseSupportCache,
  type SpinFrame,
  stepCapsule,
} from './capsule.ts';
import { enforceWalkUnderTerrainSafety, type WalkUnderTerrainRecovery } from './safety.ts';
import {
  canSkipSafetyOnSupportCacheHit,
  recordSafetyAfterSupportStep,
  syncSystemSupportCacheEnv,
} from './support-cache.ts';

/** Synchronizes support-cache environment keys, runs `stepCapsule`, and conditionally runs under-terrain safety. */
export function stepPlayerWalkWithSupportCache(
  capsule: CapsuleState,
  world: World,
  ground: Ground,
  customGround: Ground | null,
  walkRecovery: WalkUnderTerrainRecovery | null,
  circumferenceM: number,
  gravityG: number,
  moveS: number,
  moveU: number,
  jumpPressed: boolean,
  dtS: number,
  jumpVelocityMps: number,
  stepHeightM: number,
  spinFrame: SpinFrame | undefined,
): void {
  const ws = getWaterState(world);
  const allowSupportCache = syncSystemSupportCacheEnv(
    capsule,
    ground,
    customGround,
    walkRecovery,
    gravityG,
    spinFrame ? spinFrame.radiusM : 0,
    spinFrame ? spinFrame.omegaRadS : 0,
    Number.isFinite(world.spin.spinMps) ? world.spin.spinMps : 0,
    dtS,
    ws.kind,
    ws.mode,
    ws.depthM,
    ws.surfaceM,
    world.flags,
  );
  stepCapsule(
    capsule,
    ground,
    circumferenceM,
    gravityG,
    moveS,
    moveU,
    jumpPressed,
    dtS,
    jumpVelocityMps,
    stepHeightM,
    spinFrame,
    allowSupportCache,
  );
  const usedSupportCache = allowSupportCache && didLastStepUseSupportCache();
  if (
    usedSupportCache &&
    canSkipSafetyOnSupportCacheHit(capsule, ground, allowSupportCache, customGround)
  ) {
    return;
  }
  const recovered = enforceWalkUnderTerrainSafety(
    capsule,
    ground,
    circumferenceM,
    walkRecovery,
    customGround === null,
  );
  recordSafetyAfterSupportStep(capsule, ground, allowSupportCache, customGround, recovered);
}
