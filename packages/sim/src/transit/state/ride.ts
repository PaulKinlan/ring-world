// Transit ride start, abort, fixed-tick stepping, kinematics telemetry, and completion.
import { absS, deltaPosS, type RingPos } from '@arcward/core';
import { CYLINDER_LIGHT_SOURCES_FLAG } from '@arcward/light';
import { obs } from '@arcward/obs';
import { clampPitch, wrapAngle } from '../../core/look.ts';
import type { World } from '../../core/types.ts';
import { activeSpinRing, copyPos, teleport } from '../../core/world.ts';
import { isFiniteRingPos } from '../../player/capsule.ts';
import {
  computePhysicalCarriageSpeedMps,
  computeTransitDirection,
  effectiveGravityG,
  isWeightlessRegime,
  sampleCompressedRidePoseTs,
  sampleShadowFlickerInto,
} from '../kinematics.ts';
import { snapTransitStopToLandStripInto } from '../option-b.ts';
import { transitSegmentKey } from '../source.ts';
import {
  DISCOVERY_RESCAN_DISTANCE_M,
  type StartTransitRideOptions,
  type StartTransitRideResult,
  TRANSIT_DEFAULT_EYE_HEIGHT_M,
  type TransitRoute,
  type TransitStation,
} from '../types.ts';
import { evalRideStepWasmInto } from '../wasm/index.ts';
import { discoverNearbyStations } from './discovery.ts';
import {
  clearPlayerVelocityOnTransitExit,
  getOrCreateRuntime,
  isValidStationId,
  lookupStation,
  resetRideTelemetry,
  resetTransitFovIfNeeded,
  restoreViewModeIfSaved,
  runtimes,
  safeFindRoute,
  safeNonNeg,
  safeRingGravityG,
  scratchPose,
  scratchStepTelemetry,
  syncRingState,
  type TransitRuntime,
  transitEnabled,
} from './runtime.ts';

const POS_TELEPORT_TOLERANCE_M = 0.25;

function hasUnrepairedBrokenHop(rt: TransitRuntime, route: TransitRoute): boolean {
  for (let i = 0; i < route.hops.length; i++) {
    const hop = route.hops[i];
    if (!hop) continue;
    if (hop.state === 'broken' && !rt.repaired.has(transitSegmentKey(hop.fromId, hop.toId))) {
      return true;
    }
  }
  return false;
}

function hopIsRimExpress(fromSt: TransitStation, toSt: TransitStation, lineId: number): boolean {
  return lineId >= 10 || (fromSt.kind === 'rim-terminal' && toSt.kind === 'rim-terminal');
}

function posMovedExternally(a: RingPos, b: RingPos, circM: number): boolean {
  if (!isFiniteRingPos(a) || !isFiniteRingPos(b)) return true;
  const ds = deltaPosS(a, b, circM);
  const du = a.u - b.u;
  const dh = a.h - b.h;
  if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) return true;
  return (
    Math.abs(ds) > POS_TELEPORT_TOLERANCE_M ||
    Math.abs(du) > POS_TELEPORT_TOLERANCE_M ||
    Math.abs(dh) > POS_TELEPORT_TOLERANCE_M
  );
}

