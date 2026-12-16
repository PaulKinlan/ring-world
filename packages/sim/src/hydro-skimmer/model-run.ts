// Deterministic continental river hydro-skimmer run solver with WASM fast path and
// pure IEEE-754 TypeScript fallback (`model.ts`, Refs #173 Mechanic #5).
import type { RingPos } from '@arcward/core';
import {
  createChannelCraftParams,
  createHydroSkimmerTelemetry,
  resolveChannelCraftParamsInto,
} from './model-evaluate.ts';
import {
  clamp,
  exactSkimmerSqrt,
  isFiniteHydroSkimmerPos,
  isValidHydroSkimmerRing,
  normZero,
  offsetHydroSkimmerPosInPlace,
  ZERO_RING_POS,
} from './model-math.ts';
import { createHydroSkimmerState, stepHydroSkimmerCore } from './model-step.ts';
import {
  HYDRO_SKIMMER_STANDARD_G_MPS2,
  type HydroSkimmerRingInput,
  type RiverSkimRunInput,
  type RiverSkimRunResult,
  type RiverSkimSample,
} from './types.ts';
import { createHydroSkimmerWasmSummary, solveRiverSkimRunWasmInto } from './wasm/runtime.ts';

const runParamsScratch = createChannelCraftParams();
const wasmRunSummaryScratch = createHydroSkimmerWasmSummary();

function invalidRunResult(rideMode: 'downstream' | 'upstream'): RiverSkimRunResult {
  return {
    valid: false,
    rideMode,
    durationS: 0,
    distanceM: 0,
    finalSpeedMps: 0,
    peakSpeedMps: 0,
    finalRegime: 'displacement',
    reachedFoilBorne: false,
    foilTakeoffTimeS: -1,
    foilTimeFraction: 0,
    cavitated: false,
    gliderHandoffAchieved: false,
    peakGliderClimbRateMps: 0,
    peakCoriolisAccelMps2: 0,
    minFoilDragDropRatio: 1,
    totalPropulsionWorkJ: 0,
    totalWakeEnergyJ: 0,
    energyPerKmJ: 0,
    endPos: { ts0: 0, s: 0, u: 0, h: 0 },
    samples: [],
  };
}

/**
 * Solves a deterministic continental river hydro-skimmer run along a river channel,
 * tracking foil takeoff time, drag-drop efficiency, cavitation, wake energy, and
 * rim-cascade mist-thermal glider handoff readiness.
 */
