import { deltaPosS, normalisePos, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';
import { dhypot } from '@arcward/detmath';
import { sanitizeBookmarkName } from './bookmarks.ts';
import { clampUInsideRing, formatDistanceM } from './geometry.ts';
import { guardOneillWarpTarget } from './oneill-arrivals.ts';
import {
  CYLINDER_ARRIVAL_MAX_ALT_FRAC,
  type FastTravelMode,
  FLY_WATER_CLEARANCE_M,
  type HeightSampler,
  type ScenicDestination,
  WALK_EYE_CLEARANCE_M,
} from './types.ts';

function extractFiniteRingPos(raw: unknown): RingPos | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const p = raw as Record<string, unknown>;
  if (
    !Object.hasOwn(p, 'ts0') ||
    !Object.hasOwn(p, 's') ||
    !Object.hasOwn(p, 'u') ||
    !Object.hasOwn(p, 'h') ||
    typeof p.ts0 !== 'number' ||
    typeof p.s !== 'number' ||
    typeof p.u !== 'number' ||
    typeof p.h !== 'number' ||
    !Number.isFinite(p.ts0) ||
    !Number.isFinite(p.s) ||
    !Number.isFinite(p.u) ||
    !Number.isFinite(p.h)
  ) {
    return null;
  }
  return { ts0: p.ts0, s: p.s, u: p.u, h: p.h };
}

function clampLiveDestinationTarget(
  rawPos: RingPos,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): {
  readonly pos: RingPos;
  readonly mode: FastTravelMode;
  readonly groundH: number;
  readonly distanceM: number;
  readonly nudgedFromWindow: boolean;
  readonly stripNumber: number;
  readonly totalLandStrips: number;
} {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const normOrigin = normalisePos(origin, C);
  const clampedRaw: RingPos = normalisePos(
    {
      ts0: rawPos.ts0,
      s: rawPos.s,
      u: clampUInsideRing(spec, rawPos.u),
      h: rawPos.h,
    },
    C,
  );
  const guarded = guardOneillWarpTarget(
    { pos: clampedRaw, look: [0, -0.05], mode: 'walk' },
    spec,
    sampleHeightM,
  );
  const groundH = guarded.groundH;
  const overWater = groundH <= 0.25;
  let targetH = Math.max(
    overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M,
    guarded.pose.pos.h,
  );
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    const maxCylinderM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
    if (targetH > maxCylinderM) targetH = maxCylinderM;
  }
  const mode: FastTravelMode = overWater || targetH > groundH + 12 ? 'fly' : 'walk';
  const finalPos: RingPos = { ...guarded.pose.pos, h: targetH };
  const distanceM = dhypot(deltaPosS(normOrigin, finalPos, C), finalPos.u - normOrigin.u);
  return {
    pos: finalPos,
    mode,
    groundH,
    distanceM,
    nudgedFromWindow: guarded.nudgedFromWindow,
    stripNumber: guarded.stripNumber,
    totalLandStrips: guarded.totalLandStrips,
  };
}

/**
 * Builds a live **"Jump to Shelter Beacon"** destination from an `arcward:gear-beacon-deployed`
 * event payload, enforcing O'Neill Option B (`3L+3W`) Land-Strip snapping and `<= 0.85 * R` ceiling.
 */
export function buildShelterBeaconDestination(
  detail: unknown,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const rawPos =
    (Object.hasOwn(d, 'pos') ? extractFiniteRingPos(d.pos) : null) ??
    (Object.hasOwn(d, 'worldPos') ? extractFiniteRingPos(d.worldPos) : null);
  if (!rawPos) return null;
  const cleanedLabel =
    Object.hasOwn(d, 'label') && typeof d.label === 'string'
      ? sanitizeBookmarkName(d.label).slice(0, 40)
      : '';
  const rawLabel = cleanedLabel.length > 0 ? cleanedLabel : 'Shelter Beacon';
  const label = /^jump to /i.test(rawLabel) ? rawLabel : `Jump to ${rawLabel}`;
  const safe = clampLiveDestinationTarget(rawPos, spec, origin, sampleHeightM);
  const stripNote =
    safe.totalLandStrips > 0
      ? safe.nudgedFromWindow
        ? ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips} (window-safe)`
        : ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips}`
      : '';
  return {
    id: 'live-shelter-beacon',
    kind: 'shelter-beacon',
    label,
    subtitle: `M5 Shelter Respawn Beacon${stripNote} · ${formatDistanceM(safe.distanceM)} away`,
    pos: safe.pos,
    look: [0, -0.05],
    mode: safe.mode,
    groundH: safe.groundH,
    distanceM: safe.distanceM,
  };
}

/**
 * Builds a live **"Jump to Online Relay"** destination from an `arcward:transit-relay-repaired`
 * event payload, ignoring `'damaged'` hubs and enforcing Option B Land-Strip & `<= 0.85 * R` safety.
 */
export function buildOnlineRelayDestination(
  detail: unknown,
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const stage = Object.hasOwn(d, 'stage') ? d.stage : undefined;
  if (stage === 'damaged') return null;
  const rawPos =
    (Object.hasOwn(d, 'worldPos') ? extractFiniteRingPos(d.worldPos) : null) ??
    (Object.hasOwn(d, 'pos') ? extractFiniteRingPos(d.pos) : null);
  if (!rawPos) return null;
  const stationId =
    Object.hasOwn(d, 'stationId') && typeof d.stationId === 'string'
      ? sanitizeBookmarkName(d.stationId).slice(0, 32)
      : '';
  const stageLabel = stage === 'salvaged' ? 'Salvaged Relay' : 'Online Relay';
  const label = stationId ? `Jump to ${stageLabel} · ${stationId}` : `Jump to ${stageLabel}`;
  const safe = clampLiveDestinationTarget(rawPos, spec, origin, sampleHeightM);
  const stripNote =
    safe.totalLandStrips > 0
      ? safe.nudgedFromWindow
        ? ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips} (window-safe)`
        : ` · Land Strip ${safe.stripNumber}/${safe.totalLandStrips}`
      : '';
  return {
    id: stationId ? `live-relay-${stationId}` : 'live-online-relay',
    kind: 'transit-relay',
    label,
    subtitle: `M4/M5 Transit Hub (${stage === 'salvaged' ? 'Salvaged' : 'Online'})${stripNote} · ${formatDistanceM(safe.distanceM)} away`,
    pos: safe.pos,
    look: [0, -0.05],
    mode: safe.mode,
    groundH: safe.groundH,
    distanceM: safe.distanceM,
  };
}
