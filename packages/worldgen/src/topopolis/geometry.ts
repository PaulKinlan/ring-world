// Pure deterministic structural & infrastructure geometry for `'topopolis-v1'` closed habitats
// (design 74, design 36): double-shell hull architecture, 4 structural anchor stays, stay elevators,
// R/3 radial light/seal baffles, sub-hull helical vacuum maglev tubes, Spin-Transfer docks,
// camouflaged mountain-flank maintenance portals, and sculpted shallow regolith depth profiles.
import { floorMod } from '@arcward/core';
import { clamp, dcos, dsin, dsqrt, smoothstep } from '@arcward/detmath';
import type { RingContext } from '../context/ring-context.ts';
import {
  TOPOPOLIS_BARRIER_START,
  TOPOPOLIS_RIVER_COUNT,
  type TopopolisRiverLaneSample,
  topopolisRiverCentreNorm,
  topopolisRiverLaneSample,
} from '../generators/topopolis-v1.ts';

const TWO_PI = 2 * Math.PI;
const STANDARD_GRAVITY_MS2 = 9.80665;

/** Nominal physical parameters for the canonical double-shell topopolis habitat architecture. */
export const TOPOPOLIS_STRUCTURE_CONSTANTS = Object.freeze({
  innerRadiusM: 88_658,
  segmentLengthM: 500_000,
  targetGravityG: 0.86,
  outerShellGapM: 91.4,
  orbitalStrandCount: 3,
  docksPerStrand: 3,
  totalSpinTransferDocks: 9,
  perimeterGuardShellRadiusM: 1_250_000,
  riverLaneCount: TOPOPOLIS_RIVER_COUNT,
  structuralStayCount: 4,
  baffleRadiusRatio: 1 / 3,
  maglevLocalDepthM: -22,
  maglevExpressDepthM: -48,
  regolithMinDepthM: 4,
  regolithMaxDepthM: 18,
  barrierStartNorm: TOPOPOLIS_BARRIER_START,
  portalAxialNorm: 0.915,
  portalWidthNorm: 0.008,
  localHelixPitchM: 120_000,
  expressHelixPitchM: 420_000,
} as const);

export interface TopopolisSubHullDepths {
  readonly regolithDepthM: number;
  readonly hullLinerM: number;
  readonly localMaglevM: number;
  readonly expressMaglevM: number;
  readonly outerBearingShellM: number;
  readonly localHelixPhase: number;
  readonly expressHelixPhase: number;
}

export interface TopopolisStaySample {
  readonly stayIndex: number;
  readonly azimuthNorm: number;
  readonly circularDistNorm: number;
  readonly underStayRib: boolean;
  readonly radialBaffleHeightM: number;
  readonly skyOcclusionFraction: number;
}

export interface TopopolisStayElevatorPoint {
  readonly radialFraction: number;
  readonly radialDistanceM: number;
  readonly localGravityG: number;
  readonly angularSpeedRadS: number;
  readonly rimTangentialSpeedMS: number;
  readonly coriolisFactor: number;
}

export interface TopopolisMaintenancePortal {
  readonly portalId: number;
  readonly endSign: -1 | 1;
  readonly lane: number;
  readonly uM: number;
  readonly sNorm: number;
  readonly distanceNorm: number;
  readonly nearPortal: boolean;
  readonly gorgeClearanceM: number;
}

export interface TopopolisSpinTransferDock {
  readonly strandIndex: number;
  readonly dockIndex: number;
  readonly globalDockId: number;
  readonly phaseNorm: number;
  readonly matchSpeedMS: number;
  readonly handoffToleranceM: number;
}

export interface TopopolisStructureSample {
  readonly laneSample: TopopolisRiverLaneSample;
  readonly subHull: TopopolisSubHullDepths;
  readonly stay: TopopolisStaySample;
  readonly nearestPortal: TopopolisMaintenancePortal;
  readonly gravityG: number;
  readonly rimSpeedMS: number;
}

function safeRadiusM(ctx: RingContext): number {
  const r = ctx.spec.radiusM;
  return Number.isFinite(r) && r > 0 ? r : TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM;
}

