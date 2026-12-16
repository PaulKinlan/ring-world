// Midpoint state creation and zero-allocation live stepping for river hydro-skimmers
// (`model.ts`, Refs #173 Mechanic #5).
import type { RingPos } from '@arcward/core';
import {
  createChannelCraftParams,
  createHydroSkimmerTelemetry,
  evaluateHydroSkimmerCore,
  resolveChannelCraftParamsInto,
} from './model-evaluate.ts';
import {
  clamp,
  exactSkimmerSqrt,
  isFiniteHydroSkimmerPos,
  isValidHydroSkimmerRing,
  normalizeFlowDir,
  normZero,
  offsetHydroSkimmerPosInPlace,
} from './model-math.ts';
import {
  HYDRO_SKIMMER_STANDARD_G_MPS2,
  type HydroSkimmerCraftConfig,
  type HydroSkimmerRingInput,
  type HydroSkimmerStepState,
  type HydroSkimmerTelemetry,
  type MutableHydroSkimmerTelemetry,
  type RiverChannelInput,
} from './types.ts';

const stepParamsScratch = createChannelCraftParams();

/** Creates a reusable mutable `HydroSkimmerStepState` for zero-alloc live stepping. */
export function createHydroSkimmerState(
  spec: HydroSkimmerRingInput | null | undefined,
  startPos: Readonly<RingPos> | null | undefined,
  initialSpeedMps = 0,
  channel?: RiverChannelInput | null,
  rideMode: 'downstream' | 'upstream' = 'downstream',
): HydroSkimmerStepState {
  const valid = isValidHydroSkimmerRing(spec) && Number.isFinite(initialSpeedMps);
  if (!valid || !spec) {
    return {
      valid: false,
      timeS: 0,
      distanceM: 0,
      velSMps: 0,
      velUMps: 0,
      groundSpeedMps: 0,
      waterRelativeSpeedMps: 0,
      regime: 'displacement',
      foilFraction: 0,
      cavitating: false,
      gliderHandoffReady: false,
      gliderClimbRateMps: 0,
      totalPropulsionWorkJ: 0,
      totalWakeEnergyJ: 0,
      peakSpeedMps: 0,
      peakCoriolisAccelMps2: 0,
      foilTimeS: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    };
  }

  const flow = normalizeFlowDir(channel?.flowDirS, channel?.flowDirU);
  const rideSign = rideMode === 'upstream' ? -1 : 1;
  const speed = Math.max(0, initialSpeedMps);
  const pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  offsetHydroSkimmerPosInPlace(
    isFiniteHydroSkimmerPos(startPos) ? startPos : { ts0: 0, s: 0, u: 0, h: 0 },
    0,
    0,
    isFiniteHydroSkimmerPos(startPos) ? startPos.h : 0,
    spec.circumferenceM,
    pos,
  );
  return {
    valid: true,
    timeS: 0,
    distanceM: 0,
    velSMps: normZero(speed * flow.s * rideSign),
    velUMps: normZero(speed * flow.u * rideSign),
    groundSpeedMps: normZero(speed),
    waterRelativeSpeedMps: normZero(
      Math.abs(speed - rideSign * Math.max(0, channel?.currentSpeedMps ?? 0)),
    ),
    regime: 'displacement',
    foilFraction: 0,
    cavitating: false,
    gliderHandoffReady: false,
    gliderClimbRateMps: 0,
    totalPropulsionWorkJ: 0,
    totalWakeEnergyJ: 0,
    peakSpeedMps: normZero(speed),
    peakCoriolisAccelMps2: 0,
    foilTimeS: 0,
    pos,
  };
}

