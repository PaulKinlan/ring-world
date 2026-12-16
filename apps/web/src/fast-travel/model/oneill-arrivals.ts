import {
  absS,
  deltaPosS,
  floorMod,
  normalisePos,
  type RingPos,
  type RingSpec,
  TILE_BASE_M,
} from '@arcward/core';
import { clamp, dhypot } from '@arcward/detmath';
import {
  clampUInsideRing,
  formatDistanceM,
  isWindowStripAt,
  posFromAbsS,
  resolveOneillBandPairs,
  safeSampleH,
  snapToSafeLandStripS,
} from './geometry.ts';
import {
  type ArrivalProfileId,
  type ArrivalProfileMeta,
  CYLINDER_ARRIVAL_MAX_ALT_FRAC,
  FAST_TRAVEL_ARRIVAL_PROFILES,
  type FastTravelPose,
  FLY_WATER_CLEARANCE_M,
  type HeightSampler,
  type OneillWarpGuardResult,
  type ScenicDestination,
  WALK_EYE_CLEARANCE_M,
} from './types.ts';

export function getArrivalProfile(id: ArrivalProfileId): ArrivalProfileMeta {
  for (const p of FAST_TRAVEL_ARRIVAL_PROFILES) {
    if (p.id === id) return p;
  }
  return FAST_TRAVEL_ARRIVAL_PROFILES[0] as ArrivalProfileMeta;
}

/**
 * Applies the selected Arrival Altitude Profile (`Ground Walk`, `Low Cruise 180 m`,
 * `High Soar 750 m`, or `Vista 1,800 m`) to a destination pose, clamping safely above terrain/water
 * and below `0.85 * R` inside closed O'Neill cylinders.
 */
export function applyArrivalProfile(
  pose: FastTravelPose,
  profileId: ArrivalProfileId,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends'>,
  groundH: number,
  preserveSpecialMode = false,
): FastTravelPose {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const safeGround = Number.isFinite(groundH) ? groundH : 0;
  const normPos = normalisePos(pose.pos, C);
  const profile = getArrivalProfile(profileId);

  if (profile.id === 'walk') {
    if (preserveSpecialMode && pose.mode === 'fly' && normPos.h > safeGround + 24) {
      return {
        pos: normPos,
        look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
        mode: 'fly',
      };
    }
    if (safeGround <= 0.25) {
      return {
        pos: { ...normPos, h: Math.max(normPos.h, FLY_WATER_CLEARANCE_M) },
        look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
        mode: 'fly',
      };
    }
    return {
      pos: { ...normPos, h: safeGround + WALK_EYE_CLEARANCE_M },
      look: [pose.look[0], clamp(pose.look[1], -1.45, 1.45)],
      mode: 'walk',
    };
  }

  let targetH = Math.max(0, safeGround) + profile.aglM;
  if (spec.ends === 'caps' && Number.isFinite(spec.radiusM) && spec.radiusM > 0) {
    targetH = Math.min(targetH, Math.max(36, spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
  }
  return {
    pos: { ...normPos, h: targetH },
    look: [pose.look[0], clamp(Math.min(pose.look[1], -0.06), -1.45, 1.45)],
    mode: 'fly',
  };
}

/**
 * Guards a warp target on O'Neill Option B banded cylinders (`ends === 'caps'`, `bands >= 2`,
 * handling both even `6` and odd `3` -> `3L+3W` strips): if the target lands inside a glass window
 * strip, nudges it cleanly onto the nearest habitable Land Strip center and resamples ground height.
 */
export function guardOneillWarpTarget(
  target: FastTravelPose,
  spec: Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'widthM' | 'ends' | 'bands' | 'generator'>,
  sampleHeightM: HeightSampler,
): OneillWarpGuardResult {
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 262_144,
  );
  const normPos = normalisePos(target.pos, C);
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0) {
    return {
      pose: {
        pos: normPos,
        look: [target.look[0], clamp(target.look[1], -1.45, 1.45)],
        mode: target.mode,
      },
      nudgedFromWindow: false,
      stripNumber: 0,
      totalLandStrips: 0,
      groundH: safeSampleH(sampleHeightM, normPos),
    };
  }

  const sAbs = absS(normPos);
  const inWindow = isWindowStripAt(spec, sAbs);
  const safeS = inWindow ? snapToSafeLandStripS(spec, sAbs) : sAbs;
  const safePos = inWindow ? posFromAbsS(safeS, normPos.u, normPos.h, C) : normPos;
  const groundH = safeSampleH(sampleHeightM, safePos);
  const stripIdx = Math.floor((floorMod(safeS, C) / C) * pairs) % pairs;

  return {
    pose: {
      pos: safePos,
      look: [target.look[0], clamp(target.look[1], -1.45, 1.45)],
      mode: target.mode,
    },
    nudgedFromWindow: inWindow,
    stripNumber: stripIdx + 1,
    totalLandStrips: pairs,
    groundH,
  };
}

