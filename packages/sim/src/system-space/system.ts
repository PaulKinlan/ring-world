// Auto-discovered Wave M6-A sim system (`order: 240`).
// Completely inert (0.000 ms, 0 heap allocs) unless `?flags=system-space` is active.
import { INPUT_BUTTONS } from '@arcward/core';
import { obs } from '@arcward/obs';
import type { System, World } from '../core/types.ts';
import { setMode, teleport } from '../core/world.ts';
import { ringPosToStarPosVelInto, smootherstep01, starPosToRingPosInto } from './orbit.ts';
import { findRimPort, nearestRimPortInto, rimPortsForRing } from './ports.ts';
import {
  clearOrbitalControls,
  getOrCreateSystemSpaceRuntime,
  peekSystemSpaceRuntime,
  resetSystemSpaceToSurface,
  type SystemSpaceRuntime,
  syncRingMetadata,
} from './state.ts';
import {
  SYSTEM_SPACE_FLAG,
  SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M,
  SYSTEM_SPACE_TRAJECTORY_SAMPLES,
} from './types.ts';

function updateLaunchSequence(rt: SystemSpaceRuntime, world: World, dtS: number): void {
  const ring = world.ring;
  if (!ring) return;
  const port =
    (rt.activePortId ? findRimPort(ring, rt.activePortId) : null) ?? rimPortsForRing(ring)[0];
  if (!port) {
    resetSystemSpaceToSurface(rt, world, false);
    return;
  }

  rt.phaseElapsedS += dtS;
  const duration = Math.max(0.1, rt.phaseDurationS);
  const t = Math.min(1, rt.phaseElapsedS / duration);
  const smooth = smootherstep01(t);

  // Compute current rotating rim port pos + tangential spin velocity.
  ringPosToStarPosVelInto(ring, rt.frame, port.pos, rt.scratchPortPos, rt.scratchPortVel);

  const ax = rt.frame.axisDir;
  const sideSign = port.rimSide === 'north' ? 1 : -1;
  // Axial offset lifts smoothly clear of the rim wall lip while preserving spin speed.
  const axialClearanceM = Math.max(12_000, ring.widthM * 0.25) * smooth;
  // Radial pull-back gives immediate whole-ring reveal perspective cleanly above the surface.
  const dxC = rt.scratchPortPos.x - rt.frame.center.x;
  const dyC = rt.scratchPortPos.y - rt.frame.center.y;
  const dzC = rt.scratchPortPos.z - rt.frame.center.z;
  const rx = dxC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.x;
  const ry = dyC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.y;
  const rz = dzC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.z;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const radialBoostM = Math.max(25_000, ring.radiusM * 0.12) * smooth;

  const snap = rt.snapshot;
  snap.shipStarPos.x =
    rt.scratchPortPos.x + (rx / rLen) * radialBoostM + sideSign * ax.x * axialClearanceM;
  snap.shipStarPos.y =
    rt.scratchPortPos.y + (ry / rLen) * radialBoostM + sideSign * ax.y * axialClearanceM;
  snap.shipStarPos.z =
    rt.scratchPortPos.z + (rz / rLen) * radialBoostM + sideSign * ax.z * axialClearanceM;

  // Ship departs cleanly at full ring tangential spin speed plus gentle radial separation drift.
  const radialOutVel = (radialBoostM / duration) * (0.35 + 0.65 * t);
  const axialOutVel = sideSign * (axialClearanceM / duration) * 0.5;
  snap.shipStarVel.x = rt.scratchPortVel.x + (rx / rLen) * radialOutVel + ax.x * axialOutVel;
  snap.shipStarVel.y = rt.scratchPortVel.y + (ry / rLen) * radialOutVel + ax.y * axialOutVel;
  snap.shipStarVel.z = rt.scratchPortVel.z + (rz / rLen) * radialOutVel + ax.z * axialOutVel;

  snap.phaseElapsedS = rt.phaseElapsedS;
  snap.phaseDurationS = duration;
  snap.phaseProgress = t;

  if (t >= 1) {
    rt.phase = 'orbital';
    rt.phaseElapsedS = 0;
    rt.phaseDurationS = 0;
    snap.phase = 'orbital';
    snap.phaseElapsedS = 0;
    snap.phaseDurationS = 0;
    snap.phaseProgress = 1;
    obs.event('system-space.orbital.enter', { portId: port.id });
  }
}