export function stepHydroSkimmerCore(
  radiusM: number,
  circumferenceM: number,
  g0: number,
  omega: number,
  state: HydroSkimmerStepState,
  dtS: number,
  thrustN: number,
  rideSign: number,
  currentSpeed: number,
  flowS: number,
  flowU: number,
  slopeGrade: number,
  channelWidth: number,
  bendCurv: number,
  cascadeUpdraft: number,
  cascadeMist: number,
  massKg: number,
  foilAreaM2: number,
  foilClMax: number,
  foilDepthM: number,
  cavitationIndex: number,
  hullAreaM2: number,
  aeroDragAreaM2: number,
  maxSafeBankRatio: number,
  gliderLaunch1GMps: number,
  scratch: MutableHydroSkimmerTelemetry,
  updatePos: boolean,
): HydroSkimmerTelemetry {
  const dirS = flowS * rideSign;
  const dirU = flowU * rideSign;
  const v = Math.max(0, state.groundSpeedMps);
  const tel = evaluateHydroSkimmerCore(
    radiusM,
    g0,
    omega,
    v * dirS,
    v * dirU,
    state.pos.h,
    currentSpeed,
    flowS,
    flowU,
    slopeGrade,
    channelWidth,
    bendCurv,
    cascadeUpdraft,
    cascadeMist,
    massKg,
    foilAreaM2,
    foilClMax,
    foilDepthM,
    cavitationIndex,
    hullAreaM2,
    aeroDragAreaM2,
    maxSafeBankRatio,
    gliderLaunch1GMps,
    scratch,
  );

  // Relative water velocity sign along heading determines drag direction.
  const vRelSigned = v - rideSign * currentSpeed;
  const waterDragMag = tel.hullDragForceN + tel.foilDragForceN;
  const waterDragAlong = vRelSigned >= 0 ? waterDragMag : -waterDragMag;
  const downhillAlong = rideSign * tel.downhillAssistForceN;
  const netForceN = thrustN + downhillAlong - waterDragAlong - tel.aeroDragForceN;
  const accelMps2 = netForceN / massKg;

  // Midpoint velocity update prevents explicit-Euler overshoot at high drag.
  const vMid = Math.max(0, v + 0.5 * accelMps2 * dtS);
  const telMid = evaluateHydroSkimmerCore(
    radiusM,
    g0,
    omega,
    vMid * dirS,
    vMid * dirU,
    state.pos.h,
    currentSpeed,
    flowS,
    flowU,
    slopeGrade,
    channelWidth,
    bendCurv,
    cascadeUpdraft,
    cascadeMist,
    massKg,
    foilAreaM2,
    foilClMax,
    foilDepthM,
    cavitationIndex,
    hullAreaM2,
    aeroDragAreaM2,
    maxSafeBankRatio,
    gliderLaunch1GMps,
    scratch,
  );
  const vRelMidSigned = vMid - rideSign * currentSpeed;
  const waterDragMidMag = telMid.hullDragForceN + telMid.foilDragForceN;
  const waterDragMidAlong = vRelMidSigned >= 0 ? waterDragMidMag : -waterDragMidMag;
  const downhillMidAlong = rideSign * telMid.downhillAssistForceN;
  const accelMid =
    (thrustN + downhillMidAlong - waterDragMidAlong - telMid.aeroDragForceN) / massKg;

  const vNext = Math.max(0, v + accelMid * dtS);
  const vAvg = 0.5 * (v + vNext);
  const ds = vAvg * dtS;
  const nextHeight = Math.max(0, state.pos.h - rideSign * slopeGrade * ds);

  state.timeS = normZero(state.timeS + dtS);
  state.distanceM = normZero(state.distanceM + ds);
  state.groundSpeedMps = normZero(vNext);
  state.velSMps = normZero(vNext * dirS);
  state.velUMps = normZero(vNext * dirU);
  state.waterRelativeSpeedMps = normZero(Math.abs(vNext - rideSign * currentSpeed));
  state.regime = telMid.regime;
  state.foilFraction = telMid.foilFraction;
  state.cavitating = telMid.cavitating;
  state.gliderHandoffReady = telMid.gliderHandoffReady;
  state.gliderClimbRateMps = telMid.gliderClimbRateMps;
  // Waterjet/propeller propulsion work is delivered against water-relative flow (`F * |v_rel| * dt`).
  state.totalPropulsionWorkJ = normZero(
    state.totalPropulsionWorkJ + Math.max(0, thrustN) * Math.abs(vRelMidSigned) * dtS,
  );
  state.totalWakeEnergyJ = normZero(state.totalWakeEnergyJ + telMid.wakePowerW * dtS);
  if (vNext > state.peakSpeedMps) state.peakSpeedMps = normZero(vNext);
  if (telMid.coriolisLateralAccelMps2 > state.peakCoriolisAccelMps2) {
    state.peakCoriolisAccelMps2 = telMid.coriolisLateralAccelMps2;
  }
  if (telMid.regime === 'foil-borne') {
    state.foilTimeS = normZero(state.foilTimeS + dtS);
  }

  if (updatePos) {
    offsetHydroSkimmerPosInPlace(
      state.pos,
      ds * dirS,
      ds * dirU,
      nextHeight,
      circumferenceM,
      state.pos,
    );
  } else {
    state.pos.h = normZero(nextHeight);
  }
  return telMid;
}

/**
 * Advances a live river hydro-skimmer state in place by `dtS` seconds using midpoint integration,
 * updating hydrodynamic lift regime, wake energy, Coriolis load, and seam-wrapped `RingPos`.
 */
export function stepHydroSkimmer(
  spec: HydroSkimmerRingInput | null | undefined,
  state: HydroSkimmerStepState | null | undefined,
  channel: RiverChannelInput | null | undefined,
  dtS: number,
  thrustN = 1600,
  options: {
    readonly craft?: HydroSkimmerCraftConfig;
    readonly rideMode?: 'downstream' | 'upstream';
    readonly scratch?: MutableHydroSkimmerTelemetry;
  } = {},
): HydroSkimmerTelemetry {
  const scratch = options.scratch ?? createHydroSkimmerTelemetry();
  if (
    !isValidHydroSkimmerRing(spec) ||
    !state?.valid ||
    !channel ||
    !Number.isFinite(dtS) ||
    dtS <= 0 ||
    !Number.isFinite(thrustN) ||
    !Number.isFinite(channel.currentSpeedMps)
  ) {
    scratch.valid = false;
    return scratch;
  }

  const g0 = spec.gravityG * HYDRO_SKIMMER_STANDARD_G_MPS2;
  const omega = exactSkimmerSqrt(g0 * spec.radiusM) / spec.radiusM;
  const rideSign = options.rideMode === 'upstream' ? -1 : 1;
  const p = resolveChannelCraftParamsInto(channel, options.craft, stepParamsScratch);

  return stepHydroSkimmerCore(
    spec.radiusM,
    spec.circumferenceM,
    g0,
    omega,
    state,
    dtS,
    clamp(thrustN, -1e6, 1e6),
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
    true,
  );
}
