// Instantaneous hydro-skimmer hydrodynamics, cavitation, Coriolis bank load,
// and directional comparison evaluator (`model.ts`, Refs #173 Mechanic #5).
import {
  CD_DISPLACEMENT_HULL,
  CD_FOIL_SUBMERGED,
  CD_PLANING_HULL,
  clamp,
  exactSkimmerHypot2,
  exactSkimmerSqrt,
  GLIDER_SINK_RATE_MPS,
  isValidHydroSkimmerRing,
  normalizeFlowDir,
  normZero,
  smoothstep01,
} from './model-math.ts';
import {
  HYDRO_SKIMMER_AIR_DENSITY_KGM3,
  HYDRO_SKIMMER_ATM_PRESSURE_PA,
  HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2,
  HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX,
  HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2,
  HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX,
  HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M,
  HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS,
  HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2,
  HYDRO_SKIMMER_DEFAULT_MASS_KG,
  HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M,
  HYDRO_SKIMMER_MIN_CASCADE_UPDRAFT_MPS,
  HYDRO_SKIMMER_STANDARD_G_MPS2,
  HYDRO_SKIMMER_VAPOR_PRESSURE_PA,
  HYDRO_SKIMMER_WATER_DENSITY_KGM3,
  type HydroSkimmerCraftConfig,
  type HydroSkimmerDirectionComparison,
  type HydroSkimmerRegime,
  type HydroSkimmerRingInput,
  type HydroSkimmerTelemetry,
  type MutableHydroSkimmerTelemetry,
  type RiverChannelInput,
} from './types.ts';

interface MutableChannelCraftParams {
  flowS: number;
  flowU: number;
  currentSpeed: number;
  slopeGrade: number;
  channelWidth: number;
  bendCurv: number;
  cascadeUpdraft: number;
  cascadeMist: number;
  massKg: number;
  foilAreaM2: number;
  foilClMax: number;
  foilDepthM: number;
  cavitationIndex: number;
  hullAreaM2: number;
  aeroDragAreaM2: number;
  maxSafeBankRatio: number;
  gliderLaunch1GMps: number;
}

/** Allocates a reusable resolved channel/craft parameter scratch for zero-alloc entry points. */
export function createChannelCraftParams(): MutableChannelCraftParams {
  return {
    flowS: -1,
    flowU: 0,
    currentSpeed: 0,
    slopeGrade: 0,
    channelWidth: 120,
    bendCurv: 0,
    cascadeUpdraft: 0,
    cascadeMist: 0,
    massKg: HYDRO_SKIMMER_DEFAULT_MASS_KG,
    foilAreaM2: HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2,
    foilClMax: HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX,
    foilDepthM: HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M,
    cavitationIndex: HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX,
    hullAreaM2: HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2,
    aeroDragAreaM2: HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2,
    maxSafeBankRatio: 1.2,
    gliderLaunch1GMps: HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS,
  };
}

/** Clamps river channel and craft parameters into `out` without extra heap allocations. */
export function resolveChannelCraftParamsInto(
  channel: RiverChannelInput,
  craft: HydroSkimmerCraftConfig | undefined,
  out: MutableChannelCraftParams,
): MutableChannelCraftParams {
  const flow = normalizeFlowDir(channel.flowDirS, channel.flowDirU);
  const cascadeUpdraft = clamp(channel.cascadeUpdraftMps ?? 0, 0, 60);
  out.flowS = flow.s;
  out.flowU = flow.u;
  out.currentSpeed = Math.max(0, channel.currentSpeedMps);
  out.slopeGrade = clamp(channel.slopeGrade ?? 0, -0.25, 0.25);
  out.channelWidth = clamp(channel.channelWidthM ?? 120, 4, 1e6);
  out.bendCurv = clamp(channel.bendCurvatureInvM ?? 0, -0.5, 0.5);
  out.cascadeUpdraft = cascadeUpdraft;
  out.cascadeMist = clamp(channel.cascadeMistDensity ?? (cascadeUpdraft > 0 ? 0.8 : 0), 0, 1);
  out.massKg = clamp(craft?.massKg ?? HYDRO_SKIMMER_DEFAULT_MASS_KG, 30, 1e6);
  out.foilAreaM2 = clamp(craft?.foilAreaM2 ?? HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2, 0.05, 100);
  out.foilClMax = clamp(craft?.foilClMax ?? HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX, 0.2, 3.0);
  out.foilDepthM = clamp(craft?.foilDepthM ?? HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M, 0.1, 10);
  out.cavitationIndex = clamp(
    craft?.cavitationIndex ?? HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX,
    0.04,
    2.0,
  );
  out.hullAreaM2 = clamp(craft?.hullAreaM2 ?? HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2, 0.1, 200);
  out.aeroDragAreaM2 = clamp(
    craft?.aeroDragAreaM2 ?? HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2,
    0,
    50,
  );
  out.maxSafeBankRatio = clamp(craft?.maxSafeBankRatio ?? 1.2, 0.2, 3.5);
  out.gliderLaunch1GMps = clamp(
    craft?.gliderLaunchSpeed1GMps ?? HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS,
    4,
    60,
  );
  return out;
}

