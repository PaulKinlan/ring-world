// Velocity-predictive LOD look-ahead & streaming tile priority bias for high-speed craft flight
// (issue #1101, Refs #331). Strictly inert (`active = false`, exact identity priority, 0 prefetch
// tiles) when `?flags=craft` is off, unmounted (`tier === 'none'`), or below `25 m/s`.
// Zero DOM / WebGPU / heap allocations in the per-frame hot path.
import {
  type CraftTelemetry,
  type CraftTier,
  floorMod,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
  TILE_LEVELS,
  type TileKey,
  tileKeyString,
} from '@arcward/core';

/** Horizontal speed (m/s) below which default radial streaming is preserved identically. */
export const CRAFT_LOOKAHEAD_MIN_SPEED_MPS = 25;
/** Hard cap on forward look-ahead distance (m) so orbital flight never wraps past local horizon. */
export const CRAFT_LOOKAHEAD_MAX_DIST_M = 24_000;
/** Default maximum forward corridor prefetch tiles planned per frame (bounds CPU + worker load). */
export const CRAFT_LOOKAHEAD_MAX_TILES = 12;

const MAX_LEVEL = TILE_LEVELS - 1;
/** Bounded priority adjustment ceiling keeping fallback roots (`< -10_000`) strictly first. */
const MAX_PRIORITY_BOOST = 400;
const FALLBACK_ROOT_FLOOR = -5_000;

export interface CraftLookaheadVector {
  active: boolean;
  speedMps: number;
  /** Unit horizontal velocity along `+s` (spinward). */
  dirS: number;
  /** Unit horizontal velocity along `+u` (across-ring). */
  dirU: number;
  /** Predicted forward look-ahead displacement along `+s`, metres. */
  leadS: number;
  /** Predicted forward look-ahead displacement along `+u`, metres. */
  leadU: number;
  /** Magnitude of `(leadS, leadU)` in metres. */
  leadDistanceM: number;
  /** Smooth velocity bias strength in `[0, 1]`. */
  biasStrength: number;
  /** Preferred terrain/water LOD level (`0..TILE_LEVELS-1`) for corridor prefetch. */
  targetLodLevel: number;
}

export interface CraftPrefetchSlot {
  level: number;
  ts: number;
  tu: number;
  /** Relative forward distance along the corridor in metres (for priority ordering). */
  forwardM: number;
}

export function createCraftLookaheadVector(): CraftLookaheadVector {
  return {
    active: false,
    speedMps: 0,
    dirS: 0,
    dirU: 0,
    leadS: 0,
    leadU: 0,
    leadDistanceM: 0,
    biasStrength: 0,
    targetLodLevel: 0,
  };
}

export function resetCraftLookaheadVector(out: CraftLookaheadVector): CraftLookaheadVector {
  out.active = false;
  out.speedMps = 0;
  out.dirS = 0;
  out.dirU = 0;
  out.leadS = 0;
  out.leadU = 0;
  out.leadDistanceM = 0;
  out.biasStrength = 0;
  out.targetLodLevel = 0;
  return out;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!(edge1 > edge0)) return x >= edge1 ? 1 : 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

function horizonSecondsForTier(tier: CraftTier): number {
  switch (tier) {
    case 'ship':
      return 6.0;
    case 'flycycle':
      return 3.5;
    case 'suit':
      return 1.5;
    default:
      return 0;
  }
}

function fullBiasSpeedForTier(tier: CraftTier): number {
  switch (tier) {
    case 'ship':
      return 480;
    case 'flycycle':
      return 95;
    case 'suit':
      return 55;
    default:
      return 100;
  }
}

/**
 * Selects a sensible prefetch LOD level for `(speedMps, altAglM)` so low-altitude flycycles
 * pre-warm detailed `L1..L3` tiles while supersonic high-altitude ships pre-warm `L3..L6`.
 */
export function selectCraftPrefetchLod(speedMps: number, altAglM: number): number {
  const safeSpeed = Number.isFinite(speedMps) ? Math.max(0, speedMps) : 0;
  const safeAlt = Number.isFinite(altAglM) ? Math.max(0, altAglM) : 0;
  const scaleM = Math.max(safeAlt * 0.45, safeSpeed * 1.15, TILE_BASE_M);
  const rawLevel = Math.floor(Math.log2(scaleM / TILE_BASE_M));
  return clamp(rawLevel, 1, Math.min(6, MAX_LEVEL));
}

