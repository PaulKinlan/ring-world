// Deterministic offline candidate scanner and pinned replay fixtures for the M4 water-house
// solo repair site (docs/tasks/water-house-site.md, #6497).
// Pure arithmetic + @arcward/detmath + @arcward/ringspec only (zero upper-layer imports).
import {
  absS,
  type Condition,
  deltaPosS,
  floorMod,
  fromAbsS,
  type LightKind,
  type RingClass,
  type RingFaultKind,
  type RingPos,
  type RingSpec,
  type Water,
} from '@arcward/core';
import { datan2, dcos, dhypot, dsin, dsqrt } from '@arcward/detmath';
import { ringSpecFromName, sectorOffsetAt } from '@arcward/ringspec';
import { type NearbyCaveEntrance, queryNearbyCaveEntrances } from '../caves/entrances.ts';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import { type RingContext, ringContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { raycastGround } from '../terrain/raycast.ts';
import { isTransitRingPosInOneillOptionBWindow } from '../transit/option-b.ts';
import { createWater } from '../water/water-at.ts';
import { describeRingFaults } from './faults.ts';
import { sampleSurfaceSlope, verifyFaultSiteReachable } from './reachability.ts';
import type { RingFaultDetail, RingFaultScale } from './types.ts';

const PI = Math.PI;
const DEG_TO_RAD = PI / 180;
const RAD_TO_DEG = 180 / PI;
const SLOPE_SAMPLE_M = 4;

/** Maximum terrain slope allowed across the 24 m x 24 m water-house foundation pad. */
export const WATER_HOUSE_MAX_PAD_SLOPE = 0.35;
/** Maximum terrain slope allowed along any walkable approach route (well below sim's 1.0 cap). */
export const WATER_HOUSE_MAX_ROUTE_SLOPE = 0.45;
/** Minimum elevation above sea level (metres) for foundation and approach terrain. */
export const WATER_HOUSE_MIN_WATER_CLEARANCE_M = 2.0;
/** Minimum horizontal clearance (metres) outside any sinkhole/cave collar along pad or route. */
export const WATER_HOUSE_MIN_CAVE_CLEARANCE_M = 36.0;
/** Radial sample distances (metres) around site centre for foundation slope and water checks. */
export const WATER_HOUSE_PAD_RADII_M = [6, 12] as const;
/** Default overlook approach distance (metres) from ridge start to repair site centre. */
export const WATER_HOUSE_APPROACH_DIST_M = 900;
/** Step interval (metres) along an approach path for slope, water, window, and cave checks. */
export const WATER_HOUSE_STEP_M = 10;
/** Explorer eye height (metres) used for ridge-to-tower sightline raycasts. */
export const WATER_HOUSE_EYE_HEIGHT_M = 1.7;
/** Target height (metres above pad) of the split tower crown for sightline verification. */
export const WATER_HOUSE_TOWER_CROWN_M = 12.0;
/** Visual aim target height (metres above pad) for initial camera pitch at 900 m. */
export const WATER_HOUSE_TOWER_AIM_M = 8.0;
/** Default ring time fraction (`?t=`) for crisp daylight/silhouette contrast on the primary site. */
export const WATER_HOUSE_DAY_FRACTION_T = 0.35;

/** Pronounceable sector name for `sill-weir` (`i=66, j=-1`) verified against `@arcward/address`. */
export const WATER_HOUSE_PRIMARY_SECTOR_NAME = 'fon-bol';
/** Playable `/r/` replay URL placing the player on the primary 900 m ridge looking at `ls-8`. */
export const WATER_HOUSE_PRIMARY_REPLAY_PATH =
  '/r/sill-weir/fon-bol/22.745,-29.768?t=0.35&look=180,-0.6&alt=1.7&class=small&terrainVersion=2';

export type WaterHouseRejectReason =
  | 'pristine-ring'
  | 'unsupported-kind'
  | 'not-solo-scale'
  | 'unreachable-site'
  | 'window-excluded'
  | 'submerged-or-wet'
  | 'buried-or-elevated'
  | 'foundation-slope-exceeded'
  | 'no-clear-approach'
  | 'steep-route-slope'
  | 'cave-collision-hazard'
  | 'sightline-occluded';

/** Local right-handed surface frame `(tangentS, tangentU, normal)` and pad safety stats. */
export interface FootprintBasis {
  readonly normal: readonly [number, number, number];
  readonly tangentS: readonly [number, number, number];
  readonly tangentU: readonly [number, number, number];
  readonly centerH: number;
  readonly centerSlope: number;
  readonly maxPadSlope: number;
  readonly padReliefM: number;
  readonly minGroundH: number;
  readonly wetSampleCount: number;
}

/** One verified walkable approach from an overlook/ridge/basin start to the repair site. */
export interface WaterHouseApproach {
  readonly id: string;
  readonly label: string;
  readonly bearingDeg: number;
  readonly startOffsetM: number;
  readonly startPos: RingPos;
  readonly startH: number;
  readonly lookYawDeg: number;
  readonly lookPitchDeg: number;
  readonly minRouteH: number;
  readonly maxRouteH: number;
  readonly channelDipM: number;
  readonly maxRouteSlope: number;
  readonly minCaveClearanceM: number;
  readonly losClearAtStart: boolean;
  readonly losClearAtMid: boolean;
  readonly losClearAtClose: boolean;
}

/** Rejected bearing diagnostic recorded during site approach scanning. */
export interface WaterHouseBearingRejection {
  readonly bearingDeg: number;
  readonly reasons: readonly WaterHouseRejectReason[];
  readonly maxRouteSlope: number;
  readonly minCaveClearanceM: number;
}

/** Evaluation result for one generated fault candidate. */
export interface WaterHouseCandidateEvaluation {
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly condition: Condition;
  readonly lightKind: LightKind;
  readonly faultDetail: RingFaultDetail;
  readonly accepted: boolean;
  readonly reasons: readonly WaterHouseRejectReason[];
  readonly footprint: FootprintBasis | null;
  readonly primaryApproach: WaterHouseApproach | null;
  readonly alternateApproaches: readonly WaterHouseApproach[];
  readonly rejectedBearings: readonly WaterHouseBearingRejection[];
  readonly score: number;
}

/** Seed entry in the bounded offline candidate scan. */
export interface WaterHouseSeedInput {
  readonly label: string;
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly light?: LightKind;
  readonly condition?: Condition;
  readonly ends?: 'rim' | 'caps';
  readonly bands?: number;
  readonly generator?: 'oneill-banded-v1';
}

/** Ring-level evaluation result including rejected rings (`pristine`, `orbital`, etc.). */
export interface WaterHouseRingScan {
  readonly input: WaterHouseSeedInput;
  readonly spec: RingSpec;
  readonly acceptedCount: number;
  readonly ringRejectReasons: readonly WaterHouseRejectReason[];
  readonly evaluations: readonly WaterHouseCandidateEvaluation[];
}

/** Full offline scan summary across the bounded fixed seed set. */
export interface WaterHouseScanResult {
  readonly rings: readonly WaterHouseRingScan[];
  readonly accepted: readonly WaterHouseCandidateEvaluation[];
  readonly selected: WaterHouseCandidateEvaluation | null;
}

/** Complete published fixture entry for the primary water-house site. */
export interface WaterHouseFixtureEntry {
  readonly ring: string;
  readonly ringClass: RingClass;
  readonly terrainVersion: 1 | 2;
  readonly condition: Condition;
  readonly lightKind: LightKind;
  readonly faultId: string;
  readonly faultKind: RingFaultKind;
  readonly scale: RingFaultScale;
  readonly workNeeded: number;
  readonly segmentIndex: number | null;
  readonly sitePos: RingPos;
  readonly sectorI: number;
  readonly sectorJ: number;
  readonly sectorName: string;
  readonly sectorXKm: number;
  readonly sectorYKm: number;
  readonly footprint: FootprintBasis;
  readonly primaryApproach: WaterHouseApproach;
  readonly alternateApproaches: readonly [WaterHouseApproach, WaterHouseApproach];
  readonly dayFractionT: number;
  readonly replayPath: string;
}

/**
 * Bounded fixed seed set scanned offline to select the primary solo repair site while
 * explicitly exercising pristine, unsupported orbital, buried, steep, and dry-surface cases.
 */
export const WATER_HOUSE_FIXED_SEED_SET: readonly WaterHouseSeedInput[] = Object.freeze([
  {
    label: 'pristine-control',
    ring: 'amber-hollow',
    ringClass: 'small',
    terrainVersion: 2,
    condition: 'pristine',
  },
  { label: 'orbital-unsupported', ring: 'amber-hollow', ringClass: 'small', terrainVersion: 2 },
  {
    label: 'basne-gen-artificial',
    ring: 'basne-gen',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  {
    label: 'ash-weir-artificial',
    ring: 'ash-weir',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  {
    label: 'clear-runnel-artificial',
    ring: 'clear-runnel',
    ringClass: 'small',
    terrainVersion: 2,
    light: 'artificial',
  },
  { label: 'ridge-flume-natural', ring: 'ridge-flume', ringClass: 'small', terrainVersion: 2 },
  { label: 'sill-weir-natural', ring: 'sill-weir', ringClass: 'small', terrainVersion: 2 },
  { label: 'copper-flume-natural', ring: 'copper-flume', ringClass: 'small', terrainVersion: 2 },
]);

function isExcludedWindowPos(ctx: RingContext, pos: RingPos): boolean {
  if (isCavePosInOneillWindow(ctx.spec, pos.ts0, pos.s)) return true;
  return isTransitRingPosInOneillOptionBWindow(ctx.spec, pos);
}

function normalizeVec3(x: number, y: number, z: number): readonly [number, number, number] {
  const len = dsqrt(x * x + y * y + z * z);
  if (!(len > 1e-12) || !Number.isFinite(len)) return [0, 0, 1];
  return [x / len, y / len, z / len];
}

function addReason(reasons: WaterHouseRejectReason[], reason: WaterHouseRejectReason): void {
  if (!reasons.includes(reason)) reasons.push(reason);
}

function bearingDistanceDeg(a: number, b: number): number {
  const diff = Math.abs(floorMod(a - b + 180, 360) - 180);
  return diff;
}

/**
 * Builds the `RingSpec` for a `WaterHouseSeedInput` without altering bare startup or golden presets.
 */
export function buildWaterHouseSpec(input: WaterHouseSeedInput): RingSpec {
  const overrides = {
    ringClass: input.ringClass,
    ...(input.light !== undefined ? { light: input.light } : {}),
    ...(input.ends !== undefined ? { ends: input.ends } : {}),
    ...(input.bands !== undefined ? { bands: input.bands } : {}),
    ...(input.generator !== undefined ? { generator: input.generator } : {}),
  };
  const base = ringSpecFromName(input.ring, overrides).spec;
  return {
    ...base,
    terrainVersion: input.terrainVersion,
    ...(input.condition !== undefined ? { condition: input.condition } : {}),
  };
}

/**
 * Computes the local surface tangent/normal basis `(tangentS, tangentU, normal)` and checks
 * elevation relief, terrain slope, and water clearance across the 24 m foundation pad.
 */
export function computeFootprintBasis(
  ctx: RingContext,
  pos: RingPos,
  water: Water = createWater(ctx),
): FootprintBasis {
  const circ = ctx.spec.circumferenceM;
  const centerAbsS = absS(pos);
  const centerSurf = sampleSurfaceSlope(ctx, pos.ts0, pos.s, pos.u);

  const pSp = fromAbsS(floorMod(centerAbsS + SLOPE_SAMPLE_M, circ), circ, pos.u, 0);
  const pSm = fromAbsS(floorMod(centerAbsS - SLOPE_SAMPLE_M, circ), circ, pos.u, 0);
  const hSp = heightAt(ctx, pSp.ts0, pSp.s, pSp.u);
  const hSm = heightAt(ctx, pSm.ts0, pSm.s, pSm.u);
  const uMax = ctx.halfWidthM - 1;
  const uP = Math.min(uMax, pos.u + SLOPE_SAMPLE_M);
  const uM = Math.max(-uMax, pos.u - SLOPE_SAMPLE_M);
  const hUp = heightAt(ctx, pos.ts0, pos.s, uP);
  const hUm = heightAt(ctx, pos.ts0, pos.s, uM);

  const dsSpan = 2 * SLOPE_SAMPLE_M;
  const duSpan = Math.max(1e-3, uP - uM);
  const tangentS = normalizeVec3(dsSpan, 0, hSp - hSm);
  const rawTanU = normalizeVec3(0, duSpan, hUp - hUm);
  // Cross product `tangentS x rawTanU` yields upward surface normal, then re-orthogonalize tangentU.
  const normal = normalizeVec3(
    tangentS[1] * rawTanU[2] - tangentS[2] * rawTanU[1],
    tangentS[2] * rawTanU[0] - tangentS[0] * rawTanU[2],
    tangentS[0] * rawTanU[1] - tangentS[1] * rawTanU[0],
  );
  const tangentU = normalizeVec3(
    normal[1] * tangentS[2] - normal[2] * tangentS[1],
    normal[2] * tangentS[0] - normal[0] * tangentS[2],
    normal[0] * tangentS[1] - normal[1] * tangentS[0],
  );

  let maxPadSlope = centerSurf.slope;
  let minGroundH = centerSurf.h;
  let maxGroundH = centerSurf.h;
  let wetSampleCount = water.waterAt(pos.ts0, pos.s, pos.u).kind === 'none' ? 0 : 1;

  for (let rIdx = 0; rIdx < WATER_HOUSE_PAD_RADII_M.length; rIdx++) {
    const r = WATER_HOUSE_PAD_RADII_M[rIdx] ?? 12;
    for (let dir = 0; dir < 8; dir++) {
      const ang = (dir * PI) / 4;
      const sampleAbsS = floorMod(centerAbsS + dcos(ang) * r, circ);
      const sampleU = pos.u + dsin(ang) * r;
      if (Math.abs(sampleU) >= ctx.halfWidthM - 1) {
        maxPadSlope = Number.POSITIVE_INFINITY;
        continue;
      }
      const qp = fromAbsS(sampleAbsS, circ, sampleU, 0);
      const qs = sampleSurfaceSlope(ctx, qp.ts0, qp.s, qp.u);
      const qw = water.waterAt(qp.ts0, qp.s, qp.u);
      if (qw.kind !== 'none') wetSampleCount += 1;
      if (qs.slope > maxPadSlope) maxPadSlope = qs.slope;
      if (qs.h < minGroundH) minGroundH = qs.h;
      if (qs.h > maxGroundH) maxGroundH = qs.h;
    }
  }

  return {
    normal,
    tangentS,
    tangentU,
    centerH: centerSurf.h,
    centerSlope: centerSurf.slope,
    maxPadSlope,
    padReliefM: maxGroundH - minGroundH,
    minGroundH,
    wetSampleCount,
  };
}

function minCaveCollarClearanceM(
  pos: RingPos,
  circ: number,
  caves: readonly NearbyCaveEntrance[],
): number {
  let minClear = Number.POSITIVE_INFINITY;
  for (let i = 0; i < caves.length; i++) {
    const c = caves[i];
    if (!c) continue;
    const ds = deltaPosS(pos, c.entrance.pos, circ);
    const du = pos.u - c.entrance.pos.u;
    const clear = dhypot(ds, du) - c.entrance.radiusM;
    if (clear < minClear) minClear = clear;
  }
  return minClear;
}

function hasClearSightline(
  ctx: RingContext,
  startPos: RingPos,
  startGroundH: number,
  siteAbsS: number,
  siteU: number,
  siteGroundH: number,
  bearingCos: number,
  bearingSin: number,
  distM: number,
): boolean {
  if (distM <= 18) return true;
  const eyePos: RingPos = {
    ts0: startPos.ts0,
    s: startPos.s,
    u: startPos.u,
    h: startGroundH + WATER_HOUSE_EYE_HEIGHT_M,
  };
  const dsTo = -bearingCos * distM;
  const duTo = -bearingSin * distM;
  const dhTo = siteGroundH + WATER_HOUSE_TOWER_CROWN_M - eyePos.h;
  const len3 = dhypot(dhypot(dsTo, duTo), dhTo);
  if (!(len3 > 10)) return true;
  const hit = raycastGround(ctx, eyePos, [dsTo / len3, duTo / len3, dhTo / len3], len3 - 8);
  if (!hit.hit) return true;
  // Ignore trivial hits very close to the tower plinth itself.
  const hitAbsS = absS(hit.pos);
  const circ = ctx.spec.circumferenceM;
  let remS = hitAbsS - siteAbsS;
  if (remS > circ * 0.5) remS -= circ;
  if (remS < -circ * 0.5) remS += circ;
  return dhypot(remS, hit.pos.u - siteU) <= 10;
}

/**
 * Evaluates one radial approach route (`bearingDeg` from `sitePos`, starting `distanceM` away)
 * for walkability, water clearance, cave collision risk, Option B window safety, and LOS.
 */
export function evaluateWaterHouseApproach(
  ctx: RingContext,
  water: Water,
  sitePos: RingPos,
  siteGroundH: number,
  caves: readonly NearbyCaveEntrance[],
  bearingDeg: number,
  distanceM: number,
  id: string,
  label: string,
): {
  readonly ok: boolean;
  readonly reasons: readonly WaterHouseRejectReason[];
  readonly maxRouteSlope: number;
  readonly minCaveClearanceM: number;
  readonly approach: WaterHouseApproach | null;
} {
  const circ = ctx.spec.circumferenceM;
  const centerAbsS = absS(sitePos);
  const ang = bearingDeg * DEG_TO_RAD;
  const cs = dcos(ang);
  const sn = dsin(ang);

  const reasons: WaterHouseRejectReason[] = [];
  let maxRouteSlope = 0;
  let minCaveClearanceM = Number.POSITIVE_INFINITY;
  let minRouteH = Number.POSITIVE_INFINITY;
  let maxRouteH = Number.NEGATIVE_INFINITY;
  let startH = siteGroundH;
  let startPos = sitePos;

  const stepCount = Math.max(1, Math.ceil(distanceM / WATER_HOUSE_STEP_M));
  for (let k = 0; k <= stepCount; k++) {
    const dist = (distanceM * (stepCount - k)) / stepCount;
    const wAbsS = floorMod(centerAbsS + cs * dist, circ);
    const wU = sitePos.u + sn * dist;
    if (Math.abs(wU) >= ctx.halfWidthM * 0.94) {
      addReason(reasons, 'unreachable-site');
      continue;
    }
    const wp = fromAbsS(wAbsS, circ, wU, 0);
    if (isExcludedWindowPos(ctx, wp)) {
      addReason(reasons, 'window-excluded');
    }
    const ws = sampleSurfaceSlope(ctx, wp.ts0, wp.s, wp.u);
    const ww = water.waterAt(wp.ts0, wp.s, wp.u);
    if (
      !Number.isFinite(ws.h) ||
      ww.kind !== 'none' ||
      ws.h < SEA_LEVEL_M + WATER_HOUSE_MIN_WATER_CLEARANCE_M
    ) {
      addReason(reasons, 'submerged-or-wet');
    }
    if (!Number.isFinite(ws.slope) || ws.slope > WATER_HOUSE_MAX_ROUTE_SLOPE) {
      addReason(reasons, 'steep-route-slope');
    }
    if (ws.slope > maxRouteSlope) maxRouteSlope = ws.slope;
    if (ws.h < minRouteH) minRouteH = ws.h;
    if (ws.h > maxRouteH) maxRouteH = ws.h;

    const caveClear = minCaveCollarClearanceM(wp, circ, caves);
    if (caveClear < minCaveClearanceM) minCaveClearanceM = caveClear;
    if (caveClear < WATER_HOUSE_MIN_CAVE_CLEARANCE_M) {
      addReason(reasons, 'cave-collision-hazard');
    }

    if (k === 0) {
      startH = ws.h;
      startPos = { ts0: wp.ts0, s: wp.s, u: wp.u, h: ws.h };
    }
  }

  const midDist = Math.min(220, distanceM * 0.4);
  const closeDist = Math.min(50, distanceM * 0.2);
  const midPos = fromAbsS(
    floorMod(centerAbsS + cs * midDist, circ),
    circ,
    sitePos.u + sn * midDist,
    0,
  );
  const closePos = fromAbsS(
    floorMod(centerAbsS + cs * closeDist, circ),
    circ,
    sitePos.u + sn * closeDist,
    0,
  );
  const midH = heightAt(ctx, midPos.ts0, midPos.s, midPos.u);
  const closeH = heightAt(ctx, closePos.ts0, closePos.s, closePos.u);

  const losClearAtStart = reasons.includes('unreachable-site')
    ? false
    : hasClearSightline(
        ctx,
        startPos,
        startH,
        centerAbsS,
        sitePos.u,
        siteGroundH,
        cs,
        sn,
        distanceM,
      );
  const losClearAtMid = hasClearSightline(
    ctx,
    midPos,
    midH,
    centerAbsS,
    sitePos.u,
    siteGroundH,
    cs,
    sn,
    midDist,
  );
  const losClearAtClose = hasClearSightline(
    ctx,
    closePos,
    closeH,
    centerAbsS,
    sitePos.u,
    siteGroundH,
    cs,
    sn,
    closeDist,
  );

  if (!losClearAtStart || !losClearAtMid || !losClearAtClose) {
    addReason(reasons, 'sightline-occluded');
  }

  if (reasons.length > 0) {
    return { ok: false, reasons, maxRouteSlope, minCaveClearanceM, approach: null };
  }

  const lookYawDeg = floorMod(datan2(-sn, -cs) * RAD_TO_DEG, 360);
  const lookPitchDeg =
    datan2(siteGroundH + WATER_HOUSE_TOWER_AIM_M - (startH + WATER_HOUSE_EYE_HEIGHT_M), distanceM) *
    RAD_TO_DEG;
  const channelDipM = Math.max(0, siteGroundH - minRouteH);

  return {
    ok: true,
    reasons: [],
    maxRouteSlope,
    minCaveClearanceM,
    approach: {
      id,
      label,
      bearingDeg,
      startOffsetM: distanceM,
      startPos,
      startH,
      lookYawDeg,
      lookPitchDeg,
      minRouteH,
      maxRouteH,
      channelDipM,
      maxRouteSlope,
      minCaveClearanceM,
      losClearAtStart,
      losClearAtMid,
      losClearAtClose,
    },
  };
}

function scoreApproachAsPrimary(a: WaterHouseApproach): number {
  // Prefer routes with a ridge start overlooking a lower valley/channel rising uphill to the site.
  const hasRidgeAndChannel = a.startH > a.minRouteH + 10 && a.channelDipM >= 8 ? 120 : 0;
  const uphillSignal = Math.min(40, a.channelDipM * 2);
  return hasRidgeAndChannel + uphillSignal - a.maxRouteSlope * 100;
}

/**
 * Evaluates a single `RingFaultDetail` as a candidate solo water-house repair site.
 */
export function evaluateWaterHouseFault(
  ctx: RingContext,
  detail: RingFaultDetail,
  water: Water = createWater(ctx),
  requiredKind: RingFaultKind | null = 'light-segment',
): WaterHouseCandidateEvaluation {
  const fault = detail.fault;
  const spec = ctx.spec;
  const reasons: WaterHouseRejectReason[] = [];

  if (detail.scale !== 'solo') {
    addReason(reasons, 'not-solo-scale');
  }
  if (requiredKind !== null && fault.kind !== requiredKind) {
    addReason(reasons, 'unsupported-kind');
  }

  const pos = fault.site.pos;
  if (isExcludedWindowPos(ctx, pos)) {
    addReason(reasons, 'window-excluded');
  }

  const reach = verifyFaultSiteReachable(ctx, fault);
  if (!reach.reachable) {
    addReason(reasons, 'unreachable-site');
  }

  const footprint = computeFootprintBasis(ctx, pos, water);
  if (Math.abs(pos.h - footprint.centerH) > 1.5) {
    addReason(reasons, 'buried-or-elevated');
  }
  if (
    footprint.wetSampleCount > 0 ||
    footprint.minGroundH < SEA_LEVEL_M + WATER_HOUSE_MIN_WATER_CLEARANCE_M
  ) {
    addReason(reasons, 'submerged-or-wet');
  }
  if (footprint.maxPadSlope > WATER_HOUSE_MAX_PAD_SLOPE) {
    addReason(reasons, 'foundation-slope-exceeded');
  }

  const caves = queryNearbyCaveEntrances(ctx, pos, WATER_HOUSE_APPROACH_DIST_M + 250);
  const validApproaches: WaterHouseApproach[] = [];
  const rejectedBearings: WaterHouseBearingRejection[] = [];

  for (let dir = 0; dir < 16; dir++) {
    const bearingDeg = dir * 22.5;
    const res = evaluateWaterHouseApproach(
      ctx,
      water,
      pos,
      footprint.centerH,
      caves,
      bearingDeg,
      WATER_HOUSE_APPROACH_DIST_M,
      `dir-${dir}`,
      `Bearing ${bearingDeg}°`,
    );
    if (res.ok && res.approach) {
      validApproaches.push(res.approach);
    } else {
      rejectedBearings.push({
        bearingDeg,
        reasons: res.reasons,
        maxRouteSlope: res.maxRouteSlope,
        minCaveClearanceM: res.minCaveClearanceM,
      });
    }
  }

  if (validApproaches.length < 3) {
    addReason(reasons, 'no-clear-approach');
  }

  if (reasons.length > 0 || validApproaches.length < 3) {
    return {
      ring: spec.name,
      ringClass: spec.ringClass,
      terrainVersion: spec.terrainVersion === 2 ? 2 : 1,
      condition: spec.condition,
      lightKind: spec.light.kind,
      faultDetail: detail,
      accepted: false,
      reasons,
      footprint,
      primaryApproach: null,
      alternateApproaches: [],
      rejectedBearings,
      score: Number.NEGATIVE_INFINITY,
    };
  }

  // Pick primary approach (ridge->channel->uphill priority), then two angularly distinct alternates.
  const ranked = validApproaches
    .slice()
    .sort(
      (a, b) =>
        scoreApproachAsPrimary(b) - scoreApproachAsPrimary(a) || a.bearingDeg - b.bearingDeg,
    );
  const best = ranked[0];
  if (!best) {
    return {
      ring: spec.name,
      ringClass: spec.ringClass,
      terrainVersion: spec.terrainVersion === 2 ? 2 : 1,
      condition: spec.condition,
      lightKind: spec.light.kind,
      faultDetail: detail,
      accepted: false,
      reasons: ['no-clear-approach'],
      footprint,
      primaryApproach: null,
      alternateApproaches: [],
      rejectedBearings,
      score: Number.NEGATIVE_INFINITY,
    };
  }

  const primaryApproach: WaterHouseApproach = {
    ...best,
    id: 'primary',
    label: 'Primary ridge-to-channel approach',
  };

  const alternates: WaterHouseApproach[] = [];
  for (let pass = 0; pass < 2 && alternates.length < 2; pass++) {
    const minSeparationDeg = pass === 0 ? 60 : 20;
    for (let i = 1; i < ranked.length && alternates.length < 2; i++) {
      const cand = ranked[i];
      if (!cand) continue;
      if (alternates.some((a) => a.bearingDeg === cand.bearingDeg)) continue;
      if (bearingDistanceDeg(cand.bearingDeg, primaryApproach.bearingDeg) < minSeparationDeg) {
        continue;
      }
      if (
        alternates.some((a) => bearingDistanceDeg(cand.bearingDeg, a.bearingDeg) < minSeparationDeg)
      ) {
        continue;
      }
      alternates.push({
        ...cand,
        id: `alternate-${alternates.length + 1}`,
        label:
          cand.startH < footprint.centerH - 20
            ? 'Alternate lower-basin uphill climb'
            : 'Alternate high-terrace descent',
      });
    }
  }

  const naturalLightBonus = spec.name === 'sill-weir' || spec.light.kind === 'artificial' ? 20 : 0;
  const score =
    scoreApproachAsPrimary(primaryApproach) +
    naturalLightBonus -
    footprint.maxPadSlope * 80 -
    footprint.padReliefM * 2;

  return {
    ring: spec.name,
    ringClass: spec.ringClass,
    terrainVersion: spec.terrainVersion === 2 ? 2 : 1,
    condition: spec.condition,
    lightKind: spec.light.kind,
    faultDetail: detail,
    accepted: alternates.length === 2,
    reasons: alternates.length === 2 ? [] : ['no-clear-approach'],
    footprint,
    primaryApproach,
    alternateApproaches: alternates,
    rejectedBearings,
    score,
  };
}

/**
 * Scans a bounded fixed seed set offline and returns every evaluated ring/fault and the
 * highest-scoring deterministic primary solo candidate (keeping pristine/unsupported rings empty).
 */
export function scanWaterHouseCandidates(
  seedSet: readonly WaterHouseSeedInput[] = WATER_HOUSE_FIXED_SEED_SET,
): WaterHouseScanResult {
  const rings: WaterHouseRingScan[] = [];
  const accepted: WaterHouseCandidateEvaluation[] = [];

  for (let i = 0; i < seedSet.length; i++) {
    const input = seedSet[i];
    if (!input) continue;
    const spec = buildWaterHouseSpec(input);
    const ctx = ringContext(spec);
    const ringRejectReasons: WaterHouseRejectReason[] = [];

    if (spec.condition === 'pristine') {
      ringRejectReasons.push('pristine-ring');
      rings.push({ input, spec, acceptedCount: 0, ringRejectReasons, evaluations: [] });
      continue;
    }

    const details = describeRingFaults(ctx);
    if (details.every((d) => d.fault.kind !== 'light-segment')) {
      ringRejectReasons.push('unsupported-kind');
      rings.push({ input, spec, acceptedCount: 0, ringRejectReasons, evaluations: [] });
      continue;
    }

    const water = createWater(ctx);
    const evaluations: WaterHouseCandidateEvaluation[] = [];
    let acceptedCount = 0;

    for (let j = 0; j < details.length; j++) {
      const detail = details[j];
      if (detail?.scale !== 'solo') continue;
      const ev = evaluateWaterHouseFault(ctx, detail, water, 'light-segment');
      evaluations.push(ev);
      if (ev.accepted) {
        acceptedCount += 1;
        accepted.push(ev);
      }
    }

    rings.push({ input, spec, acceptedCount, ringRejectReasons, evaluations });
  }

  // Prefer natural (non-overridden) rings when scores are comparable, then highest geometry score.
  let selected: WaterHouseCandidateEvaluation | null = null;
  let bestRank = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < accepted.length; i++) {
    const cand = accepted[i];
    if (!cand) continue;
    const matchingInput = rings.find(
      (r) => r.spec.name === cand.ring && r.acceptedCount > 0,
    )?.input;
    const naturalOverrideBonus = matchingInput?.light === undefined ? 500 : 0;
    const rank = cand.score + naturalOverrideBonus;
    if (rank > bestRank) {
      bestRank = rank;
      selected = cand;
    }
  }

  return { rings, accepted, selected };
}

/**
 * Generates the complete published fixture entry for the primary water-house site
 * (`sill-weir`, `class: 'small'`, `terrainVersion: 2`, fault `ls-8`) directly from worldgen.
 */
export function buildPrimaryWaterHouseFixture(): WaterHouseFixtureEntry {
  const input: WaterHouseSeedInput = {
    label: 'primary-water-house',
    ring: 'sill-weir',
    ringClass: 'small',
    terrainVersion: 2,
  };
  const spec = buildWaterHouseSpec(input);
  const ctx = ringContext(spec);
  const water = createWater(ctx);
  const target = describeRingFaults(ctx).find((d) => d.fault.id === 'ls-8');
  if (!target) {
    throw new Error('Expected fault ls-8 on sill-weir small terrainVersion=2');
  }
  const ev = evaluateWaterHouseFault(ctx, target, water, 'light-segment');
  if (!ev.accepted || !ev.footprint || !ev.primaryApproach || ev.alternateApproaches.length < 2) {
    throw new Error(`Primary water-house candidate ls-8 rejected: ${ev.reasons.join(', ')}`);
  }
  const alt1 = ev.alternateApproaches[0];
  const alt2 = ev.alternateApproaches[1];
  if (!alt1 || !alt2) {
    throw new Error('Expected two alternate approaches for sill-weir ls-8');
  }
  const sec = sectorOffsetAt(spec, ev.primaryApproach.startPos);

  return {
    ring: spec.name,
    ringClass: spec.ringClass,
    terrainVersion: 2,
    condition: spec.condition,
    lightKind: spec.light.kind,
    faultId: target.fault.id,
    faultKind: target.fault.kind,
    scale: target.scale,
    workNeeded: target.fault.workNeeded,
    segmentIndex: target.fault.span.segmentIndex ?? null,
    sitePos: target.fault.site.pos,
    sectorI: sec.i,
    sectorJ: sec.j,
    sectorName: WATER_HOUSE_PRIMARY_SECTOR_NAME,
    sectorXKm: sec.x,
    sectorYKm: sec.y,
    footprint: ev.footprint,
    primaryApproach: ev.primaryApproach,
    alternateApproaches: [alt1, alt2],
    dayFractionT: WATER_HOUSE_DAY_FRACTION_T,
    replayPath: WATER_HOUSE_PRIMARY_REPLAY_PATH,
  };
}
