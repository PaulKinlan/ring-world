// Craft flight-envelope sanitization and M6 orbital climb status (`#6978`).
import type { RingSpec } from '@arcward/core';
import {
  clamp,
  FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC,
  resolveOrbitalClimbTargetAltM,
} from './presets.ts';
import type {
  FlightAutopilotCraftEnvelopeSnapshot,
  FlightAutopilotCraftRegime,
  FlightAutopilotOrbitalClimbStatus,
} from './types.ts';

function ownProp(obj: Record<string, unknown>, key: string): unknown {
  return Object.hasOwn(obj, key) ? obj[key] : undefined;
}

const VALID_CRAFT_REGIMES = new Set<FlightAutopilotCraftRegime>([
  'surface-aero',
  'stratosphere-blend',
  'exosphere-rcs',
  'orbital-handoff',
  'oneill-axial-lowg',
]);

/**
 * Validates and normalizes an incoming `arcward:craft-flight-envelope` event detail (`#3410`)
 * into a safe immutable snapshot, returning `null` for malformed payloads.
 */
export function sanitizeCraftEnvelopeSnapshot(
  detail: unknown,
): FlightAutopilotCraftEnvelopeSnapshot | null {
  if (!detail || typeof detail !== 'object' || Array.isArray(detail)) return null;
  const d = detail as Record<string, unknown>;
  const regime = ownProp(d, 'regime');
  if (
    typeof regime !== 'string' ||
    !VALID_CRAFT_REGIMES.has(regime as FlightAutopilotCraftRegime)
  ) {
    return null;
  }
  const rawAltitude = ownProp(d, 'altitudeM');
  const rawAero = ownProp(d, 'aeroAuthority');
  const rawRcs = ownProp(d, 'rcsAuthority');
  const rawGrav = ownProp(d, 'localGravityG');
  const rawWarn = ownProp(d, 'landingWarning');
  const altitudeM =
    typeof rawAltitude === 'number' && Number.isFinite(rawAltitude) ? Math.max(0, rawAltitude) : 0;
  const aeroAuthority =
    typeof rawAero === 'number' && Number.isFinite(rawAero) ? clamp(rawAero, 0, 1) : 0;
  const rcsAuthority =
    typeof rawRcs === 'number' && Number.isFinite(rawRcs)
      ? clamp(rawRcs, 0, 1)
      : clamp(1 - aeroAuthority, 0, 1);
  const localGravityG =
    typeof rawGrav === 'number' && Number.isFinite(rawGrav) ? clamp(rawGrav, 0, 5) : 1;
  const landingWarning =
    typeof rawWarn === 'string' && rawWarn.trim().length > 0 ? rawWarn.trim() : null;

  return {
    regime: regime as FlightAutopilotCraftRegime,
    altitudeM,
    aeroAuthority,
    rcsAuthority,
    localGravityG,
    orbitalHandoffReady: ownProp(d, 'orbitalHandoffReady') === true,
    isOneillCylinder: ownProp(d, 'isOneillCylinder') === true,
    ceilingExceeded: ownProp(d, 'ceilingExceeded') === true,
    overOptionBWindow: ownProp(d, 'overOptionBWindow') === true,
    landingSafe: ownProp(d, 'landingSafe') !== false,
    landingWarning,
  };
}

/**
 * Formats a compact, human-readable label for a craft flight-envelope regime (`#3410`).
 */
export function formatCraftRegimeLabel(regime: FlightAutopilotCraftRegime): string {
  switch (regime) {
    case 'surface-aero':
      return 'Surface Aero';
    case 'stratosphere-blend':
      return 'Aero/RCS Blend';
    case 'exosphere-rcs':
      return 'Exosphere RCS';
    case 'orbital-handoff':
      return 'Orbital Handoff';
    case 'oneill-axial-lowg':
      return 'Axial Low-G';
  }
}

/** Computes live M6 Orbital Climb ascent phase, progress, and cylinder ceiling status. */
export function resolveOrbitalClimbStatus(
  active: boolean,
  altitudeM: number,
  spec: Pick<RingSpec, 'ends' | 'radiusM'> | null | undefined,
  craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null = null,
): FlightAutopilotOrbitalClimbStatus {
  const isCylinder = spec?.ends === 'caps';
  const targetAltM = resolveOrbitalClimbTargetAltM(spec);
  const safeAlt = Number.isFinite(altitudeM) ? Math.max(0, altitudeM) : 0;
  const progress01 = clamp(safeAlt / Math.max(1, targetAltM), 0, 1);
  const handoffReady =
    !isCylinder &&
    (Boolean(craftEnvelope?.orbitalHandoffReady) ||
      progress01 >= FLIGHT_AUTOPILOT_ORBITAL_HANDOFF_FRAC);

  if (!active) {
    return {
      active: false,
      phase: 'idle',
      targetAltM,
      progress01,
      handoffReady,
      cylinderClamped: isCylinder,
      statusLabel: isCylinder
        ? `Closed Cylinder Cap · <= ${targetAltM.toLocaleString('en-US')} m (0.85 R)`
        : `Standby · M6 Handoff Target ${(targetAltM / 1000).toFixed(0)} km`,
    };
  }

  if (isCylinder) {
    const atCeiling = progress01 >= 0.96;
    return {
      active: true,
      phase: atCeiling ? 'cylinder-ceiling' : 'aero-climb',
      targetAltM,
      progress01,
      handoffReady: false,
      cylinderClamped: true,
      statusLabel: atCeiling
        ? `Cylinder Ceiling 0.85 R · ${Math.round(safeAlt).toLocaleString('en-US')} / ${targetAltM.toLocaleString('en-US')} m`
        : `Interior Climb · ${Math.round(safeAlt).toLocaleString('en-US')} / ${targetAltM.toLocaleString('en-US')} m (0.85 R cap)`,
    };
  }

  if (handoffReady) {
    return {
      active: true,
      phase: 'orbital-handoff',
      targetAltM,
      progress01,
      handoffReady: true,
      cylinderClamped: false,
      statusLabel: `Orbital Handoff Ready · ${(safeAlt / 1000).toFixed(1)} km (M6 Launch Window)`,
    };
  }

  const inRcsTransition =
    progress01 >= 0.45 ||
    craftEnvelope?.regime === 'stratosphere-blend' ||
    craftEnvelope?.regime === 'exosphere-rcs';
  return {
    active: true,
    phase: inRcsTransition ? 'rcs-transition' : 'aero-climb',
    targetAltM,
    progress01,
    handoffReady: false,
    cylinderClamped: false,
    statusLabel: inRcsTransition
      ? `RCS Transition · ${(safeAlt / 1000).toFixed(1)} / ${(targetAltM / 1000).toFixed(0)} km`
      : `Aero Ascent · ${(safeAlt / 1000).toFixed(1)} / ${(targetAltM / 1000).toFixed(0)} km`,
  };
}