const evalParamsScratch = createChannelCraftParams();

/** Creates a reusable mutable `HydroSkimmerTelemetry` record for zero-alloc hot loops. */
export function createHydroSkimmerTelemetry(): MutableHydroSkimmerTelemetry {
  return {
    valid: false,
    regime: 'displacement',
    velSMps: 0,
    velUMps: 0,
    groundSpeedMps: 0,
    waterRelativeSpeedMps: 0,
    currentSpeedMps: 0,
    heightM: 0,
    gEffMps2: 0,
    gRatio: 0,
    foilTakeoffSpeedMps: 0,
    foilFraction: 0,
    planingBlend: 0,
    effectiveDragCoeff: CD_DISPLACEMENT_HULL,
    hullDragForceN: 0,
    foilDragForceN: 0,
    aeroDragForceN: 0,
    totalDragForceN: 0,
    referenceDisplacementDragN: 0,
    foilDragDropRatio: 1,
    downhillAssistForceN: 0,
    wakePowerW: 0,
    sprayIntensity: 0,
    cavitationSpeedMps: 0,
    cavitationRatio: 0,
    cavitating: false,
    coriolisLateralAccelMps2: 0,
    coriolisBankPressurePa: 0,
    bendCentripetalAccelMps2: 0,
    totalLateralAccelMps2: 0,
    bankAngleRatio: 0,
    minSafeTurnRadiusM: 0,
    withinTurnLimit: false,
    gliderLaunchSpeedMps: 0,
    gliderHandoffReady: false,
    gliderHandoffScore: 0,
    gliderClimbRateMps: 0,
  };
}

function resetInvalidTelemetry(out: MutableHydroSkimmerTelemetry): HydroSkimmerTelemetry {
  out.valid = false;
  out.regime = 'displacement';
  out.velSMps = 0;
  out.velUMps = 0;
  out.groundSpeedMps = 0;
  out.waterRelativeSpeedMps = 0;
  out.currentSpeedMps = 0;
  out.heightM = 0;
  out.gEffMps2 = 0;
  out.gRatio = 0;
  out.foilTakeoffSpeedMps = 0;
  out.foilFraction = 0;
  out.planingBlend = 0;
  out.effectiveDragCoeff = CD_DISPLACEMENT_HULL;
  out.hullDragForceN = 0;
  out.foilDragForceN = 0;
  out.aeroDragForceN = 0;
  out.totalDragForceN = 0;
  out.referenceDisplacementDragN = 0;
  out.foilDragDropRatio = 1;
  out.downhillAssistForceN = 0;
  out.wakePowerW = 0;
  out.sprayIntensity = 0;
  out.cavitationSpeedMps = 0;
  out.cavitationRatio = 0;
  out.cavitating = false;
  out.coriolisLateralAccelMps2 = 0;
  out.coriolisBankPressurePa = 0;
  out.bendCentripetalAccelMps2 = 0;
  out.totalLateralAccelMps2 = 0;
  out.bankAngleRatio = 0;
  out.minSafeTurnRadiusM = 0;
  out.withinTurnLimit = false;
  out.gliderLaunchSpeedMps = 0;
  out.gliderHandoffReady = false;
  out.gliderHandoffScore = 0;
  out.gliderClimbRateMps = 0;
  return out;
}

