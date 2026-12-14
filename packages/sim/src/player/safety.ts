// Walk-mode under-terrain safety & recovery (`#5785`): ensures a walking capsule can never
// fall underneath the terrain shell into the underside void or stay buried inside solid rock
// after excavation, undo, fill, or steep-slope contact, while allowing unrestricted movement
// inside open-air carved pits, shafts, and tunnels.
import type { Ground, RingPos } from '@arcward/core';
import { type CapsuleState, getFootPos } from './capsule.ts';
import { isFiniteRingPos } from './geom.ts';
import { invalidateCapsuleSupportCache } from './support-cache.ts';

/**
 * Optional per-world Walk-mode under-terrain safety hook (registered by `digging/system.ts`
 * when a carved volume is attached). Returns a safe recovery foot elevation (metres) if the
 * capsule fell below the solid foundation shell or became trapped inside solid terrain, or
 * `null` when standing/moving cleanly in open air (including carved pits, shafts, and tunnels).
 */
export type WalkUnderTerrainRecovery = (foot: Readonly<RingPos>) => number | null;

const WALK_UNDER_TERRAIN_TOLERANCE_M = 0.45;
const scratchSafetyFoot: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/**
 * Enforces the steady-state Walk-mode under-terrain invariant immediately after a capsule step.
 * Uses `walkRecovery` when attached (carved volumes) or falls back to single-valued heightfield
 * clamping when `allowHeightfieldClamp` is true (untouched ring default ground).
 */
export function enforceWalkUnderTerrainSafety(
  capsule: CapsuleState,
  ground: Ground,
  circumferenceM: number,
  walkRecovery: WalkUnderTerrainRecovery | null,
  allowHeightfieldClamp: boolean,
): boolean {
  const foot = getFootPos(capsule, circumferenceM, scratchSafetyFoot);
  if (!isFiniteRingPos(foot)) return false;

  let recoveryH: number | null = null;
  if (walkRecovery !== null) {
    try {
      recoveryH = walkRecovery(foot);
    } catch {
      recoveryH = null;
    }
  } else if (allowHeightfieldClamp) {
    // Untouched ring default ground is a single-valued heightfield (no caves/tunnels).
    let groundH = Number.NaN;
    try {
      groundH = ground.heightAt(foot.ts0, foot.s, foot.u);
    } catch {
      groundH = Number.NaN;
    }
    if (Number.isFinite(groundH) && foot.h < groundH - WALK_UNDER_TERRAIN_TOLERANCE_M) {
      recoveryH = groundH;
    }
  }

  if (recoveryH !== null && Number.isFinite(recoveryH)) {
    const deltaH = recoveryH - foot.h;
    if (Number.isFinite(deltaH) && deltaH > 0) {
      capsule.localH += deltaH;
    }
    if (capsule.velH < 0) capsule.velH = 0;
    capsule.grounded = true;
    capsule.onSteepSlope = false;
    capsule.groundNormal[0] = 0;
    capsule.groundNormal[1] = 0;
    capsule.groundNormal[2] = 1;
    invalidateCapsuleSupportCache(capsule);
    return true;
  }
  return false;
}
