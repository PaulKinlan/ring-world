// Tile streaming priority and craft velocity bias helpers for Terrain TileStreamer.
import { type RingPos, type RingSpec, TILE_BASE_M, type TileKey, tileEdgeM } from '@arcward/core';
import { type CraftLookaheadVector, velocityBiasedTilePriority } from '../craft/lookahead.ts';
import { deltaAlong } from '../frame/view.ts';

/**
 * Optional craft velocity-predictive bias passed by `TerrainPass` when `?flags=craft` is active
 * (`#1101`). Omitted or `lookahead.active === false` preserves exact default radial streaming.
 */
export interface CraftTileBiasContext {
  readonly lookahead: Readonly<CraftLookaheadVector>;
  readonly viewPos: Pick<RingPos, 'ts0' | 's' | 'u'>;
}

export function applyCraftTileBias(
  basePriority: number,
  key: TileKey,
  craftBias: CraftTileBiasContext | null | undefined,
  ring: RingSpec,
): number {
  if (!craftBias?.lookahead.active) return basePriority;
  const scale0 = 1 << key.level;
  const edgeM = tileEdgeM(key.level);
  const centerTs0 = key.ts * scale0 + (scale0 >> 1);
  const centerS = key.level === 0 ? TILE_BASE_M * 0.5 : 0;
  const dS = deltaAlong(
    craftBias.viewPos.ts0,
    craftBias.viewPos.s,
    centerTs0,
    centerS,
    ring.circumferenceM,
  );
  const dU = (key.tu + 0.5) * edgeM - craftBias.viewPos.u;
  return velocityBiasedTilePriority(basePriority, dS, dU, craftBias.lookahead);
}

/**
 * Directional center-of-view weight (`[0.05, 1.0]`) from `viewDot` cosine (`[-1, 1]`).
 * Center-of-view tiles (`viewDot = 1`) receive full weight (`1.0`); peripheral tiles
 * taper smoothly to `0.35` at 90 degrees and `0.05` behind the camera.
 */
export function viewDotWeight(viewDot = 1): number {
  const d = Number.isFinite(viewDot) ? Math.max(-1, Math.min(1, viewDot)) : 1;
  return d >= 0 ? 0.35 + 0.65 * d : Math.max(0.05, 0.35 + 0.3 * d);
}

/** Priority score `(screenPx * viewDotWeight) / max(1, distMeters)` (higher = more urgent). */
export function tileRequestScore(distanceM: number, screenPx: number, viewDot = 1): number {
  const safePx = Math.max(1, Number.isFinite(screenPx) ? screenPx : 1);
  const safeDist = Math.max(1, Number.isFinite(distanceM) ? distanceM : 1);
  return (safePx * viewDotWeight(viewDot)) / safeDist;
}

/**
 * Priority for a desired tile (lower runs first in JobPool): derived monotonically from
 * `1 / ((screenPx * viewDotWeight) / max(1, distMeters))` so closer, larger-SSE,
 * center-of-view tiles always run first while staying bounded above fallback roots.
 */
export function tileRequestPriority(distanceM: number, screenPx: number, viewDot = 1): number {
  const weight = viewDotWeight(viewDot);
  const safePx = Math.max(1, Number.isFinite(screenPx) ? screenPx : 1);
  const score = tileRequestScore(distanceM, safePx, viewDot);
  return 1 / Math.max(1e-6, score) - Math.min(100, safePx * weight * 0.01);
}

/** Priority for a hole-filling coarse root when no ancestor is resident yet (always runs first). */
export function fallbackRootPriority(level: number, distanceM: number, viewDot = 1): number {
  const safeDist = Number.isFinite(distanceM) ? Math.max(0, distanceM) : 0;
  return -10_000 - level * 100 + safeDist * 1e-4 - viewDotWeight(viewDot) * 10;
}