export function evaluateHydroSkimmerCore(
  radiusM: number,
  g0: number,
  omega: number,
  velSMps: number,
  velUMps: number,
  heightM: number,
  currentSpeedMps: number,
  flowS: number,
  flowU: number,
  slopeGrade: number,
  channelWidthM: number,
  bendCurvatureInvM: number,
  cascadeUpdraftMps: number,
  cascadeMistDensity: number,
  massKg: number,
  foilAreaM2: number,
  foilClMax: number,
  foilDepthM: number,
  cavitationIndex: number,
  hullAreaM2: number,
  aeroDragAreaM2: number,
  maxSafeBankRatio: number,
  gliderLaunch1GMps: number,
  out: MutableHydroSkimmerTelemetry,
): HydroSkimmerTelemetry {
  const rEff = Math.max(HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M, radiusM - heightM);
  const vTheta = omega * rEff + velSMps;
  const gEffMps2 = (vTheta * vTheta) / rEff;
  const gRatio = gEffMps2 / g0;

  const currentSMps = currentSpeedMps * flowS;
  const currentUMps = currentSpeedMps * flowU;
  const groundSpeedMps = exactSkimmerHypot2(velSMps, velUMps);
  const waterRelativeSpeedMps = exactSkimmerHypot2(velSMps - currentSMps, velUMps - currentUMps);

  // Exact effective-gravity-modulated foil takeoff speed:
  // 0.5 * rho_w * v_to^2 * A_foil * Cl_max = m * g_eff
  const liftDenom = HYDRO_SKIMMER_WATER_DENSITY_KGM3 * foilAreaM2 * foilClMax;
  const foilTakeoffSpeedMps =
    gEffMps2 > 0 ? exactSkimmerSqrt((2 * massKg * gEffMps2) / liftDenom) : 0;

  const planingStart = 0.55 * foilTakeoffSpeedMps;
  const planingBlend =
    foilTakeoffSpeedMps > 1e-6
      ? smoothstep01(
          (waterRelativeSpeedMps - planingStart) /
            Math.max(foilTakeoffSpeedMps - planingStart, 1e-3),
        )
      : 1;
  const foilStart = 0.85 * foilTakeoffSpeedMps;
  const foilSpan = Math.max(0.3 * foilTakeoffSpeedMps, 1e-3);
  const foilFraction =
    foilTakeoffSpeedMps > 1e-6 ? smoothstep01((waterRelativeSpeedMps - foilStart) / foilSpan) : 1;

  let regime: HydroSkimmerRegime = 'displacement';
  if (foilFraction >= 0.85) {
    regime = 'foil-borne';
  } else if (planingBlend >= 0.2) {
    regime = 'planing';
  }

  // Foil cavitation onset speed from local static + hydrostatic pressure margin.
  const pressureMarginPa = Math.max(
    1000,
    HYDRO_SKIMMER_ATM_PRESSURE_PA +
      HYDRO_SKIMMER_WATER_DENSITY_KGM3 * gEffMps2 * foilDepthM -
      HYDRO_SKIMMER_VAPOR_PRESSURE_PA,
  );
  const cavitationSpeedMps = exactSkimmerSqrt(
    (2 * pressureMarginPa) / (HYDRO_SKIMMER_WATER_DENSITY_KGM3 * cavitationIndex),
  );
  const cavitationRatio =
    cavitationSpeedMps > 1e-6 ? waterRelativeSpeedMps / cavitationSpeedMps : 0;
  const cavitating = waterRelativeSpeedMps > cavitationSpeedMps;
  const cavExcess = Math.max(0, cavitationRatio - 1);
  const cavDragMult = 1 + 1.8 * cavExcess * cavExcess;

  // Hydrodynamic drag drops cleanly from displacement hull -> planing -> sleek submerged foil.
  const qWater =
    0.5 * HYDRO_SKIMMER_WATER_DENSITY_KGM3 * waterRelativeSpeedMps * waterRelativeSpeedMps;
  const hullCd = CD_DISPLACEMENT_HULL + (CD_PLANING_HULL - CD_DISPLACEMENT_HULL) * planingBlend;
  const wettedHullFraction = 1 - foilFraction;
  const hullDragForceN = qWater * hullAreaM2 * hullCd * wettedHullFraction;
  const foilDragForceN =
    qWater * foilAreaM2 * CD_FOIL_SUBMERGED * (0.25 + 0.75 * foilFraction) * cavDragMult;
  const qAir = 0.5 * HYDRO_SKIMMER_AIR_DENSITY_KGM3 * groundSpeedMps * groundSpeedMps;
  const aeroDragForceN = qAir * aeroDragAreaM2;
  const totalDragForceN = hullDragForceN + foilDragForceN + aeroDragForceN;
  const referenceDisplacementDragN = qWater * hullAreaM2 * CD_DISPLACEMENT_HULL + aeroDragForceN;
  const foilDragDropRatio =
    referenceDisplacementDragN > 1e-6 ? totalDragForceN / referenceDisplacementDragN : 1;
  const effectiveDragCoeff =
    hullCd * wettedHullFraction + CD_FOIL_SUBMERGED * foilFraction * cavDragMult;

  // Wake & spray energy drop sharply once the hull lifts free on foils.
  const wakePowerW = hullDragForceN * waterRelativeSpeedMps * (1 - 0.82 * foilFraction);
  const speedNorm = clamp(waterRelativeSpeedMps / Math.max(foilTakeoffSpeedMps * 1.4, 1), 0, 1);
  const sprayIntensity = clamp(
    speedNorm * (0.35 + 0.65 * planingBlend) * (1 - 0.75 * foilFraction) + (cavitating ? 0.45 : 0),
    0,
    1,
  );

  // Downhill river slope gravity assist & Coriolis / bend banking pressure.
  const downhillAssistForceN = massKg * gEffMps2 * slopeGrade;
  const coriolisLateralAccelMps2 = 2 * omega * groundSpeedMps;
  const coriolisBankPressurePa = (massKg * coriolisLateralAccelMps2) / foilAreaM2;
  const absBendCurv = Math.abs(bendCurvatureInvM);
  const bendCentripetalAccelMps2 = groundSpeedMps * groundSpeedMps * absBendCurv;
  const totalLateralAccelMps2 = bendCentripetalAccelMps2 + coriolisLateralAccelMps2;
  const bankAngleRatio = clamp(totalLateralAccelMps2 / Math.max(gEffMps2, 0.1), 0, 4);

  const maxAllowedLatAccel = maxSafeBankRatio * Math.max(gEffMps2, 0.1);
  const bendHeadroom = Math.max(0.05, maxAllowedLatAccel - coriolisLateralAccelMps2);
  const minSafeTurnRadiusM = (groundSpeedMps * groundSpeedMps) / bendHeadroom;
  const actualBendRadiusM = absBendCurv > 1e-9 ? 1 / absBendCurv : 1e12;
  const withinTurnLimit =
    bankAngleRatio <= maxSafeBankRatio + 1e-6 &&
    actualBendRadiusM >= minSafeTurnRadiusM &&
    (absBendCurv <= 1e-9 || channelWidthM >= 10);

  // Rim-cascade mist-thermal hydro-to-glider launch window.
  const gScale = Math.max(0.05, gEffMps2 / HYDRO_SKIMMER_STANDARD_G_MPS2);
  const gliderLaunchSpeedMps = gliderLaunch1GMps * exactSkimmerSqrt(gScale);
  const speedMargin = gliderLaunchSpeedMps > 1e-6 ? groundSpeedMps / gliderLaunchSpeedMps : 0;
  const updraftFactor = clamp(
    cascadeUpdraftMps / (HYDRO_SKIMMER_MIN_CASCADE_UPDRAFT_MPS * 2),
    0,
    1,
  );
  const mistFactor = 0.6 + 0.4 * cascadeMistDensity;
  const gliderHandoffReady =
    foilFraction >= 0.75 &&
    groundSpeedMps >= gliderLaunchSpeedMps &&
    cascadeUpdraftMps >= HYDRO_SKIMMER_MIN_CASCADE_UPDRAFT_MPS &&
    !cavitating;
  const gliderClimbRateMps = gliderHandoffReady
    ? Math.max(
        0,
        cascadeUpdraftMps - GLIDER_SINK_RATE_MPS + 0.15 * (groundSpeedMps - gliderLaunchSpeedMps),
      )
    : 0;
  const gliderHandoffScore = cavitating
    ? 0
    : clamp(foilFraction * clamp(speedMargin, 0, 1) * updraftFactor * mistFactor, 0, 1);

  out.valid = true;
  out.regime = regime;
  out.velSMps = normZero(velSMps);
  out.velUMps = normZero(velUMps);
  out.groundSpeedMps = normZero(groundSpeedMps);
  out.waterRelativeSpeedMps = normZero(waterRelativeSpeedMps);
  out.currentSpeedMps = normZero(currentSpeedMps);
  out.heightM = normZero(heightM);
  out.gEffMps2 = normZero(gEffMps2);
  out.gRatio = normZero(gRatio);
  out.foilTakeoffSpeedMps = normZero(foilTakeoffSpeedMps);
  out.foilFraction = normZero(foilFraction);
  out.planingBlend = normZero(planingBlend);
  out.effectiveDragCoeff = normZero(effectiveDragCoeff);
  out.hullDragForceN = normZero(hullDragForceN);
  out.foilDragForceN = normZero(foilDragForceN);
  out.aeroDragForceN = normZero(aeroDragForceN);
  out.totalDragForceN = normZero(totalDragForceN);
  out.referenceDisplacementDragN = normZero(referenceDisplacementDragN);
  out.foilDragDropRatio = normZero(foilDragDropRatio);
  out.downhillAssistForceN = normZero(downhillAssistForceN);
  out.wakePowerW = normZero(wakePowerW);
  out.sprayIntensity = normZero(sprayIntensity);
  out.cavitationSpeedMps = normZero(cavitationSpeedMps);
  out.cavitationRatio = normZero(cavitationRatio);
  out.cavitating = cavitating;
  out.coriolisLateralAccelMps2 = normZero(coriolisLateralAccelMps2);
  out.coriolisBankPressurePa = normZero(coriolisBankPressurePa);
  out.bendCentripetalAccelMps2 = normZero(bendCentripetalAccelMps2);
  out.totalLateralAccelMps2 = normZero(totalLateralAccelMps2);
  out.bankAngleRatio = normZero(bankAngleRatio);
  out.minSafeTurnRadiusM = normZero(minSafeTurnRadiusM);
  out.withinTurnLimit = withinTurnLimit;
  out.gliderLaunchSpeedMps = normZero(gliderLaunchSpeedMps);
  out.gliderHandoffReady = gliderHandoffReady;
  out.gliderHandoffScore = normZero(gliderHandoffScore);
  out.gliderClimbRateMps = normZero(gliderClimbRateMps);
  return out;
}

