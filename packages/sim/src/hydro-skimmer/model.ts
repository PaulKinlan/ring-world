// Exact deterministic river hydro-skimmer & continental river-current physics
// (docs/design/01-physics-and-scale.md, docs/design/35-water.md, Refs #173 Mechanic #5).
// Pure IEEE-754 float64 arithmetic with zero banned transcendental/clock/random calls.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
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
  type HydroSkimmerStepState,
  type HydroSkimmerTelemetry,
  type MutableHydroSkimmerTelemetry,
  type RiverChannelInput,
  type RiverSkimRunInput,
  type RiverSkimRunResult,
  type RiverSkimSample,
} from './types.ts';
import { createHydroSkimmerWasmSummary, solveRiverSkimRunWasmInto } from './wasm/runtime.ts';

const bitBuf = new ArrayBuffer(8);
const bitF64 = new Float64Array(bitBuf);
const bitI32 = new Int32Array(bitBuf);
const HI_WORD = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0;
const LO_WORD = 1 - HI_WORD;
const SQRT_BIAS_HALF_HI = 0x1ff8_0000;
const ZERO_RING_POS: Readonly<RingPos> = { ts0: 0, s: 0, u: 0, h: 0 };
const wasmRunSummaryScratch = createHydroSkimmerWasmSummary();

const CD_DISPLACEMENT_HULL = 0.055;
const CD_PLANING_HULL = 0.032;
const CD_FOIL_SUBMERGED = 0.022;
const GLIDER_SINK_RATE_MPS = 1.4;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function smoothstep01(t: number): number {
  const x = clamp(t, 0, 1);
  return x * x * (3 - 2 * x);
}

/**
 * Pure IEEE-754 bit-exact square root via binary64 exponent halving + 6 Newton-Raphson steps.
 * Zero BigInt allocations and zero banned transcendental calls.
 */
export function exactSkimmerSqrt(x: number): number {
  if (!Number.isFinite(x) || x < 0) return Number.NaN;
  if (x === 0) return 0;
  let scaled = x;
  let postScale = 1;
  if (scaled < 1e-280) {
    scaled *= 1e150;
    scaled *= 1e150;
    postScale = 1e-150;
  } else if (scaled > 1e280) {
    scaled *= 1e-150;
    scaled *= 1e-150;
    postScale = 1e150;
  }
  bitF64[0] = scaled;
  const hi = bitI32[HI_WORD] ?? 0;
  bitI32[LO_WORD] = 0;
  bitI32[HI_WORD] = (hi >> 1) + SQRT_BIAS_HALF_HI;
  let y = bitF64[0] ?? 1;
  if (!(y > 0) || !Number.isFinite(y)) y = 1;
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  y = 0.5 * (y + scaled / y);
  return normZero(y * postScale);
}

/** Overflow-safe 2D Euclidean norm built strictly on `exactSkimmerSqrt`. */
export function exactSkimmerHypot2(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const m = Math.max(ax, bx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  return normZero(m * exactSkimmerSqrt(ra * ra + rb * rb));
}

/** Overflow-safe 3D Euclidean norm built strictly on `exactSkimmerSqrt`. */
export function exactSkimmerHypot3(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const cx = Math.abs(c);
  const m = Math.max(ax, bx, cx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  const rc = cx / m;
  return normZero(m * exactSkimmerSqrt(ra * ra + rb * rb + rc * rc));
}

/** Validates minimal structural `RingSpec` fields required by hydro-skimmer physics. */
export function isValidHydroSkimmerRing(
  spec: HydroSkimmerRingInput | null | undefined,
): spec is HydroSkimmerRingInput {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > HYDRO_SKIMMER_MIN_AXIS_CLEARANCE_M &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG > 0
  );
}

/** Checks whether all 4 numeric fields of a `RingPos` are finite. */
export function isFiniteHydroSkimmerPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos === 'object' &&
    !Array.isArray(pos) &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Overflow-safe & `s = 0` seam-safe circumferential offset from `base` by `(deltaSM, deltaUM)`
 * into `out`, remaining finite even when `base.ts0 = 1e308`.
 */
export function offsetHydroSkimmerPosInPlace(
  base: Readonly<RingPos> | null | undefined,
  deltaSM: number,
  deltaUM: number,
  heightM: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out || typeof out !== 'object') return out;
  const safeU =
    Number.isFinite(base?.u) && Number.isFinite(deltaUM) ? (base as RingPos).u + deltaUM : 0;
  const safeH = Number.isFinite(heightM) ? heightM : 0;
  if (
    !isFiniteHydroSkimmerPos(base) ||
    !Number.isFinite(deltaSM) ||
    !Number.isFinite(circumferenceM) ||
    circumferenceM <= 0
  ) {
    out.ts0 = 0;
    out.s = 0;
    out.u = normZero(safeU);
    out.h = normZero(safeH);
    return out;
  }

  const tilesAround = circumferenceM / TILE_BASE_M;
  let absStartS: number;
  const directAbs = base.ts0 * TILE_BASE_M + base.s;
  if (Number.isFinite(directAbs)) {
    absStartS = floorMod(directAbs, circumferenceM);
  } else {
    const ts0Mod =
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(base.ts0, tilesAround) : 0;
    const tilePart = floorMod(ts0Mod * TILE_BASE_M, circumferenceM);
    const sPart = floorMod(base.s, circumferenceM);
    absStartS = floorMod(tilePart + sPart, circumferenceM);
  }

  const wrappedAbs = floorMod(absStartS + floorMod(deltaSM, circumferenceM), circumferenceM);
  const tileIdx = Math.floor(wrappedAbs / TILE_BASE_M);
  const localS = wrappedAbs - tileIdx * TILE_BASE_M;
  if (localS >= TILE_BASE_M || localS < 0) {
    const fixTile = tileIdx + Math.floor(localS / TILE_BASE_M);
    out.ts0 = normZero(
      Number.isFinite(tilesAround) && tilesAround > 0 ? floorMod(fixTile, tilesAround) : fixTile,
    );
    out.s = normZero(floorMod(localS, TILE_BASE_M));
  } else {
    out.ts0 = normZero(tileIdx);
    out.s = normZero(localS);
  }
  out.u = normZero(safeU);
  out.h = normZero(safeH);
  return out;
}