function updateOrbitalFlight(rt: SystemSpaceRuntime, world: World, dtS: number): void {
  const ring = world.ring;
  if (!ring) return;

  rt.phaseElapsedS += dtS;
  const snap = rt.snapshot;
  snap.phaseElapsedS = rt.phaseElapsedS;

  // Combine external controls with live tick input cleanly when setOrbitalControls isn't driving.
  const cur = world.input.cur;
  const c = rt.orbitalControls;
  const fwd = rt.controlsDirty ? c.forward : Number.isFinite(cur.moveY) ? cur.moveY : 0;
  const strafe = rt.controlsDirty ? c.strafe : Number.isFinite(cur.moveX) ? cur.moveX : 0;
  const up = rt.controlsDirty
    ? c.up
    : ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
      ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);
  const boost = rt.controlsDirty ? c.boost : (cur.buttons & INPUT_BUTTONS.run) !== 0;

  // Local orbital basis relative to vector from ring center -> ship.
  const dx = snap.shipStarPos.x - rt.frame.center.x;
  const dy = snap.shipStarPos.y - rt.frame.center.y;
  const dz = snap.shipStarPos.z - rt.frame.center.z;
  const ax = rt.frame.axisDir;
  const dLen = Math.hypot(dx, dy, dz) || 1;
  const rHatX = dx / dLen;
  const rHatY = dy / dLen;
  const rHatZ = dz / dLen;

  // Tangent spin direction = axisDir x rHat (right-handed spin).
  let tHatX = ax.y * rHatZ - ax.z * rHatY;
  let tHatY = ax.z * rHatX - ax.x * rHatZ;
  let tHatZ = ax.x * rHatY - ax.y * rHatX;
  const tLen = Math.hypot(tHatX, tHatY, tHatZ) || 1;
  tHatX /= tLen;
  tHatY /= tLen;
  tHatZ /= tLen;

  // Scale assisted thruster authority from ring scale (`0.08 * spin` + whole-ring reveal cruise).
  const cruiseScale = Math.max(ring.spinMps * 0.25, ring.radiusM * 0.04) * (boost ? 4 : 1);
  const accelMps2 = cruiseScale;

  if (fwd !== 0 || strafe !== 0 || up !== 0) {
    // Forward pulls along yaw/radial or spin tangent; strafe thrusts radially inward/outward.
    snap.shipStarVel.x += (fwd * tHatX + strafe * rHatX + up * ax.x) * accelMps2 * dtS;
    snap.shipStarVel.y += (fwd * tHatY + strafe * rHatY + up * ax.y) * accelMps2 * dtS;
    snap.shipStarVel.z += (fwd * tHatZ + strafe * rHatZ + up * ax.z) * accelMps2 * dtS;
  }

  // Assisted inertial brake toward ring-center comoving velocity.
  if (c.brake) {
    const damp = Math.exp(-3.5 * dtS);
    snap.shipStarVel.x = rt.frame.centerVel.x + (snap.shipStarVel.x - rt.frame.centerVel.x) * damp;
    snap.shipStarVel.y = rt.frame.centerVel.y + (snap.shipStarVel.y - rt.frame.centerVel.y) * damp;
    snap.shipStarVel.z = rt.frame.centerVel.z + (snap.shipStarVel.z - rt.frame.centerVel.z) * damp;
  }

  // Assisted spin-matching thrust toward nearest/active rim port tangential velocity.
  if (c.matchRingSpin) {
    const targetPort =
      (rt.activePortId ? findRimPort(ring, rt.activePortId) : null) ?? rimPortsForRing(ring)[0];
    if (targetPort) {
      ringPosToStarPosVelInto(ring, rt.frame, targetPort.pos, rt.scratchPortPos, rt.scratchPortVel);
      const blend = 1 - Math.exp(-4.0 * dtS);
      snap.shipStarVel.x += (rt.scratchPortVel.x - snap.shipStarVel.x) * blend;
      snap.shipStarVel.y += (rt.scratchPortVel.y - snap.shipStarVel.y) * blend;
      snap.shipStarVel.z += (rt.scratchPortVel.z - snap.shipStarVel.z) * blend;
    }
  }

  // Pure 64-bit inertial step: straight-line coast when thrusters are idle.
  snap.shipStarPos.x += snap.shipStarVel.x * dtS;
  snap.shipStarPos.y += snap.shipStarVel.y * dtS;
  snap.shipStarPos.z += snap.shipStarVel.z * dtS;
}