/** Begins a compressed scenic tube or rim-express ride between two transit stations. */
export function startTransitRide(
  world: World,
  fromId: string,
  toId: string,
  opts: StartTransitRideOptions = {},
): StartTransitRideResult {
  if (!transitEnabled(world)) {
    return { ok: false, reason: 'disabled', route: null };
  }
  const ring = world.ring;
  if (!ring || !Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0) {
    return { ok: false, reason: 'no-ring', route: null };
  }

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);

  if (rt.ride.phase === 'riding') {
    return { ok: false, reason: 'already-riding', route: rt.route };
  }
  if (!isValidStationId(fromId) || !isValidStationId(toId) || fromId === toId) {
    return { ok: false, reason: 'same-station', route: null };
  }

  const fromSt = lookupStation(rt, ring, fromId);
  const toSt = lookupStation(rt, ring, toId);
  if (!fromSt || !toSt) {
    return { ok: false, reason: 'unknown-station', route: null };
  }

  const safeOpts: StartTransitRideOptions = opts && typeof opts === 'object' ? opts : {};
  const requireDiscovered = safeOpts.requireDiscovered ?? true;
  if (requireDiscovered && (!rt.discovered.has(fromId) || !rt.discovered.has(toId))) {
    return { ok: false, reason: 'not-discovered', route: null };
  }

  // First try bypassing broken segments if requested; if all hops were repaired locally, allow route.
  const allowBroken = safeOpts.allowBroken ?? true;
  let route = safeFindRoute(rt, ring, fromId, toId, allowBroken);
  if (!route && !allowBroken && rt.repaired.size > 0) {
    const candidate = safeFindRoute(rt, ring, fromId, toId, true);
    if (candidate && !hasUnrepairedBrokenHop(rt, candidate)) {
      route = candidate;
    }
  }
  if (!route) {
    const anyRoute = safeFindRoute(rt, ring, fromId, toId, true);
    if (anyRoute && !allowBroken && hasUnrepairedBrokenHop(rt, anyRoute)) {
      return { ok: false, reason: 'broken-route', route: null };
    }
    return { ok: false, reason: 'no-route', route: null };
  }
  if (!allowBroken && hasUnrepairedBrokenHop(rt, route)) {
    return { ok: false, reason: 'broken-route', route: null };
  }
  if (
    !Array.isArray(route.hops) ||
    !Array.isArray(route.stationIds) ||
    route.hops.length === 0 ||
    !(route.compressedRideS > 0)
  ) {
    return { ok: false, reason: 'no-route', route: null };
  }

  // Materialize all intermediate station endpoints upfront (zero allocations during ticks).
  const stations: TransitStation[] = [];
  for (let i = 0; i < route.stationIds.length; i++) {
    const sid = route.stationIds[i];
    if (!isValidStationId(sid)) return { ok: false, reason: 'unknown-station', route: null };
    const st = lookupStation(rt, ring, sid);
    if (!st) return { ok: false, reason: 'unknown-station', route: null };
    if (!isFiniteRingPos(st.surfacePos) || !isFiniteRingPos(st.vaultPos)) {
      return { ok: false, reason: 'no-route', route: null };
    }
    stations.push(st);
  }
  if (stations.length !== route.hops.length + 1) {
    return { ok: false, reason: 'no-route', route: null };
  }

  let cum = 0;
  const hopEnds: number[] = [];
  for (let i = 0; i < route.hops.length; i++) {
    const h = route.hops[i];
    const dur = h && Number.isFinite(h.durationS) && h.durationS > 0 ? h.durationS : 1;
    cum += dur;
    hopEnds.push(cum);
  }
  if (!Number.isFinite(cum) || cum <= 0) {
    return { ok: false, reason: 'no-route', route: null };
  }

  rt.hopStations.length = 0;
  rt.hopCumEndS.length = 0;
  for (let i = 0; i < stations.length; i++) {
    const st = stations[i];
    if (st) rt.hopStations.push(st);
  }
  for (let i = 0; i < hopEnds.length; i++) {
    rt.hopCumEndS.push(hopEnds[i] ?? cum);
  }

  rt.route = route;
  rt.lockCamera = safeOpts.lockCamera ?? true;
  rt.eyeHeightM =
    safeOpts.eyeHeightM !== undefined && Number.isFinite(safeOpts.eyeHeightM)
      ? safeOpts.eyeHeightM
      : TRANSIT_DEFAULT_EYE_HEIGHT_M;
  rt.reducedMotion = safeOpts.reducedMotion ?? false;

  const firstHop = route.hops[0];
  const firstTarget = stations[1] ?? toSt;
  const rimStart = firstHop ? hopIsRimExpress(fromSt, firstTarget, firstHop.lineId) : false;
  const dir = computeTransitDirection(ring, fromSt.surfacePos, firstTarget.surfacePos);

  const gNom = safeRingGravityG(activeSpinRing(world) ?? ring);
  const r = rt.ride;
  r.phase = 'riding';
  r.fromId = fromId;
  r.toId = toId;
  r.lineId = firstHop?.lineId ?? 0;
  r.hopIndex = 0;
  r.hopCount = route.hops.length;
  r.direction = dir;
  r.isRimExpress = rimStart;
  r.elapsedS = 0;
  r.totalDurationS = cum;
  r.progress = 0;
  r.distanceM = safeNonNeg(route.distanceM);
  r.traveledM = 0;
  r.visualSpeedMps = 0;
  r.physicalSpeedMps = 0;
  r.effectiveG = gNom;
  r.minEffectiveG = gNom;
  r.weightless = false;
  r.altitudeM = fromSt.surfacePos.h + rt.eyeHeightM;
  r.discontinuity = false;

  const startEye: RingPos = {
    ts0: fromSt.surfacePos.ts0,
    s: fromSt.surfacePos.s,
    u: fromSt.surfacePos.u,
    h: fromSt.surfacePos.h,
  };
  snapTransitStopToLandStripInto(ring, startEye, startEye);
  startEye.h += rt.eyeHeightM;
  const initDs = deltaPosS(startEye, firstTarget.surfacePos, ring.circumferenceM);
  const initDu = firstTarget.surfacePos.u - startEye.u;
  const initYaw = initDs === 0 && initDu === 0 ? 0 : wrapAngle(Math.atan2(initDu, initDs));
  const initLook: [number, number] = [initYaw, clampPitch(0)];
  rt.savedViewMode = world.view.mode;
  rt.hasSavedViewMode = true;
  world.view.mode = 'fly';
  resetTransitFovIfNeeded(world);
  clearPlayerVelocityOnTransitExit(world);
  teleport(world, startEye, initLook);
  copyPos(world.view.pos, rt.lastEyePos);
  rt.lastLook.yaw = world.view.yaw;
  rt.lastLook.pitch = world.view.pitch;
  rt.hasLastEye = true;

  obs.event('transit.ride.started', {
    hops: route.hops.length,
    rim: rimStart,
    brokenHops: route.brokenHops,
  });
  return { ok: true, route };
}