function normalizeFlowDir(dirS?: number, dirU?: number): { s: number; u: number } {
  const rawS = Number.isFinite(dirS) ? (dirS as number) : -1;
  const rawU = Number.isFinite(dirU) ? (dirU as number) : 0;
  const len = exactSkimmerHypot2(rawS, rawU);
  if (!(len > 1e-9)) return { s: -1, u: 0 };
  return { s: rawS / len, u: rawU / len };
}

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

function evaluateHydroSkimmerCore(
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

  const g0 = spec.gravityG * HYDRO_SKIMMER_STANDARD_G_MPS2;
  const omega = exactSkimmerSqrt(g0 * spec.radiusM) / spec.radiusM;
  const flow = normalizeFlowDir(channel.flowDirS, channel.flowDirU);
  const currentSpeed = Math.max(0, channel.currentSpeedMps);
  const slopeGrade = clamp(channel.slopeGrade ?? 0, -0.25, 0.25);
  const channelWidth = clamp(channel.channelWidthM ?? 120, 4, 1e6);
  const bendCurv = clamp(channel.bendCurvatureInvM ?? 0, -0.5, 0.5);
  const cascadeUpdraft = clamp(channel.cascadeUpdraftMps ?? 0, 0, 60);
  const cascadeMist = clamp(channel.cascadeMistDensity ?? (cascadeUpdraft > 0 ? 0.8 : 0), 0, 1);

  const massKg = clamp(craft?.massKg ?? HYDRO_SKIMMER_DEFAULT_MASS_KG, 30, 1e6);
  const foilAreaM2 = clamp(craft?.foilAreaM2 ?? HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2, 0.05, 100);
  const foilClMax = clamp(craft?.foilClMax ?? HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX, 0.2, 3.0);
  const foilDepthM = clamp(craft?.foilDepthM ?? HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M, 0.1, 10);
  const cavitationIndex = clamp(
    craft?.cavitationIndex ?? HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX,
    0.04,
    2.0,
  );
  const hullAreaM2 = clamp(craft?.hullAreaM2 ?? HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2, 0.1, 200);
  const aeroDragAreaM2 = clamp(
    craft?.aeroDragAreaM2 ?? HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2,
    0,
    50,
  );
  const maxSafeBankRatio = clamp(craft?.maxSafeBankRatio ?? 1.2, 0.2, 3.5);
  const gliderLaunch1GMps = clamp(
    craft?.gliderLaunchSpeed1GMps ?? HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS,
    4,
    60,
  );

  return evaluateHydroSkimmerCore(
    spec.radiusM,
    g0,
    omega,
    velSMps,
    velUMps,
    Math.max(0, heightM),
    currentSpeed,
    flow.s,
    flow.u,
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

function stepHydroSkimmerCore(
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
  const flow = normalizeFlowDir(channel.flowDirS, channel.flowDirU);
  const rideSign = options.rideMode === 'upstream' ? -1 : 1;
  const craft = options.craft;

  return stepHydroSkimmerCore(
    spec.radiusM,
    spec.circumferenceM,
    g0,
    omega,
    state,
    dtS,
    clamp(thrustN, -1e6, 1e6),
    rideSign,
    Math.max(0, channel.currentSpeedMps),
    flow.s,
    flow.u,
    clamp(channel.slopeGrade ?? 0, -0.25, 0.25),
    clamp(channel.channelWidthM ?? 120, 4, 1e6),
    clamp(channel.bendCurvatureInvM ?? 0, -0.5, 0.5),
    clamp(channel.cascadeUpdraftMps ?? 0, 0, 60),
    clamp(channel.cascadeMistDensity ?? ((channel.cascadeUpdraftMps ?? 0) > 0 ? 0.8 : 0), 0, 1),
    clamp(craft?.massKg ?? HYDRO_SKIMMER_DEFAULT_MASS_KG, 30, 1e6),
    clamp(craft?.foilAreaM2 ?? HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2, 0.05, 100),
    clamp(craft?.foilClMax ?? HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX, 0.2, 3.0),
    clamp(craft?.foilDepthM ?? HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M, 0.1, 10),
    clamp(craft?.cavitationIndex ?? HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX, 0.04, 2.0),
    clamp(craft?.hullAreaM2 ?? HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2, 0.1, 200),
    clamp(craft?.aeroDragAreaM2 ?? HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2, 0, 50),
    clamp(craft?.maxSafeBankRatio ?? 1.2, 0.2, 3.5),
    clamp(craft?.gliderLaunchSpeed1GMps ?? HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS, 4, 60),
    scratch,
    true,
  );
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

  const durationS = clamp(input.durationS ?? 30, 1, 600);
  const autoStepS = clamp(durationS / 60, 0.05, 2.0);
  const stepS = Number.isFinite(input.stepS) ? clamp(input.stepS as number, 0.02, 2.0) : autoStepS;
  const thrustN = clamp(input.thrustN ?? 1600, -1e6, 1e6);
  const initialSpeed = clamp(input.initialSpeedMps ?? 0, 0, 200);
  const rideSign = rideMode === 'upstream' ? -1 : 1;

  const g0 = spec.gravityG * HYDRO_SKIMMER_STANDARD_G_MPS2;
  const flow = normalizeFlowDir(input.channel.flowDirS, input.channel.flowDirU);
  const currentSpeed = Math.max(0, input.channel.currentSpeedMps);
  const slopeGrade = clamp(input.channel.slopeGrade ?? 0, -0.25, 0.25);
  const channelWidth = clamp(input.channel.channelWidthM ?? 120, 4, 1e6);
  const bendCurv = clamp(input.channel.bendCurvatureInvM ?? 0, -0.5, 0.5);
  const cascadeUpdraft = clamp(input.channel.cascadeUpdraftMps ?? 0, 0, 60);
  const cascadeMist = clamp(
    input.channel.cascadeMistDensity ?? (cascadeUpdraft > 0 ? 0.8 : 0),
    0,
    1,
  );
  const craft = input.craft;
  const massKg = clamp(craft?.massKg ?? HYDRO_SKIMMER_DEFAULT_MASS_KG, 30, 1e6);
  const foilAreaM2 = clamp(craft?.foilAreaM2 ?? HYDRO_SKIMMER_DEFAULT_FOIL_AREA_M2, 0.05, 100);
  const foilClMax = clamp(craft?.foilClMax ?? HYDRO_SKIMMER_DEFAULT_FOIL_CL_MAX, 0.2, 3.0);
  const foilDepthM = clamp(craft?.foilDepthM ?? HYDRO_SKIMMER_DEFAULT_FOIL_DEPTH_M, 0.1, 10);
  const cavitationIndex = clamp(
    craft?.cavitationIndex ?? HYDRO_SKIMMER_DEFAULT_CAVITATION_INDEX,
    0.04,
    2.0,
  );
  const hullAreaM2 = clamp(craft?.hullAreaM2 ?? HYDRO_SKIMMER_DEFAULT_HULL_AREA_M2, 0.1, 200);
  const aeroDragAreaM2 = clamp(
    craft?.aeroDragAreaM2 ?? HYDRO_SKIMMER_DEFAULT_AERO_DRAG_AREA_M2,
    0,
    50,
  );
  const maxSafeBankRatio = clamp(craft?.maxSafeBankRatio ?? 1.2, 0.2, 3.5);
  const gliderLaunch1GMps = clamp(
    craft?.gliderLaunchSpeed1GMps ?? HYDRO_SKIMMER_DEFAULT_GLIDER_LAUNCH_MPS,
    4,
    60,
  );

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
      currentSpeed,
      flow.s,
      flow.u,
      slopeGrade,
      cascadeUpdraft,
      massKg,
      foilAreaM2,
      foilClMax,
      foilDepthM,
      cavitationIndex,
      hullAreaM2,
      aeroDragAreaM2,
      gliderLaunch1GMps,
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
      wasmRunSummaryScratch.distanceM * flow.s * rideSign,
      wasmRunSummaryScratch.distanceM * flow.u * rideSign,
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
      currentSpeed,
      flow.s,
      flow.u,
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
    state.distanceM * flow.s * rideSign,
    state.distanceM * flow.u * rideSign,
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
