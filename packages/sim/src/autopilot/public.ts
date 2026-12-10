// Public exports for packages/sim/src/autopilot (#331, #2219).
export {
  AUTOPILOT_LOOKAHEAD_PROBES_M,
  CRUISE_AGL_PRESETS_M,
  CRUISE_SPEED_PRESETS_MPS,
  type CruiseAltitudePreset,
  CYLINDER_CAP_CORRIDOR_LIMIT_FRAC,
  CYLINDER_CAP_TURN_START_FRAC,
  CYLINDER_MAX_ALTITUDE_FRAC,
  createFlightAutopilotState,
  type FlightAutopilotHeightSampler,
  type FlightAutopilotInput,
  type FlightAutopilotMode,
  type FlightAutopilotSpec,
  type FlightAutopilotState,
  type FlightAutopilotTarget,
  type FlightAutopilotWaypoint,
  resetFlightAutopilotState,
  resolveAutopilotBandPairs,
  stepFlightAutopilot,
  stepFlightAutopilotBatch,
} from './autopilot.ts';
export { isAutopilotWasmActive } from './wasm/runtime.ts';
