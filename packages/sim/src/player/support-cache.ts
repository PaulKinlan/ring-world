// Stationary grounded support cache (`#6088`): skips redundant per-tick `ground.sweepCapsule`
// probes when a grounded capsule stands still under unchanged ground, physics, water, and
// environment conditions, while invalidating on the first tick of any pose or world mutation.
import type { Ground, RingPos } from '@arcward/core';
import { isImmutableGround } from './geom.ts';

/** Structural view of `CapsuleState` fields read by the stationary support cache. */
export interface CachedSupportCapsule {
  readonly origin: Readonly<RingPos>;
  readonly localS: number;
  readonly localU: number;
  readonly localH: number;
  readonly grounded: boolean;
  readonly onSteepSlope: boolean;
  readonly groundNormal: readonly [number, number, number];
  readonly rebaseCount: number;
}

interface GroundedSupportEntry {
  valid: boolean;
  ground: Ground | null;
  heightFn: Ground['heightAt'] | null;
  sweepFn: Ground['sweepCapsule'] | null;
  immutableGround: boolean;
  groundHeightM: number;
  circumferenceM: number;
  gravityG: number;
  spinRadiusM: number;
  spinOmegaRadS: number;
  originTs0: number;
  originS: number;
  originU: number;
  originH: number;
  localS: number;
  localU: number;
  localH: number;
  onSteepSlope: boolean;
  normalS: number;
  normalU: number;
  normalH: number;
}

const groundedSupportCache = new WeakMap<CachedSupportCapsule, GroundedSupportEntry>();

function sameFloat(a: number, b: number): boolean {
  return a === b || (Number.isNaN(a) && Number.isNaN(b));
}

function safeGroundHeightAt(ground: Ground, pos: Readonly<RingPos>): number {
  try {
    return ground.heightAt(pos.ts0, pos.s, pos.u);
  } catch {
    return Number.NaN;
  }
}

/** Clears any cached stationary support entry for `state` without allocating. */
export function invalidateCapsuleSupportCache(
  state: CachedSupportCapsule | null | undefined,
): void {
  if (!state) return;
  const entry = groundedSupportCache.get(state);
  if (entry) entry.valid = false;
}

/**
 * Returns `true` when `state` matches a valid cached stationary grounded probe for `(ground, pose,
 * circumferenceM, gravityG, spin)` and any custom/mutable ground height check still matches.
 */
export function tryReuseGroundedSupport(
  state: CachedSupportCapsule,
  ground: Ground,
  circumferenceM: number,
  gravityG: number,
  spinRadiusM: number,
  spinOmegaRadS: number,
  allowSupportCache: boolean,
  resolveFootPos: (capsule: CachedSupportCapsule, circM: number, out: RingPos) => Readonly<RingPos>,
  scratchFoot: RingPos,
): boolean {
  if (!allowSupportCache || !state.grounded) {
    invalidateCapsuleSupportCache(state);
    return false;
  }
  const entry = groundedSupportCache.get(state);
  if (
    !entry?.valid ||
    entry.ground !== ground ||
    entry.heightFn !== ground.heightAt ||
    entry.sweepFn !== ground.sweepCapsule ||
    entry.circumferenceM !== circumferenceM ||
    !sameFloat(entry.gravityG, gravityG) ||
    !sameFloat(entry.spinRadiusM, spinRadiusM) ||
    !sameFloat(entry.spinOmegaRadS, spinOmegaRadS)
  ) {
    return false;
  }

  const origin = state.origin;
  const normal = state.groundNormal;
  if (
    entry.originTs0 !== origin.ts0 ||
    entry.originS !== origin.s ||
    entry.originU !== origin.u ||
    entry.originH !== origin.h ||
    entry.localS !== state.localS ||
    entry.localU !== state.localU ||
    entry.localH !== state.localH ||
    entry.onSteepSlope !== state.onSteepSlope ||
    entry.normalS !== normal[0] ||
    entry.normalU !== normal[1] ||
    entry.normalH !== normal[2]
  ) {
    entry.valid = false;
    return false;
  }

  if (entry.immutableGround && isImmutableGround(ground)) {
    return true;
  }

  // Custom/mutable Ground instances may update height in-place without replacing object identity.
  const curGroundH = safeGroundHeightAt(ground, resolveFootPos(state, circumferenceM, scratchFoot));
  if (sameFloat(curGroundH, entry.groundHeightM)) {
    return true;
  }
  entry.valid = false;
  return false;
}

/** Records a verified stationary grounded probe for `state` so subsequent idle ticks skip re-sweeping. */
export function recordGroundedSupport(
  state: CachedSupportCapsule,
  ground: Ground,
  circumferenceM: number,
  gravityG: number,
  spinRadiusM: number,
  spinOmegaRadS: number,
  footPos: Readonly<RingPos>,
): void {
  const immutable = isImmutableGround(ground);
  const groundHeightM = immutable ? Number.NaN : safeGroundHeightAt(ground, footPos);
  const origin = state.origin;
  const normal = state.groundNormal;
  const existing = groundedSupportCache.get(state);
  if (existing) {
    existing.valid = true;
    existing.ground = ground;
    existing.heightFn = ground.heightAt;
    existing.sweepFn = ground.sweepCapsule;
    existing.immutableGround = immutable;
    existing.groundHeightM = groundHeightM;
    existing.circumferenceM = circumferenceM;
    existing.gravityG = gravityG;
    existing.spinRadiusM = spinRadiusM;
    existing.spinOmegaRadS = spinOmegaRadS;
    existing.originTs0 = origin.ts0;
    existing.originS = origin.s;
    existing.originU = origin.u;
    existing.originH = origin.h;
    existing.localS = state.localS;
    existing.localU = state.localU;
    existing.localH = state.localH;
    existing.onSteepSlope = state.onSteepSlope;
    existing.normalS = normal[0];
    existing.normalU = normal[1];
    existing.normalH = normal[2];
    return;
  }
  groundedSupportCache.set(state, {
    valid: true,
    ground,
    heightFn: ground.heightAt,
    sweepFn: ground.sweepCapsule,
    immutableGround: immutable,
    groundHeightM,
    circumferenceM,
    gravityG,
    spinRadiusM,
    spinOmegaRadS,
    originTs0: origin.ts0,
    originS: origin.s,
    originU: origin.u,
    originH: origin.h,
    localS: state.localS,
    localU: state.localU,
    localH: state.localH,
    onSteepSlope: state.onSteepSlope,
    normalS: normal[0],
    normalU: normal[1],
    normalH: normal[2],
  });
}
