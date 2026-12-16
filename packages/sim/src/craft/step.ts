// Pure deterministic RK2 craft integrator for suit boost, flycycle hover, and personal ship
// flight (docs/tasks/sim-flycycle-and-boost.md, Refs #331).
import type { Ground, RingSpec, Water } from '@arcward/core';
import {
  type CraftTuning,
  canStep,
  createCraftState,
  getAux,
  isCraftTier,
  isFinitePos,
  MAX_CRAFT_STEP_DT_S,
  MAX_CRAFT_TRAJECTORY_TICKS,
  resetCraftAux,
  safeControls,
  sampleCraftSupport,
  sanitisePos,
  tuningFor,
} from './step/shared.ts';
import { stepCraftTrajectoryTs, stepCraftTs } from './step/ts-stepper.ts';
import { DEFAULT_CRAFT_TUNING } from './tuning.ts';
import type { CraftControls, CraftState } from './types.ts';
import { runCraftLiveStepWasm } from './wasm/live.ts';
import { runCraftStepWasm } from './wasm.ts';

export {
  createCraftState,
  isCraftTier,
  isFinitePos,
  MAX_CRAFT_STEP_DT_S,
  MAX_CRAFT_TRAJECTORY_TICKS,
  resetCraftAux,
  sampleCraftSupport,
  sanitisePos,
  stepCraftTrajectoryTs,
  stepCraftTs,
};

/**
 * Advances `state` in place by one tick `dtS` under `controls`, mutating `state` with zero
 * heap allocations on the steady path (accelerating null-ground/water mounted tiers via WASM).
 */
export function stepCraft(
  state: CraftState,
  ring: RingSpec,
  ground: Ground | null,
  water: Water | null,
  rawControls: Readonly<CraftControls>,
  rawDtS: number,
  tuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (!Number.isFinite(rawDtS) || rawDtS <= 0 || !canStep(state, ring)) return state;
  // Clamp before dispatch so the WASM kernel and the TS reference integrate the same tick.
  const dtS = Math.min(rawDtS, MAX_CRAFT_STEP_DT_S);
  const controls = safeControls(rawControls);
  if (state.tier === 'flycycle' || state.tier === 'ship') {
    const aux = getAux(state);
    const tierTuning = tuningFor(tuning, state.tier);
    if (ground === null && water === null) {
      if (runCraftStepWasm(state, aux, ring, controls, dtS, 1, tierTuning)) {
        return state;
      }
    } else if (
      runCraftLiveStepWasm(
        state,
        aux,
        ring,
        ground,
        water,
        controls,
        dtS,
        sampleCraftSupport,
        tierTuning,
      )
    ) {
      return state;
    }
  }
  return stepCraftTs(state, ring, ground, water, controls, dtS, tuning);
}

/**
 * Batched free-space craft trajectory stepper (`ground === null && water === null`): steps `ticks`
 * consecutive fixed-`dtS` RK2 ticks in a single synchronous WASM call (or TS fallback).
 */
export function stepCraftTrajectory(
  state: CraftState,
  ring: RingSpec,
  rawControls: Readonly<CraftControls>,
  rawDtS: number,
  ticks: number,
  tuning: CraftTuning = DEFAULT_CRAFT_TUNING,
): CraftState {
  if (!Number.isFinite(rawDtS) || rawDtS <= 0 || !Number.isFinite(ticks) || ticks <= 0) {
    return state;
  }
  if (!canStep(state, ring)) return state;
  const count = Math.min(Math.floor(ticks), MAX_CRAFT_TRAJECTORY_TICKS);
  if (count <= 0) return state;
  const dtS = Math.min(rawDtS, MAX_CRAFT_STEP_DT_S);
  const controls = safeControls(rawControls);
  if (
    (state.tier === 'flycycle' || state.tier === 'ship') &&
    runCraftStepWasm(
      state,
      getAux(state),
      ring,
      controls,
      dtS,
      count,
      tuningFor(tuning, state.tier),
    )
  ) {
    return state;
  }
  return stepCraftTrajectoryTs(state, ring, controls, dtS, count, tuning);
}