/**
 * Computes the craft's velocity-predictive look-ahead vector in place (zero allocations).
 * Returns `out.active = false` whenever `enabled` is false, `tier === 'none'`, or horizontal
 * speed is below `CRAFT_LOOKAHEAD_MIN_SPEED_MPS` (preserving exact default radial streaming).
 */
export function computeCraftLookaheadInto(
  telemetry: CraftTelemetry | null | undefined,
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM'> | null | undefined,
  enabled: boolean,
  out: CraftLookaheadVector,
): CraftLookaheadVector {
  if (!enabled || !telemetry || !ring) {
    return resetCraftLookaheadVector(out);
  }
  const horizonS = horizonSecondsForTier(telemetry.tier);
  if (horizonS <= 0) {
    return resetCraftLookaheadVector(out);
  }

  const velS = Number.isFinite(telemetry.velS) ? telemetry.velS : 0;
  const velU = Number.isFinite(telemetry.velU) ? telemetry.velU : 0;
  const horizSpeed = Math.sqrt(velS * velS + velU * velU);
  if (!Number.isFinite(horizSpeed) || horizSpeed < CRAFT_LOOKAHEAD_MIN_SPEED_MPS) {
    return resetCraftLookaheadVector(out);
  }

  const circ =
    Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0 ? ring.circumferenceM : 0;
  if (!(circ > 0)) {
    return resetCraftLookaheadVector(out);
  }

  const invSpeed = 1 / horizSpeed;
  const dirS = velS * invSpeed;
  const dirU = velU * invSpeed;
  const maxLeadM = Math.min(CRAFT_LOOKAHEAD_MAX_DIST_M, circ * 0.25);
  const boostMul = telemetry.boostActive ? 1.25 : 1.0;
  const leadDist = clamp(horizSpeed * horizonS * boostMul, 0, maxLeadM);
  const bias = smoothstep(
    CRAFT_LOOKAHEAD_MIN_SPEED_MPS,
    fullBiasSpeedForTier(telemetry.tier),
    horizSpeed,
  );
  if (!(leadDist > 0) || !(bias > 0)) {
    return resetCraftLookaheadVector(out);
  }

  out.active = true;
  out.speedMps = horizSpeed;
  out.dirS = dirS;
  out.dirU = dirU;
  out.leadS = dirS * leadDist;
  out.leadU = dirU * leadDist;
  out.leadDistanceM = leadDist;
  out.biasStrength = bias;
  out.targetLodLevel = selectCraftPrefetchLod(horizSpeed, telemetry.altAglM);
  return out;
}

/**
 * Applies a bounded velocity-alignment bias to a tile's JobPool priority (lower runs first).
 * Returns exact `basePriority` whenever `lookahead.active` is false or inputs are non-finite,
 * and never promotes normal tiles ahead of hole-filling fallback roots (`< -5_000`).
 */
export function velocityBiasedTilePriority(
  basePriority: number,
  tileDeltaS: number,
  tileDeltaU: number,
  lookahead: Readonly<CraftLookaheadVector> | null | undefined,
): number {
  if (
    !lookahead?.active ||
    !(lookahead.biasStrength > 0) ||
    !Number.isFinite(basePriority) ||
    !Number.isFinite(tileDeltaS) ||
    !Number.isFinite(tileDeltaU)
  ) {
    return basePriority;
  }
  // Never disturb hole-filling coarse fallback roots or overview priorities.
  if (basePriority <= FALLBACK_ROOT_FLOOR) {
    return basePriority;
  }

  const distSq = tileDeltaS * tileDeltaS + tileDeltaU * tileDeltaU;
  if (!(distSq > 1e-6)) return basePriority;
  const dist = Math.sqrt(distSq);
  const align = clamp((tileDeltaS * lookahead.dirS + tileDeltaU * lookahead.dirU) / dist, -1, 1);

  // Forward cone (`align > 0.25`): smooth boost up to MAX_PRIORITY_BOOST weighted by corridor proximity.
  if (align > 0.25) {
    const cone = smoothstep(0.25, 0.92, align);
    const proxDenom = Math.max(256, lookahead.leadDistanceM);
    const corridorDiff = Math.abs(dist - lookahead.leadDistanceM * 0.65);
    const corridorWeight = 0.45 + 0.55 * Math.exp(-corridorDiff / proxDenom);
    const boost = MAX_PRIORITY_BOOST * lookahead.biasStrength * cone * corridorWeight;
    return Math.max(FALLBACK_ROOT_FLOOR + 1, basePriority - boost);
  }

  // Trailing wake (`align < -0.25`): gentle deprioritization so workers focus ahead of the nose cone.
  if (align < -0.25) {
    const behind = smoothstep(0.25, 0.85, -align);
    return basePriority + MAX_PRIORITY_BOOST * 0.5 * lookahead.biasStrength * behind;
  }

  return basePriority;
}

