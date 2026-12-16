// Magnetic vacuum sky-track launch and ballistic coast trajectory solver.
import type { RingPos } from '@arcward/core';
import { createRimAtmosphereState, evaluateRimAtmosphereInto } from './model-atmosphere.ts';
import {
  clamp,
  exactAscenderHypot2,
  exactAscenderSqrt,
  isFiniteRimAscenderPos,
  isValidRimAscenderRing,
  LN2_HI,
  LN2_LO,
  normZero,
  offsetRimAscenderPosInPlace,
  resolveRimWallU,
} from './model-math.ts';
import {
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY,
  RIM_ASCENDER_DEFAULT_MASS_KG,
  RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
  RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY,
  RIM_ASCENDER_MIN_AXIS_CLEARANCE_M,
  RIM_ASCENDER_STANDARD_G_MPS2,
  type RimAscenderRingInput,
  type RimSkyTrackLaunchInput,
  type RimSkyTrackLaunchResult,
  type RimWallSide,
  type SkyTrackDirection,
} from './types.ts';

/**
 * Solves a magnetic sky-track launch and near-vacuum ballistic coast along a rim wall,
 * comparing aerodynamic drag, free ballistic coast range, and total mission energy
 * against an equivalent sea-level atmospheric cruise.
 */
export function solveRimSkyTrackLaunch(
  spec: RimAscenderRingInput | null | undefined,
  input: RimSkyTrackLaunchInput | null | undefined,
): RimSkyTrackLaunchResult {
  const rimSide: RimWallSide = input?.rimSide === 'south' ? 'south' : 'north';
  const direction: SkyTrackDirection = input?.direction === 'spinward' ? 'spinward' : 'anti-spin';
  const zeroPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };

  if (
    !isValidRimAscenderRing(spec) ||
    !input ||
    !Number.isFinite(input.cruiseSpeedMps) ||
    input.cruiseSpeedMps <= 0 ||
    !Number.isFinite(input.targetArcDistanceM) ||
    input.targetArcDistanceM <= 0
  ) {
    return {
      valid: false,
      rimSide,
      rimWallUM: 0,
      direction,
      launchAltitudeM: 0,
      cruiseSpeedMps: 0,
      signedVelSMps: 0,
      targetArcDistanceM: 0,
      localSpinSpeedMps: 0,
      cruiseEffectiveG: 0,
      weightReductionFraction: 0,
      isWeightlessCruise: false,
      launchAccelMps2: 0,
      launchPeakGLoad: 0,
      launchTrackLengthM: 0,
      launchDurationS: 0,
      coastDurationS: 0,
      totalTransitTimeS: 0,
      rimDensityKgM3: 0,
      rimDynamicPressurePa: 0,
      rimAeroDragForceN: 0,
      seaLevelAeroDragForceN: 0,
      aeroDragReductionFactor: 1,
      rimBallisticCoastRangeM: 0,
      seaLevelBallisticCoastRangeM: 0,
      ballisticRangeMultiplier: 1,
      climbEnergyJ: 0,
      launchKineticEnergyJ: 0,
      rimCoastDragEnergyJ: 0,
      rimNetMissionEnergyJ: 0,
      seaLevelMissionEnergyJ: 0,
      energySavingsFraction: 0,
      endPos: zeroPos,
    };
  }

  const launchAlt = clamp(input.launchAltitudeM ?? spec.rimWallHeightM, 0, spec.rimWallHeightM);
  const cruiseSpeed = input.cruiseSpeedMps;
  const arcDistM = input.targetArcDistanceM;
  const massKg = clamp(input.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(input.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const maxLaunchG = clamp(input.maxLaunchG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 12);
  const regenEff = clamp(input.regenEfficiency ?? RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY, 0, 0.95);
  const driveEff = clamp(input.driveEfficiency ?? RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY, 0.1, 1);

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const rEff = Math.max(RIM_ASCENDER_MIN_AXIS_CLEARANCE_M, spec.radiusM - launchAlt);
  const localSpinSpeedMps = omega * rEff;
  const signedVelSMps = direction === 'anti-spin' ? -cruiseSpeed : cruiseSpeed;
  const vThetaCruise = localSpinSpeedMps + signedVelSMps;
  const gEffCruiseMps2 = (vThetaCruise * vThetaCruise) / rEff;
  const cruiseEffectiveG = gEffCruiseMps2 / RIM_ASCENDER_STANDARD_G_MPS2;
  const localRestG = (g0 * (rEff / spec.radiusM)) / RIM_ASCENDER_STANDARD_G_MPS2;
  const weightReductionFraction =
    localRestG > 1e-9 ? clamp(1 - cruiseEffectiveG / localRestG, -4, 1) : 0;
  const isWeightlessCruise = cruiseEffectiveG <= 0.02 * Math.max(localRestG, 0.1);

  // Peak radial g during launch occurs at rest (anti-spin) or at cruise speed (spinward).
  const worstRadialAccelMps2 = Math.max(g0 * (rEff / spec.radiusM), gEffCruiseMps2);
  const maxTotalAccel = maxLaunchG * RIM_ASCENDER_STANDARD_G_MPS2;
  const tangentBudgetSq =
    maxTotalAccel * maxTotalAccel - worstRadialAccelMps2 * worstRadialAccelMps2;
  const launchAccelMps2 =
    tangentBudgetSq > 0 ? Math.max(0.5, exactAscenderSqrt(tangentBudgetSq) * 0.95) : 0.5;
  const launchPeakGLoad =
    exactAscenderHypot2(worstRadialAccelMps2, launchAccelMps2) / RIM_ASCENDER_STANDARD_G_MPS2;
  const launchDurationS = cruiseSpeed / launchAccelMps2;
  const launchTrackLengthM = 0.5 * cruiseSpeed * launchDurationS;
  const coastDistanceM = Math.max(0, arcDistM - launchTrackLengthM);
  const coastDurationS = coastDistanceM / cruiseSpeed;
  const totalTransitTimeS = launchDurationS + coastDurationS;

  const rimAtmos = createRimAtmosphereState();
  const seaAtmos = createRimAtmosphereState();
  evaluateRimAtmosphereInto(spec, launchAlt, cruiseSpeed, dragAreaM2, rimAtmos);
  evaluateRimAtmosphereInto(spec, 0, cruiseSpeed, dragAreaM2, seaAtmos);

  const rimDragN = rimAtmos.dragForceN;
  const seaDragN = seaAtmos.dragForceN;
  const aeroDragReductionFactor =
    seaDragN <= 0 ? 1 : rimDragN > 1e-18 ? seaDragN / rimDragN : seaDragN / 1e-18;

  // Exact analytical half-speed ballistic coasting distance under quadratic drag:
  // m * v * dv/dx = -0.5 * rho * CdA * v^2 => range_half = (2 * m * ln(2)) / (rho * CdA).
  const ln2 = LN2_HI + LN2_LO;
  const rimDenom = rimAtmos.densityKgM3 * dragAreaM2;
  const seaDenom = seaAtmos.densityKgM3 * dragAreaM2;
  const rimBallisticCoastRangeM =
    rimDenom > 1e-18
      ? Math.min(spec.circumferenceM, (2 * massKg * ln2) / rimDenom)
      : spec.circumferenceM;
  const seaLevelBallisticCoastRangeM =
    seaDenom > 1e-18
      ? Math.min(spec.circumferenceM, (2 * massKg * ln2) / seaDenom)
      : spec.circumferenceM;
  const ballisticRangeMultiplier =
    seaLevelBallisticCoastRangeM > 1e-6
      ? rimBallisticCoastRangeM / seaLevelBallisticCoastRangeM
      : 1;

  // Energy accounting (climb potential + launch KE + rim coast drag - magnetic regen recovery).
  const climbPotentialJ = massKg * g0 * launchAlt * (1 - (0.5 * launchAlt) / spec.radiusM);
  const kineticJ = 0.5 * massKg * cruiseSpeed * cruiseSpeed;
  const climbEnergyJ = climbPotentialJ / driveEff;
  const launchKineticEnergyJ = kineticJ / driveEff;
  const rimCoastDragEnergyJ = (rimDragN * arcDistM) / driveEff;
  const regenRecoveredJ = regenEff * (climbPotentialJ + kineticJ);
  const rimNetMissionEnergyJ = Math.max(
    0,
    climbEnergyJ + launchKineticEnergyJ + rimCoastDragEnergyJ - regenRecoveredJ,
  );
  const seaLevelMissionEnergyJ = (kineticJ + seaDragN * arcDistM) / driveEff;
  const energySavingsFraction =
    seaLevelMissionEnergyJ > 1e-9
      ? (seaLevelMissionEnergyJ - rimNetMissionEnergyJ) / seaLevelMissionEnergyJ
      : 0;

  const rimWallUM = resolveRimWallU(spec.widthM, rimSide);
  const startPos: RingPos = isFiniteRimAscenderPos(input.startPos)
    ? {
        ts0: input.startPos.ts0,
        s: input.startPos.s,
        u: rimWallUM,
        h: launchAlt,
      }
    : { ts0: 0, s: 0, u: rimWallUM, h: launchAlt };
  const signedDeltaSM = direction === 'anti-spin' ? -arcDistM : arcDistM;
  const endPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  offsetRimAscenderPosInPlace(
    startPos,
    signedDeltaSM,
    rimWallUM,
    launchAlt,
    spec.circumferenceM,
    endPos,
  );

  return {
    valid: true,
    rimSide,
    rimWallUM: normZero(rimWallUM),
    direction,
    launchAltitudeM: normZero(launchAlt),
    cruiseSpeedMps: normZero(cruiseSpeed),
    signedVelSMps: normZero(signedVelSMps),
    targetArcDistanceM: normZero(arcDistM),
    localSpinSpeedMps: normZero(localSpinSpeedMps),
    cruiseEffectiveG: normZero(cruiseEffectiveG),
    weightReductionFraction: normZero(weightReductionFraction),
    isWeightlessCruise,
    launchAccelMps2: normZero(launchAccelMps2),
    launchPeakGLoad: normZero(launchPeakGLoad),
    launchTrackLengthM: normZero(launchTrackLengthM),
    launchDurationS: normZero(launchDurationS),
    coastDurationS: normZero(coastDurationS),
    totalTransitTimeS: normZero(totalTransitTimeS),
    rimDensityKgM3: rimAtmos.densityKgM3,
    rimDynamicPressurePa: rimAtmos.dynamicPressurePa,
    rimAeroDragForceN: normZero(rimDragN),
    seaLevelAeroDragForceN: normZero(seaDragN),
    aeroDragReductionFactor: normZero(aeroDragReductionFactor),
    rimBallisticCoastRangeM: normZero(rimBallisticCoastRangeM),
    seaLevelBallisticCoastRangeM: normZero(seaLevelBallisticCoastRangeM),
    ballisticRangeMultiplier: normZero(ballisticRangeMultiplier),
    climbEnergyJ: normZero(climbEnergyJ),
    launchKineticEnergyJ: normZero(launchKineticEnergyJ),
    rimCoastDragEnergyJ: normZero(rimCoastDragEnergyJ),
    rimNetMissionEnergyJ: normZero(rimNetMissionEnergyJ),
    seaLevelMissionEnergyJ: normZero(seaLevelMissionEnergyJ),
    energySavingsFraction: normZero(energySavingsFraction),
    endPos,
  };
}