/**
 * Evaluates instantaneous hydrofoil lift regime, effective-gravity-modulated takeoff speed,
 * drag drop, cavitation limit, Coriolis lateral bank pressure, and rim-cascade mist-thermal
 * glider handoff directly into `out` (zero heap allocations).
 */
export function evaluateHydroSkimmerInto(
  spec: HydroSkimmerRingInput | null | undefined,
  velSMps: number,
  velUMps: number,
  heightM: number,
  channel: RiverChannelInput | null | undefined,
  craft: HydroSkimmerCraftConfig | undefined,
  out: MutableHydroSkimmerTelemetry,
): HydroSkimmerTelemetry {
  if (
    !isValidHydroSkimmerRing(spec) ||
    !channel ||
    !Number.isFinite(velSMps) ||
    !Number.isFinite(velUMps) ||
    !Number.isFinite(heightM) ||
    !Number.isFinite(channel.currentSpeedMps)
  ) {
    return resetInvalidTelemetry(out);
  }

  const g0 = spec.gravityG * HYDRO_SKIMMER_STANDARD_G_MPS2;
  const omega = exactSkimmerSqrt(g0 * spec.radiusM) / spec.radiusM;
  const p = resolveChannelCraftParamsInto(channel, craft, evalParamsScratch);

  return evaluateHydroSkimmerCore(
    spec.radiusM,
    g0,
    omega,
    velSMps,
    velUMps,
    Math.max(0, heightM),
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
    out,
  );
}

