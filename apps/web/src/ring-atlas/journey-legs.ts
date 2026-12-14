// Seam-safe leg evaluator for `#5989` Ring Atlas Journey Planner:
// samples terrain elevation, slopes, deep-water crossings, Option B window strips,
// rim / end-cap safety boundaries, and explicitly flags unsampled stretches.
import { floorMod, fromAbsS, type RingPos, type RingSpec, type WaterKind } from '@arcward/core';
import { clamp, datan2, dhypot } from '@arcward/detmath';
import { normZero, safeSignedDeltaS } from '../waypoints/model.ts';
import { safeCircM, safeWidthM, toAbsS } from './journey-env.ts';
import type {
  JourneyEnvironmentAdapter,
  JourneyLeg,
  JourneyVehicleMode,
  JourneyWarning,
} from './journey-types.ts';
import { isAtlasCoordinateOnWindowStrip } from './types.ts';

export const MIN_LEG_SAMPLES = 5;
export const MAX_LEG_SAMPLES = 24;
export const MAX_TOTAL_PLAN_SAMPLES = 64;
export const MAX_SAFE_SAMPLE_GAP_M = 250;
export const WALKABLE_SLOPE_DEG = 42;
export const CLIFF_SLOPE_DEG = 60;
export const RIM_MARGIN_M = 200;
const RAD_TO_DEG = 180 / Math.PI;

export interface EvaluatedLegResult {
  readonly leg: JourneyLeg;
  readonly climbGainM: number;
  readonly terrainAvailable: boolean;
}

