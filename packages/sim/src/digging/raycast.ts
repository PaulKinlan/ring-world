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
import {
  createDigRayPrepResult,
  prepareDigRayWasm,
  resolveDigAnchorsWasm,
  resolveDigMissWasm,
} from './wasm/runtime.ts';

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
function isFinitePos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    Boolean(pos) &&
    Number.isFinite(pos?.ts0) &&
    Number.isFinite(pos?.s) &&
    Number.isFinite(pos?.u) &&
    Number.isFinite(pos?.h)
  );
}

const wasmPrep = createDigRayPrepResult();
const wasmDir: [number, number, number] = [1, 0, 0];

/** Pure-TypeScript reference implementation of `digRaycastView` (retained for fallback & differential tests). */
export function digRaycastViewTs(
  ctx: RingContext,
  store: VolumeStore | null,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  maxReachM = MAX_DIG_REACH_M,
): DigRayHit {
  const C = ctx?.spec?.circumferenceM ?? Number.NaN;
  const halfW = (ctx?.spec?.widthM ?? Number.NaN) * 0.5;
  const validRing = Number.isFinite(C) && C > 0 && Number.isFinite(halfW) && halfW > 0;
  const validPos = Boolean(view && typeof view === 'object' && isFinitePos(view.pos));
  if (
    !validRing ||
    !validPos ||
    !Number.isFinite(maxReachM) ||
    maxReachM <= 0 ||
    !Number.isFinite(view.yaw) ||
    !Number.isFinite(view.pitch)
  ) {
    const safeCandidate =
      validRing && validPos
        ? normalisePos(
            {
              ts0: view.pos.ts0,
              s: view.pos.s,
              u: Math.min(halfW, Math.max(-halfW, view.pos.u)),
              h: view.pos.h,
            },
            C,
          )
        : null;
    const safePos = isFinitePos(safeCandidate) ? safeCandidate : { ts0: 0, s: 0, u: 0, h: 0 };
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
    const rawEnd = pointAlongRay(view.pos, dir, distM, C, halfW);
    const end = isFinitePos(rawEnd) ? rawEnd : { ts0: 0, s: 0, u: 0, h: 0 };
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
  if (!isFinitePos(startPos)) return miss(reachM);
  const segLen = tEnd - tStart;
  const rawHit =
    store && store.editedChunkCount > 0
      ? raycastVolume(ctx, store, startPos, dir, segLen)
      : raycastGround(ctx, startPos, dir, segLen);

  if (
    !rawHit?.hit ||
    !Number.isFinite(rawHit.distM) ||
    !isFinitePos(rawHit.pos) ||
    Math.abs(rawHit.pos.u) > halfW + 1e-6
  ) {
    return miss(reachM);
  }

  const totalDistM = tStart + rawHit.distM;
  if (!Number.isFinite(totalDistM) || totalDistM < 0 || totalDistM > reachM + 1e-6) {
    return miss(reachM);
  }

  const rawDig = pointAlongRay(view.pos, dir, totalDistM + DIG_ANCHOR_OFFSET_M, C, halfW);
  const rawPlace = pointAlongRay(
    view.pos,
    dir,
    Math.max(0, totalDistM - DIG_ANCHOR_OFFSET_M),
    C,
    halfW,
  );
  const rawNormHit = normalisePos(rawHit.pos, C);
  const hitPos = isFinitePos(rawNormHit) ? rawNormHit : rawHit.pos;
  const digAnchor = isFinitePos(rawDig) ? rawDig : hitPos;
  const placeAnchor = isFinitePos(rawPlace) ? rawPlace : hitPos;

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

export function digRaycastView(
  ctx: RingContext,
  store: VolumeStore | null,
  view: Pick<View, 'pos' | 'yaw' | 'pitch'>,
  maxReachM = MAX_DIG_REACH_M,
): DigRayHit {
  if (!view || typeof view !== 'object' || !view.pos || typeof view.pos !== 'object') {
    return digRaycastViewTs(ctx, store, view, maxReachM);
  }
  const C = ctx?.spec?.circumferenceM ?? Number.NaN;
  const halfW = (ctx?.spec?.widthM ?? Number.NaN) * 0.5;
  const pos = view.pos;
  if (
    !prepareDigRayWasm(
      pos.ts0,
      pos.s,
      pos.u,
      pos.h,
      view.yaw,
      view.pitch,
      maxReachM,
      C,
      halfW,
      wasmPrep,
    )
  ) {
    return digRaycastViewTs(ctx, store, view, maxReachM);
  }

  if (wasmPrep.status === 0) {
    const p = wasmPrep.missPos;
    const safePos: RingPos = isFinitePos(p)
      ? { ts0: p.ts0, s: p.s, u: p.u, h: p.h }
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

  if (wasmPrep.status === 1) {
    const p = wasmPrep.missPos;
    const end: RingPos = isFinitePos(p)
      ? { ts0: p.ts0, s: p.s, u: p.u, h: p.h }
      : { ts0: 0, s: 0, u: 0, h: 0 };
    return {
      hit: false,
      pos: end,
      distM: wasmPrep.reachM,
      material: 0,
      hitFoundation: false,
      digAnchor: end,
      placeAnchor: end,
    };
  }

  wasmDir[0] = wasmPrep.dx;
  wasmDir[1] = wasmPrep.dy;
  wasmDir[2] = wasmPrep.dz;
  const startPos = wasmPrep.tStart > 0 ? wasmPrep.startPos : pos;
  const miss = (distM: number): DigRayHit => {
    const rawEnd =
      resolveDigMissWasm(
        pos.ts0,
        pos.s,
        pos.u,
        pos.h,
        wasmDir[0],
        wasmDir[1],
        wasmDir[2],
        distM,
        C,
        halfW,
      ) ?? pointAlongRay(pos, wasmDir, distM, C, halfW);
    const end = isFinitePos(rawEnd) ? rawEnd : { ts0: 0, s: 0, u: 0, h: 0 };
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
  if (!isFinitePos(startPos)) return miss(wasmPrep.reachM);

  const rawHit =
    store && store.editedChunkCount > 0
      ? raycastVolume(ctx, store, startPos, wasmDir, wasmPrep.segLen)
      : raycastGround(ctx, startPos, wasmDir, wasmPrep.segLen);

  if (
    !rawHit?.hit ||
    !Number.isFinite(rawHit.distM) ||
    !isFinitePos(rawHit.pos) ||
    Math.abs(rawHit.pos.u) > halfW + 1e-6
  ) {
    return miss(wasmPrep.reachM);
  }

  const totalDistM = wasmPrep.tStart + rawHit.distM;
  if (!Number.isFinite(totalDistM) || totalDistM < 0 || totalDistM > wasmPrep.reachM + 1e-6) {
    return miss(wasmPrep.reachM);
  }

  const anchors = resolveDigAnchorsWasm(
    pos.ts0,
    pos.s,
    pos.u,
    pos.h,
    wasmDir[0],
    wasmDir[1],
    wasmDir[2],
    totalDistM,
    rawHit.pos.ts0,
    rawHit.pos.s,
    rawHit.pos.u,
    rawHit.pos.h,
    C,
    halfW,
    DIG_ANCHOR_OFFSET_M,
  );
  const hitPos =
    anchors && isFinitePos(anchors.hitPos) ? anchors.hitPos : normalisePos(rawHit.pos, C);
  const safeHitPos = isFinitePos(hitPos) ? hitPos : rawHit.pos;
  const digAnchor =
    anchors && isFinitePos(anchors.digAnchor)
      ? anchors.digAnchor
      : pointAlongRay(pos, wasmDir, totalDistM + DIG_ANCHOR_OFFSET_M, C, halfW);
  const placeAnchor =
    anchors && isFinitePos(anchors.placeAnchor)
      ? anchors.placeAnchor
      : pointAlongRay(pos, wasmDir, Math.max(0, totalDistM - DIG_ANCHOR_OFFSET_M), C, halfW);

  return {
    hit: true,
    pos: safeHitPos,
    distM: totalDistM,
    material: rawHit.material,
    hitFoundation: rawHit.material === ctx.materialIds.foundation,
    digAnchor: isFinitePos(digAnchor) ? digAnchor : safeHitPos,
    placeAnchor: isFinitePos(placeAnchor) ? placeAnchor : safeHitPos,
  };
}