function safeGravityG(ctx: RingContext): number {
  const g = ctx.spec.gravityG;
  return Number.isFinite(g) && g > 0 ? g : TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG;
}

/**
 * Rim tangential spin speed (m/s) for a closed cylinder maintaining `gravityG` at `radiusM`.
 */
export function topopolisRimSpeedMS(
  radiusM: number = TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM,
  gravityG: number = TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG,
): number {
  const r =
    Number.isFinite(radiusM) && radiusM > 0 ? radiusM : TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM;
  const g =
    Number.isFinite(gravityG) && gravityG > 0
      ? gravityG
      : TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG;
  return dsqrt(g * STANDARD_GRAVITY_MS2 * r);
}

/**
 * Radial gravity taper along a structural anchor stay or elevator shaft from hull floor (`1`) to spin axis (`0`).
 */
export function topopolisCentripetalGravityG(
  radialFraction: number,
  rimGravityG: number = TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG,
): number {
  const frac = clamp(Number.isFinite(radialFraction) ? radialFraction : 1, 0, 1);
  const g =
    Number.isFinite(rimGravityG) && rimGravityG >= 0
      ? rimGravityG
      : TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG;
  return frac * g;
}

/**
 * Samples structural forces at a given radial fraction `[0..1]` along one of the four stay elevators.
 */
export function topopolisStayElevatorSample(
  radiusM: number,
  radialFraction: number,
  rimGravityG: number = TOPOPOLIS_STRUCTURE_CONSTANTS.targetGravityG,
): TopopolisStayElevatorPoint {
  const rHull =
    Number.isFinite(radiusM) && radiusM > 0 ? radiusM : TOPOPOLIS_STRUCTURE_CONSTANTS.innerRadiusM;
  const frac = clamp(Number.isFinite(radialFraction) ? radialFraction : 1, 0, 1);
  const rimSpeed = topopolisRimSpeedMS(rHull, rimGravityG);
  const omega = rimSpeed / rHull;
  const localG = topopolisCentripetalGravityG(frac, rimGravityG);
  return {
    radialFraction: frac,
    radialDistanceM: frac * rHull,
    localGravityG: localG,
    angularSpeedRadS: omega,
    rimTangentialSpeedMS: rimSpeed,
    coriolisFactor: omega * 2 * (1 - 0.5 * frac),
  };
}

/**
 * Computes sculpted hull-to-soil regolith thickness in `[4, 18]` m: deepest under meandering river floodplains
 * and thin (~4-6 m) over elevated interior plateaus and end mountain barriers to minimize rotating ballast.
 */
export function topopolisRegolithDepthM(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  groundM: number,
): number {
  const c = ctx.spec.circumferenceM;
  if (c <= 0 || !Number.isFinite(groundM)) {
    return TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM;
  }
  const sAbsM = (Number.isFinite(ts0) ? ts0 : 0) * 64 + (Number.isFinite(s) ? s : 0);
  const sNorm = floorMod(sAbsM, c) / c;
  const safeU = Number.isFinite(u) ? u : 0;
  const laneSample = topopolisRiverLaneSample(ctx, sNorm, safeU);
  const alluvialFactor = 1 - smoothstep(0.015, 0.11, laneSample.distNorm);
  const absU = Math.abs(clamp(safeU * ctx.invHalfWidthM, -1, 1));
  const barrierDamp = 1 - smoothstep(TOPOPOLIS_BARRIER_START - 0.04, 1.0, absU);
  const hillThinning = 1 - smoothstep(10, 140, Math.max(0, groundM));
  const span =
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMaxDepthM -
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM;
  const raw =
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM +
    span * (0.65 * alluvialFactor + 0.35 * hillThinning) * (0.25 + 0.75 * barrierDamp);
  return clamp(
    raw,
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM,
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMaxDepthM,
  );
}

/**
 * Evaluates nested double-shell radial depths beneath local terrain at `(sNorm, uM, regolithDepthM)`:
 * inner regolith cushion, pressure liner, `-22 m` local & `-48 m` express helical vacuum maglev spirals,
 * and `+91.4 m` stationary outer radiation/meteor barrier shell.
 */