function updateReturnSequence(rt: SystemSpaceRuntime, world: World, dtS: number): void {
  const ring = world.ring;
  if (!ring) return;
  const port =
    (rt.activePortId ? findRimPort(ring, rt.activePortId) : null) ?? rimPortsForRing(ring)[0];
  if (!port) {
    resetSystemSpaceToSurface(rt, world, false);
    return;
  }

  rt.phaseElapsedS += dtS;
  const duration = Math.max(0.1, rt.phaseDurationS);
  const t = Math.min(1, rt.phaseElapsedS / duration);
  const smooth = smootherstep01(t);

  ringPosToStarPosVelInto(ring, rt.frame, port.dockPos, rt.scratchPortPos, rt.scratchPortVel);

  const snap = rt.snapshot;
  // Blend inertial position & spin-velocity smoothly into live moving port position/velocity.
  snap.shipStarPos.x = rt.returnStartPos.x + (rt.scratchPortPos.x - rt.returnStartPos.x) * smooth;
  snap.shipStarPos.y = rt.returnStartPos.y + (rt.scratchPortPos.y - rt.returnStartPos.y) * smooth;
  snap.shipStarPos.z = rt.returnStartPos.z + (rt.scratchPortPos.z - rt.returnStartPos.z) * smooth;

  snap.shipStarVel.x = rt.returnStartVel.x + (rt.scratchPortVel.x - rt.returnStartVel.x) * smooth;
  snap.shipStarVel.y = rt.returnStartVel.y + (rt.scratchPortVel.y - rt.returnStartVel.y) * smooth;
  snap.shipStarVel.z = rt.returnStartVel.z + (rt.scratchPortVel.z - rt.returnStartVel.z) * smooth;

  snap.phaseElapsedS = rt.phaseElapsedS;
  snap.phaseDurationS = duration;
  snap.phaseProgress = t;

  if (t >= 1) {
    snap.shipStarPos.x = rt.scratchPortPos.x;
    snap.shipStarPos.y = rt.scratchPortPos.y;
    snap.shipStarPos.z = rt.scratchPortPos.z;
    snap.shipStarVel.x = rt.scratchPortVel.x;
    snap.shipStarVel.y = rt.scratchPortVel.y;
    snap.shipStarVel.z = rt.scratchPortVel.z;

    rt.phase = 'on-ring';
    rt.phaseElapsedS = 0;
    rt.phaseDurationS = 0;
    rt.hasSavedViewMode = false;
    clearOrbitalControls(rt);
    snap.phase = 'on-ring';
    snap.phaseElapsedS = 0;
    snap.phaseDurationS = 0;
    snap.phaseProgress = 0;
    snap.inOrbitalSpace = false;

    teleport(world, port.dockPos, [0, 0]);
    setMode(world, 'walk');
    obs.event('system-space.return.dock', { portId: port.id });
  }
}

