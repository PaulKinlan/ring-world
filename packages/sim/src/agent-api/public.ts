// Public exports for packages/sim/src/agent-api (Lens 4 Phase 1A — MCP & WebMCP foundation).
export {
  createAutopilotState,
  runAutopilotSimulation,
  stepAutopilot,
} from './autopilot.ts';
export { sampleLocalGrid } from './grid.ts';
export {
  observeSurroundings,
  probeForwardStuckHint,
  scoutCandidates,
} from './observe.ts';
export {
  isAgentPosOnOptionBWindow,
  resolveAgentOptionBBandPairs,
  wrapAgentAbsS,
  wrapAgentDeltaS,
} from './option-b.ts';
export {
  AGENT_API_VERSION,
  type AgentAcousticCue,
  type AgentActorKind,
  type AgentAutopilotConfig,
  type AgentAutopilotRunResult,
  type AgentAutopilotState,
  type AgentAutopilotStatus,
  type AgentAutopilotStepResult,
  type AgentEnvironment,
  type AgentGridOverlay,
  type AgentLocalGrid,
  type AgentLocalGridOptions,
  type AgentNavMode,
  type AgentNavTarget,
  type AgentObserveOptions,
  type AgentPose,
  type AgentRadarItem,
  type AgentRadarKind,
  type AgentRecoveryPhase,
  type AgentScoutCandidate,
  type AgentScoutGoal,
  type AgentStuckHint,
  type AgentStuckSuggestion,
  type AgentSurfaceCode,
  type AgentSurroundings,
  DEFAULT_AUTOPILOT_MAX_DURATION_S,
  DEFAULT_LOCAL_GRID_SIZE,
  DEFAULT_RADAR_MAX_ITEMS,
  DEFAULT_RADAR_RADIUS_M,
  MAX_AUTOPILOT_DURATION_S,
  MAX_LOCAL_GRID_SIZE,
  MAX_RADAR_ITEMS,
  MIN_LOCAL_GRID_SIZE,
  WEBMCP_FLAG,
} from './types.ts';
