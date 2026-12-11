// Shared deterministic types, constants, and bounds for Arcward's MCP & WebMCP agent surface
// (`packages/sim/src/agent-api/`, Lens 4 Phase 1A). Pure-CPU, zero DOM / WebGPU dependencies.
import type { Feature, Ground, InputState, RingPos, Water } from '@arcward/core';
import type { RingContext } from '@arcward/worldgen';
import type { CraftTier } from '../craft/types.ts';
import type { PresenceCluster } from '../presence/types.ts';
import type { TerminatorPhase } from '../thermals/types.ts';
import type { WaterMode } from '../water/state.ts';

/** Wire version for structured agent perception and navigation responses. */
export const AGENT_API_VERSION = 1;

/** Feature flag enabling in-browser WebMCP (`navigator.modelContext`) integration. */
export const WEBMCP_FLAG = 'webmcp';

/** Default ego-oriented local grid dimension (`17×17` cells). */
export const DEFAULT_LOCAL_GRID_SIZE = 17;
/** Minimum supported local grid dimension (odd integer). */
export const MIN_LOCAL_GRID_SIZE = 5;
/** Maximum supported local grid dimension (odd integer). */
export const MAX_LOCAL_GRID_SIZE = 33;

/** Default radar scan radius around the explorer, metres. */
export const DEFAULT_RADAR_RADIUS_M = 2_000;
/** Default maximum sorted radar contacts returned per observation. */
export const DEFAULT_RADAR_MAX_ITEMS = 24;
/** Hard upper bound on radar contacts returned in one observation. */
export const MAX_RADAR_ITEMS = 64;

/** Default autopilot time budget per `move_to` call, simulated seconds. */
export const DEFAULT_AUTOPILOT_MAX_DURATION_S = 30;
/** Hard upper bound on simulated seconds per single `move_to` call. */
export const MAX_AUTOPILOT_DURATION_S = 60;

/** Distinguishes human explorers from AI agents across presence, radar, and op-logs. */
export type AgentActorKind = 'human' | 'agent';

/** Compact 1-character terrain/water surface classification for ego local grids. */
export type AgentSurfaceCode = 'W' | 'S' | 'G' | 'R' | 'I' | 'F' | 'B' | '?';

/** Closed radar contact categories returned by `observeSurroundings`. */
export type AgentRadarKind =
  | 'landmark'
  | 'explorer'
  | 'cairn'
  | 'echo_stone'
  | 'thermal'
  | 'acoustic';

/** Optional spatial audio cue bridged from `@arcward/audio` / audio captions into agent perception. */
export interface AgentAcousticCue {
  readonly id: string;
  readonly kind: string;
  readonly pos: RingPos;
  readonly intensity: number;
  readonly caption: string;
}

/** One sorted spatial radar contact around the explorer. */
export interface AgentRadarItem {
  readonly id: string;
  readonly kind: AgentRadarKind;
  readonly subkind: string;
  /** Compass bearing in `[0, 360)` degrees (`0 = +s spinward`, `90 = +u starboard`). */
  readonly bearingDeg: number;
  /** Signed bearing relative to explorer's current yaw in `(-180, 180]` degrees (+ right/starboard). */
  readonly relBearingDeg: number;
  /** Horizontal distance along the ring surface, metres. */
  readonly distM: number;
  /** Target elevation minus explorer foot elevation, metres. */
  readonly elevDeltaM: number;
  /** Concise deterministic human/LLM-readable summary (closed vocabulary / metadata, no raw user free text). */
  readonly summary: string;
  readonly pos: RingPos;
  readonly actorKind?: AgentActorKind;
}

export type AgentStuckSuggestion = 'sidestep_left' | 'sidestep_right' | 'jump' | 'flycycle' | null;

/** Forward obstacle/hazard probe advising the agent or autopilot when terrain blocks travel. */
export interface AgentStuckHint {
  readonly blockedAhead: boolean;
  readonly slopeDegAhead: number;
  readonly waterDepthAheadM: number;
  readonly suggest: AgentStuckSuggestion;
}

/** Snapshot of local sky, lighting, atmosphere, gravity, and thermal conditions. */
export interface AgentEnvironment {
  readonly dayFraction: number;
  readonly sunVisible: number;
  readonly terminatorPhase: TerminatorPhase;
  readonly thermalLiftMps: number;
  readonly effectiveG: number;
  readonly airDensity: number;
}

/** Snapshot of explorer kinematics, locomotion mode, and ground/water contact. */
export interface AgentPose {
  readonly pos: RingPos;
  readonly yawDeg: number;
  readonly pitchDeg: number;
  readonly mode: 'walk' | 'fly';
  readonly craftTier: CraftTier;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  readonly speedMps: number;
  readonly aglM: number;
  readonly grounded: boolean;
  readonly overWater: boolean;
  readonly waterMode: WaterMode;
}

/** Channel-1 structured spatial observation returned by `observeSurroundings`. */
export interface AgentSurroundings {
  readonly version: typeof AGENT_API_VERSION;
  readonly tick: number;
  /** Time currently on show (`world.clock.timeS`; moved by pause/speed/jump previews). */
  readonly simTimeS: number;
  /** Authoritative ring time (`ringNowS(world.clock)`); equals `simTimeS` in `free` mode. */
  readonly ringTimeS: number;
  readonly pose: AgentPose;
  readonly environment: AgentEnvironment;
  readonly radar: readonly AgentRadarItem[];
  readonly stuckHint: AgentStuckHint;
}

