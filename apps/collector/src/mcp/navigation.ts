// Pure-CPU deterministic landmark discovery (`list_nearby_landmarks`) and waypoint route planner
// (`plan_route`) for Remote Headless MCP v2 (`apps/collector/src/mcp/navigation.ts`).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { featuresNear, heightAt } from '@arcward/worldgen';
import { classifyHabitatStrip, type HabitatStripStatus, safeAbsS } from './habitat.ts';
import type { HeadlessMcpSession } from './world-session.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const WALKABLE_SLOPE_DEG = 42;
const VERY_STEEP_SLOPE_DEG = 60;
const RIM_MARGIN_M = 200;

export type NearbyLandmarkCategory = 'all' | 'landmark' | 'overlook' | 'shoreline' | 'river';

export interface NearbyLandmarkItem {
  readonly id: string;
  readonly category: 'landmark' | 'overlook' | 'shoreline' | 'river';
  readonly subkind: string;
  readonly pos: RingPos;
  readonly distM: number;
  readonly bearingDeg: number;
  readonly relBearingDeg: number;
  readonly elevM: number;
  readonly elevDeltaM: number;
  readonly stripStatus: HabitatStripStatus;
}

export interface ListNearbyLandmarksOptions {
  readonly radiusM?: number;
  readonly maxItems?: number;
  readonly category?: NearbyLandmarkCategory;
}

export interface RouteWaypoint {
  readonly index: number;
  readonly pos: RingPos;
  readonly cumulativeDistM: number;
  readonly segmentDistM: number;
  readonly segmentSlopeDeg: number;
  readonly elevDeltaM: number;
  readonly stripStatus: HabitatStripStatus;
}

export type RouteWarningCode =
  | 'steep_slope'
  | 'very_steep'
  | 'rim_boundary'
  | 'end_cap_boundary'
  | 'window_strip';

export interface RouteWarning {
  readonly waypointIndex: number;
  readonly code: RouteWarningCode;
  readonly detail: string;
}

export interface PlannedRoute {
  readonly totalDistanceM: number;
  readonly directBearingDeg: number;
  readonly totalElevationGainM: number;
  readonly totalElevationLossM: number;
  readonly maxSlopeDeg: number;
  readonly recommendedMode: 'walk' | 'flycycle' | 'fly';
  readonly clampedToBounds: boolean;
  readonly reroutedAroundWindowStrip: boolean;
  readonly detouredWaypointCount: number;
  readonly waypoints: readonly RouteWaypoint[];
  readonly warnings: readonly RouteWarning[];
}

export interface PlanRouteOptions {
  /** When true on Option B banded O'Neill cylinders, detours ground waypoints off window strips onto adjacent land strips. */
  readonly avoidWindowStrips?: boolean;
}

function normDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function relDeg(bearingDeg: number, yawDeg: number): number {
  let d = (bearingDeg - yawDeg) % 360;
  if (d <= -180) d += 360;
  if (d > 180) d -= 360;
  return Object.is(d, -0) ? 0 : d;
}

function wrapStepPos(
  origin: Readonly<RingPos>,
  ds: number,
  du: number,
  circumferenceM: number,
  widthM: number,
): { pos: RingPos; clampedBounds: boolean } {
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const sTot = origin.s + ds;
  const dTiles = Math.floor(sTot / TILE_BASE_M);
  const ts0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0
      ? floorMod(origin.ts0 + dTiles, tilesPerRing)
      : origin.ts0 + dTiles;
  const maxU = Math.max(0, widthM * 0.5 - RIM_MARGIN_M);
  const rawU = origin.u + du;
  const clampedU = maxU > 0 ? Math.max(-maxU, Math.min(maxU, rawU)) : rawU;
  return {
    pos: {
      ts0,
      s: sTot - dTiles * TILE_BASE_M,
      u: clampedU,
      h: origin.h,
    },
    clampedBounds: Math.abs(clampedU - rawU) > 1e-3,
  };
}