function updateGuidanceAndTrajectory(rt: SystemSpaceRuntime, world: World): void {
  const ring = world.ring;
  if (!ring) return;
  const snap = rt.snapshot;

  if (rt.phase === 'on-ring') {
    ringPosToStarPosVelInto(ring, rt.frame, world.view.pos, snap.shipStarPos, snap.shipStarVel);
    snap.shipLookYawRad = world.view.yaw;
    snap.shipLookPitchRad = world.view.pitch;
    nearestRimPortInto(ring, world.view.pos, rt.nearestHit);
    snap.altitudeAboveFloorM = world.view.pos.h;
    snap.distanceFromRingAxisM = Math.max(0, ring.radiusM - world.view.pos.h);
  } else {
    starPosToRingPosInto(ring, rt.frame, snap.shipStarPos, rt.scratchRingPos);
    nearestRimPortInto(ring, rt.scratchRingPos, rt.nearestHit);
    snap.altitudeAboveFloorM = rt.scratchRingPos.h;
    const dx = snap.shipStarPos.x - rt.frame.center.x;
    const dy = snap.shipStarPos.y - rt.frame.center.y;
    const dz = snap.shipStarPos.z - rt.frame.center.z;
    const uProj = dx * rt.frame.axisDir.x + dy * rt.frame.axisDir.y + dz * rt.frame.axisDir.z;
    snap.distanceFromRingAxisM = Math.hypot(
      dx - uProj * rt.frame.axisDir.x,
      dy - uProj * rt.frame.axisDir.y,
      dz - uProj * rt.frame.axisDir.z,
    );
  }

  snap.shipSpeedMps = Math.hypot(snap.shipStarVel.x, snap.shipStarVel.y, snap.shipStarVel.z);

  const np = rt.nearestHit.port;
  snap.nearestPortId = np ? np.id : null;
  snap.nearestPortName = np ? np.name : null;
  snap.nearestPortDistM = rt.nearestHit.distM;
  snap.nearestPortHasGate = np ? np.hasBuildersGate : false;
  snap.canLaunchFromPort =
    rt.phase === 'on-ring' &&
    np !== null &&
    rt.nearestHit.distM <= SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M;

  // Return-entry guidance vs active or nearest port.
  const guidePort =
    (rt.activePortId ? findRimPort(ring, rt.activePortId) : null) ??
    np ??
    rimPortsForRing(ring)[0] ??
    null;
  const g = snap.guidance;
  if (guidePort) {
    ringPosToStarPosVelInto(ring, rt.frame, guidePort.pos, rt.scratchPortPos, rt.scratchPortVel);
    g.targetPortId = guidePort.id;
    (g.targetPortStarPos as { x: number; y: number; z: number }).x = rt.scratchPortPos.x;
    (g.targetPortStarPos as { x: number; y: number; z: number }).y = rt.scratchPortPos.y;
    (g.targetPortStarPos as { x: number; y: number; z: number }).z = rt.scratchPortPos.z;
    (g.targetPortStarVel as { x: number; y: number; z: number }).x = rt.scratchPortVel.x;
    (g.targetPortStarVel as { x: number; y: number; z: number }).y = rt.scratchPortVel.y;
    (g.targetPortStarVel as { x: number; y: number; z: number }).z = rt.scratchPortVel.z;
    const dist = Math.hypot(
      snap.shipStarPos.x - rt.scratchPortPos.x,
      snap.shipStarPos.y - rt.scratchPortPos.y,
      snap.shipStarPos.z - rt.scratchPortPos.z,
    );
    const relV = Math.hypot(
      snap.shipStarVel.x - rt.scratchPortVel.x,
      snap.shipStarVel.y - rt.scratchPortVel.y,
      snap.shipStarVel.z - rt.scratchPortVel.z,
    );
    g.distanceM = dist;
    g.relativeSpeedMps = relV;
    const tolMps = Math.max(50, ring.spinMps * 0.02);
    g.spinMatched = relV <= tolMps;
    g.alignedForEntry = rt.phase !== 'on-ring' && dist < ring.radiusM * 0.5;
    g.etaS = relV > 1 ? Math.min(86_400, dist / relV) : 0;
  } else {
    g.targetPortId = null;
    g.distanceM = Number.POSITIVE_INFINITY;
    g.relativeSpeedMps = 0;
    g.spinMatched = false;
    g.alignedForEntry = false;
    g.etaS = Number.POSITIVE_INFINITY;
  }

  // Fill 16 preallocated trajectory preview points cleanly (~1% of ring rotation, clamped).
  if (snap.canLaunchFromPort || rt.phase !== 'on-ring') {
    snap.trajectoryCount = SYSTEM_SPACE_TRAJECTORY_SAMPLES;
    const horizonS = Math.max(20, Math.min(3_600, ring.rotationS * 0.01));
    const basePx = rt.phase === 'on-ring' ? rt.scratchPortPos.x : snap.shipStarPos.x;
    const basePy = rt.phase === 'on-ring' ? rt.scratchPortPos.y : snap.shipStarPos.y;
    const basePz = rt.phase === 'on-ring' ? rt.scratchPortPos.z : snap.shipStarPos.z;
    const baseVx = rt.phase === 'on-ring' ? rt.scratchPortVel.x : snap.shipStarVel.x;
    const baseVy = rt.phase === 'on-ring' ? rt.scratchPortVel.y : snap.shipStarVel.y;
    const baseVz = rt.phase === 'on-ring' ? rt.scratchPortVel.z : snap.shipStarVel.z;
    for (let i = 0; i < SYSTEM_SPACE_TRAJECTORY_SAMPLES; i++) {
      const tS = (i / (SYSTEM_SPACE_TRAJECTORY_SAMPLES - 1)) * horizonS;
      const pt = rt.snapshot.trajectoryPreview[i];
      if (pt) {
        pt.x = basePx + baseVx * tS;
        pt.y = basePy + baseVy * tS;
        pt.z = basePz + baseVz * tS;
      }
    }
  } else {
    snap.trajectoryCount = 0;
  }
}

/**
 * Rim-wall launch ports, spin-velocity departure, Float64 star-centered orbital space,
 * and assisted return entry system (`order: 240`).
 */
export const system: System = {
  name: 'system-space',
  order: 240,
  tick(world, dtS) {
    if (!world.flags.has(SYSTEM_SPACE_FLAG) || !world.ring) {
      const existing = peekSystemSpaceRuntime(world);
      if (
        existing &&
        (existing.lastRing !== world.ring ||
          existing.phase !== 'on-ring' ||
          existing.snapshot.active)
      ) {
        existing.lastRing = world.ring;
        resetSystemSpaceToSurface(existing, world, true);
      }
      return;
    }

    const rt = getOrCreateSystemSpaceRuntime(world);
    syncRingMetadata(rt, world.ring, world.clock.timeS, world);
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;

    if (rt.phase === 'launching') {
      updateLaunchSequence(rt, world, safeDt);
    } else if (rt.phase === 'orbital') {
      updateOrbitalFlight(rt, world, safeDt);
    } else if (rt.phase === 'returning') {
      updateReturnSequence(rt, world, safeDt);
    }

    updateGuidanceAndTrajectory(rt, world);
    rt.hasTicked = true;
  },
};