/** Evaluates one polyline leg from `fromPos` to `toPos` with bounded terrain/water sampling. */
export function evaluateJourneyLeg(
  spec: RingSpec,
  fromName: string,
  toName: string,
  fromPos: RingPos,
  toPos: RingPos,
  mode: JourneyVehicleMode | null,
  stepBudget: number,
  env: JourneyEnvironmentAdapter,
): EvaluatedLegResult {
  const circ = safeCircM(spec);
  const widthM = safeWidthM(spec);
  const isCyl = spec.ends === 'caps';
  const maxSafeU = Math.max(0, widthM * 0.5 - RIM_MARGIN_M);
  const dsTotal = safeSignedDeltaS(fromPos, toPos, circ);
  const duTotal = normZero((toPos.u ?? 0) - (fromPos.u ?? 0));
  const straightLineM = normZero(dhypot(dsTotal, duTotal));
  const steps =
    straightLineM < 2 ? 1 : clamp(Math.round(stepBudget), MIN_LEG_SAMPLES, MAX_LEG_SAMPLES);
  const startAbsS = toAbsS(fromPos, circ);

  const samplePath: RingPos[] = [];
  const waterKindsSet = new Set<WaterKind>();
  const warnings: JourneyWarning[] = [];
  const blockedReasons: string[] = [];

  const firstSample = env.sampleTerrainAndWater(fromPos);
  let terrainAvailable = firstSample.available;
  let prevH = firstSample.available ? firstSample.heightM : fromPos.h;
  let prevPos = fromPos;
  samplePath.push({ ...fromPos, h: prevH });
  if (firstSample.waterKind !== 'none') waterKindsSet.add(firstSample.waterKind);

  let minHeightM = prevH;
  let maxHeightM = prevH;
  let maxSlopeDeg = 0;
  let travelledM = 0;
  let climbGainM = 0;
  let crossesDeepWater = false;
  let crossesWindowStrip = false;
  let touchesBoundary = false;

  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    const rawS = floorMod(startAbsS + dsTotal * frac, circ);
    const rawU = (fromPos.u ?? 0) + duTotal * frac;
    const clampedU = maxSafeU > 0 ? clamp(rawU, -maxSafeU, maxSafeU) : rawU;
    if (Math.abs(clampedU - rawU) > 1e-2) touchesBoundary = true;

    const candidate = fromAbsS(rawS, circ, clampedU, prevH);
    const terrain = env.sampleTerrainAndWater(candidate);
    if (!terrain.available) terrainAvailable = false;
    const h = terrain.available ? terrain.heightM : prevH;
    const pt: RingPos = { ts0: candidate.ts0, s: candidate.s, u: candidate.u, h };
    samplePath.push(pt);

    const segDs = safeSignedDeltaS(prevPos, pt, circ);
    const segDu = normZero(pt.u - prevPos.u);
    const segHoriz = normZero(dhypot(segDs, segDu));
    const dh = terrain.available ? h - prevH : 0;
    const seg3d = normZero(dhypot(segHoriz, dh));
    travelledM += seg3d;
    if (dh > 0) climbGainM += dh;
    if (h < minHeightM) minHeightM = h;
    if (h > maxHeightM) maxHeightM = h;

    const slopeDeg = segHoriz > 0.5 ? datan2(Math.abs(dh), segHoriz) * RAD_TO_DEG : 0;
    if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;

    if (terrain.waterKind !== 'none') {
      waterKindsSet.add(terrain.waterKind);
      const depth = Number.isFinite(terrain.waterSurfaceM) ? terrain.waterSurfaceM - h : 0;
      if (depth > 0.35 || terrain.waterKind === 'sea' || terrain.waterKind === 'lake') {
        crossesDeepWater = true;
      }
    }
    if (isCyl && isAtlasCoordinateOnWindowStrip(spec, rawS)) {
      crossesWindowStrip = true;
    }

    prevH = h;
    prevPos = pt;
  }

  const sampleSpacingM = steps > 0 ? normZero(straightLineM / steps) : 0;
  const hasUnsampledGap = !terrainAvailable || sampleSpacingM > MAX_SAFE_SAMPLE_GAP_M;

  if (touchesBoundary) {
    warnings.push({
      code: isCyl ? 'end_cap_boundary' : 'rim_boundary',
      severity: 'caution',
      locationName: `${fromName} → ${toName}`,
      detail: isCyl
        ? 'Path approaches O’Neill cylinder end-cap safety boundary (clamped inside 200 m margin).'
        : 'Path approaches ring rim-wall safety margin (clamped inside 200 m).',
    });
  }
  if (crossesWindowStrip) {
    const airCapable = mode === 'fly' || mode === 'flycycle' || mode === 'ship';
    const msg = airCapable
      ? 'Crosses O’Neill glass window strip — flight or hover altitude required.'
      : 'Blocked by O’Neill glass window strip — requires fly, flycycle, or ship.';
    if (!airCapable) blockedReasons.push(msg);
    warnings.push({
      code: 'window_strip',
      severity: airCapable ? 'caution' : 'danger',
      locationName: `${fromName} → ${toName}`,
      detail: msg,
    });
  }
  if (crossesDeepWater) {
    const waterKindsLabel = [...waterKindsSet].filter((k) => k !== 'none').join('/');
    const waterCapable = mode === 'fly' || mode === 'flycycle' || mode === 'ship';
    const msg = waterCapable
      ? `Crosses ${waterKindsLabel || 'water'} — maintain flight or surface skim.`
      : `Blocked by ${waterKindsLabel || 'deep water'} crossing — requires fly, flycycle, or ship.`;
    if (!waterCapable) blockedReasons.push(msg);
    warnings.push({
      code: 'water_barrier',
      severity: waterCapable ? 'caution' : 'danger',
      locationName: `${fromName} → ${toName}`,
      detail: msg,
    });
  }
  if (maxSlopeDeg > CLIFF_SLOPE_DEG) {
    const airOver = mode === 'fly' || mode === 'ship';
    const msg = airOver
      ? `Steep cliff relief (${maxSlopeDeg.toFixed(0)}°) overflown.`
      : `Blocked by cliff-grade slope (${maxSlopeDeg.toFixed(0)}°) exceeding ground & flycycle climb.`;
    if (!airOver) blockedReasons.push(msg);
    warnings.push({
      code: 'cliff_blocked',
      severity: airOver ? 'info' : 'danger',
      locationName: `${fromName} → ${toName}`,
      detail: msg,
    });
  } else if (maxSlopeDeg > WALKABLE_SLOPE_DEG) {
    const climbCapable = mode !== 'walk' && mode !== null;
    const msg = climbCapable
      ? `Steep ridge slope (${maxSlopeDeg.toFixed(0)}°) — requires climb boost or flight.`
      : `Blocked by steep ridge slope (${maxSlopeDeg.toFixed(0)}°) above 42° walk limit.`;
    if (mode === 'walk') blockedReasons.push(msg);
    warnings.push({
      code: 'steep_slope',
      severity: mode === 'walk' ? 'danger' : 'caution',
      locationName: `${fromName} → ${toName}`,
      detail: msg,
    });
  }
  if (!terrainAvailable) {
    warnings.push({
      code: 'unsampled_stretch',
      severity: 'caution',
      locationName: `${fromName} → ${toName}`,
      detail:
        'Terrain & water sampler unavailable — stretch is unverified and cannot be marked safe.',
    });
  } else if (sampleSpacingM > MAX_SAFE_SAMPLE_GAP_M) {
    warnings.push({
      code: 'unsampled_stretch',
      severity: 'caution',
      locationName: `${fromName} → ${toName}`,
      detail: `Coarse ~${Math.round(sampleSpacingM)} m spacing between ${steps} samples leaves intermediate terrain unsampled.`,
    });
  }

  return {
    leg: {
      fromName,
      toName,
      fromPos,
      toPos,
      samplePath,
      straightLineM,
      travelledM: normZero(travelledM),
      sampleCount: steps + 1,
      sampleSpacingM,
      hasUnsampledGap,
      minHeightM: normZero(minHeightM),
      maxHeightM: normZero(maxHeightM),
      maxSlopeDeg: normZero(maxSlopeDeg),
      waterKinds: [...waterKindsSet],
      crossesDeepWater,
      crossesWindowStrip,
      touchesBoundary,
      blockedReasons,
      warnings,
    },
    climbGainM,
    terrainAvailable,
  };
}