export function solveRiverSkimRun(
  spec: HydroSkimmerRingInput | null | undefined,
  input: RiverSkimRunInput | null | undefined,
): RiverSkimRunResult {
  const rideMode: 'downstream' | 'upstream' =
    input?.rideMode === 'upstream' ? 'upstream' : 'downstream';
  if (
    !isValidHydroSkimmerRing(spec) ||
    !input?.channel ||
    !Number.isFinite(input.channel.currentSpeedMps)
  ) {
    return invalidRunResult(rideMode);
  }

  const durationS = clamp(input.durationS ?? 30, 1, 600);
  const autoStepS = clamp(durationS / 60, 0.05, 2.0);
  const stepS = Number.isFinite(input.stepS) ? clamp(input.stepS as number, 0.02, 2.0) : autoStepS;
  const thrustN = clamp(input.thrustN ?? 1600, -1e6, 1e6);
  const initialSpeed = clamp(input.initialSpeedMps ?? 0, 0, 200);
  const rideSign = rideMode === 'upstream' ? -1 : 1;

  const g0 = spec.gravityG * HYDRO_SKIMMER_STANDARD_G_MPS2;
  const p = resolveChannelCraftParamsInto(input.channel, input.craft, runParamsScratch);

  const steps = Math.min(2000, Math.max(1, Math.ceil(durationS / stepS)));
  const dt = durationS / steps;
  const sampleCap = Math.round(clamp(input.recordSamples ?? 0, 0, 128));

  const basePos = isFiniteHydroSkimmerPos(input.startPos) ? input.startPos : ZERO_RING_POS;
  const startHeightM = normZero(basePos.h);
  const wasmSamples: RiverSkimSample[] = [];
  if (
    solveRiverSkimRunWasmInto(
      spec.radiusM,
      g0,
      initialSpeed,
      startHeightM,
      durationS,
      dt,
      thrustN,
      rideSign,
      p.currentSpeed,
      p.flowS,
      p.flowU,
      p.slopeGrade,
      p.cascadeUpdraft,
      p.massKg,
      p.foilAreaM2,
      p.foilClMax,
      p.foilDepthM,
      p.cavitationIndex,
      p.hullAreaM2,
      p.aeroDragAreaM2,
      p.gliderLaunch1GMps,
      steps,
      sampleCap,
      wasmRunSummaryScratch,
      sampleCap >= 2 ? wasmSamples : null,
    )
  ) {
    const endPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetHydroSkimmerPosInPlace(basePos, 0, 0, startHeightM, spec.circumferenceM, endPos);
    offsetHydroSkimmerPosInPlace(
      endPos,
      wasmRunSummaryScratch.distanceM * p.flowS * rideSign,
      wasmRunSummaryScratch.distanceM * p.flowU * rideSign,
      wasmRunSummaryScratch.finalHeightM,
      spec.circumferenceM,
      endPos,
    );
    const energyPerKmJ =
      wasmRunSummaryScratch.distanceM > 1e-6
        ? (wasmRunSummaryScratch.totalPropulsionWorkJ * 1000) / wasmRunSummaryScratch.distanceM
        : 0;
    return {
      valid: true,
      rideMode,
      durationS: wasmRunSummaryScratch.timeS,
      distanceM: wasmRunSummaryScratch.distanceM,
      finalSpeedMps: wasmRunSummaryScratch.finalSpeedMps,
      peakSpeedMps: wasmRunSummaryScratch.peakSpeedMps,
      finalRegime: wasmRunSummaryScratch.finalRegime,
      reachedFoilBorne: wasmRunSummaryScratch.foilTakeoffTimeS >= 0,
      foilTakeoffTimeS: wasmRunSummaryScratch.foilTakeoffTimeS,
      foilTimeFraction: normZero(
        clamp(wasmRunSummaryScratch.foilTimeS / Math.max(wasmRunSummaryScratch.timeS, 1e-9), 0, 1),
      ),
      cavitated: wasmRunSummaryScratch.cavitated,
      gliderHandoffAchieved: wasmRunSummaryScratch.gliderHandoffAchieved,
      peakGliderClimbRateMps: wasmRunSummaryScratch.peakGliderClimbRateMps,
      peakCoriolisAccelMps2: wasmRunSummaryScratch.peakCoriolisAccelMps2,
      minFoilDragDropRatio: wasmRunSummaryScratch.minFoilDragDropRatio,
      totalPropulsionWorkJ: wasmRunSummaryScratch.totalPropulsionWorkJ,
      totalWakeEnergyJ: wasmRunSummaryScratch.totalWakeEnergyJ,
      energyPerKmJ: normZero(energyPerKmJ),
      endPos,
      samples: wasmSamples,
    };
  }

  const omega = exactSkimmerSqrt(g0 * spec.radiusM) / spec.radiusM;
  const state = createHydroSkimmerState(
    spec,
    input.startPos,
    initialSpeed,
    input.channel,
    rideMode,
  );
  const scratch = createHydroSkimmerTelemetry();

  let foilTakeoffTimeS = -1;
  let cavitated = false;
  let gliderHandoffAchieved = false;
  let peakGliderClimbRateMps = 0;
  let minFoilDragDropRatio = 1;

  const rawSamples: RiverSkimSample[] = [];

  for (let i = 0; i < steps; i++) {
    const tel = stepHydroSkimmerCore(
      spec.radiusM,
      spec.circumferenceM,
      g0,
      omega,
      state,
      dt,
      thrustN,
      rideSign,
      p.currentSpeed,
      p.flowS,
      p.flowU,
      p.slopeGrade,
      p.channelWidth,
      p.bendCurv,
      p.cascadeUpdraft,
      p.cascadeMist,
      p.massKg,
      p.foilAreaM2,
      p.foilClMax,
      p.foilDepthM,
      p.cavitationIndex,
      p.hullAreaM2,
      p.aeroDragAreaM2,
      p.maxSafeBankRatio,
      p.gliderLaunch1GMps,
      scratch,
      false,
    );
    if (foilTakeoffTimeS < 0 && tel.regime === 'foil-borne') {
      foilTakeoffTimeS = state.timeS;
    }
    if (tel.cavitating) cavitated = true;
    if (tel.gliderHandoffReady) gliderHandoffAchieved = true;
    if (tel.gliderClimbRateMps > peakGliderClimbRateMps) {
      peakGliderClimbRateMps = tel.gliderClimbRateMps;
    }
    if (tel.foilDragDropRatio < minFoilDragDropRatio) {
      minFoilDragDropRatio = tel.foilDragDropRatio;
    }
    if (sampleCap >= 2) {
      rawSamples.push({
        timeS: state.timeS,
        distanceM: state.distanceM,
        groundSpeedMps: state.groundSpeedMps,
        waterRelativeSpeedMps: state.waterRelativeSpeedMps,
        regime: tel.regime,
        foilFraction: tel.foilFraction,
        totalDragForceN: tel.totalDragForceN,
        wakePowerW: tel.wakePowerW,
        gliderHandoffReady: tel.gliderHandoffReady,
      });
    }
  }

  offsetHydroSkimmerPosInPlace(
    state.pos,
    state.distanceM * p.flowS * rideSign,
    state.distanceM * p.flowU * rideSign,
    state.pos.h,
    spec.circumferenceM,
    state.pos,
  );

  let samples: RiverSkimSample[] = [];
  if (sampleCap >= 2 && rawSamples.length > 0) {
    if (rawSamples.length <= sampleCap) {
      samples = rawSamples;
    } else {
      for (let j = 0; j < sampleCap; j++) {
        const idx = Math.round((j / (sampleCap - 1)) * (rawSamples.length - 1));
        const item = rawSamples[idx];
        if (item) samples.push(item);
      }
    }
  }

  const energyPerKmJ =
    state.distanceM > 1e-6 ? (state.totalPropulsionWorkJ * 1000) / state.distanceM : 0;

  return {
    valid: true,
    rideMode,
    durationS: state.timeS,
    distanceM: state.distanceM,
    finalSpeedMps: state.groundSpeedMps,
    peakSpeedMps: state.peakSpeedMps,
    finalRegime: state.regime,
    reachedFoilBorne: foilTakeoffTimeS >= 0,
    foilTakeoffTimeS: normZero(foilTakeoffTimeS),
    foilTimeFraction: normZero(clamp(state.foilTimeS / Math.max(state.timeS, 1e-9), 0, 1)),
    cavitated,
    gliderHandoffAchieved,
    peakGliderClimbRateMps: normZero(peakGliderClimbRateMps),
    peakCoriolisAccelMps2: state.peakCoriolisAccelMps2,
    minFoilDragDropRatio: normZero(minFoilDragDropRatio),
    totalPropulsionWorkJ: state.totalPropulsionWorkJ,
    totalWakeEnergyJ: state.totalWakeEnergyJ,
    energyPerKmJ: normZero(energyPerKmJ),
    endPos: {
      ts0: state.pos.ts0,
      s: state.pos.s,
      u: state.pos.u,
      h: state.pos.h,
    },
    samples,
  };
}
