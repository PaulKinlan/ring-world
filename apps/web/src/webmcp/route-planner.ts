// Deterministic pure-CPU wrap-safe waypoint & slope/boundary/window-strip route planner
// for WebMCP v2 (`arcward_plan_route`, parity with Remote MCP v2 `#2508`).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { heightAt } from '@arcward/worldgen';
import { classifyWebMcpHabitatStrip, describeWebMcpHabitat } from './habitat.ts';
import type { SyncedShadowWorld } from './shadow-world.ts';
import type { WebMcpPlanRouteResponse, WebMcpRouteWarning, WebMcpRouteWaypoint } from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const WALKABLE_SLOPE_DEG = 42;
const VERY_STEEP_SLOPE_DEG = 60;
const RIM_MARGIN_M = 200;
const MAX_ROUTE_DIST_M = 10_000;
const MIN_ROUTE_STEPS = 4;
const MAX_ROUTE_STEPS = 24;

export type WebMcpPlanRouteTarget =
  | { readonly kind: 'pos'; readonly pos: RingPos }
  | { readonly kind: 'bearing'; readonly bearingDeg: number; readonly distM: number };

function round1(v: number): number {
  return Number.isFinite(v) ? Math.round(v * 10) / 10 : 0;
}

function normDeg(deg: number): number {
  const m = deg % 360;
  return m < 0 ? m + 360 : m;
}

function wrapStepPos(
  origin: Readonly<RingPos>,
  ds: number,
  du: number,
  circumferenceM: number,
  widthM: number,
): { readonly pos: RingPos; readonly clampedBounds: boolean } {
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

function safeSampleH(synced: SyncedShadowWorld, pos: Readonly<RingPos>): number {
  try {
    const h = heightAt(synced.ctx, pos.ts0, pos.s, pos.u);
    if (Number.isFinite(h)) return h;
  } catch {
    // Fall back to ground provider.
  }
  try {
    const h = synced.ground.heightAt(pos.ts0, pos.s, pos.u);
    if (Number.isFinite(h)) return h;
  } catch {
    // Keep 0 fallback.
  }
  return 0;
}

/**
 * Computes a deterministic pure-CPU waypoint-by-waypoint route over `@arcward/worldgen` with
 * wrap-safe coordinates, elevation profile, slope warnings, rim/end-cap boundary clamps,
 * O'Neill window-strip warnings, and recommended locomotion mode.
 */
export function planWebMcpRoute(
  synced: SyncedShadowWorld,
  target: WebMcpPlanRouteTarget,
  stepsRequested = 12,
): WebMcpPlanRouteResponse {
  const spec = synced.spec;
  const C = spec.circumferenceM;
  const origin = synced.world.view.pos;
  const isCylinder = spec.ends === 'caps';

  let dsTotal: number;
  let duTotal: number;
  if (target.kind === 'bearing') {
    const rad = target.bearingDeg * DEG_TO_RAD;
    const dist = Math.max(1, Math.min(MAX_ROUTE_DIST_M, target.distM));
    dsTotal = Math.cos(rad) * dist;
    duTotal = Math.sin(rad) * dist;
  } else {
    dsTotal = deltaPosS(origin, target.pos, C);
    duTotal = target.pos.u - origin.u;
    const rawDist = Math.hypot(dsTotal, duTotal);
    if (rawDist > MAX_ROUTE_DIST_M) {
      const scale = MAX_ROUTE_DIST_M / rawDist;
      dsTotal *= scale;
      duTotal *= scale;
    }
  }

  const steps = Math.max(
    MIN_ROUTE_STEPS,
    Math.min(MAX_ROUTE_STEPS, Math.floor(Number.isFinite(stepsRequested) ? stepsRequested : 12)),
  );
  const waypoints: WebMcpRouteWaypoint[] = [];
  const warnings: WebMcpRouteWarning[] = [];

  let prevH = safeSampleH(synced, origin);
  let prevPos: RingPos = { ts0: origin.ts0, s: origin.s, u: origin.u, h: prevH };
  let cumulativeDistM = 0;
  let totalGainM = 0;
  let totalLossM = 0;
  let maxSlopeDeg = 0;
  let clampedToBounds = false;
  let crossesWindowStrip = false;

  const startStrip = classifyWebMcpHabitatStrip(spec, prevPos);
  waypoints.push({
    index: 0,
    pos: { ts0: prevPos.ts0, s: prevPos.s, u: prevPos.u, h: round1(prevH) },
    cumulativeDistM: 0,
    segmentDistM: 0,
    segmentSlopeDeg: 0,
    elevDeltaM: 0,
    stripStatus: startStrip.stripStatus,
  });

  for (let i = 1; i <= steps; i++) {
    const frac = i / steps;
    const stepped = wrapStepPos(origin, dsTotal * frac, duTotal * frac, C, spec.widthM);
    const h = safeSampleH(synced, stepped.pos);
    const wpPos: RingPos = {
      ts0: stepped.pos.ts0,
      s: stepped.pos.s,
      u: stepped.pos.u,
      h: round1(h),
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

    const strip = classifyWebMcpHabitatStrip(spec, wpPos);
    if (strip.stripStatus === 'window') {
      crossesWindowStrip = true;
      warnings.push({
        waypointIndex: i,
        code: 'window_strip',
        detail: `waypoint crosses O'Neill window strip #${strip.stripIndex} (fly/glider required)`,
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
      cumulativeDistM: round1(cumulativeDistM),
      segmentDistM: round1(segmentDistM),
      segmentSlopeDeg: round1(slopeDeg),
      elevDeltaM: round1(dh),
      stripStatus: strip.stripStatus,
    });

    prevH = h;
    prevPos = wpPos;
  }

  const directBearingDeg = normDeg(Math.atan2(duTotal, dsTotal) * RAD_TO_DEG);
  let recommendedMode: WebMcpPlanRouteResponse['recommendedMode'] = 'walk';
  if (crossesWindowStrip || maxSlopeDeg > VERY_STEEP_SLOPE_DEG) {
    recommendedMode = 'fly';
  } else if (maxSlopeDeg > WALKABLE_SLOPE_DEG || cumulativeDistM > 1_200) {
    recommendedMode = 'flycycle';
  }

  return {
    totalDistanceM: round1(cumulativeDistM),
    directBearingDeg: round1(directBearingDeg),
    totalElevationGainM: round1(totalGainM),
    totalElevationLossM: round1(totalLossM),
    maxSlopeDeg: round1(maxSlopeDeg),
    recommendedMode,
    clampedToBounds,
    habitat: describeWebMcpHabitat(spec, prevPos),
    waypoints,
    warnings,
  };
}
