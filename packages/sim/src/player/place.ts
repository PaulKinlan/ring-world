// Safe arrival placement for links, respawn and travel (21, PR 8).
//
// If the link gave `alt=` and the air at that height is clear (above ground and water,
// and free of obstacles), the player arrives there in flight. Otherwise it finds ground
// near `target` that is not under water and not on a slope too steep to stand on.
import { type Ground, normalisePos, type RingPos, TILE_BASE_M, type Water } from '@arcward/core';
import type { ViewMode } from '../core/types.ts';
import { isSurfaceWater } from '../water/state.ts';
import {
  CAPSULE_HEIGHT_M,
  CAPSULE_RADIUS_M,
  isFiniteRingPos,
  MAX_WALKABLE_SLOPE_RAD,
} from './capsule.ts';

/** Default sea level in M1 (matches worldgen-terrain `ctx.waterLevelM = 0`). */
export const DEFAULT_WATER_LEVEL_M = 0;
/** Default horizontal search radius when target is under water or too steep. */
export const DEFAULT_MAX_SEARCH_RADIUS_M = 512;
/** Vertical clearance above surface/water when no walkable ground exists and fallback enters flight. */
export const FALLBACK_FLIGHT_CLEARANCE_M = 10;

const SLOPE_SAMPLE_M = 0.5;
const MAX_FINITE_SEARCH_RADIUS_M = 1e9;
const SEARCH_RADII_M = [1, 2, 4, 8, 12, 16, 24, 32, 48, 64, 96, 128, 192, 256, 384, 512] as const;

export interface SafePlacementOptions {
  /** Requested height above datum from URL `alt=`, metres. */
  altM?: number;
  /** Ring circumference for wrapping `s` across `s = 0`. */
  circumferenceM?: number;
  /** Ring width in metres; when set, search stays inside `[-widthM/2, widthM/2]`. */
  widthM?: number;
  /** Water surface height in metres (default 0). Spots with `h <= waterLevelM` are submerged. */
  waterLevelM?: number;
  /** Optional local surface water service so inland lakes and rivers above sea level reject landing. */
  water?: Water | null;
  /** Maximum walkable slope in radians (default 45 deg). */
  maxSlopeRad?: number;
  /** Maximum search radius in metres when relocating from water or cliffs (default 512). */
  maxSearchRadiusM?: number;
  /** Capsule radius for clearance checks (default CAPSULE_RADIUS_M). */
  capsuleRadiusM?: number;
  /** Capsule height for clearance checks (default CAPSULE_HEIGHT_M). */
  capsuleHeightM?: number;
}