function safeSampleH(session: HeadlessMcpSession, pos: Readonly<RingPos>): number {
  try {
    const h = heightAt(session.runtime.ctx, pos.ts0, pos.s, pos.u);
    if (Number.isFinite(h)) return h;
  } catch {
    // Fall back to ground provider.
  }
  try {
    const h = session.runtime.ground.heightAt(pos.ts0, pos.s, pos.u);
    if (Number.isFinite(h)) return h;
  } catch {
    // Keep 0 fallback.
  }
  return 0;
}

/**
 * Discovers notable worldgen landmarks, high overlooks, rivers, and shorelines within `radiusM`
 * (`100..5,000 m`, default `5,000 m`) around `session.footPos`.
 */
export function listNearbyLandmarks(
  session: HeadlessMcpSession,
  opts: ListNearbyLandmarksOptions = {},
): readonly NearbyLandmarkItem[] {
  const spec = session.runtime.spec;
  const C = spec.circumferenceM;
  const radiusM =
    typeof opts.radiusM === 'number' && Number.isFinite(opts.radiusM)
      ? Math.max(100, Math.min(5_000, opts.radiusM))
      : 5_000;
  const maxItems =
    typeof opts.maxItems === 'number' && Number.isFinite(opts.maxItems)
      ? Math.max(1, Math.min(32, Math.floor(opts.maxItems)))
      : 16;
  const categoryFilter: NearbyLandmarkCategory = opts.category ?? 'all';
  const origin = session.footPos;
  const originH = safeSampleH(session, origin);
  const yawDeg = normDeg((session.world.view.yaw || 0) * RAD_TO_DEG);

  const items: NearbyLandmarkItem[] = [];
  const pushItem = (
    id: string,
    category: NearbyLandmarkItem['category'],
    subkind: string,
    pos: RingPos,
    elevM: number,
  ): void => {
    if (categoryFilter !== 'all' && category !== categoryFilter) return;
    const ds = deltaPosS(origin, pos, C);
    const du = pos.u - origin.u;
    const distM = Math.hypot(ds, du);
    if (!Number.isFinite(distM) || distM > radiusM) return;
    const bearingDeg = normDeg(Math.atan2(du, ds) * RAD_TO_DEG);
    const strip = classifyHabitatStrip(spec, pos);
    items.push({
      id,
      category,
      subkind,
      pos: { ts0: pos.ts0, s: pos.s, u: pos.u, h: Math.round(elevM * 10) / 10 },
      distM: Math.round(distM * 10) / 10,
      bearingDeg: Math.round(bearingDeg * 10) / 10,
      relBearingDeg: Math.round(relDeg(bearingDeg, yawDeg) * 10) / 10,
      elevM: Math.round(elevM * 10) / 10,
      elevDeltaM: Math.round((elevM - originH) * 10) / 10,
      stripStatus: strip.stripStatus,
    });
  };

  // 1. Canonical worldgen notable features (`featuresNear`).
  try {
    const features = featuresNear(session.runtime.ctx, origin, radiusM);
    for (const f of features) {
      if (!f?.pos) continue;
      const cat: NearbyLandmarkItem['category'] =
        f.kind === 'waterfall'
          ? 'river'
          : f.kind === 'peak' || f.kind === 'ridge'
            ? 'overlook'
            : 'landmark';
      pushItem(`feature:${f.kind}:${f.id}`, cat, f.kind, f.pos, f.pos.h);
    }
  } catch {
    // Continue with deterministic radial terrain discovery.
  }

  // 2. Deterministic radial terrain probes (8 azimuths × 3 rings) to locate local overlooks & shorelines.
  const ringFracs = [0.25, 0.55, 0.9];
  let bestHigh: { pos: RingPos; h: number; id: string } | null = null;
  let bestShore: { pos: RingPos; h: number; id: string; distToZero: number } | null = null;
  for (let rIdx = 0; rIdx < ringFracs.length; rIdx++) {
    const dist = radiusM * (ringFracs[rIdx] as number);
    for (let a = 0; a < 8; a++) {
      const ang = (a / 8) * Math.PI * 2;
      const stepped = wrapStepPos(
        origin,
        Math.cos(ang) * dist,
        Math.sin(ang) * dist,
        C,
        spec.widthM,
      );
      if (stepped.clampedBounds) continue;
      const h = safeSampleH(session, stepped.pos);
      if (h - originH >= 20 && (!bestHigh || h > bestHigh.h)) {
        bestHigh = { pos: stepped.pos, h, id: `terrain:overlook:${rIdx}:${a}` };
      }
      const distToZero = Math.abs(h);
      if (h >= -4 && h <= 6 && (!bestShore || distToZero < bestShore.distToZero)) {
        bestShore = { pos: stepped.pos, h, id: `terrain:shoreline:${rIdx}:${a}`, distToZero };
      }
    }
  }
  if (bestHigh) {
    pushItem(bestHigh.id, 'overlook', 'highland-overlook', bestHigh.pos, bestHigh.h);
  }
  if (bestShore) {
    pushItem(bestShore.id, 'shoreline', 'coastal-shoreline', bestShore.pos, bestShore.h);
  }

  items.sort((a, b) => a.distM - b.distM || a.id.localeCompare(b.id));
  if (items.length > maxItems) items.length = maxItems;
  return items;
}