export function topopolisSubHullProfile(
  sNorm: number,
  uM: number,
  regolithDepthM: number,
): TopopolisSubHullDepths {
  const safeS = floorMod(Number.isFinite(sNorm) ? sNorm : 0, 1);
  const safeU = Number.isFinite(uM) ? uM : 0;
  const regolith = clamp(
    Number.isFinite(regolithDepthM)
      ? regolithDepthM
      : TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM,
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMinDepthM,
    TOPOPOLIS_STRUCTURE_CONSTANTS.regolithMaxDepthM,
  );
  const localHelixPhase = floorMod(
    safeU / TOPOPOLIS_STRUCTURE_CONSTANTS.localHelixPitchM - safeS,
    1,
  );
  const expressHelixPhase = floorMod(
    safeU / TOPOPOLIS_STRUCTURE_CONSTANTS.expressHelixPitchM + safeS,
    1,
  );
  const expressMaglevM = TOPOPOLIS_STRUCTURE_CONSTANTS.maglevExpressDepthM - regolith * 0.25;
  return {
    regolithDepthM: regolith,
    hullLinerM: -regolith,
    localMaglevM: TOPOPOLIS_STRUCTURE_CONSTANTS.maglevLocalDepthM - regolith * 0.25,
    expressMaglevM,
    outerBearingShellM: expressMaglevM - TOPOPOLIS_STRUCTURE_CONSTANTS.outerShellGapM,
    localHelixPhase,
    expressHelixPhase,
  };
}

/**
 * Evaluates the nearest of the four circumferential structural stays (`90 deg` apart) and `R/3` annular seal baffles.
 */
export function topopolisStayAndBaffleAt(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
): TopopolisStaySample {
  const wrappedS = floorMod(Number.isFinite(sNorm) ? sNorm : 0, 1);
  const safeU = clamp(Number.isFinite(uNorm) ? uNorm : 0, -1, 1);
  const n = TOPOPOLIS_STRUCTURE_CONSTANTS.structuralStayCount;
  let bestIdx = 0;
  let bestAz = 0;
  let bestDist = 1;
  for (let i = 0; i < n; i++) {
    const az = i / n;
    const d = Math.abs(floorMod(wrappedS - az + 0.5, 1) - 0.5);
    if (d < bestDist) {
      bestDist = d;
      bestAz = az;
      bestIdx = i;
    }
  }
  const underStayRib = bestDist <= 0.008;
  const baffleHeightM = safeRadiusM(ctx) * TOPOPOLIS_STRUCTURE_CONSTANTS.baffleRadiusRatio;
  const barrierProximity = smoothstep(0.55, TOPOPOLIS_BARRIER_START, Math.abs(safeU));
  const stayAlignment = 1 - smoothstep(0.004, 0.09, bestDist);
  const skyOcclusionFraction = clamp(
    0.18 * barrierProximity + 0.22 * stayAlignment + 0.08 * (1 + dcos(safeU * TWO_PI)),
    0,
    0.95,
  );
  return {
    stayIndex: bestIdx,
    azimuthNorm: bestAz,
    circularDistNorm: bestDist,
    underStayRib,
    radialBaffleHeightM: baffleHeightM,
    skyOcclusionFraction,
  };
}

/**
 * Locates the nearest camouflaged barrier-flank maintenance portal tucked into end mountain gorges (`|uNorm| ~ 0.915`).
 */
