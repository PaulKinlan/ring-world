// Types and companion archetypes for `?flags=agent-explorer` — Live In-World AI Explorer
// Companion & Perception HUD powered by `@arcward/sim` `agent-api` (`#2359`).
import type { RingPos } from '@arcward/core';
import type {
  AgentAutopilotStatus,
  AgentLocalGrid,
  AgentNavMode,
  AgentRecoveryPhase,
  AgentSurroundings,
} from '@arcward/sim';

import type { AgentWorldSignalsState } from './signals.ts';

export const AGENT_EXPLORER_FLAG = 'agent-explorer';
export const AGENT_EXPLORER_HOTKEY_CODE = 'KeyG';
export const MAX_AGENT_COMPANIONS = 3;
export const MAX_REASONING_ENTRIES = 3;

export type AgentExplorerGoal =
  | 'landmark'
  | 'follow'
  | 'high_peak'
  | 'orbit_horizon'
  | 'scenic_circuit';
export type AgentExplorerPresetId = 'scout' | 'surveyor' | 'glider';
export type AgentAvatarForm = 'explorer' | 'flycycle' | 'ship';
export type AgentExplorerPersonaId =
  | 'scenic_surveyor'
  | 'coastal_scout'
  | 'oneill_strip_patrol'
  | 'high_soarer';

export interface AgentExplorerPersona {
  readonly id: AgentExplorerPersonaId;
  readonly label: string;
  readonly shortLabel: string;
  readonly summary: string;
  readonly defaultGoal: AgentExplorerGoal;
  readonly preferredAltitudeBand: string;
  readonly speedScale: number;
  readonly altitudeOffsetM: number;
  readonly waypointCadenceS: number;
  readonly waypointHopScale: number;
}

export interface AgentExplorerPreset {
  readonly id: AgentExplorerPresetId;
  readonly name: string;
  readonly role: string;
  readonly form: AgentAvatarForm;
  readonly navMode: AgentNavMode;
  readonly defaultGoal: AgentExplorerGoal;
  readonly cruiseSpeedMps: number;
  readonly cruiseAglM: number;
  readonly gridStepM: number;
}

export const AGENT_EXPLORER_PRESETS: readonly AgentExplorerPreset[] = [
  {
    id: 'scout',
    name: 'Scout',
    role: 'Ground trailblazer',
    form: 'explorer',
    navMode: 'walk',
    defaultGoal: 'landmark',
    cruiseSpeedMps: 6.5,
    cruiseAglM: 0,
    gridStepM: 6,
  },
  {
    id: 'surveyor',
    name: 'Surveyor',
    role: 'Ridge flycycle scout',
    form: 'flycycle',
    navMode: 'flycycle',
    defaultGoal: 'high_peak',
    cruiseSpeedMps: 26,
    cruiseAglM: 18,
    gridStepM: 28,
  },
  {
    id: 'glider',
    name: 'Glider',
    role: 'Horizon orbital cruiser',
    form: 'ship',
    navMode: 'ship',
    defaultGoal: 'orbit_horizon',
    cruiseSpeedMps: 48,
    cruiseAglM: 46,
    gridStepM: 64,
  },
];

export const AGENT_GOAL_LABELS: Readonly<Record<AgentExplorerGoal, string>> = {
  landmark: 'Explore Landmark',
  follow: 'Follow Me',
  high_peak: 'Scout High Peak',
  orbit_horizon: 'Orbit Horizon',
  scenic_circuit: 'Scenic Circuit',
};

export interface AgentScenicCircuitStop {
  readonly index: number;
  readonly label: string;
  readonly pos: RingPos;
  readonly stripStatus: AgentHabitatStripStatus;
}

export interface AgentScenicCircuitProgress {
  readonly stopIndex: number;
  readonly totalStops: number;
  readonly stopLabel: string;
  readonly bearingDeg: number;
  readonly distanceM: number;
  readonly stops: readonly AgentScenicCircuitStop[];
}

export interface AgentReasoningEntry {
  readonly simTimeS: number;
  readonly text: string;
}

export type AgentHabitatStripStatus = 'continuous' | 'land' | 'window';

export interface AgentExplorerSnapshot {
  readonly id: string;
  readonly presetId: AgentExplorerPresetId;
  readonly personaId: AgentExplorerPersonaId;
  readonly personaLabel: string;
  readonly name: string;
  readonly form: AgentAvatarForm;
  readonly goal: AgentExplorerGoal;
  readonly paused: boolean;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly bearingDeg: number;
  readonly distanceToGoalM: number;
  readonly status: AgentAutopilotStatus;
  readonly recoveryPhase: AgentRecoveryPhase;
  readonly targetLabel: string;
  readonly intent: string;
  readonly generatorId: string;
  readonly generatorLabel: string;
  readonly biomeLabel: string;
  readonly effectiveGravityG: number;
  readonly stripStatus: AgentHabitatStripStatus;
  readonly stripIndex: number;
  readonly stripCount: number;
  readonly avoidedWindowStrips: number;
  readonly isCylinder: boolean;
  readonly circuit: AgentScenicCircuitProgress | null;
  readonly reasoning: readonly AgentReasoningEntry[];
  readonly grid: AgentLocalGrid | null;
  readonly surroundings: AgentSurroundings | null;
  readonly worldSignals?: AgentWorldSignalsState;
}

/** Exact avatar entry format consumed by `ExplorerAvatarsPass` (`arcward:explorer-avatars`). */
export interface ExplorerAvatarBridgeItem {
  readonly id: string;
  readonly actorKind: 'agent';
  readonly form: AgentAvatarForm;
  readonly pos: RingPos;
  readonly yawRad: number;
  readonly pitchRad: number;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
}

export interface ExplorerAvatarsBridgeDetail {
  readonly ringKey: string;
  readonly hideAgents: boolean;
  readonly clear: boolean;
  readonly avatars: readonly ExplorerAvatarBridgeItem[];
}
