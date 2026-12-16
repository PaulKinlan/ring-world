// Lightweight exact-standing check for bare-ring start-view search (#6618).
//
// Mirrors `@arcward/sim`'s `resolvePlacement(ground, target, { circumferenceM, widthM, waterLevelM })`
// exact walkable ground check (`placed.exact && placed.mode === 'walk'`) using only `@arcward/core`,
// so `start-view-search.ts` never pulls `sim-shared` or `audio-light-shared` onto `gen0`, and skips
// `resolvePlacement`'s 16-ring concentric fallback search on rejected candidates.
import { floorMod, type Ground, normalisePos, type RingPos, TILE_BASE_M } from '@arcward/core';

// Must stay aligned with `packages/sim/src/player/capsule.ts` & `place.ts` (verified by unit tests).
const CAPSULE_RADIUS_M = 0.35;
const CAPSULE_HEIGHT_M = 1.8;
const MAX_WALKABLE_SLOPE_RAD = Math.PI / 4;
const SLOPE_SAMPLE_M = 0.5;
const DEFAULT_WATER_LEVEL_M = 0;

interface ExactStandingOptions {
  readonly circumferenceM?: number;
  readonly widthM?: number;
  readonly waterLevelM?: number;
  readonly maxSlopeRad?: number;
  readonly capsuleRadiusM?: number;
  readonly capsuleHeightM?: number;
}

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    pos !== null &&
    pos !== undefined &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

function wrapRingPos(pos: RingPos, circumferenceM: number): RingPos {
  if (
    !Number.isFinite(pos.ts0) ||
    !Number.isFinite(pos.s) ||
    !Number.isFinite(circumferenceM) ||
    !(circumferenceM > 0)
  ) {
    return pos;
  }
  const tilesAround = circumferenceM / TILE_BASE_M;
  if (!Number.isFinite(tilesAround) || !(tilesAround > 0)) return pos;
  if (
    pos.s >= 0 &&
    pos.s < TILE_BASE_M &&
    Number.isInteger(pos.ts0) &&
    pos.ts0 >= 0 &&
    pos.ts0 < tilesAround
  ) {
    return pos;
  }
  let ts0 = pos.ts0;
  let s = pos.s;
  if (!Number.isInteger(ts0)) {
    const whole = Math.floor(ts0);
    s += (ts0 - whole) * TILE_BASE_M;
    ts0 = whole;
  }
  ts0 = floorMod(ts0, tilesAround);
  if (s >= 0 && s < TILE_BASE_M) {
    return { ts0, s, u: pos.u, h: pos.h };
  }
  if (!Number.isFinite(s) || Math.abs(s) >= circumferenceM) {
    s = floorMod(s, circumferenceM);
  }
  const normalised = normalisePos({ ts0, s, u: pos.u, h: pos.h }, circumferenceM);
  if (Number.isFinite(normalised.ts0) && Number.isFinite(normalised.s)) {
    return { ts0: normalised.ts0, s: normalised.s, u: pos.u, h: pos.h };
  }
  return pos;
}

function shiftPos(base: RingPos, dS: number, dU: number, circumferenceM?: number): RingPos {
  const baseTs0 = Number.isFinite(base.ts0) ? base.ts0 : 0;
  const baseS = Number.isFinite(base.s) ? base.s : 0;
  const baseU = Number.isFinite(base.u) ? base.u : 0;
  const baseH = Number.isFinite(base.h) ? base.h : 0;
  const rawS = baseS + (Number.isFinite(dS) ? dS : 0);
  const rawU = baseU + (Number.isFinite(dU) ? dU : 0);
  const s = Number.isFinite(rawS) ? rawS : baseS;
  const u = Number.isFinite(rawU) ? rawU : baseU;
  if (circumferenceM !== undefined) {
    const wrapped = wrapRingPos({ ts0: baseTs0, s, u, h: baseH }, circumferenceM);
    if (isFiniteRingPos(wrapped)) return wrapped;
    return { ts0: 0, s: 0, u, h: baseH };
  }
  const carry = Math.floor(s / TILE_BASE_M);
  let rem = s - carry * TILE_BASE_M;
  let ts0 = baseTs0 + carry;
  if (!Number.isFinite(ts0) || !Number.isFinite(rem)) {
    return { ts0: 0, s: 0, u, h: baseH };
  }
  if (rem >= TILE_BASE_M) {
    rem = 0;
    ts0 += 1;
  } else if (rem < 0) {
    rem = 0;
  }
  return { ts0, s: rem, u, h: baseH };
}

function safeHeightAt(ground: Ground, ts0: number, s: number, u: number): number {
  try {
    return ground.heightAt(ts0, s, u);
  } catch {
    return Number.NaN;
  }
}

function heightAtOffset(
  ground: Ground,
  pos: RingPos,
  dS: number,
  dU: number,
  circumferenceM?: number,
): number {
  const shifted = shiftPos(pos, dS, dU, circumferenceM);
  return safeHeightAt(ground, shifted.ts0, shifted.s, shifted.u);
}