export interface PlacementResult {
  /** Placed foot position on ground (`mode === 'walk'`) or flight altitude (`mode === 'fly'`). */
  pos: RingPos;
  /** `'fly'` if `altM` was clear above ground and water; `'walk'` otherwise. */
  mode: ViewMode;
  /** True if `target` itself was accepted without relocating or falling back from `altM`. */
  exact: boolean;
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
    const wrapped = normalisePos({ ts0: baseTs0, s, u, h: baseH }, circumferenceM);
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

function effectiveWaterLevel(
  waterLevelM: number,
  water: Water | null | undefined,
  pos: RingPos,
): number {
  if (!water) return waterLevelM;
  const sample = water.waterAt(pos.ts0, pos.s, pos.u);
  if (isSurfaceWater(sample.kind) && sample.depthM > 0 && Number.isFinite(sample.surfaceM)) {
    return Math.max(waterLevelM, sample.surfaceM);
  }
  return waterLevelM;
}

function heightAtOffset(
  ground: Ground,
  pos: RingPos,
  dS: number,
  dU: number,
  circumferenceM?: number,
): number {
  const p = shiftPos(pos, dS, dU, circumferenceM);
  return ground.heightAt(p.ts0, p.s, p.u);
}

interface CandidateEval {
  safe: boolean;
  pos: RingPos;
  grad: number;
  heightM: number;
}

function evaluateGroundCandidate(
  ground: Ground,
  cand: RingPos,
  waterLevelM: number,
  maxGrad: number,
  minNormalH: number,
  radiusM: number,
  heightM: number,
  circumferenceM?: number,
): CandidateEval {
  const h = ground.heightAt(cand.ts0, cand.s, cand.u);
  const dhds =
    (heightAtOffset(ground, cand, SLOPE_SAMPLE_M, 0, circumferenceM) -
      heightAtOffset(ground, cand, -SLOPE_SAMPLE_M, 0, circumferenceM)) /
    (2 * SLOPE_SAMPLE_M);
  const dhdu =
    (heightAtOffset(ground, cand, 0, SLOPE_SAMPLE_M, circumferenceM) -
      heightAtOffset(ground, cand, 0, -SLOPE_SAMPLE_M, circumferenceM)) /
    (2 * SLOPE_SAMPLE_M);
  const grad = Math.hypot(dhds, dhdu);

  if (!Number.isFinite(h) || !Number.isFinite(grad) || h <= waterLevelM || grad > maxGrad) {
    return { safe: false, pos: { ts0: cand.ts0, s: cand.s, u: cand.u, h }, grad, heightM: h };
  }

  // Verify the capsule can settle cleanly from above without hitting an unwalkable overhang/cliff.
  const from: RingPos = { ts0: cand.ts0, s: cand.s, u: cand.u, h: h + heightM };
  const to: RingPos = { ts0: cand.ts0, s: cand.s, u: cand.u, h: h - 0.1 };
  const hit = ground.sweepCapsule(from, to, radiusM, heightM);
  if (hit.hitNormal) {
    const nLen = Math.hypot(hit.hitNormal[0], hit.hitNormal[1], hit.hitNormal[2]);
    const nh = Number.isFinite(nLen) && nLen > 1e-9 ? hit.hitNormal[2] / nLen : 0;
    if (
      !isFiniteRingPos(hit.pos) ||
      !Number.isFinite(nh) ||
      nh < minNormalH ||
      hit.pos.h <= waterLevelM
    ) {
      return {
        safe: false,
        pos: { ts0: cand.ts0, s: cand.s, u: cand.u, h },
        grad,
        heightM: h,
      };
    }
    return {
      safe: true,
      pos: { ts0: hit.pos.ts0, s: hit.pos.s, u: hit.pos.u, h: Math.max(h, hit.pos.h) },
      grad,
      heightM: Math.max(h, hit.pos.h),
    };
  }

  return {
    safe: true,
    pos: { ts0: cand.ts0, s: cand.s, u: cand.u, h },
    grad,
    heightM: h,
  };
}

/**
 * Resolves a safe arrival position and mode (`'fly'` when `altM` is clear above ground
 * and water, otherwise `'walk'` on the nearest dry walkable ground).
 */
export function resolvePlacement(
  ground: Ground,
  target: RingPos,
  opts: SafePlacementOptions = {},
): PlacementResult {
  const circumferenceM =
    opts.circumferenceM !== undefined &&
    Number.isFinite(opts.circumferenceM) &&
    opts.circumferenceM > 0
      ? opts.circumferenceM
      : undefined;
  const waterLevelM =
    opts.waterLevelM !== undefined && Number.isFinite(opts.waterLevelM)
      ? opts.waterLevelM
      : DEFAULT_WATER_LEVEL_M;
  const maxSlopeRad =
    opts.maxSlopeRad !== undefined &&
    Number.isFinite(opts.maxSlopeRad) &&
    opts.maxSlopeRad > 0 &&
    opts.maxSlopeRad < Math.PI / 2
      ? opts.maxSlopeRad
      : MAX_WALKABLE_SLOPE_RAD;
  const searchCapM =
    circumferenceM !== undefined
      ? Math.min(
          MAX_FINITE_SEARCH_RADIUS_M,
          Math.max(DEFAULT_MAX_SEARCH_RADIUS_M, circumferenceM * 0.5),
        )
      : MAX_FINITE_SEARCH_RADIUS_M;
  const maxSearchRadiusM =
    opts.maxSearchRadiusM !== undefined && Number.isFinite(opts.maxSearchRadiusM)
      ? Math.min(searchCapM, Math.max(0, opts.maxSearchRadiusM))
      : DEFAULT_MAX_SEARCH_RADIUS_M;
  const radiusM =
    opts.capsuleRadiusM !== undefined &&
    Number.isFinite(opts.capsuleRadiusM) &&
    opts.capsuleRadiusM > 0
      ? opts.capsuleRadiusM
      : CAPSULE_RADIUS_M;
  const heightM =
    opts.capsuleHeightM !== undefined &&
    Number.isFinite(opts.capsuleHeightM) &&
    opts.capsuleHeightM > 0
      ? opts.capsuleHeightM
      : CAPSULE_HEIGHT_M;
  const maxU =
    opts.widthM !== undefined && Number.isFinite(opts.widthM) && opts.widthM > 0
      ? Math.max(0, opts.widthM * 0.5 - radiusM)
      : Infinity;

  const safeTarget: RingPos = {
    ts0: Number.isFinite(target.ts0) ? target.ts0 : 0,
    s: Number.isFinite(target.s) ? target.s : 0,
    u: Number.isFinite(target.u) ? target.u : 0,
    h: Number.isFinite(target.h) ? target.h : 0,
  };
  const base = shiftPos(safeTarget, 0, 0, circumferenceM);
  if (Math.abs(base.u) > maxU) base.u = maxU === 0 ? 0 : Math.sign(base.u) * maxU;
  const baseWaterM = effectiveWaterLevel(waterLevelM, opts.water, base);

  // 1. If `alt=` was provided and the air there is clear (above ground, above water, no collision),
  // keep the exact height and arrive in flight (21, PR 8).
  if (opts.altM !== undefined && Number.isFinite(opts.altM)) {
    const groundH = ground.heightAt(base.ts0, base.s, base.u);
    if (opts.altM > groundH && opts.altM > baseWaterM) {
      const probeFrom: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: opts.altM + 0.1 };
      const probeTo: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: opts.altM };
      const probe = ground.sweepCapsule(probeFrom, probeTo, radiusM, heightM);
      if (!probe.hitNormal) {
        return {
          pos: { ts0: base.ts0, s: base.s, u: base.u, h: opts.altM },
          mode: 'fly',
          exact: true,
        };
      }
    }
  }

  // 2. Otherwise find safe dry, walkable ground at or near `target`.
  const maxGrad = Math.tan(maxSlopeRad) + 1e-6;
  const minNormalH = Math.cos(maxSlopeRad) - 1e-6;

  const atTarget = evaluateGroundCandidate(
    ground,
    base,
    baseWaterM,
    maxGrad,
    minNormalH,
    radiusM,
    heightM,
    circumferenceM,
  );
  if (atTarget.safe) {
    return {
      pos: atTarget.pos,
      mode: 'walk',
      exact: opts.altM === undefined,
    };
  }

  // Deterministic expanding concentric rings around `target`; pick the flattest safe spot
  // on the nearest ring that has any safe ground. Beyond 512 m, double radius up to maxSearchRadiusM.
  const radii: number[] = [];
  for (let i = 0; i < SEARCH_RADII_M.length; i++) {
    const r = SEARCH_RADII_M[i] as number;
    if (r <= maxSearchRadiusM) radii.push(r);
  }
  let nextR = (SEARCH_RADII_M[SEARCH_RADII_M.length - 1] as number) * 2;
  while (nextR < maxSearchRadiusM) {
    radii.push(nextR);
    nextR *= 2;
  }
  if (
    maxSearchRadiusM > 0 &&
    (radii.length === 0 || radii[radii.length - 1] !== maxSearchRadiusM)
  ) {
    radii.push(maxSearchRadiusM);
  }

  for (let ri = 0; ri < radii.length; ri++) {
    const r = radii[ri] as number;
    const angles = r <= 4 ? 8 : r <= 32 ? 16 : 32;
    let best: CandidateEval | null = null;
    for (let ai = 0; ai < angles; ai++) {
      const theta = (ai / angles) * Math.PI * 2;
      const cand = shiftPos(base, Math.cos(theta) * r, Math.sin(theta) * r, circumferenceM);
      if (Math.abs(cand.u) > maxU) continue;
      const candWaterM = effectiveWaterLevel(waterLevelM, opts.water, cand);
      const ev = evaluateGroundCandidate(
        ground,
        cand,
        candWaterM,
        maxGrad,
        minNormalH,
        radiusM,
        heightM,
        circumferenceM,
      );
      if (ev.safe && (best === null || ev.grad < best.grad)) {
        best = ev;
      }
    }
    if (best !== null) {
      return { pos: best.pos, mode: 'walk', exact: false };
    }
  }

  // 3. No dry walkable ground exists within the search radius (e.g. open ocean or sheer cliff):
  // fall back to a verified clear flight altitude above ground and water instead of returning
  // an unsupported walk position that would drop the player underwater or onto a steep slope.
  const baseFloor = Number.isFinite(atTarget.heightM)
    ? Math.max(atTarget.heightM, baseWaterM)
    : baseWaterM;
  const rawClear = baseFloor + FALLBACK_FLIGHT_CLEARANCE_M;
  let clearH = Number.isFinite(rawClear) ? rawClear : baseFloor;
  for (let attempt = 0; attempt < 8; attempt++) {
    const probeFromH = clearH + 0.1;
    if (!Number.isFinite(probeFromH)) break;
    const probeFrom: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: probeFromH };
    const probeTo: RingPos = { ts0: base.ts0, s: base.s, u: base.u, h: clearH };
    const probe = ground.sweepCapsule(probeFrom, probeTo, radiusM, heightM);
    if (!probe.hitNormal) break;
    const stepH = clearH + FALLBACK_FLIGHT_CLEARANCE_M * (1 << attempt);
    const hitAbove = Number.isFinite(probe.pos.h) ? probe.pos.h + heightM : Number.NaN;
    const candidateH = Number.isFinite(hitAbove)
      ? Number.isFinite(stepH)
        ? Math.max(stepH, hitAbove)
        : hitAbove
      : stepH;
    if (!Number.isFinite(candidateH)) break;
    clearH = candidateH;
  }
  return {
    pos: {
      ts0: base.ts0,
      s: base.s,
      u: base.u,
      h: clearH,
    },
    mode: 'fly',
    exact: false,
  };
}

/**
 * Returns a safe arrival position (21, PR 8). If `opts.altM` is clear above ground and water,
 * keeps that height; otherwise returns a dry, walkable ground position at or near `target`.
 */
export function safePlacement(
  ground: Ground,
  target: RingPos,
  opts: SafePlacementOptions = {},
): RingPos {
  return resolvePlacement(ground, target, opts).pos;
}
