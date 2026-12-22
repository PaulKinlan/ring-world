// Limits that keep the walking capsule inside its habitat: the spin axis and a closed cylinder's end caps.
import type { RingPos, RingSpec } from '@arcward/core';
import { CAPSULE_RADIUS_M, type CapsuleState, getFootPos } from './capsule.ts';

const SPIN_AXIS_CLEARANCE_M = 2;
const scratchFoot: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

/** Keeps the capsule's feet at least `SPIN_AXIS_CLEARANCE_M` from the rotation axis, where a weightless player would otherwise coast out of the habitat. */
export function keepClearOfSpinAxis(
  capsule: CapsuleState,
  radiusM: number,
  circumferenceM: number,
): void {
  if (!Number.isFinite(radiusM) || radiusM <= SPIN_AXIS_CLEARANCE_M) return;
  const foot = getFootPos(capsule, circumferenceM, scratchFoot);
  const maxH = Math.max(2, radiusM - SPIN_AXIS_CLEARANCE_M);
  if (foot.h > maxH) {
    capsule.localH -= foot.h - maxH;
    if (capsule.velH > 0) capsule.velH = 0;
  }
}

/** Stops the capsule at a closed cylinder's end caps, where the ground height carries on with no wall. */
export function keepInsideEndCaps(capsule: CapsuleState, ring: RingSpec): void {
  if (ring.ends !== 'caps' || !(ring.widthM > 2 * CAPSULE_RADIUS_M)) return;
  const maxAbsU = ring.widthM / 2 - CAPSULE_RADIUS_M;
  const u = getFootPos(capsule, ring.circumferenceM, scratchFoot).u;
  const beyondM = Math.abs(u) - maxAbsU;
  if (beyondM <= 0) return;
  capsule.localU -= Math.sign(u) * beyondM;
  if (capsule.velU * u > 0) capsule.velU = 0;
}
