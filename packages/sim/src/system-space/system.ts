// Auto-discovered Wave M6-A sim system (`order: 240`).
// Completely inert (0.000 ms, 0 heap allocs) unless `?flags=system-space` is active.
import { INPUT_BUTTONS, type RingSpec } from '@arcward/core';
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
import { getSystemSpaceWasmKernel, syncSystemSpaceRingAndPorts } from './wasm/index.ts';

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
  const safeWidthM = Number.isFinite(ring.widthM) && ring.widthM > 0 ? ring.widthM : 0;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const axialClearanceM = Math.max(12_000, safeWidthM * 0.25) * smooth;
  // Radial pull-back gives immediate whole-ring reveal perspective cleanly above the surface.
  const dxC = rt.scratchPortPos.x - rt.frame.center.x;
  const dyC = rt.scratchPortPos.y - rt.frame.center.y;
  const dzC = rt.scratchPortPos.z - rt.frame.center.z;
  const rx = dxC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.x;
  const ry = dyC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.y;
  const rz = dzC - (dxC * ax.x + dyC * ax.y + dzC * ax.z) * ax.z;
  const rLen = Math.hypot(rx, ry, rz) || 1;
  const radialBoostM = Math.max(25_000, safeRadiusM * 0.12) * smooth;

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
  const safeSpinMps = Number.isFinite(ring.spinMps) ? Math.abs(ring.spinMps) : 0;
  const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
  const cruiseScale = Math.max(safeSpinMps * 0.25, safeRadiusM * 0.04) * (boost ? 4 : 1);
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
    const safeSpinMps = Number.isFinite(ring.spinMps) ? Math.abs(ring.spinMps) : 0;
    const safeRadiusM = Number.isFinite(ring.radiusM) && ring.radiusM > 0 ? ring.radiusM : 1;
    const tolMps = Math.max(50, safeSpinMps * 0.02);
    g.spinMatched = relV <= tolMps;
    g.alignedForEntry = rt.phase !== 'on-ring' && dist < safeRadiusM * 0.5;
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
    const safeRotS = Number.isFinite(ring.rotationS) && ring.rotationS > 0 ? ring.rotationS : 2_000;
    const horizonS = Math.max(20, Math.min(3_600, safeRotS * 0.01));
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

function copyFrameFromWasm(f: Float64Array, rt: SystemSpaceRuntime, ring: RingSpec): void {
  const frame = rt.frame;
  frame.center.x = f[64] as number;
  frame.center.y = f[65] as number;
  frame.center.z = f[66] as number;
  frame.centerVel.x = f[67] as number;
  frame.centerVel.y = f[68] as number;
  frame.centerVel.z = f[69] as number;
  frame.ex.x = 1;
  frame.ex.y = 0;
  frame.ex.z = 0;
  frame.axisDir.x = 0;
  frame.axisDir.y = f[70] as number;
  frame.axisDir.z = f[71] as number;
  frame.ez.x = 0;
  frame.ez.y = f[72] as number;
  frame.ez.z = f[73] as number;
  frame.ringPhaseRad = f[74] as number;
  frame.starOrbitDistanceM = f[75] as number;
  frame.starRadiusM = f[76] as number;

  const snap = rt.snapshot;
  snap.active = true;
  snap.starRadiusM = frame.starRadiusM;
  snap.starOrbitDistanceM = frame.starOrbitDistanceM;
  snap.ringCenterStarPos.x = frame.center.x;
  snap.ringCenterStarPos.y = frame.center.y;
  snap.ringCenterStarPos.z = frame.center.z;
  snap.ringAxisDir.x = 0;
  snap.ringAxisDir.y = frame.axisDir.y;
  snap.ringAxisDir.z = frame.axisDir.z;
  snap.ringPhaseRad = frame.ringPhaseRad;
  if (ring.light.kind === 'squares') {
    const p = ring.light.plates;
    rt.shadowPlatesBuf.count = p.count;
    rt.shadowPlatesBuf.plateRadiusM = p.plateRadiusM;
    rt.shadowPlatesBuf.angularLength = p.angularLength;
    rt.shadowPlatesBuf.phaseRad = f[77] as number;
    snap.shadowPlates = rt.shadowPlatesBuf;
  } else {
    snap.shadowPlates = null;
  }
}

