// Deterministic offline candidate scanner and pinned replay fixtures for the M4 water-house
// solo repair site (docs/tasks/water-house-site.md, #6497).
// Pure arithmetic + @arcward/detmath + @arcward/ringspec only (zero upper-layer imports).
import {
  absS,
  deltaPosS,
  floorMod,
  fromAbsS,
  type RingFaultKind,
  type RingPos,
  type Water,
} from '@arcward/core';
import { datan2, dcos, dhypot, dsin, dsqrt } from '@arcward/detmath';
import { sectorOffsetAt } from '@arcward/ringspec';
import { type NearbyCaveEntrance, queryNearbyCaveEntrances } from '../caves/entrances.ts';
import { isCavePosInOneillWindow } from '../caves/profiles.ts';
import { type RingContext, ringContext, SEA_LEVEL_M } from '../context/ring-context.ts';
import { heightAt } from '../terrain/layers.ts';
import { raycastGround } from '../terrain/raycast.ts';
import { isTransitRingPosInOneillOptionBWindow } from '../transit/option-b.ts';
import { createWater } from '../water/water-at.ts';
import { describeRingFaults } from './faults.ts';
import { sampleSurfaceSlope, verifyFaultSiteReachable } from './reachability.ts';
import type { RingFaultDetail } from './types.ts';
import {
  buildWaterHouseSpec,
  type FootprintBasis,
  WATER_HOUSE_APPROACH_DIST_M,
  WATER_HOUSE_DAY_FRACTION_T,
  WATER_HOUSE_FIXED_SEED_SET,
  WATER_HOUSE_MAX_PAD_SLOPE,
  WATER_HOUSE_MAX_ROUTE_SLOPE,
  WATER_HOUSE_MIN_CAVE_CLEARANCE_M,
  WATER_HOUSE_MIN_WATER_CLEARANCE_M,
  WATER_HOUSE_PRIMARY_REPLAY_PATH,
  WATER_HOUSE_PRIMARY_SECTOR_NAME,
  type WaterHouseApproach,
  type WaterHouseBearingRejection,
  type WaterHouseCandidateEvaluation,
  type WaterHouseFixtureEntry,
  type WaterHouseRejectReason,
  type WaterHouseRingScan,
  type WaterHouseScanResult,
  type WaterHouseSeedInput,
} from './water-house-types.ts';

const PI = Math.PI;
const DEG_TO_RAD = PI / 180;
const RAD_TO_DEG = 180 / PI;
const SLOPE_SAMPLE_M = 4;
const PAD_RADII_M = [6, 12] as const;
const ROUTE_STEP_M = 10;
const EYE_HEIGHT_M = 1.7;
const TOWER_CROWN_M = 12.0;
const TOWER_AIM_M = 8.0;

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
  return Math.abs(floorMod(a - b + 180, 360) - 180);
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

  const tangentS = normalizeVec3(2 * SLOPE_SAMPLE_M, 0, hSp - hSm);
  const rawTanU = normalizeVec3(0, Math.max(1e-3, uP - uM), hUp - hUm);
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

  for (let rIdx = 0; rIdx < PAD_RADII_M.length; rIdx++) {
    const r = PAD_RADII_M[rIdx] ?? 12;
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
      if (water.waterAt(qp.ts0, qp.s, qp.u).kind !== 'none') wetSampleCount += 1;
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
    const clear = dhypot(ds, pos.u - c.entrance.pos.u) - c.entrance.radiusM;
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
    h: startGroundH + EYE_HEIGHT_M,
  };
  const dsTo = -bearingCos * distM;
  const duTo = -bearingSin * distM;
  const dhTo = siteGroundH + TOWER_CROWN_M - eyePos.h;
  const len3 = dhypot(dhypot(dsTo, duTo), dhTo);
  if (!(len3 > 10)) return true;
  const hit = raycastGround(ctx, eyePos, [dsTo / len3, duTo / len3, dhTo / len3], len3 - 8);
  if (!hit.hit) return true;
  const circ = ctx.spec.circumferenceM;
  let remS = absS(hit.pos) - siteAbsS;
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

  const stepCount = Math.max(1, Math.ceil(distanceM / ROUTE_STEP_M));
  for (let k = 0; k <= stepCount; k++) {
    const dist = (distanceM * (stepCount - k)) / stepCount;
    const wAbsS = floorMod(centerAbsS + cs * dist, circ);
    const wU = sitePos.u + sn * dist;
    if (Math.abs(wU) >= ctx.halfWidthM * 0.94) {
      addReason(reasons, 'unreachable-site');
      continue;
    }
    const wp = fromAbsS(wAbsS, circ, wU, 0);
    if (isExcludedWindowPos(ctx, wp)) addReason(reasons, 'window-excluded');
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
      lookYawDeg: floorMod(datan2(-sn, -cs) * RAD_TO_DEG, 360),
      lookPitchDeg:
        datan2(siteGroundH + TOWER_AIM_M - (startH + EYE_HEIGHT_M), distanceM) * RAD_TO_DEG,
      minRouteH,
      maxRouteH,
      channelDipM: Math.max(0, siteGroundH - minRouteH),
      maxRouteSlope,
      minCaveClearanceM,
      losClearAtStart,
      losClearAtMid,
      losClearAtClose,
    },
  };
}

