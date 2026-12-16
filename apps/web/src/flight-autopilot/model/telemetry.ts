// Autopilot HUD telemetry snapshot formatter (`#6978`).
import { floorMod, type RingSpec } from '@arcward/core';
import { resolveOneillStripCorridor } from './corridor.ts';
import { resolveOrbitalClimbStatus } from './envelope.ts';
import {
  clampAutopilotAltitudeM,
  clampContourAglM,
  getFlightAutopilotPreset,
  RAD_TO_DEG,
} from './presets.ts';
import type {
  FlightAutopilotCircuitStatus,
  FlightAutopilotSession,
  FlightAutopilotTelemetry,
} from './types.ts';

/** Formats a display-ready telemetry snapshot for a session and active spec using a pre-resolved circuit title. */
export function buildAutopilotTelemetryWithTitle(
  session: FlightAutopilotSession,
  spec:
    | Pick<RingSpec, 'circumferenceM' | 'radiusM' | 'ends' | 'bands' | 'generator'>
    | null
    | undefined,
  rawGen: string,
  curatedTitle: string | undefined,
): FlightAutopilotTelemetry {
  const active = session.preset !== 'off';
  const orbital = resolveOrbitalClimbStatus(
    session.preset === 'orbital-climb',
    session.pos.h,
    spec,
    session.craftEnvelope,
  );
  const activeGuards: string[] = [];
  if (active) {
    if (session.guidance.contourFollowActive) activeGuards.push('Contour AGL');
    if (session.guidance.cliffAvoidanceActive) activeGuards.push('Cliff Avoid');
    if (session.guidance.cylinderCapGuardActive) activeGuards.push('End-Cap Turn');
    if (
      session.guidance.cylinderCeilingGuardActive ||
      (orbital.active && orbital.phase === 'cylinder-ceiling')
    ) {
      activeGuards.push('Axis Ceiling');
    }
    if (session.guidance.landStripGuardActive) activeGuards.push('Land Strip');
    if (orbital.active) {
      activeGuards.push(orbital.handoffReady ? 'Orbital Handoff' : 'Orbital Climb');
    }
  }
  const headingDeg = Math.round(floorMod(session.yawRad * RAD_TO_DEG, 360));
  const bankDeg = Math.round(session.guidance.commandedBankRad * RAD_TO_DEG);
  const aglM = Math.max(0, session.pos.h - Math.max(0, session.lastGroundH));
  const meta = getFlightAutopilotPreset(session.preset);
  const clampedContourAgl = clampContourAglM(session.contourTargetAglM, spec);
  const effectiveBaseAgl =
    session.targetAglOverrideM !== null
      ? session.targetAglOverrideM
      : session.contourFollow && session.contourAglExplicit
        ? clampedContourAgl
        : meta.targetAglM;
  const targetAglM = active ? Math.round(clampAutopilotAltitudeM(effectiveBaseAgl, spec)) : 0;
  const corridor = resolveOneillStripCorridor(
    spec,
    session.pos,
    session.stayOnLandStrip,
    active && session.guidance.landStripGuardActive,
  );

  const contourBadgeLabel = session.contourFollow
    ? `Contour · +${clampedContourAgl} m AGL`
    : 'Contour · Off';

  const circuitActive = session.preset === 'circuit' && Boolean(session.circuitPlan);
  const plan = session.circuitPlan;
  const stopCount = plan?.waypoints.length ?? 4;
  const stopIndex = circuitActive
    ? Math.max(0, Math.min(stopCount - 1, session.guidance.waypointIndex))
    : 0;
  const stopNumber = stopIndex + 1;
  const lapNumber = Math.max(1, session.guidance.completedLaps + 1);
  const stopLabel = plan?.waypoints[stopIndex]?.label ?? 'Ready';
  const circuitTitle = plan?.title ?? curatedTitle ?? '4-Stop Scenic Circuit';
  const circuit: FlightAutopilotCircuitStatus = {
    active: circuitActive,
    generatorId: plan?.generatorId ?? rawGen,
    title: circuitTitle,
    stopIndex,
    stopNumber,
    stopCount,
    stopLabel,
    lapNumber,
    completedLaps: session.guidance.completedLaps,
    loop: session.circuitLoop,
    completed: session.guidance.circuitCompleted,
    distanceToStopM: circuitActive ? Math.round(session.guidance.distanceToTargetM) : 0,
    readoutLabel: circuitActive
      ? session.guidance.circuitCompleted
        ? `Circuit Complete · Orbiting Stop ${stopNumber}/${stopCount}`
        : `Stop ${stopNumber}/${stopCount} · Lap ${lapNumber}`
      : `Standby · ${circuitTitle}`,
  };

  return {
    preset: session.preset,
    active,
    altitudeM: Math.round(session.pos.h),
    aglM: Math.round(aglM),
    targetAglM,
    altitudePresetId: session.altitudePresetId,
    speedMps: Math.round(active ? session.speedMps : 0),
    headingDeg,
    headingSnapId: session.headingSnapId,
    bankDeg,
    activeGuards,
    stayOnLandStrip: session.stayOnLandStrip,
    supportsLandStrip: corridor.supported,
    corridor,
    contourFollow: session.contourFollow,
    contourFollowActive: active && session.guidance.contourFollowActive,
    contourTargetAglM: clampedContourAgl,
    contourBadgeLabel,
    circuit,
    orbital,
    craftEnvelope: session.craftEnvelope,
  };
}
