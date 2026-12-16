// Deterministic Terrain-Following Cruise, Waypoint Intercept, Orbit Loiter &
// O'Neill Interior Corridor Autopilot (`packages/sim/src/autopilot/`, #331, #2219).
// Pure @arcward/detmath + @arcward/core IEEE-754 arithmetic, zero per-step heap allocations,
// exact wrap-safe `deltaPosS`, and strict O'Neill cylinder corridor & land-strip guards.
import { stepFlightAutopilotTs } from './autopilot/ts-stepper.ts';
import type { FlightAutopilotInput, FlightAutopilotState } from './autopilot/types.ts';
import { packAutopilotSlot, unpackAutopilotSlot } from './autopilot/wasm-pack.ts';
import {
  AUTOPILOT_MAX_BATCH,
  AUTOPILOT_SLOT_STRIDE_F64,
  getAutopilotWasmRuntime,
} from './wasm/runtime.ts';

export {
  isAutopilotPosOnOptionBWindow,
  resolveAutopilotBandPairs,
  wrapAutopilotAbsS,
} from './autopilot/geometry.ts';
export { detAtan2, detHypot2 } from './autopilot/math.ts';
export {
  AUTOPILOT_LOOKAHEAD_PROBES_M,
  AUTOPILOT_OPTION_B_WINDOW_MARGIN,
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
} from './autopilot/types.ts';

/**
 * Steps the deterministic terrain-following, waypoint intercept/orbit, and O'Neill cylinder
 * corridor autopilot in place with zero heap allocations. Uses the zero-import WAT/WASM
 * kernel when available and falls back transparently to bit-identical pure TS otherwise.
 */
export function stepFlightAutopilot(
  state: FlightAutopilotState,
  input: FlightAutopilotInput,
  dtS: number,
): FlightAutopilotState {
  if (!state || !input?.spec || !input.pos) return state;
  const rt = getAutopilotWasmRuntime();
  if (rt !== null) {
    packAutopilotSlot(rt.f64, 0, state, input, dtS);
    rt.exports.stepSlot(0);
    unpackAutopilotSlot(rt.f64, 0, state);
    return state;
  }
  return stepFlightAutopilotTs(state, input, dtS);
}

const batchValidIndices = new Int32Array(AUTOPILOT_MAX_BATCH);

/**
 * Steps a batch of autopilot states in place, chunking across up to `144` slots per WASM
 * `stepBatch` invocation (falling back transparently to bit-identical pure TS when unavailable).
 */
export function stepFlightAutopilotBatch(
  states: readonly FlightAutopilotState[],
  inputs: readonly FlightAutopilotInput[],
  dtS: number,
): void {
  if (!Array.isArray(states) || !Array.isArray(inputs)) return;
  const count = Math.min(states.length, inputs.length);
  if (count <= 0) return;
  const rt = getAutopilotWasmRuntime();
  if (rt === null) {
    for (let i = 0; i < count; i++) {
      const st = states[i];
      const inp = inputs[i];
      if (!st || !inp?.spec || !inp.pos) continue;
      stepFlightAutopilotTs(st, inp, dtS);
    }
    return;
  }
  const f64 = rt.f64;
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const st = states[i];
    const inp = inputs[i];
    if (!st || !inp?.spec || !inp.pos) continue;
    packAutopilotSlot(f64, packed * AUTOPILOT_SLOT_STRIDE_F64, st, inp, dtS);
    batchValidIndices[packed] = i;
    packed++;
    if (packed === AUTOPILOT_MAX_BATCH) {
      rt.exports.stepBatch(packed);
      for (let j = 0; j < packed; j++) {
        unpackAutopilotSlot(
          f64,
          j * AUTOPILOT_SLOT_STRIDE_F64,
          states[batchValidIndices[j] as number] as FlightAutopilotState,
        );
      }
      packed = 0;
    }
  }
  if (packed > 0) {
    rt.exports.stepBatch(packed);
    for (let j = 0; j < packed; j++) {
      unpackAutopilotSlot(
        f64,
        j * AUTOPILOT_SLOT_STRIDE_F64,
        states[batchValidIndices[j] as number] as FlightAutopilotState,
      );
    }
  }
}