function canUseSystemSpaceWasm(ring: RingSpec, world: World): boolean {
  if (
    !Number.isFinite(ring.radiusM) ||
    ring.radiusM <= 0 ||
    !Number.isFinite(ring.circumferenceM) ||
    ring.circumferenceM <= 0 ||
    !Number.isFinite(ring.widthM) ||
    !Number.isFinite(ring.spinMps) ||
    !Number.isFinite(ring.rotationS) ||
    ring.rotationS <= 0 ||
    !Number.isFinite(world.clock.timeS) ||
    Math.abs(world.clock.timeS) > 1e12
  ) {
    return false;
  }
  const lum = ring.star?.luminositySun;
  if (!Number.isFinite(lum) || (lum as number) <= 0 || (lum as number) > 1e12) return false;
  const vp = world.view?.pos;
  if (
    !vp ||
    !Number.isFinite(vp.ts0) ||
    Math.abs(vp.ts0) > 1e12 ||
    !Number.isFinite(vp.s) ||
    !Number.isFinite(vp.u) ||
    !Number.isFinite(vp.h)
  ) {
    return false;
  }
  return true;
}

function tickWithWasm(
  kernel: NonNullable<ReturnType<typeof getSystemSpaceWasmKernel>>,
  rt: SystemSpaceRuntime,
  world: World,
  safeDt: number,
): boolean {
  const ring = world.ring;
  if (!ring) return true;
  const ports = rimPortsForRing(ring);
  const snap = rt.snapshot;

  if (rt.lastRing !== ring) {
    syncRingMetadata(rt, ring, world.clock.timeS, world);
  }
  syncSystemSpaceRingAndPorts(kernel, ring, ports, world.clock.timeS);

  const isOrbital = rt.phase === 'orbital' ? 1 : 0;
  const f = kernel.memF64;
  if (rt.phase === 'launching' || rt.phase === 'returning') {
    try {
      kernel.updateFrame();
    } catch {
      return false;
    }
    copyFrameFromWasm(f, rt, ring);
    if (rt.phase === 'launching') {
      updateLaunchSequence(rt, world, safeDt);
    } else {
      updateReturnSequence(rt, world, safeDt);
    }
  } else if (isOrbital) {
    rt.phaseElapsedS += safeDt;
    snap.phaseElapsedS = rt.phaseElapsedS;
  }

  const activePortIdx = rt.activePortId ? (findRimPort(ring, rt.activePortId)?.index ?? -1) : -1;
  const vp = world.view.pos;
  f[13] = safeDt;
  f[14] = ports.length;
  f[15] = rt.phase === 'on-ring' ? 1 : 0;
  f[16] = activePortIdx;
  f[17] = vp.ts0;
  f[18] = vp.s;
  f[19] = vp.u;
  f[20] = vp.h;
  f[21] = snap.shipStarPos.x;
  f[22] = snap.shipStarPos.y;
  f[23] = snap.shipStarPos.z;
  f[24] = snap.shipStarVel.x;
  f[25] = snap.shipStarVel.y;
  f[26] = snap.shipStarVel.z;

  if (isOrbital) {
    const cur = world.input.cur;
    const c = rt.orbitalControls;
    const fwd = rt.controlsDirty ? c.forward : Number.isFinite(cur.moveY) ? cur.moveY : 0;
    const strafe = rt.controlsDirty ? c.strafe : Number.isFinite(cur.moveX) ? cur.moveX : 0;
    const up = rt.controlsDirty
      ? c.up
      : ((cur.buttons & INPUT_BUTTONS.jump) !== 0 ? 1 : 0) -
        ((cur.buttons & INPUT_BUTTONS.crouch) !== 0 ? 1 : 0);
    const boost = rt.controlsDirty ? c.boost : (cur.buttons & INPUT_BUTTONS.run) !== 0;
    f[27] = fwd;
    f[28] = strafe;
    f[29] = up;
    f[30] = Math.max(Math.abs(ring.spinMps) * 0.25, ring.radiusM * 0.04) * (boost ? 4 : 1);
    f[31] = c.brake ? Math.exp(-3.5 * safeDt) : 1;
    f[32] = c.matchRingSpin ? 1 - Math.exp(-4.0 * safeDt) : 0;
  }

  try {
    kernel.stepTickGuidance(isOrbital);
  } catch {
    return false;
  }
  copyFrameFromWasm(f, rt, ring);

  snap.shipStarPos.x = f[224] as number;
  snap.shipStarPos.y = f[225] as number;
  snap.shipStarPos.z = f[226] as number;
  snap.shipStarVel.x = f[227] as number;
  snap.shipStarVel.y = f[228] as number;
  snap.shipStarVel.z = f[229] as number;
  if (rt.phase === 'on-ring') {
    snap.shipLookYawRad = world.view.yaw;
    snap.shipLookPitchRad = world.view.pitch;
  }

  const nearestIdx = f[230] as number;
  const np = nearestIdx >= 0 ? (ports[nearestIdx] ?? null) : null;
  snap.nearestPortId = np ? np.id : null;
  snap.nearestPortName = np ? np.name : null;
  snap.nearestPortDistM = f[231] as number;
  snap.nearestPortHasGate = np ? np.hasBuildersGate : false;
  snap.canLaunchFromPort =
    rt.phase === 'on-ring' &&
    np !== null &&
    snap.nearestPortDistM <= SYSTEM_SPACE_LAUNCH_ENGAGE_RANGE_M;
  snap.altitudeAboveFloorM = f[232] as number;
  snap.distanceFromRingAxisM = f[233] as number;
  snap.shipSpeedMps = f[234] as number;

  const guideIdx = f[235] as number;
  const guidePort = guideIdx >= 0 ? (ports[guideIdx] ?? null) : null;
  const g = snap.guidance;
  if (guidePort) {
    g.targetPortId = guidePort.id;
    (g.targetPortStarPos as { x: number; y: number; z: number }).x = f[236] as number;
    (g.targetPortStarPos as { x: number; y: number; z: number }).y = f[237] as number;
    (g.targetPortStarPos as { x: number; y: number; z: number }).z = f[238] as number;
    (g.targetPortStarVel as { x: number; y: number; z: number }).x = f[239] as number;
    (g.targetPortStarVel as { x: number; y: number; z: number }).y = f[240] as number;
    (g.targetPortStarVel as { x: number; y: number; z: number }).z = f[241] as number;
    g.distanceM = f[242] as number;
    g.relativeSpeedMps = f[243] as number;
    g.spinMatched = (f[244] as number) !== 0;
    g.alignedForEntry = (f[245] as number) !== 0;
    g.etaS = f[246] as number;
  } else {
    g.targetPortId = null;
    g.distanceM = Number.POSITIVE_INFINITY;
    g.relativeSpeedMps = 0;
    g.spinMatched = false;
    g.alignedForEntry = false;
    g.etaS = Number.POSITIVE_INFINITY;
  }

  const rawTraj = f[251] as number;
  const trajCount = Number.isFinite(rawTraj)
    ? Math.max(0, Math.min(SYSTEM_SPACE_TRAJECTORY_SAMPLES, Math.trunc(rawTraj)))
    : 0;
  snap.trajectoryCount = trajCount;
  if (trajCount > 0) {
    for (let i = 0; i < trajCount; i++) {
      const pt = snap.trajectoryPreview[i];
      if (!pt) continue;
      const base = 256 + i * 3;
      pt.x = f[base] as number;
      pt.y = f[base + 1] as number;
      pt.z = f[base + 2] as number;
    }
  }
  return true;
}

/**
 * Rim-wall launch ports, spin-velocity departure, Float64 star-centered orbital space,
 * and assisted return entry system (`order: 240`).
 */
export const system: System = {
  name: 'system-space',
  order: 240,
  tick(world, dtS) {
    if (!world?.flags?.has(SYSTEM_SPACE_FLAG) || !world.ring) {
      if (!world) return;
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
    const safeDt = Number.isFinite(dtS) && dtS > 0 ? dtS : 0;
    const kernel = getSystemSpaceWasmKernel();
    if (
      kernel &&
      canUseSystemSpaceWasm(world.ring, world) &&
      rimPortsForRing(world.ring).length <= 16
    ) {
      if (tickWithWasm(kernel, rt, world, safeDt)) {
        rt.hasTicked = true;
        return;
      }
    }

    syncRingMetadata(rt, world.ring, world.clock.timeS, world);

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
