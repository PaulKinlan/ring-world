// Deterministic pure-CPU wrap-safe waypoint & slope/boundary/window-strip route planner
// for WebMCP v2 (`arcward_plan_route`, parity with Remote MCP v2 `#2508`).
import { deltaPosS, floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import { heightAt } from '@arcward/worldgen';
import { classifyWebMcpHabitatStrip, describeWebMcpHabitat, safeWebMcpAbsS } from './habitat.ts';
import type { SyncedShadowWorld } from './shadow-world.ts';
import type { WebMcpPlanRouteResponse, WebMcpRouteWarning, WebMcpRouteWaypoint } from './types.ts';

const RAD_TO_DEG = 180 / Math.PI;
const DEG_TO_RAD = Math.PI / 180;
const WALKABLE_SLOPE_DEG = 42;
const VERY_STEEP_SLOPE_DEG = 60;
const RIM_MARGIN_M = 200;
const LAND_STRIP_INSET_M = 25;
const MAX_ROUTE_DIST_M = 10_000;
const MIN_ROUTE_STEPS = 4;
const MAX_ROUTE_STEPS = 24;

export interface PlanWebMcpRouteOptions {
  /** When true on Option B O'Neill cylinders, reroute ground waypoints off window strips onto the nearest land-strip edge. */
  readonly avoidWindowStrips?: boolean;
}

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

function circularDistanceM(a: number, b: number, circumferenceM: number): number {
  const diff = Math.abs(floorMod(a, circumferenceM) - floorMod(b, circumferenceM));
  return Math.min(diff, circumferenceM - diff);
}

function snapOffWindowStrip(
  pos: Readonly<RingPos>,
  circumferenceM: number,
  stripIndex: number,
  windowPairCount: number,
  preferredLandStripIndex?: number,
): RingPos {
  const stripCount = windowPairCount * 2;
  if (stripCount <= 0 || !Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return { ...pos };
  }
  const stripLenM = circumferenceM / stripCount;
  const insetM = Math.min(LAND_STRIP_INSET_M, stripLenM * 0.25);
  const absS = safeWebMcpAbsS(pos, circumferenceM);
  let snappedAbsS: number;
  if (preferredLandStripIndex !== undefined) {
    const prefStartEdgeM = floorMod(preferredLandStripIndex * stripLenM + insetM, circumferenceM);
    const prefEndEdgeM = floorMod(
      (preferredLandStripIndex + 1) * stripLenM - insetM,
      circumferenceM,
    );
    snappedAbsS =
      circularDistanceM(absS, prefStartEdgeM, circumferenceM) <=
      circularDistanceM(absS, prefEndEdgeM, circumferenceM)
        ? prefStartEdgeM
        : prefEndEdgeM;
  } else {
    const startM = stripIndex * stripLenM;
    const endM = (stripIndex + 1) * stripLenM;
    const distToPrevLand = absS - startM;
    const distToNextLand = endM - absS;
    snappedAbsS = floorMod(
      distToPrevLand <= distToNextLand ? startM - insetM : endM + insetM,
      circumferenceM,
    );
  }
  const ts0 = Math.floor(snappedAbsS / TILE_BASE_M);
  const s = snappedAbsS - ts0 * TILE_BASE_M;
  return { ts0, s, u: pos.u, h: pos.h };
}

/**
 * Computes a deterministic pure-CPU waypoint-by-waypoint route over `@arcward/worldgen` with
 * wrap-safe coordinates, elevation profile (`minHeightM`/`maxHeightM`), slope warnings,
 * rim/end-cap boundary clamps, O'Neill window-strip flagging/ground detour, and recommended mode.
 */
export function planWebMcpRoute(
  synced: SyncedShadowWorld,
  target: WebMcpPlanRouteTarget,
  stepsRequested = 12,
  opts: PlanWebMcpRouteOptions = {},
): WebMcpPlanRouteResponse {
  const spec = synced.spec;
  const C = spec.circumferenceM;
  const origin = synced.world.view.pos;
  const isCylinder = spec.ends === 'caps';
  const avoidWindowStrips = Boolean(opts.avoidWindowStrips);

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
  let minHeightM = prevH;
  let maxHeightM = prevH;
  let cumulativeDistM = 0;
  let totalGainM = 0;
  let totalLossM = 0;
  let maxSlopeDeg = 0;
  let clampedToBounds = false;
  let crossesWindowStrip = false;
  let reroutedAroundWindowStrip = false;

  const startStrip = classifyWebMcpHabitatStrip(spec, prevPos);
  const preferredLandStripIndex =
    startStrip.stripStatus === 'land' ? startStrip.stripIndex : undefined;
  let prevStripIndex = startStrip.stripIndex;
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
    let candidatePos = stepped.pos;
    let strip = classifyWebMcpHabitatStrip(spec, candidatePos);
    let emittedWindowWarning = false;

    const crossedOffPreferredLand =
      avoidWindowStrips &&
      preferredLandStripIndex !== undefined &&
      isCylinder &&
      strip.windowPairCount >= 1 &&
      strip.stripIndex !== preferredLandStripIndex;

    if (strip.stripStatus === 'window' || crossedOffPreferredLand) {
      if (avoidWindowStrips) {
        reroutedAroundWindowStrip = true;
        const originalStatus = strip.stripStatus;
        const originalIndex = strip.stripIndex;
        candidatePos = snapOffWindowStrip(
          candidatePos,
          C,
          strip.stripIndex,
          strip.windowPairCount,
          preferredLandStripIndex,
        );
        strip = classifyWebMcpHabitatStrip(spec, candidatePos);
        emittedWindowWarning = true;
        warnings.push({
          waypointIndex: i,
          code: 'window_strip',
          detail:
            originalStatus === 'window'
              ? `detoured ground waypoint off O'Neill window strip #${originalIndex} onto adjacent land strip`
              : `detoured ground waypoint before O'Neill window strip to remain on land strip #${preferredLandStripIndex}`,
        });
      } else {
        crossesWindowStrip = true;
        emittedWindowWarning = true;
        warnings.push({
          waypointIndex: i,
          code: 'window_strip',
          detail: `waypoint crosses O'Neill window strip #${strip.stripIndex} (fly/glider required)`,
        });
      }
    }

    if (
      !emittedWindowWarning &&
      isCylinder &&
      strip.windowPairCount >= 1 &&
      strip.stripIndex !== prevStripIndex
    ) {
      crossesWindowStrip = true;
      warnings.push({
        waypointIndex: i,
        code: 'window_strip',
        detail: `waypoint crosses O'Neill window strip between strip #${prevStripIndex} and #${strip.stripIndex} (fly/glider required)`,
      });
    }

    const h = safeSampleH(synced, candidatePos);
    if (h < minHeightM) minHeightM = h;
    if (h > maxHeightM) maxHeightM = h;
    const wpPos: RingPos = {
      ts0: candidatePos.ts0,
      s: candidatePos.s,
      u: candidatePos.u,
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
    prevStripIndex = strip.stripIndex;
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
    minHeightM: round1(minHeightM),
    maxHeightM: round1(maxHeightM),
    totalElevationGainM: round1(totalGainM),
    totalElevationLossM: round1(totalLossM),
    maxSlopeDeg: round1(maxSlopeDeg),
    recommendedMode,
    clampedToBounds,
    reroutedAroundWindowStrip,
    habitat: describeWebMcpHabitat(spec, prevPos),
    waypoints,
    warnings,
  };
}
