// Pure deterministic high-speed craft overdrive, thermal cooling, sonic-cone telemetry,
// aerobatic maneuvers (barrel-roll evade, high-G split-S, thermal slingshot), and
// boost-gate / canyon-skim chain combo physics.
// Zero Math.random, zero Date.now, zero wall-clock reads, zero per-tick allocations in `*Into`.

import {
  detAsinUnit,
  detCos2Pi,
  detExpNeg,
  detSin2Pi,
  detSinQ1,
  isManeuverPosOnOptionBWindow,
  isValidManeuverState,
  MANEUVER_OPTION_B_WINDOW_MARGIN,
  resolveManeuverOptionBBandPairs,
  wrapManeuverAbsS,
  wrapManeuverDeltaS,
} from './overdrive-math.ts';
import { stepCraftManeuversIntoTs } from './overdrive-step-ts.ts';
import {
  computeCoolingRatePerS,
  computeLocalSpeedOfSoundMps,
  computeSonicConeTelemetry,
  computeSonicConeTelemetryInto,
  createCraftManeuverState,
  createManeuverStepOutput,
  getCraftManeuverProfile,
  resetCraftManeuverState,
} from './overdrive-telemetry.ts';
import {
  checkBoostGatePass,
  recordBoostGatePass,
  triggerBarrelRoll,
  triggerBoostPulse,
  triggerSplitSTurn,
} from './overdrive-triggers.ts';
import { packManeuverSlot, unpackManeuverSlot } from './overdrive-wasm.ts';
import type { CraftManeuverInput, CraftManeuverState, CraftManeuverStepOutput } from './types.ts';
import {
  getManeuversWasmRuntime,
  MANEUVER_MAX_BATCH,
  MANEUVER_SLOT_BASE_BYTES,
  MANEUVER_SLOT_BASE_F64,
  MANEUVER_SLOT_STRIDE_F64,
} from './wasm/runtime.ts';

export {
  checkBoostGatePass,
  computeCoolingRatePerS,
  computeLocalSpeedOfSoundMps,
  computeSonicConeTelemetry,
  computeSonicConeTelemetryInto,
  createCraftManeuverState,
  createManeuverStepOutput,
  detAsinUnit,
  detCos2Pi,
  detExpNeg,
  detSin2Pi,
  detSinQ1,
  getCraftManeuverProfile,
  isManeuverPosOnOptionBWindow,
  MANEUVER_OPTION_B_WINDOW_MARGIN,
  recordBoostGatePass,
  resetCraftManeuverState,
  resolveManeuverOptionBBandPairs,
  triggerBarrelRoll,
  triggerBoostPulse,
  triggerSplitSTurn,
  wrapManeuverAbsS,
  wrapManeuverDeltaS,
};

const maneuverBatchValidIndices = new Int32Array(MANEUVER_MAX_BATCH);

/**
 * Advances overdrive thermal/capacitor physics, aerobatic maneuvers, thermal slingshots,
 * canyon-skim/chain combos, and Mach sonic-cone telemetry in place into `out` (zero allocations).
 * Uses the zero-import WAT/WASM kernel when available and falls back transparently to pure TS.
 */
export function stepCraftManeuversInto(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
  out: CraftManeuverStepOutput,
): CraftManeuverStepOutput {
  if (!isValidManeuverState(state) || !input || typeof input !== 'object' || !out) {
    return out;
  }
  const rt = getManeuversWasmRuntime();
  if (rt !== null) {
    packManeuverSlot(rt.f64, MANEUVER_SLOT_BASE_F64, state, input, dtS);
    rt.exports.stepSlot(MANEUVER_SLOT_BASE_BYTES);
    return unpackManeuverSlot(rt.f64, MANEUVER_SLOT_BASE_F64, state, out);
  }
  return stepCraftManeuversIntoTs(state, input, dtS, out);
}

/**
 * Advances a batch of craft maneuver states in place, chunking up to `126` craft per WASM
 * `stepBatch` invocation (falling back transparently to bit-identical pure TS when unavailable).
 */
export function stepCraftManeuversBatch(
  states: readonly CraftManeuverState[],
  inputs: readonly CraftManeuverInput[],
  dtS: number,
  outs: readonly CraftManeuverStepOutput[],
): void {
  if (!Array.isArray(states) || !Array.isArray(inputs) || !Array.isArray(outs)) return;
  const count = Math.min(states.length, Math.min(inputs.length, outs.length));
  if (count <= 0) return;
  const rt = getManeuversWasmRuntime();
  if (rt === null) {
    for (let i = 0; i < count; i++) {
      const st = states[i];
      const inp = inputs[i];
      const o = outs[i];
      if (!isValidManeuverState(st) || !inp || typeof inp !== 'object' || !o) continue;
      stepCraftManeuversIntoTs(st, inp, dtS, o);
    }
    return;
  }
  const f64 = rt.f64;
  let packed = 0;
  for (let i = 0; i < count; i++) {
    const st = states[i];
    const inp = inputs[i];
    const o = outs[i];
    if (!isValidManeuverState(st) || !inp || typeof inp !== 'object' || !o) continue;
    packManeuverSlot(f64, MANEUVER_SLOT_BASE_F64 + packed * MANEUVER_SLOT_STRIDE_F64, st, inp, dtS);
    maneuverBatchValidIndices[packed] = i;
    packed++;
    if (packed === MANEUVER_MAX_BATCH) {
      rt.exports.stepBatch(packed);
      for (let j = 0; j < packed; j++) {
        const idx = maneuverBatchValidIndices[j] as number;
        unpackManeuverSlot(
          f64,
          MANEUVER_SLOT_BASE_F64 + j * MANEUVER_SLOT_STRIDE_F64,
          states[idx] as CraftManeuverState,
          outs[idx] as CraftManeuverStepOutput,
        );
      }
      packed = 0;
    }
  }
  if (packed > 0) {
    rt.exports.stepBatch(packed);
    for (let j = 0; j < packed; j++) {
      const idx = maneuverBatchValidIndices[j] as number;
      unpackManeuverSlot(
        f64,
        MANEUVER_SLOT_BASE_F64 + j * MANEUVER_SLOT_STRIDE_F64,
        states[idx] as CraftManeuverState,
        outs[idx] as CraftManeuverStepOutput,
      );
    }
  }
}

/** Convenience wrapper allocating a fresh `CraftManeuverStepOutput`. */
export function stepCraftManeuvers(
  state: CraftManeuverState,
  input: CraftManeuverInput,
  dtS: number,
): CraftManeuverStepOutput {
  return stepCraftManeuversInto(state, input, dtS, createManeuverStepOutput());
}