export type PlanRouteTarget =
  | { readonly kind: 'pos'; readonly pos: RingPos }
  | { readonly kind: 'bearing'; readonly bearingDeg: number; readonly distM: number };

function posFromAbsS(absS: number, u: number, h: number, circumferenceM: number): RingPos {
  const wrapped = floorMod(absS, circumferenceM);
  const tilesPerRing = circumferenceM / TILE_BASE_M;
  const rawTile = Math.floor(wrapped / TILE_BASE_M);
  const ts0 =
    Number.isFinite(tilesPerRing) && tilesPerRing > 0 ? floorMod(rawTile, tilesPerRing) : rawTile;
  return { ts0, s: wrapped - rawTile * TILE_BASE_M, u, h };
}

/**
 * Computes a deterministic pure-CPU waypoint-by-waypoint route with elevation profile,
 * slope warnings, O'Neill window-strip/end-cap warnings (and optional ground-safe
 * `avoidWindowStrips` detouring), and recommended locomotion mode.
 */
export function planRoute(
  session: HeadlessMcpSession,
  target: PlanRouteTarget,
  stepsRequested = 12,
  opts: PlanRouteOptions = {},
): PlannedRoute {
  const spec = session.runtime.spec;
  const C = spec.circumferenceM;
  const origin = session.footPos;
  const isCylinder = spec.ends === 'caps';
  const avoidWindowStrips = opts.avoidWindowStrips === true;

  let dsTotal: number;
  let duTotal: number;
  if (target.kind === 'bearing') {
    const rad = target.bearingDeg * DEG_TO_RAD;
    const dist = Math.max(1, Math.min(10_000, target.distM));
    dsTotal = Math.cos(rad) * dist;
    duTotal = Math.sin(rad) * dist;
  } else {
    dsTotal = deltaPosS(origin, target.pos, C);
    duTotal = target.pos.u - origin.u;
    const rawDist = Math.hypot(dsTotal, duTotal);
    if (rawDist > 10_000) {
      const scale = 10_000 / rawDist;
      dsTotal *= scale;
      duTotal *= scale;
    }
  }

  const steps = Math.max(4, Math.min(24, Math.floor(stepsRequested)));
  const waypoints: RouteWaypoint[] = [];
  const warnings: RouteWarning[] = [];

  let prevH = safeSampleH(session, origin);
  let prevPos: RingPos = { ...origin, h: prevH };
  let cumulativeDistM = 0;
  let totalGainM = 0;
  let totalLossM = 0;
  let maxSlopeDeg = 0;
  let clampedToBounds = false;
  let crossesWindowStrip = false;
  let reroutedAroundWindowStrip = false;
  let detouredWaypointCount = 0;

  const startStrip = classifyHabitatStrip(spec, prevPos);
  const isOptionB = isCylinder && startStrip.windowPairCount > 0 && C > 0;
  const stripCount = isOptionB ? startStrip.windowPairCount * 2 : 0;
  const stripWidthM = stripCount > 0 ? C / stripCount : 0;
  const originAbsS = isOptionB ? safeAbsS(origin, C) : 0;
  const originStripIndex = startStrip.stripIndex;
  const insetM = isOptionB ? Math.min(32, stripWidthM * 0.08) : 0;
  const landStartM = originStripIndex * stripWidthM;
  const landEndM = landStartM + stripWidthM;
  const minSafeAbsS =
    isOptionB && startStrip.stripStatus === 'land'
      ? landStartM + Math.min(insetM, Math.max(1e-3, originAbsS - landStartM))
      : 0;
  const maxSafeAbsS =
    isOptionB && startStrip.stripStatus === 'land'
      ? landEndM - Math.min(insetM, Math.max(1e-3, landEndM - originAbsS))
      : C;
  const targetStripOffset =
    isOptionB && stripWidthM > 0
      ? Math.floor((originAbsS + dsTotal) / stripWidthM) - originStripIndex
      : 0;

  if (isOptionB && startStrip.stripStatus === 'window') {
    crossesWindowStrip = true;
    warnings.push({
      waypointIndex: 0,
      code: 'window_strip',
      detail: `origin starts on O'Neill window strip #${startStrip.stripIndex} (fly/glider required)`,
    });
  }

  waypoints.push({
    index: 0,
    pos: { ts0: prevPos.ts0, s: prevPos.s, u: prevPos.u, h: Math.round(prevH * 10) / 10 },
    cumulativeDistM: 0,
    segmentDistM: 0,
    segmentSlopeDeg: 0,
    elevDeltaM: 0,
    stripStatus: startStrip.stripStatus,
  });

  let prevStripIndex = startStrip.stripIndex;
  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    const stepped = wrapStepPos(origin, dsTotal * frac, duTotal * frac, C, spec.widthM);
    let candidatePos = stepped.pos;
    if (avoidWindowStrips && isOptionB && startStrip.stripStatus === 'land') {
      // Clamp ground-safe detours strictly inside origin's land strip so waypoints never teleport
      // across an O'Neill space-window void onto a far-side land strip.
      const unwrappedAbsS = originAbsS + dsTotal * frac;
      if (unwrappedAbsS < minSafeAbsS || unwrappedAbsS > maxSafeAbsS) {
        const clampedAbsS = Math.max(minSafeAbsS, Math.min(maxSafeAbsS, unwrappedAbsS));
        candidatePos = posFromAbsS(clampedAbsS, stepped.pos.u, stepped.pos.h, C);
        reroutedAroundWindowStrip = true;
        detouredWaypointCount += 1;
      }
    }
    const h = safeSampleH(session, candidatePos);
    const wpPos: RingPos = {
      ts0: candidatePos.ts0,
      s: candidatePos.s,
      u: candidatePos.u,
      h: Math.round(h * 10) / 10,
    };
    const segDs = deltaPosS(prevPos, wpPos, C);
    const segDu = wpPos.u - prevPos.u;
    const segmentDistM = Math.hypot(segDs, segDu);
    const dh = h - prevH;
    const slopeDeg = segmentDistM > 1e-3 ? Math.atan2(Math.abs(dh), segmentDistM) * RAD_TO_DEG : 0;
    cumulativeDistM += segmentDistM;
    if (dh > 0) totalGainM += dh;
    else totalLossM += -dh;
    if (slopeDeg > maxSlopeDeg) maxSlopeDeg = slopeDeg;

    const strip = classifyHabitatStrip(spec, wpPos);
    const transitionedStrip =
      isOptionB && (strip.stripIndex !== prevStripIndex || Math.abs(segDs) >= stripWidthM);
    if (strip.stripStatus === 'window') {
      crossesWindowStrip = true;
      warnings.push({
        waypointIndex: i,
        code: 'window_strip',
        detail: `waypoint crosses O'Neill window strip #${strip.stripIndex} (fly/glider required)`,
      });
    } else if (transitionedStrip) {
      crossesWindowStrip = true;
      warnings.push({
        waypointIndex: i,
        code: 'window_strip',
        detail: `segment transitions across O'Neill window strip from strip #${prevStripIndex} to strip #${strip.stripIndex} (fly/glider required)`,
      });
    }
    if (stepped.clampedBounds) {
      clampedToBounds = true;
      warnings.push({
        waypointIndex: i,
        code: isCylinder ? 'end_cap_boundary' : 'rim_boundary',
        detail: isCylinder
          ? "clamped to O'Neill cylinder end-cap safety margin"
          : 'clamped to ring rim-wall safety margin',
      });
    }
    if (slopeDeg > VERY_STEEP_SLOPE_DEG) {
      warnings.push({
        waypointIndex: i,
        code: 'very_steep',
        detail: `cliff-grade slope (${slopeDeg.toFixed(1)}°) exceeds walking & flycycle climb`,
      });
    } else if (slopeDeg > WALKABLE_SLOPE_DEG) {
      warnings.push({
        waypointIndex: i,
        code: 'steep_slope',
        detail: `steep slope (${slopeDeg.toFixed(1)}°) exceeds 42° walk limit`,
      });
    }

    waypoints.push({
      index: i,
      pos: wpPos,
      cumulativeDistM: Math.round(cumulativeDistM * 10) / 10,
      segmentDistM: Math.round(segmentDistM * 10) / 10,
      segmentSlopeDeg: Math.round(slopeDeg * 10) / 10,
      elevDeltaM: Math.round(dh * 10) / 10,
      stripStatus: strip.stripStatus,
    });

    prevH = h;
    prevPos = wpPos;
    prevStripIndex = strip.stripIndex;
  }

  if (
    avoidWindowStrips &&
    isOptionB &&
    startStrip.stripStatus === 'land' &&
    Math.abs(targetStripOffset) >= 2
  ) {
    crossesWindowStrip = true;
    warnings.push({
      waypointIndex: steps,
      code: 'window_strip',
      detail: `target lies across an O'Neill window strip from land strip #${originStripIndex}; ground detour clamped to origin strip (fly/glider required to cross)`,
    });
  }

  const directBearingDeg = normDeg(Math.atan2(duTotal, dsTotal) * RAD_TO_DEG);
  let recommendedMode: PlannedRoute['recommendedMode'] = 'walk';
  if (crossesWindowStrip || maxSlopeDeg > VERY_STEEP_SLOPE_DEG) {
    recommendedMode = 'fly';
  } else if (maxSlopeDeg > WALKABLE_SLOPE_DEG || cumulativeDistM > 1_200) {
    recommendedMode = 'flycycle';
  }

  return {
    totalDistanceM: Math.round(cumulativeDistM * 10) / 10,
    directBearingDeg: Math.round(directBearingDeg * 10) / 10,
    totalElevationGainM: Math.round(totalGainM * 10) / 10,
    totalElevationLossM: Math.round(totalLossM * 10) / 10,
    maxSlopeDeg: Math.round(maxSlopeDeg * 10) / 10,
    recommendedMode,
    clampedToBounds,
    reroutedAroundWindowStrip,
    detouredWaypointCount,
    waypoints,
    warnings,
  };
}