function scoreApproachAsPrimary(a: WaterHouseApproach): number {
  const hasRidgeAndChannel = a.startH > a.minRouteH + 10 && a.channelDipM >= 8 ? 120 : 0;
  return hasRidgeAndChannel + Math.min(40, a.channelDipM * 2) - a.maxRouteSlope * 100;
}

function rejectEvaluation(
  ctx: RingContext,
  detail: RingFaultDetail,
  reasons: readonly WaterHouseRejectReason[],
  footprint: FootprintBasis | null,
  rejectedBearings: readonly WaterHouseBearingRejection[],
): WaterHouseCandidateEvaluation {
  return {
    ring: ctx.spec.name,
    ringClass: ctx.spec.ringClass,
    terrainVersion: ctx.spec.terrainVersion === 2 ? 2 : 1,
    condition: ctx.spec.condition,
    lightKind: ctx.spec.light.kind,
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

  if (detail.scale !== 'solo') addReason(reasons, 'not-solo-scale');
  if (requiredKind !== null && fault.kind !== requiredKind) {
    addReason(reasons, 'unsupported-kind');
  }

  const pos = fault.site.pos;
  if (isExcludedWindowPos(ctx, pos)) addReason(reasons, 'window-excluded');
  if (!verifyFaultSiteReachable(ctx, fault).reachable) addReason(reasons, 'unreachable-site');

  const footprint = computeFootprintBasis(ctx, pos, water);
  if (Math.abs(pos.h - footprint.centerH) > 1.5) addReason(reasons, 'buried-or-elevated');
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

  if (validApproaches.length < 3) addReason(reasons, 'no-clear-approach');
  if (reasons.length > 0 || validApproaches.length < 3) {
    return rejectEvaluation(ctx, detail, reasons, footprint, rejectedBearings);
  }

  const ranked = validApproaches
    .slice()
    .sort(
      (a, b) =>
        scoreApproachAsPrimary(b) - scoreApproachAsPrimary(a) || a.bearingDeg - b.bearingDeg,
    );
  const best = ranked[0];
  if (!best) {
    return rejectEvaluation(ctx, detail, ['no-clear-approach'], footprint, rejectedBearings);
  }

  const primaryApproach: WaterHouseApproach = {
    ...best,
    id: 'primary',
    label: 'Primary ridge-to-channel approach',
  };

  const alternates: WaterHouseApproach[] = [];
  for (let pass = 0; pass < 2 && alternates.length < 2; pass++) {
    const minSep = pass === 0 ? 60 : 20;
    for (let i = 1; i < ranked.length && alternates.length < 2; i++) {
      const cand = ranked[i];
      if (!cand) continue;
      if (alternates.some((a) => a.bearingDeg === cand.bearingDeg)) continue;
      if (bearingDistanceDeg(cand.bearingDeg, primaryApproach.bearingDeg) < minSep) continue;
      if (alternates.some((a) => bearingDistanceDeg(cand.bearingDeg, a.bearingDeg) < minSep)) {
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

  if (alternates.length < 2) {
    return rejectEvaluation(ctx, detail, ['no-clear-approach'], footprint, rejectedBearings);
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
    accepted: true,
    reasons: [],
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

  let selected: WaterHouseCandidateEvaluation | null = null;
  let bestRank = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < accepted.length; i++) {
    const cand = accepted[i];
    if (!cand) continue;
    const matchingInput = rings.find(
      (r) => r.spec.name === cand.ring && r.acceptedCount > 0,
    )?.input;
    const rank = cand.score + (matchingInput?.light === undefined ? 500 : 0);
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
  const spec = buildWaterHouseSpec({
    label: 'primary-water-house',
    ring: 'sill-weir',
    ringClass: 'small',
    terrainVersion: 2,
  });
  const ctx = ringContext(spec);
  const water = createWater(ctx);
  const target = describeRingFaults(ctx).find((d) => d.fault.id === 'ls-8');
  if (!target) throw new Error('Expected fault ls-8 on sill-weir small terrainVersion=2');
  const ev = evaluateWaterHouseFault(ctx, target, water, 'light-segment');
  const alt1 = ev.alternateApproaches[0];
  const alt2 = ev.alternateApproaches[1];
  if (!ev.accepted || !ev.footprint || !ev.primaryApproach || !alt1 || !alt2) {
    throw new Error(`Primary water-house candidate ls-8 rejected: ${ev.reasons.join(', ')}`);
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
