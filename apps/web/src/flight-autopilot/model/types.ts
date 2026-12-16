// Public types, interfaces, and session state contracts for Flight Autopilot (`#6978`).
import type { RingPos } from '@arcward/core';
import type {
  CruiseAltitudePreset,
  FlightAutopilotState,
  FlightAutopilotTarget,
  FlightAutopilotWaypoint,
} from '@arcward/sim';

export type FlightAutopilotPresetId =
  | 'off'
  | 'low-skim'
  | 'scenic'
  | 'horizon'
  | 'orbit'
  | 'circuit'
  | 'orbital-climb';

export type FlightAutopilotOrbitalClimbPhase =
  | 'idle'
  | 'aero-climb'
  | 'rcs-transition'
  | 'orbital-handoff'
  | 'cylinder-ceiling';

export interface FlightAutopilotOrbitalClimbStatus {
  readonly active: boolean;
  readonly phase: FlightAutopilotOrbitalClimbPhase;
  readonly targetAltM: number;
  readonly progress01: number;
  readonly handoffReady: boolean;
  readonly cylinderClamped: boolean;
  readonly statusLabel: string;
}

export type FlightAutopilotCraftRegime =
  | 'surface-aero'
  | 'stratosphere-blend'
  | 'exosphere-rcs'
  | 'orbital-handoff'
  | 'oneill-axial-lowg';

export interface FlightAutopilotCraftEnvelopeSnapshot {
  readonly regime: FlightAutopilotCraftRegime;
  readonly altitudeM: number;
  readonly aeroAuthority: number;
  readonly rcsAuthority: number;
  readonly localGravityG: number;
  readonly orbitalHandoffReady: boolean;
  readonly isOneillCylinder: boolean;
  readonly ceilingExceeded: boolean;
  readonly overOptionBWindow: boolean;
  readonly landingSafe: boolean;
  readonly landingWarning: string | null;
}

export type FlightAutopilotAltitudePresetId = 'low-180' | 'vista-650' | 'high-1600' | 'axis-072r';

export type FlightAutopilotHeadingSnapId = 'spinward' | 'rim-plus' | 'anti-spin' | 'rim-minus';

export type FlightAutopilotYieldReason =
  | 'manual-mode'
  | 'manual-key'
  | 'pointer-drag'
  | 'escape'
  | 'ring-change'
  | 'stop';

export interface FlightAutopilotAltitudePresetMeta {
  readonly id: FlightAutopilotAltitudePresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly baseAglM: number | null;
  readonly cylinderFrac?: number;
  readonly cylinderOnly?: boolean;
}

export interface FlightAutopilotHeadingSnapMeta {
  readonly id: FlightAutopilotHeadingSnapId;
  readonly label: string;
  readonly shortLabel: string;
  readonly headingDeg: number;
  readonly headingRad: number;
  readonly description: string;
}

export interface FlightAutopilotOneillCorridorStatus {
  readonly supported: boolean;
  readonly bandPairs: number;
  readonly stripKind: 'land' | 'window' | 'open';
  readonly stripIndex: number;
  readonly stripLabel: string;
  readonly layoutLabel: string;
  readonly guardStatus: 'steering' | 'armed' | 'off' | 'n/a';
  readonly guardLabel: string;
}

export interface FlightAutopilotPresetMeta {
  readonly id: FlightAutopilotPresetId;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly altitudePreset?: CruiseAltitudePreset;
  readonly targetAglM: number;
  readonly targetSpeedMps: number;
}

export interface FlightAutopilotCircuitWaypoint extends FlightAutopilotWaypoint {
  readonly label: string;
}

export interface FlightAutopilotCircuitPlan {
  readonly generatorId: string;
  readonly title: string;
  readonly waypoints: readonly FlightAutopilotCircuitWaypoint[];
}

export interface FlightAutopilotCircuitStatus {
  readonly active: boolean;
  readonly generatorId: string;
  readonly title: string;
  readonly stopIndex: number;
  readonly stopNumber: number;
  readonly stopCount: number;
  readonly stopLabel: string;
  readonly lapNumber: number;
  readonly completedLaps: number;
  readonly loop: boolean;
  readonly completed: boolean;
  readonly distanceToStopM: number;
  readonly readoutLabel: string;
}

export interface CircuitGeneratorProfile {
  readonly title: string;
  readonly stops: readonly [string, string, string, string];
  readonly defaultAglM: number;
  readonly speedMps: number;
}

export interface FlightAutopilotKeyEvent {
  readonly altKey: boolean;
  readonly shiftKey: boolean;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly code: string;
  readonly repeat?: boolean;
  readonly isComposing?: boolean;
  readonly keyCode?: number;
}

export interface FlightAutopilotPose {
  readonly pos: RingPos;
  readonly look: readonly [number, number];
}

export interface FlightAutopilotTelemetry {
  readonly preset: FlightAutopilotPresetId;
  readonly active: boolean;
  readonly altitudeM: number;
  readonly aglM: number;
  readonly targetAglM: number;
  readonly altitudePresetId: FlightAutopilotAltitudePresetId | null;
  readonly speedMps: number;
  readonly headingDeg: number;
  readonly headingSnapId: FlightAutopilotHeadingSnapId | null;
  readonly bankDeg: number;
  readonly activeGuards: readonly string[];
  readonly stayOnLandStrip: boolean;
  readonly supportsLandStrip: boolean;
  readonly corridor: FlightAutopilotOneillCorridorStatus;
  readonly contourFollow: boolean;
  readonly contourFollowActive: boolean;
  readonly contourTargetAglM: number;
  readonly contourBadgeLabel: string;
  readonly circuit: FlightAutopilotCircuitStatus;
  readonly orbital: FlightAutopilotOrbitalClimbStatus;
  readonly craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
}

export interface FlightAutopilotSession {
  preset: FlightAutopilotPresetId;
  pos: RingPos;
  yawRad: number;
  pitchRad: number;
  speedMps: number;
  verticalSpeedMps: number;
  desiredHeadingRad: number;
  altitudePresetId: FlightAutopilotAltitudePresetId | null;
  targetAglOverrideM: number | null;
  headingSnapId: FlightAutopilotHeadingSnapId | null;
  orbitTarget: FlightAutopilotTarget | null;
  stayOnLandStrip: boolean;
  contourFollow: boolean;
  contourTargetAglM: number;
  contourAglExplicit: boolean;
  circuitLoop: boolean;
  circuitPlan: FlightAutopilotCircuitPlan | null;
  guidance: FlightAutopilotState;
  lastGroundH: number;
  craftEnvelope: FlightAutopilotCraftEnvelopeSnapshot | null;
}
