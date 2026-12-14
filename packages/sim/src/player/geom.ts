// Dependency-free ring position validation, seam-safe wrap helpers, gravity constant, and
// flat analytic ground factory split out of `player/capsule.ts` so callers like `fauna`,
// `ecology`, `water/state`, `survey`, and `transit/physics` do not pull `player/wasm` (#5751).
import {
  type CapsuleHit,
  deltaPosS,
  floorMod,
  type Ground,
  type RingPos,
  TILE_BASE_M,
} from '@arcward/core';
import { wrapPos } from '../core/pos.ts';

/** Standard Earth gravity (m/s^2); multiplied by RingSpec.gravityG on each ring. */
export const STANDARD_GRAVITY_MPS2 = 9.80665;
/** Default walk speed (21). */
export const WALK_SPEED_MPS = 1.4;
/** Default run speed (21). */
export const RUN_SPEED_MPS = 5.0;
/** First-person camera eye height above capsule feet (metres). */
export const EYE_HEIGHT_M = 1.65;

/** True when `circumferenceM` is finite and strictly positive. */
export function isValidCircumference(circumferenceM: number): boolean {
  return Number.isFinite(circumferenceM) && circumferenceM > 0;
}

/** True when every RingPos coordinate (`ts0`, `s`, `u`, `h`) is finite. */
export function isFiniteRingPos(pos: RingPos | null | undefined): boolean {
  return (
    pos != null &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Overflow-safe circumferential arc position `[0, circumferenceM)` handling both canonical
 * coordinates and extreme `ts0`/`s` (e.g. `1e308`) or non-tile-quantised cylinders.
 */
export function wrapPlayerAbsS(
  pos: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    pos == null ||
    typeof pos !== 'object' ||
    Array.isArray(pos) ||
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !isValidCircumference(circumferenceM)
  ) {
    return Number.NaN;
  }
  const direct = pos.ts0 * TILE_BASE_M + pos.s;
  if (Number.isFinite(direct)) {
    const wrapped = floorMod(direct, circumferenceM);
    if (Number.isFinite(wrapped)) return wrapped;
  }
  const ts0Mod = floorMod(pos.ts0, circumferenceM);
  const sMod = floorMod(pos.s, circumferenceM);
  const tileTerm = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
  return floorMod(tileTerm + sMod, circumferenceM);
}

/**
 * Overflow-safe shortest signed circumferential delta `[-C/2, C/2)` from `from` to `to`,
 * preserving exact `deltaPosS` on canonical coordinates while avoiding `ts0 = 1e308` overflow.
 */
export function wrapPlayerDeltaS(
  from: Readonly<RingPos> | null | undefined,
  to: Readonly<RingPos> | null | undefined,
  circumferenceM: number,
): number {
  if (
    !isFiniteRingPos(from) ||
    !isFiniteRingPos(to) ||
    !isValidCircumference(circumferenceM) ||
    !from ||
    !to
  ) {
    return Number.NaN;
  }
  const direct = deltaPosS(from, to, circumferenceM);
  if (Number.isFinite(direct)) return direct;
  const a = wrapPlayerAbsS(from, circumferenceM);
  const b = wrapPlayerAbsS(to, circumferenceM);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const halfC = circumferenceM * 0.5;
  return floorMod(b - a + halfC, circumferenceM) - halfC;
}

function safeFinite(v: number, fallback = 0): number {
  return Number.isFinite(v) ? v : fallback;
}

function sanitiseRingPos(pos: RingPos | null | undefined): RingPos {
  if (!pos || typeof pos !== 'object' || Array.isArray(pos)) return { ts0: 0, s: 0, u: 0, h: 0 };
  return {
    ts0: safeFinite(pos.ts0),
    s: safeFinite(pos.s),
    u: safeFinite(pos.u),
    h: safeFinite(pos.h),
  };
}

function wrapOrSanitise(pos: RingPos, circumferenceM: number): RingPos {
  const clean = sanitiseRingPos(pos);
  return isValidCircumference(circumferenceM) ? wrapPos(clean, circumferenceM) : clean;
}

/**
 * Tracks pristine `createFlatGround` instances so `stepCapsule` can execute its analytical
 * floating-origin flat sweep & rebase in linear WASM memory without breaking monkey-patched spies.
 */
export const flatGroundMeta = new WeakMap<
  Ground,
  { readonly heightM: number; readonly sweepFn: Ground['sweepCapsule'] }
>();

/**
 * Tracks verified immutable terrain `Ground` instances (worldgen ring defaults and `createFlatGround`)
 * whose `heightAt` / `sweepCapsule` methods have not been monkey-patched, so stationary support
 * checks can skip redundant `heightAt` re-verification across identical frames (#6088).
 */
const immutableGroundMeta = new WeakMap<
  Ground,
  { readonly heightFn: Ground['heightAt']; readonly sweepFn: Ground['sweepCapsule'] }
>();

/** Registers `ground` as an immutable heightfield unless its methods are later wrapped/replaced. */
export function markImmutableGround(ground: Ground | null | undefined): void {
  if (!ground || typeof ground !== 'object') return;
  if (typeof ground.heightAt === 'function' && typeof ground.sweepCapsule === 'function') {
    immutableGroundMeta.set(ground, {
      heightFn: ground.heightAt,
      sweepFn: ground.sweepCapsule,
    });
  }
}

/** True when `ground` is a known immutable terrain instance with unpatched methods. */
export function isImmutableGround(ground: Ground | null | undefined): boolean {
  if (!ground || typeof ground !== 'object') return false;
  const meta = immutableGroundMeta.get(ground);
  return (
    meta !== undefined && meta.heightFn === ground.heightAt && meta.sweepFn === ground.sweepCapsule
  );
}

/**
 * Flat analytic stand-in `Ground` at constant `heightM` (default 0 m).
 * Used before `worldgen-terrain`'s `groundFor(ctx)` is wired and in unit tests.
 */
export function createFlatGround(circumferenceM: number, heightM = 0): Ground {
  const hM = safeFinite(heightM);
  const flatNormal: readonly [number, number, number] = [0, 0, 1];
  const hasRing = isValidCircumference(circumferenceM);
  const ground: Ground = {
    heightAt() {
      return hM;
    },
    sweepCapsule(from: RingPos, to: RingPos): CapsuleHit {
      if (!isFiniteRingPos(from) || !isFiniteRingPos(to)) {
        return { pos: wrapOrSanitise(to, circumferenceM) };
      }
      const ds = hasRing
        ? wrapPlayerDeltaS(from, to, circumferenceM)
        : (to.ts0 - from.ts0) * TILE_BASE_M + (to.s - from.s);
      const du = to.u - from.u;
      const dh = to.h - from.h;
      const gap0 = from.h - hM;
      const gap1 = to.h - hM;

      if (gap0 >= -1e-6 && gap1 >= -1e-6) {
        return { pos: wrapOrSanitise(to, circumferenceM) };
      }
      if (gap0 < -1e-4 && dh > 0 && gap1 > 0) {
        return { pos: wrapOrSanitise(to, circumferenceM) };
      }
      if (gap0 <= 0 && dh <= 0) {
        return {
          pos: wrapOrSanitise({ ts0: from.ts0, s: from.s, u: from.u, h: hM }, circumferenceM),
          hitNormal: flatNormal,
        };
      }
      const denom = gap0 - gap1;
      const t = denom > 1e-12 ? Math.max(0, Math.min(1, gap0 / denom)) : 0;
      return {
        pos: wrapOrSanitise(
          { ts0: from.ts0, s: from.s + ds * t, u: from.u + du * t, h: hM },
          circumferenceM,
        ),
        hitNormal: flatNormal,
      };
    },
  };
  if (hasRing) {
    flatGroundMeta.set(ground, { heightM: hM, sweepFn: ground.sweepCapsule });
  }
  markImmutableGround(ground);
  return ground;
}