/** Allocating convenience wrapper around `evaluateHydroSkimmerInto`. */
export function evaluateHydroSkimmer(
  spec: HydroSkimmerRingInput | null | undefined,
  velSMps: number,
  velUMps: number,
  heightM: number,
  channel: RiverChannelInput | null | undefined,
  craft?: HydroSkimmerCraftConfig,
): HydroSkimmerTelemetry {
  return evaluateHydroSkimmerInto(
    spec,
    velSMps,
    velUMps,
    heightM,
    channel,
    craft,
    createHydroSkimmerTelemetry(),
  );
}

/**
 * Compares anti-spinward (`-speedMps`) vs spinward (`+speedMps`) hydro-skimmer foil lift on `spec`
 * to quantify how centrifugal effective-gravity reduction lowers foil takeoff speed on smaller rings.
 */
export function compareHydroSkimmerDirections(
  spec: HydroSkimmerRingInput | null | undefined,
  speedMps: number,
  heightM = 0,
  craft?: HydroSkimmerCraftConfig,
): HydroSkimmerDirectionComparison {
  const speed = Number.isFinite(speedMps) ? Math.abs(speedMps) : Number.NaN;
  const calmChannel: RiverChannelInput = { currentSpeedMps: 0, flowDirS: -1, flowDirU: 0 };
  const antiSpin = evaluateHydroSkimmer(spec, -speed, 0, heightM, calmChannel, craft);
  const spinward = evaluateHydroSkimmer(spec, speed, 0, heightM, calmChannel, craft);
  const valid = antiSpin.valid && spinward.valid;
  const antiSpinTakeoffAdvantageRatio =
    valid && antiSpin.foilTakeoffSpeedMps > 1e-6
      ? spinward.foilTakeoffSpeedMps / antiSpin.foilTakeoffSpeedMps
      : valid
        ? 1
        : 0;
  return {
    valid,
    testSpeedMps: valid ? normZero(speed) : 0,
    antiSpin,
    spinward,
    antiSpinTakeoffAdvantageRatio: normZero(antiSpinTakeoffAdvantageRatio),
    antiSpinGRatio: antiSpin.gRatio,
    spinwardGRatio: spinward.gRatio,
  };
}