const PREFETCH_FRACTIONS = [0.25, 0.5, 0.78, 1.0] as const;

/**
 * Plans up to `maxTiles` deduplicated forward corridor `TileKey` prefetch slots in place
 * (zero per-frame heap allocations when `out` and `seenKeys` are reused).
 * Handles exact `s = 0` ring wrap via `floorMod` and clamps `tu` inside `[-widthM/2, widthM/2]`.
 */
export function planCraftPrefetchTilesInto(
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u'>,
  lookahead: Readonly<CraftLookaheadVector>,
  ring: Pick<RingSpec, 'circumferenceM' | 'widthM'>,
  out: CraftPrefetchSlot[],
  maxTiles = CRAFT_LOOKAHEAD_MAX_TILES,
  seenKeys?: Set<string>,
): number {
  if (
    !lookahead.active ||
    !(lookahead.leadDistanceM > 0) ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(ring.circumferenceM) ||
    !(ring.circumferenceM > 0) ||
    !Number.isFinite(ring.widthM) ||
    !(ring.widthM > 0)
  ) {
    return 0;
  }

  const cap = Math.min(
    out.length,
    Math.max(0, Math.min(CRAFT_LOOKAHEAD_MAX_TILES, Math.floor(maxTiles))),
  );
  if (cap === 0) return 0;

  const seen = seenKeys ?? new Set<string>();
  seen.clear();
  let written = 0;

  const primaryLevel = clamp(Math.floor(lookahead.targetLodLevel), 0, MAX_LEVEL);
  const coarseLevel = Math.min(MAX_LEVEL, primaryLevel + 1);
  const halfWidth = ring.widthM * 0.5;
  const tilesAt0 = ring.circumferenceM / TILE_BASE_M;
  const perpS = -lookahead.dirU;
  const perpU = lookahead.dirS;

  const tryEmit = (level: number, dS: number, dU: number, forwardM: number): void => {
    if (written >= cap) return;
    const scale = 1 << level;
    const edgeM = TILE_BASE_M * scale;
    const tilesAtLevel = Math.max(1, Math.round(ring.circumferenceM / edgeM));
    // Tile-index-first wrap across `s = 0` to preserve float64 precision on great rings.
    const totalTs0 = floorMod(viewPos.ts0 + (viewPos.s + dS) / TILE_BASE_M, tilesAt0);
    if (!Number.isFinite(totalTs0)) return;
    const ts = Math.floor(totalTs0 / scale) % tilesAtLevel;
    const clampedU = clamp(viewPos.u + dU, -halfWidth, halfWidth - 1e-3);
    const tu = Math.floor(clampedU / edgeM);

    const key: TileKey = { level, ts, tu };
    const k = tileKeyString(key);
    if (seen.has(k)) return;
    seen.add(k);

    const slot = out[written];
    if (!slot) return;
    slot.level = level;
    slot.ts = ts;
    slot.tu = tu;
    slot.forwardM = forwardM;
    written++;
  };

  // Emit coarse parent ahead first so fast flight never encounters an unbacked hole,
  // then primary LOD corridor centerline + flanking left/right wings.
  const primaryEdgeM = TILE_BASE_M * (1 << primaryLevel);
  for (let i = 0; i < PREFETCH_FRACTIONS.length && written < cap; i++) {
    const f = PREFETCH_FRACTIONS[i] ?? 1;
    const dS = lookahead.leadS * f;
    const dU = lookahead.leadU * f;
    const fwd = lookahead.leadDistanceM * f;
    tryEmit(coarseLevel, dS, dU, fwd);
    tryEmit(primaryLevel, dS, dU, fwd);
    if (i >= 1 && written < cap) {
      const flank = primaryEdgeM * 0.85;
      tryEmit(primaryLevel, dS + perpS * flank, dU + perpU * flank, fwd);
      tryEmit(primaryLevel, dS - perpS * flank, dU - perpU * flank, fwd);
    }
  }

  return written;
}