/** Optional providers and limits for `observeSurroundings`. */
export interface AgentObserveOptions {
  readonly ground?: Ground | null;
  readonly water?: Water | null;
  readonly ctx?: RingContext | null;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly presenceClusters?: readonly (PresenceCluster & {
    readonly actorKind?: AgentActorKind;
  })[];
  readonly acousticCues?: readonly AgentAcousticCue[];
  readonly radiusM?: number;
  readonly maxItems?: number;
  readonly walkableMaxSlopeDeg?: number;
}

/** Overlay marker projected onto an ego-oriented local grid cell. */
export interface AgentGridOverlay {
  readonly row: number;
  readonly col: number;
  readonly kind: AgentRadarKind;
  readonly id: string;
  readonly label: string;
}

/** Channel-2 quantized ego-oriented terrain/biome/walkability mini-map. */
export interface AgentLocalGrid {
  readonly version: typeof AGENT_API_VERSION;
  readonly size: number;
  readonly stepM: number;
  readonly originPos: RingPos;
  readonly yawDeg: number;
  readonly originHeightM: number;
  /** Row-major `size * size` integer decimetres relative to `originHeightM` (row 0 = farthest ahead). */
  readonly elevDeltaDm: readonly number[];
  /** Row-major `size * size` string of `AgentSurfaceCode` characters. */
  readonly surface: string;
  /** Row-major `size * size` string of `'1'` (walkable) / `'0'` (blocked/steep/deep water/rim). */
  readonly walkable: string;
  readonly overlays: readonly AgentGridOverlay[];
}

/** Options for `sampleLocalGrid`. */
export interface AgentLocalGridOptions {
  readonly size?: number;
  readonly stepM?: number;
  readonly ground?: Ground | null;
  readonly water?: Water | null;
  readonly ctx?: RingContext | null;
  readonly featuresOverride?: readonly Feature[] | null;
  readonly presenceClusters?: readonly (PresenceCluster & {
    readonly actorKind?: AgentActorKind;
  })[];
  readonly walkableMaxSlopeDeg?: number;
}

/** High-level navigation locomotion modes enforced through real sim physics (never teleports). */
export type AgentNavMode = 'walk' | 'glide' | 'flycycle' | 'ship';

export type AgentNavTarget =
  | { readonly kind: 'pos'; readonly pos: RingPos }
  | { readonly kind: 'bearing'; readonly bearingDeg: number; readonly distM: number };

export interface AgentAutopilotConfig {
  readonly target: AgentNavTarget;
  readonly mode?: AgentNavMode;
  readonly arrivalRadiusM?: number;
  readonly maxDurationS?: number;
  readonly run?: boolean;
  readonly allowModeEscalation?: boolean;
  readonly walkableMaxSlopeDeg?: number;
  readonly ground?: Ground | null;
  readonly water?: Water | null;
}

export type AgentRecoveryPhase = 'none' | 'tangent_a' | 'tangent_b' | 'flank';

export interface AgentAutopilotState {
  active: boolean;
  targetPos: RingPos;
  mode: AgentNavMode;
  ticksElapsed: number;
  maxTicks: number;
  arrivalRadiusM: number;
  run: boolean;
  allowModeEscalation: boolean;
  walkableMaxSlopeDeg: number;
  lastProgressPos: RingPos;
  bestDistM: number;
  ticksSinceProgress: number;
  recoveryPhase: AgentRecoveryPhase;
  recoveryTicks: number;
  recoveryDir: 1 | -1;
  recoveryAttempts: number;
  jumpPressCount: number;
  totalDistanceM: number;
}

export type AgentAutopilotStatus = 'moving' | 'arrived' | 'stuck' | 'timeout';

export interface AgentAutopilotStepResult {
  readonly status: AgentAutopilotStatus;
  readonly distanceRemainingM: number;
  readonly bearingDeg: number;
  readonly relBearingDeg: number;
  readonly input: InputState;
  readonly lookYawRad: number;
  readonly lookPitchRad: number;
  readonly recoveryActive: boolean;
  readonly stuckHint: AgentStuckHint;
}

export interface AgentAutopilotRunResult {
  readonly status: AgentAutopilotStatus;
  readonly ticksRun: number;
  readonly elapsedSimS: number;
  readonly distanceRemainingM: number;
  readonly finalPos: RingPos;
  readonly recoveryAttempts: number;
  readonly surroundings: AgentSurroundings;
}

export type AgentScoutGoal =
  | 'overlook'
  | 'waterfall'
  | 'ruin'
  | 'transit'
  | 'rim_cascade'
  | 'nearest_explorer';

export interface AgentScoutCandidate {
  readonly id: string;
  readonly kind: AgentRadarKind;
  readonly subkind: string;
  readonly pos: RingPos;
  readonly distM: number;
  readonly bearingDeg: number;
  readonly relBearingDeg: number;
  readonly elevDeltaM: number;
  readonly score: number;
  readonly summary: string;
}