/**
 * Builds 1-click **Land Strip 1 / 2 / 3 ...** shortcuts for closed O'Neill Option B cylinders
 * (`ends === 'caps'`, `bands >= 2`). Returns an empty array on open rings & Option A cylinders.
 */
export function buildOneillLandStripShortcuts(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): readonly ScenicDestination[] {
  const pairs = resolveOneillBandPairs(spec);
  if (pairs <= 0) return [];
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 20_480,
  );
  const normOrigin = normalisePos(origin, C);
  const originU = clampUInsideRing(spec, normOrigin.u);
  const count = Math.min(pairs, 6);
  const out: ScenicDestination[] = [];

  for (let i = 0; i < count; i++) {
    const centerS = ((i + 0.25) / pairs) * C;
    const basePos = posFromAbsS(centerS, originU * 0.5, 0, C);
    const groundH = safeSampleH(sampleHeightM, basePos);
    const overWater = groundH <= 0.25;
    const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
    out.push({
      id: `oneill-land-strip-${i + 1}`,
      kind: 'land-strip',
      label: `Land Strip ${i + 1}/${pairs}`,
      subtitle: overWater
        ? `${formatDistanceM(dist)} away · water flyover`
        : `${Math.round(groundH)} m elev · ${formatDistanceM(dist)} away`,
      pos: {
        ...basePos,
        h: overWater ? FLY_WATER_CLEARANCE_M : groundH + WALK_EYE_CLEARANCE_M,
      },
      look: [Math.PI * 0.5, -0.04],
      mode: overWater ? 'fly' : 'walk',
      groundH,
      distanceM: dist,
    });
  }
  return out;
}

/**
 * Builds a ceiling-safe (`<= 0.85 * R`) O'Neill Cylinder Axis Vista quick-warp shortcut.
 * Normalizes even `6` & odd `3` Option B bands (`3L+3W`) so the nadir anchor sits on Land Strip 1.
 * Returns `null` on open rings (`ends !== 'caps'`).
 */
export function buildOneillAxisVistaShortcut(
  spec: RingSpec,
  origin: RingPos,
  sampleHeightM: HeightSampler,
): ScenicDestination | null {
  if (spec.ends !== 'caps' || !Number.isFinite(spec.radiusM) || spec.radiusM <= 0) return null;
  const C = Math.max(
    TILE_BASE_M,
    Number.isFinite(spec.circumferenceM) ? spec.circumferenceM : 20_480,
  );
  const normOrigin = normalisePos(origin, C);
  const pairs = resolveOneillBandPairs(spec);
  const targetS = pairs > 0 ? (0.25 / pairs) * C : absS(normOrigin);
  const targetU = clampUInsideRing(spec, 0);
  const maxAltM = Math.max(36, Math.floor(spec.radiusM * CYLINDER_ARRIVAL_MAX_ALT_FRAC));
  const basePos = posFromAbsS(targetS, targetU, 0, C);
  const groundH = safeSampleH(sampleHeightM, basePos);
  const dist = dhypot(deltaPosS(normOrigin, basePos, C), basePos.u - normOrigin.u);
  return {
    id: 'oneill-axis-vista',
    kind: 'axial-core',
    label: 'Axis Vista (0.85 R)',
    subtitle: `${maxAltM} m ceiling-safe axial overlook · ${formatDistanceM(dist)} away`,
    pos: { ...basePos, h: maxAltM },
    look: [Math.PI * 0.5, -0.14],
    mode: 'fly',
    groundH,
    distanceM: dist,
  };
}

/** Prepends a departure stop onto session warp history, deduping near-identical stops and capping at 6. */
