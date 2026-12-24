// Pure ray-targeting, arch cylinder intersection, and safe landing math for `?flags=quick-jump` (#169).
import type { MaterialId, RingPos, RingSpec } from '@arcward/core';
import { EYE_HEIGHT_M, resolvePlacement } from '@arcward/sim';
import { groundFor, type RingContext, raycastGround, sampleCoarse } from '@arcward/worldgen';
import { sectorOf } from '../world.ts';

import {
  formatJumpDistance,
  intersectArchCylinder,
  isFiniteRingPos,
  isValidRingDimensions,
  snapQuickJumpPosToLandStrip,
} from './geometry.ts';

export * from './geometry.ts';

/** Default altitude above safe ground when arriving via an arch jump, metres (#169). */
export const ARCH_ARRIVAL_ALT_M = 80;
/** Gentle downward viewing pitch on arch arrival so the vista opens wide, radians (~-10°). */
export const ARCH_ARRIVAL_PITCH_RAD = -0.18;
/** Slight downward viewing pitch on ground jump arrival, radians (~-5°). */
export const GROUND_ARRIVAL_PITCH_RAD = -0.08;
const MATERIAL_NAMES: Readonly<Record<number, string>> = {
  0: 'Water',
  1: 'Sand',
  2: 'Grass',
  3: 'Rock',
  4: 'Snow',
  5: 'Foundation',
};

export type QuickJumpTarget =
  | {
      readonly kind: 'ground' | 'arch';
      readonly distanceM: number;
      readonly pos: RingPos;
      readonly sector: string;
      readonly materialId: MaterialId;
    }
  | { readonly kind: 'sky' };

export interface QuickJumpLanding {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
  readonly mode: 'walk' | 'fly';
  readonly exact: boolean;
}

/** Ground raycast reach matching the tangent frame where terrain height-march is accurate. */
export function maxGroundJumpRangeM(spec: RingSpec): number {
  const raw = Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM * 0.01 : 2_000;
  return Math.max(2_000, Math.min(50_000, raw));
}

/**
 * Resolves a world-space aim ray into a ground terrain hit, a far overhead arch hit, or open sky.
 */
export function resolveQuickJumpTarget(
  spec: RingSpec,
  ctx: RingContext,
  pos: RingPos,
  dir: readonly [number, number, number],
  maxGroundM = maxGroundJumpRangeM(spec),
): QuickJumpTarget {
  if (!isValidRingDimensions(spec) || !isFiniteRingPos(pos) || !Array.isArray(dir)) {
    return { kind: 'sky' };
  }
  const rayLen = Math.hypot(dir[0], dir[1], dir[2]);
  if (!Number.isFinite(rayLen) || !(rayLen > 0)) {
    return { kind: 'sky' };
  }
  const unitDir: readonly [number, number, number] = [
    dir[0] / rayLen,
    dir[1] / rayLen,
    dir[2] / rayLen,
  ];
  const safeMaxGroundM =
    Number.isFinite(maxGroundM) && maxGroundM > 0 ? maxGroundM : maxGroundJumpRangeM(spec);

  const groundHit = raycastGround(ctx, pos, unitDir, safeMaxGroundM);
  if (groundHit.hit && Number.isFinite(groundHit.distM) && isFiniteRingPos(groundHit.pos)) {
    const { sector } = sectorOf(spec, groundHit.pos);
    return {
      kind: 'ground',
      distanceM: groundHit.distM,
      pos: groundHit.pos,
      sector,
      materialId: groundHit.material,
    };
  }

  const archHit = intersectArchCylinder(spec, pos, unitDir);
  if (archHit && Number.isFinite(archHit.distanceM) && isFiniteRingPos(archHit.pos)) {
    const coarse = sampleCoarse(ctx, archHit.sNorm, archHit.uNorm);
    const landedPos: RingPos = {
      ...archHit.pos,
      h: Number.isFinite(coarse.heightM) ? coarse.heightM : 0,
    };
    const { sector } = sectorOf(spec, landedPos);
    return {
      kind: 'arch',
      distanceM: archHit.distanceM,
      pos: landedPos,
      sector,
      materialId: coarse.material,
    };
  }

  return { kind: 'sky' };
}

/**
 * Turns a resolved ground or arch target into a safe teleport pose via `@arcward/sim`'s
 * `resolvePlacement` so arrivals never land underground, underwater, or inside a cliff.
 */
export function planQuickJumpLanding(
  spec: RingSpec,
  ctx: RingContext,
  target: Extract<QuickJumpTarget, { kind: 'ground' | 'arch' }>,
  viewerYaw: number,
): QuickJumpLanding {
  const yaw = Number.isFinite(viewerYaw) ? viewerYaw : 0;
  const rawTargetPos = isFiniteRingPos(target.pos)
    ? target.pos
    : { ts0: 0, s: 0, u: 0, h: ARCH_ARRIVAL_ALT_M };
  const safeTargetPos =
    target.kind === 'ground' ? snapQuickJumpPosToLandStrip(spec, rawTargetPos) : rawTargetPos;
  const safeWaterM = Number.isFinite(ctx.waterLevelM) ? ctx.waterLevelM : 0;
  if (!isValidRingDimensions(spec)) {
    const pitch = target.kind === 'arch' ? ARCH_ARRIVAL_PITCH_RAD : GROUND_ARRIVAL_PITCH_RAD;
    return {
      pos: safeTargetPos,
      look: [yaw, pitch],
      mode: target.kind === 'arch' ? 'fly' : 'walk',
      exact: false,
    };
  }
  const ground = groundFor(ctx);
  const placed = resolvePlacement(ground, safeTargetPos, {
    circumferenceM: spec.circumferenceM,
    widthM: spec.widthM,
    waterLevelM: safeWaterM,
  });
  const rawBasePos = isFiniteRingPos(placed.pos) ? placed.pos : safeTargetPos;
  const basePos =
    target.kind === 'ground' ? snapQuickJumpPosToLandStrip(spec, rawBasePos) : rawBasePos;
  if (target.kind === 'arch') {
    return {
      pos: { ...basePos, h: basePos.h + ARCH_ARRIVAL_ALT_M },
      look: [yaw, ARCH_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  if (placed.mode === 'fly') {
    return {
      pos: basePos,
      look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
      mode: 'fly',
      exact: placed.exact,
    };
  }
  return {
    pos: { ...basePos, h: basePos.h + EYE_HEIGHT_M },
    look: [yaw, GROUND_ARRIVAL_PITCH_RAD],
    mode: 'walk',
    exact: placed.exact,
  };
}

/** Human-readable HUD badge for the quick-jump reticle. */
export function formatQuickJumpBadge(target: QuickJumpTarget): string {
  if (target.kind === 'sky') {
    return 'Open sky — aim at terrain or the overhead arch';
  }
  const mat =
    Number.isFinite(target.materialId) && Object.hasOwn(MATERIAL_NAMES, target.materialId)
      ? (MATERIAL_NAMES[target.materialId] ?? `Material #${target.materialId}`)
      : Number.isFinite(target.materialId)
        ? `Material #${target.materialId}`
        : 'Terrain';
  const sector = target.sector || 'unknown-sector';
  const dist = formatJumpDistance(target.distanceM);
  if (target.kind === 'arch') {
    return `Jump across arch · ${sector} · ${mat} · ${dist}`;
  }
  return `Jump to ${sector} · ${mat} · ${dist}`;
}