/**
 * Returns true iff `target` itself is dry, walkable ground that accepts a standing player capsule
 * without relocating (equivalent to `resolvePlacement(ground, target, opts)` returning
 * `{ exact: true, mode: 'walk' }` when `altM` and `water` are unset).
 */
export function canStandExactly(
  ground: Ground,
  target: RingPos,
  opts: ExactStandingOptions = {},
): boolean {
  const safeOpts = opts && typeof opts === 'object' && !Array.isArray(opts) ? opts : {};
  const circumferenceM =
    safeOpts.circumferenceM !== undefined &&
    Number.isFinite(safeOpts.circumferenceM) &&
    safeOpts.circumferenceM > 0
      ? safeOpts.circumferenceM
      : undefined;
  const waterLevelM =
    safeOpts.waterLevelM !== undefined && Number.isFinite(safeOpts.waterLevelM)
      ? safeOpts.waterLevelM
      : DEFAULT_WATER_LEVEL_M;
  const maxSlopeRad =
    safeOpts.maxSlopeRad !== undefined &&
    Number.isFinite(safeOpts.maxSlopeRad) &&
    safeOpts.maxSlopeRad > 0 &&
    safeOpts.maxSlopeRad < Math.PI / 2
      ? safeOpts.maxSlopeRad
      : MAX_WALKABLE_SLOPE_RAD;
  const radiusM =
    safeOpts.capsuleRadiusM !== undefined &&
    Number.isFinite(safeOpts.capsuleRadiusM) &&
    safeOpts.capsuleRadiusM > 0
      ? safeOpts.capsuleRadiusM
      : CAPSULE_RADIUS_M;
  const heightM =
    safeOpts.capsuleHeightM !== undefined &&
    Number.isFinite(safeOpts.capsuleHeightM) &&
    safeOpts.capsuleHeightM > 0
      ? safeOpts.capsuleHeightM
      : CAPSULE_HEIGHT_M;
  const maxU =
    safeOpts.widthM !== undefined && Number.isFinite(safeOpts.widthM) && safeOpts.widthM > 0
      ? Math.max(0, safeOpts.widthM * 0.5 - radiusM)
      : Number.POSITIVE_INFINITY;

  if (
    !ground ||
    typeof ground.heightAt !== 'function' ||
    typeof ground.sweepCapsule !== 'function'
  ) {
    return false;
  }

  const rawTarget =
    target && typeof target === 'object' && !Array.isArray(target)
      ? target
      : { ts0: 0, s: 0, u: 0, h: 0 };
  const safeTarget: RingPos = {
    ts0: Number.isFinite(rawTarget.ts0) ? rawTarget.ts0 : 0,
    s: Number.isFinite(rawTarget.s) ? rawTarget.s : 0,
    u: Number.isFinite(rawTarget.u) ? rawTarget.u : 0,
    h: Number.isFinite(rawTarget.h) ? rawTarget.h : 0,
  };
  const base = shiftPos(safeTarget, 0, 0, circumferenceM);
  if (Math.abs(base.u) > maxU) base.u = maxU === 0 ? 0 : Math.sign(base.u) * maxU;

  const h = safeHeightAt(ground, base.ts0, base.s, base.u);
  if (!Number.isFinite(h) || h <= waterLevelM) return false;

  const maxGrad = Math.tan(maxSlopeRad) + 1e-6;
  const minNormalH = Math.cos(maxSlopeRad) - 1e-6;
  const dhds =
    (heightAtOffset(ground, base, SLOPE_SAMPLE_M, 0, circumferenceM) -
      heightAtOffset(ground, base, -SLOPE_SAMPLE_M, 0, circumferenceM)) /
    (2 * SLOPE_SAMPLE_M);
  const dhdu =
    (heightAtOffset(ground, base, 0, SLOPE_SAMPLE_M, circumferenceM) -
      heightAtOffset(ground, base, 0, -SLOPE_SAMPLE_M, circumferenceM)) /
    (2 * SLOPE_SAMPLE_M);
  const grad = Math.hypot(dhds, dhdu);
  if (!Number.isFinite(grad) || grad > maxGrad) return false;

  const from: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: h + heightM };
  const to: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: h - 0.1 };
  let hit: ReturnType<Ground['sweepCapsule']> | null = null;
  try {
    hit = ground.sweepCapsule(from, to, radiusM, heightM);
  } catch {
    return false;
  }
  if (hit?.hitNormal) {
    const nLen = Math.hypot(hit.hitNormal[0], hit.hitNormal[1], hit.hitNormal[2]);
    const nh = Number.isFinite(nLen) && nLen > 1e-9 ? hit.hitNormal[2] / nLen : 0;
    if (
      !isFiniteRingPos(hit.pos) ||
      !Number.isFinite(nh) ||
      nh < minNormalH ||
      hit.pos.h <= waterLevelM
    ) {
      return false;
    }
  }
  return true;
}
