// Dig/place raycast from the player's camera view clipped to the ring width band (task sim-digging).
import { type MaterialId, normalisePos, type RingPos } from '@arcward/core';
import {
  type RingContext,
  raycastGround,
  raycastVolume,
  type VolumeStore,
} from '@arcward/worldgen';
import type { View } from '../core/types.ts';
import { viewDirection } from '../survey/arch.ts';

/** Maximum player reach for digging and placing terrain edits, metres. */
export const MAX_DIG_REACH_M = 16;
/** Offset along the ray used to nudge dig centres slightly inward and fill centres outward, metres. */
export const DIG_ANCHOR_OFFSET_M = 0.25;

export interface DigRayHit {
  readonly hit: boolean;
  readonly pos: RingPos;
  readonly distM: number;
  readonly material: MaterialId;
  readonly hitFoundation: boolean;
  /** Suggested centre for a `dig` brush (nudged slightly inward along the ray). */
  readonly digAnchor: RingPos;
  /** Suggested centre for a `fill` brush (nudged slightly back along the ray toward the player). */
  readonly placeAnchor: RingPos;
}

function bandRaySpan(
  u0: number,
  du: number,
  halfW: number,
  maxDistM: number,
): readonly [number, number] | null {
  if (Math.abs(du) <= 1e-12) {
    return Math.abs(u0) <= halfW ? [0, maxDistM] : null;
  }
  const tLo = (-halfW - u0) / du;
  const tHi = (halfW - u0) / du;
  const tStart = Math.max(0, Math.min(tLo, tHi));
  const tEnd = Math.min(maxDistM, Math.max(tLo, tHi));
  return tEnd > tStart ? [tStart, tEnd] : null;
}

function pointAlongRay(
  start: RingPos,
  dir: readonly [number, number, number],
  t: number,
  circumferenceM: number,
  halfW: number,
): RingPos {
  return normalisePos(
    {
      ts0: start.ts0,
      s: start.s + dir[0] * t,
      u: Math.min(halfW, Math.max(-halfW, start.u + dir[1] * t)),
      h: start.h + dir[2] * t,
    },
    circumferenceM,
  );
}

/**
 * Casts a dig/place ray from `view.pos` along `viewDirection(view.yaw, view.pitch)` clipped to
 * the ring width band and bounded by `Math.min(maxReachM, MAX_DIG_REACH_M)`.
 * Uses `raycastVolume` when an edited `VolumeStore` is supplied and delegates to `raycastGround`
 * when untouched (`store === null` or `store.editedChunkCount === 0`).
 */
export function digRaycastView(
  ctx: RingContext,
  store: VolumeStore | null,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  maxReachM = MAX_DIG_REACH_M,
): DigRayHit {
  const C = ctx?.spec?.circumferenceM ?? Number.NaN;
  const W = ctx?.spec?.widthM ?? Number.NaN;
  const halfW = W * 0.5;
  const validRing = Number.isFinite(C) && C > 0 && Number.isFinite(halfW) && halfW > 0;
  const pos = view?.pos;
  const validPos =
    !!pos &&
    typeof pos === 'object' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h);
  if (
    !validRing ||
    !validPos ||
    !Number.isFinite(maxReachM) ||
    maxReachM <= 0 ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    const safePos =
      validRing && validPos
        ? normalisePos(
            {
              ts0: pos.ts0,
              s: pos.s,
              u: Math.min(halfW, Math.max(-halfW, pos.u)),
              h: pos.h,
            },
            C,
          )
        : { ts0: 0, s: 0, u: 0, h: 0 };
    return {
      hit: false,
      pos: safePos,
      distM: 0,
      material: 0,
      hitFoundation: false,
      digAnchor: safePos,
      placeAnchor: safePos,
    };
  }

  const dir = viewDirection(view.yaw, view.pitch);
  const miss = (distM: number): DigRayHit => {
    const end = pointAlongRay(view.pos, dir, distM, C, halfW);
    return {
      hit: false,
      pos: end,
      distM,
      material: 0,
      hitFoundation: false,
      digAnchor: end,
      placeAnchor: end,
    };
  };

  const reachM = Math.min(maxReachM, MAX_DIG_REACH_M);
  const span = bandRaySpan(view.pos.u, dir[1], halfW, reachM);
  if (!span) return miss(reachM);

  const [tStart, tEnd] = span;
  const startPos = tStart > 0 ? pointAlongRay(view.pos, dir, tStart, C, halfW) : view.pos;
  const segLen = tEnd - tStart;
  const rawHit =
    store && store.editedChunkCount > 0
      ? raycastVolume(ctx, store, startPos, dir, segLen)
      : raycastGround(ctx, startPos, dir, segLen);

  if (
    !rawHit.hit ||
    !rawHit.pos ||
    !Number.isFinite(rawHit.pos.ts0) ||
    !Number.isFinite(rawHit.pos.s) ||
    !Number.isFinite(rawHit.pos.u) ||
    !Number.isFinite(rawHit.pos.h) ||
    Math.abs(rawHit.pos.u) > halfW + 1e-6
  ) {
    return miss(reachM);
  }

  const totalDistM = tStart + rawHit.distM;
  if (!Number.isFinite(totalDistM) || totalDistM < 0 || totalDistM > reachM + 1e-6) {
    return miss(reachM);
  }

  const digAnchor = pointAlongRay(view.pos, dir, totalDistM + DIG_ANCHOR_OFFSET_M, C, halfW);
  const placeAnchor = pointAlongRay(
    view.pos,
    dir,
    Math.max(0, totalDistM - DIG_ANCHOR_OFFSET_M),
    C,
    halfW,
  );
  const hitPos = normalisePos(rawHit.pos, C);

  return {
    hit: true,
    pos: hitPos,
    distM: totalDistM,
    material: rawHit.material,
    hitFoundation: rawHit.material === ctx.materialIds.foundation,
    digAnchor,
    placeAnchor,
  };
}