/** Cancels an active ride cleanly in place. */
export function abortTransitRide(world: World): boolean {
  const rt = runtimes.get(world);
  if (!rt) return false;
  if (rt.ride.phase !== 'riding') return false;
  restoreViewModeIfSaved(rt, world);
  resetRideTelemetry(rt, safeRingGravityG(activeSpinRing(world) ?? world.ring));
  obs.event('transit.ride.aborted', { reason: 'manual' });
  return true;
}

/**
 * Advances active transit discovery scan & compressed ride progression for one fixed tick.
 * Completely inert (`0.000 ms`, zero allocations) when `?flags=transit` is absent.
 */
export function stepTransit(world: World, dtS: number): void {
  if (!transitEnabled(world) || !world.ring) {
    const existing = runtimes.get(world);
    if (existing) {
      if (existing.lastRing !== world.ring) {
        syncRingState(existing, world);
      } else if (existing.ride.phase === 'riding' || existing.hasSavedViewMode) {
        restoreViewModeIfSaved(existing, world);
        resetRideTelemetry(existing, safeRingGravityG(world.ring));
        obs.event('transit.ride.aborted', { reason: 'disabled' });
      }
    }
    return;
  }
  const ring = world.ring;
  const C = ring.circumferenceM;
  if (!Number.isFinite(C) || C <= 0) {
    const existing = runtimes.get(world);
    if (existing) {
      if (existing.lastRing !== ring) {
        syncRingState(existing, world);
      } else if (existing.ride.phase === 'riding' || existing.hasSavedViewMode) {
        restoreViewModeIfSaved(existing, world);
        resetRideTelemetry(existing, safeRingGravityG(ring));
        obs.event('transit.ride.aborted', { reason: 'invalid-ring' });
      }
    }
    return;
  }

  const rt = getOrCreateRuntime(world);
  syncRingState(rt, world);

  if (rt.ride.phase === 'idle') {
    if (!isFiniteRingPos(world.view.pos)) return;
    const distFromAnchor = rt.hasScanAnchor
      ? Math.hypot(
          deltaPosS(world.view.pos, rt.scanAnchorPos, C),
          world.view.pos.u - rt.scanAnchorPos.u,
          world.view.pos.h - rt.scanAnchorPos.h,
        )
      : Number.POSITIVE_INFINITY;
    if (!rt.hasScanAnchor || !(distFromAnchor < DISCOVERY_RESCAN_DISTANCE_M)) {
      discoverNearbyStations(world);
    }
    return;
  }

  const physRing = activeSpinRing(world) ?? ring;
  const gNom = safeRingGravityG(physRing);

  // Active compressed ride. Abort cleanly if caller explicitly started a path or teleported.
  if (world.path !== null) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.aborted', { reason: 'path' });
    return;
  }
  if (
    rt.hasLastEye &&
    posMovedExternally(world.view.pos, rt.lastEyePos, C) &&
    posMovedExternally(world.view.prev, rt.lastEyePos, C)
  ) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.aborted', { reason: 'teleport' });
    return;
  }

  const route = rt.route;
  if (!route) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    return;
  }

  const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
  const r = rt.ride;
  r.elapsedS = Math.min(r.totalDurationS, r.elapsedS + safeDt);
  const progress = r.totalDurationS > 0 ? Math.min(1, r.elapsedS / r.totalDurationS) : 1;
  r.progress = progress;

  // Locate current hop and completion distance.
  let hopIdx = 0;
  let hopStartS = 0;
  let distBefore = 0;
  for (let i = 0; i < route.hops.length; i++) {
    const endS = rt.hopCumEndS[i] ?? r.totalDurationS;
    if (r.elapsedS <= endS || i === route.hops.length - 1) {
      hopIdx = i;
      break;
    }
    hopStartS = endS;
    distBefore += safeNonNeg(route.hops[i]?.distanceM ?? 0);
  }

  const hop = route.hops[hopIdx];
  const fromSt = rt.hopStations[hopIdx];
  const toSt = rt.hopStations[hopIdx + 1];
  if (!hop || !fromSt || !toSt) {
    restoreViewModeIfSaved(rt, world);
    resetRideTelemetry(rt, gNom);
    return;
  }

  const hopDur = Math.max(1e-6, (rt.hopCumEndS[hopIdx] ?? hop.durationS) - hopStartS);
  const hopFrac = Math.max(0, Math.min(1, (r.elapsedS - hopStartS) / hopDur));
  const rimHop = hopIsRimExpress(fromSt, toSt, hop.lineId);
  const dir = computeTransitDirection(ring, fromSt.surfacePos, toSt.surfacePos);

  let speedS = 0;
  let speedU = 0;
  let visualSpeed = 0;
  let physSpeedS = 0;
  let effG = gNom;
  if (
    evalRideStepWasmInto(
      physRing,
      fromSt.surfacePos,
      toSt.surfacePos,
      hopFrac,
      fromSt.surfacePos.h,
      toSt.surfacePos.h,
      fromSt.vaultPos.h,
      toSt.vaultPos.h,
      rimHop,
      rt.eyeHeightM,
      hopDur,
      scratchPose,
      rt.lastLook,
      scratchStepTelemetry,
    )
  ) {
    speedS = (scratchStepTelemetry.dsHop * scratchStepTelemetry.dsDerivScale) / hopDur;
    speedU = (scratchStepTelemetry.duHop * scratchStepTelemetry.duDerivScale) / hopDur;
    visualSpeed = scratchStepTelemetry.visualSpeed;
    physSpeedS = scratchStepTelemetry.physSpeedS;
    effG = scratchStepTelemetry.effectiveG;
  } else {
    const deriv = sampleCompressedRidePoseTs(
      ring,
      fromSt.surfacePos,
      toSt.surfacePos,
      hopFrac,
      fromSt.surfacePos.h,
      toSt.surfacePos.h,
      fromSt.vaultPos.h,
      toSt.vaultPos.h,
      rimHop,
      scratchPose,
      rt.lastLook,
      rt.eyeHeightM,
      rt.lastDeriv,
    );
    const dsHop = deltaPosS(fromSt.surfacePos, toSt.surfacePos, C);
    const duHop = toSt.surfacePos.u - fromSt.surfacePos.u;
    speedS = (dsHop * deriv.dsDerivScale) / hopDur;
    speedU = (duHop * deriv.duDerivScale) / hopDur;
    visualSpeed = Math.hypot(speedS, speedU);
    physSpeedS = computePhysicalCarriageSpeedMps(physRing, dir, rimHop, scratchPose.h, hopFrac);
    effG = effectiveGravityG(physRing, physSpeedS, scratchPose.h);
  }

  copyPos(scratchPose, world.view.pos);
  copyPos(scratchPose, rt.lastEyePos);
  rt.hasLastEye = true;

  if (rt.lockCamera) {
    world.view.yaw = rt.lastLook.yaw;
    world.view.pitch = rt.lastLook.pitch;
  }

  const safeEffG = Number.isFinite(effG) ? effG : gNom;

  r.lineId = hop.lineId;
  r.hopIndex = hopIdx;
  r.direction = dir;
  r.isRimExpress = rimHop;
  r.traveledM = distBefore + safeNonNeg(hop.distanceM) * hopFrac;
  r.visualSpeedMps = Number.isFinite(visualSpeed) ? visualSpeed : 0;
  r.physicalSpeedMps = Number.isFinite(physSpeedS) ? physSpeedS : 0;
  r.effectiveG = safeEffG;
  world.spin.effectiveG = safeEffG;
  r.minEffectiveG = Math.min(r.minEffectiveG, safeEffG);
  r.weightless = isWeightlessRegime(safeEffG);
  r.altitudeM = scratchPose.h;

  sampleShadowFlickerInto(
    physRing,
    absS(scratchPose),
    scratchPose.u,
    world.clock.timeS,
    speedS,
    speedU,
    rt.reducedMotion,
    world.flags.has(CYLINDER_LIGHT_SOURCES_FLAG),
    r.flicker,
  );

  // Arrival completion when ride duration finishes.
  if (r.elapsedS >= r.totalDurationS - 1e-9) {
    const dest = rt.hopStations[rt.hopStations.length - 1] ?? toSt;
    snapTransitStopToLandStripInto(ring, dest.surfacePos, scratchPose);
    scratchPose.h += rt.eyeHeightM;
    restoreViewModeIfSaved(rt, world);
    rt.finishLook[0] = world.view.yaw;
    rt.finishLook[1] = 0;
    teleport(world, scratchPose, rt.finishLook);
    rt.discovered.add(dest.id);
    rt.nearestStation = dest;
    rt.nearestDistanceM = rt.eyeHeightM;
    copyPos(scratchPose, rt.scanAnchorPos);
    rt.hasScanAnchor = true;

    const completedMinG = r.minEffectiveG;
    resetRideTelemetry(rt, gNom);
    obs.event('transit.ride.completed', {
      hops: route.hops.length,
      minG: Math.round(completedMinG * 100) / 100,
    });
  }
}