export function topopolisMaintenancePortalAt(
  ctx: RingContext,
  sNorm: number,
  uNorm: number,
): TopopolisMaintenancePortal {
  const wrappedS = floorMod(Number.isFinite(sNorm) ? sNorm : 0, 1);
  const safeU = clamp(Number.isFinite(uNorm) ? uNorm : 0, -1, 1);
  const endSign: -1 | 1 = safeU < 0 ? -1 : 1;
  const portalU = endSign * TOPOPOLIS_STRUCTURE_CONSTANTS.portalAxialNorm * ctx.halfWidthM;
  let bestLane = 0;
  let bestS = 0;
  let bestD = Number.POSITIVE_INFINITY;
  const uSpan = Math.abs(safeU - endSign * TOPOPOLIS_STRUCTURE_CONSTANTS.portalAxialNorm);

  for (let k = 0; k < TOPOPOLIS_RIVER_COUNT; k++) {
    const c = topopolisRiverCentreNorm(ctx, k, portalU);
    const bankS = floorMod(c + 0.022 * (k % 2 === 0 ? 1 : -1), 1);
    const ds = Math.abs(floorMod(wrappedS - bankS + 0.5, 1) - 0.5);
    const dist = dsqrt(ds * ds + uSpan * uSpan);
    if (dist < bestD) {
      bestD = dist;
      bestS = bankS;
      bestLane = k;
    }
  }

  const portalId = (endSign < 0 ? 0 : TOPOPOLIS_RIVER_COUNT) + bestLane;
  const nearPortal = bestD <= TOPOPOLIS_STRUCTURE_CONSTANTS.portalWidthNorm;
  const gorgeClearanceM = Math.max(0, 120 - bestD * ctx.spec.circumferenceM * 0.02);
  return {
    portalId,
    endSign,
    lane: bestLane,
    uM: portalU,
    sNorm: bestS,
    distanceNorm: bestD,
    nearPortal,
    gorgeClearanceM,
  };
}

/**
 * Evaluates one of the `3 x 3 = 9` velocity-matched Spin-Transfer docks across three perimeter orbital strands.
 */
export function topopolisSpinTransferDockAt(
  ctx: RingContext,
  strandIndex: number,
  dockIndex: number,
): TopopolisSpinTransferDock {
  const strand = floorMod(
    Math.floor(strandIndex),
    TOPOPOLIS_STRUCTURE_CONSTANTS.orbitalStrandCount,
  );
  const dock = floorMod(Math.floor(dockIndex), TOPOPOLIS_STRUCTURE_CONSTANTS.docksPerStrand);
  const phaseNorm = floorMod(dock / TOPOPOLIS_STRUCTURE_CONSTANTS.docksPerStrand + strand / 9, 1);
  const speed = topopolisRimSpeedMS(safeRadiusM(ctx), safeGravityG(ctx));
  return {
    strandIndex: strand,
    dockIndex: dock,
    globalDockId: strand * TOPOPOLIS_STRUCTURE_CONSTANTS.docksPerStrand + dock,
    phaseNorm,
    matchSpeedMS: speed * (0.995 + 0.002 * dsin(phaseNorm * TWO_PI)),
    handoffToleranceM: 2.5,
  };
}

/**
 * Returns the full combined architectural & infrastructural probe for a habitat surface point.
 */
export function evaluateTopopolisStructurePoint(
  ctx: RingContext,
  ts0: number,
  s: number,
  u: number,
  groundM: number,
): TopopolisStructureSample {
  const c = Math.max(1, ctx.spec.circumferenceM);
  const safeTs0 = Number.isFinite(ts0) ? ts0 : 0;
  const safeS = Number.isFinite(s) ? s : 0;
  const safeU = Number.isFinite(u) ? u : 0;
  const sWrapM = floorMod(safeTs0 * 64 + safeS, c);
  const sNorm = sWrapM / c;
  const uNorm = clamp(safeU * ctx.invHalfWidthM, -1, 1);

  const laneSample = topopolisRiverLaneSample(ctx, sNorm, safeU);
  const regolith = topopolisRegolithDepthM(ctx, safeTs0, safeS, safeU, groundM);
  const subHull = topopolisSubHullProfile(sNorm, safeU, regolith);
  const stay = topopolisStayAndBaffleAt(ctx, sNorm, uNorm);
  const nearestPortal = topopolisMaintenancePortalAt(ctx, sNorm, uNorm);
  const gravityG = safeGravityG(ctx);
  const rimSpeedMS = topopolisRimSpeedMS(safeRadiusM(ctx), gravityG);

  return {
    laneSample,
    subHull,
    stay,
    nearestPortal,
    gravityG,
    rimSpeedMS,
  };
}
