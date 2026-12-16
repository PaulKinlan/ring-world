// Rim-wall atmosphere and instantaneous magnetic funicular climb force evaluation.

import {
  clamp,
  exactAscenderExp,
  exactAscenderHypot3,
  exactAscenderLn,
  exactAscenderSqrt,
  isValidRimAscenderRing,
  normZero,
  resolveRimWallU,
  resolveSurfaceDensityScale,
} from './model-math.ts';
import {
  type MutableRimAtmosphereState,
  type MutableRimClimbState,
  RIM_ASCENDER_BASE_SCALE_HEIGHT_M,
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY,
  RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF,
  RIM_ASCENDER_DEFAULT_MASS_KG,
  RIM_ASCENDER_PRESSURIZATION_RATIO,
  RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3,
  RIM_ASCENDER_STANDARD_G_MPS2,
  RIM_ASCENDER_VACUUM_RATIO,
  type RimAscenderRingInput,
  type RimAtmosphereState,
  type RimClimbInstantInput,
  type RimClimbState,
  type RimWallSide,
} from './types.ts';

/** Creates a reusable mutable `RimAtmosphereState` record for zero-alloc hot loops. */
export function createRimAtmosphereState(): MutableRimAtmosphereState {
  return {
    valid: false,
    altitudeM: 0,
    rimWallHeightM: 0,
    scaleHeightM: RIM_ASCENDER_BASE_SCALE_HEIGHT_M,
    surfaceDensityScale: 0,
    surfaceDensityKgM3: 0,
    densityRatio: 0,
    earthRelativeDensity: 0,
    densityKgM3: 0,
    localGravityMps2: 0,
    dynamicPressurePa: 0,
    dragForceN: 0,
    cabinPressurizationAltitudeM: 0,
    vacuumEntryAltitudeM: 0,
    requiresPressurization: true,
    inVacuum: true,
    aboveRimWall: false,
  };
}

/**
 * Evaluates exponential barometric atmospheric density, aerodynamic drag, local spin gravity,
 * cabin pressurization altitude, and vacuum-entry altitude directly into `out` (zero allocations).
 */
export function evaluateRimAtmosphereInto(
  spec: RimAscenderRingInput | null | undefined,
  altitudeM: number,
  speedMps = 0,
  dragAreaM2 = RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  out: MutableRimAtmosphereState,
): RimAtmosphereState {
  if (
    !isValidRimAscenderRing(spec) ||
    !Number.isFinite(altitudeM) ||
    !Number.isFinite(speedMps) ||
    !Number.isFinite(dragAreaM2) ||
    dragAreaM2 < 0
  ) {
    out.valid = false;
    out.altitudeM = 0;
    out.rimWallHeightM = 0;
    out.scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M;
    out.surfaceDensityScale = 0;
    out.surfaceDensityKgM3 = 0;
    out.densityRatio = 0;
    out.earthRelativeDensity = 0;
    out.densityKgM3 = 0;
    out.localGravityMps2 = 0;
    out.dynamicPressurePa = 0;
    out.dragForceN = 0;
    out.cabinPressurizationAltitudeM = 0;
    out.vacuumEntryAltitudeM = 0;
    out.requiresPressurization = true;
    out.inVacuum = true;
    out.aboveRimWall = false;
    return out;
  }

  const h = Math.max(0, altitudeM);
  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const surfaceDensityScale = resolveSurfaceDensityScale(spec);
  const surfaceDensityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * surfaceDensityScale;
  const densityRatio = surfaceDensityScale > 0 ? exactAscenderExp(-h / scaleHeightM) : 0;
  const earthRelativeDensity = surfaceDensityScale * densityRatio;
  const densityKgM3 = surfaceDensityKgM3 * densityRatio;
  const rEff = Math.max(0, spec.radiusM - h);
  const localGravityMps2 = g0 * (rEff / spec.radiusM);
  const dynamicPressurePa = 0.5 * densityKgM3 * speedMps * speedMps;
  const dragForceN = dynamicPressurePa * dragAreaM2;

  const cabinPressurizationAltitudeM =
    surfaceDensityScale <= RIM_ASCENDER_PRESSURIZATION_RATIO
      ? 0
      : scaleHeightM * exactAscenderLn(surfaceDensityScale / RIM_ASCENDER_PRESSURIZATION_RATIO);
  const vacuumEntryAltitudeM =
    surfaceDensityScale <= RIM_ASCENDER_VACUUM_RATIO
      ? 0
      : scaleHeightM * exactAscenderLn(surfaceDensityScale / RIM_ASCENDER_VACUUM_RATIO);

  out.valid = true;
  out.altitudeM = normZero(h);
  out.rimWallHeightM = normZero(spec.rimWallHeightM);
  out.scaleHeightM = normZero(scaleHeightM);
  out.surfaceDensityScale = normZero(surfaceDensityScale);
  out.surfaceDensityKgM3 = normZero(surfaceDensityKgM3);
  out.densityRatio = normZero(densityRatio);
  out.earthRelativeDensity = normZero(earthRelativeDensity);
  out.densityKgM3 = normZero(densityKgM3);
  out.localGravityMps2 = normZero(localGravityMps2);
  out.dynamicPressurePa = normZero(dynamicPressurePa);
  out.dragForceN = normZero(dragForceN);
  out.cabinPressurizationAltitudeM = normZero(cabinPressurizationAltitudeM);
  out.vacuumEntryAltitudeM = normZero(vacuumEntryAltitudeM);
  out.requiresPressurization = earthRelativeDensity <= RIM_ASCENDER_PRESSURIZATION_RATIO;
  out.inVacuum = earthRelativeDensity < RIM_ASCENDER_VACUUM_RATIO;
  out.aboveRimWall = h >= spec.rimWallHeightM;
  return out;
}

/** Allocating convenience wrapper around `evaluateRimAtmosphereInto`. */
export function evaluateRimAtmosphere(
  spec: RimAscenderRingInput | null | undefined,
  altitudeM: number,
  speedMps = 0,
  dragAreaM2 = RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
): RimAtmosphereState {
  return evaluateRimAtmosphereInto(
    spec,
    altitudeM,
    speedMps,
    dragAreaM2,
    createRimAtmosphereState(),
  );
}

/** Creates a reusable mutable `RimClimbState` record for zero-alloc hot loops. */
export function createRimClimbState(): MutableRimClimbState {
  return {
    valid: false,
    rimWallUM: 0,
    altitudeM: 0,
    climbSpeedMps: 0,
    climbAccelMps2: 0,
    trackSinTheta: 1,
    localGravityMps2: 0,
    coriolisLateralAccelMps2: 0,
    feltGLoad: 0,
    gravityForceN: 0,
    inertialForceN: 0,
    aeroDragForceN: 0,
    maglevDragForceN: 0,
    totalThrustN: 0,
    mechanicalPowerW: 0,
    electricalPowerW: 0,
    dynamicPressurePa: 0,
    earthRelativeDensity: 0,
    requiresPressurization: true,
    inVacuum: true,
  };
}

/**
 * Evaluates instantaneous magnetic funicular climb power, Coriolis lateral guideway load,
 * passenger felt g-load, and aero drag along either rim wall (`u = ±widthM/2`) into `out`.
 */
export function evaluateRimClimbInto(
  spec: RimAscenderRingInput | null | undefined,
  input: RimClimbInstantInput | null | undefined,
  out: MutableRimClimbState,
): RimClimbState {
  if (
    !isValidRimAscenderRing(spec) ||
    !input ||
    !Number.isFinite(input.altitudeM) ||
    !Number.isFinite(input.climbSpeedMps)
  ) {
    out.valid = false;
    out.rimWallUM = 0;
    out.altitudeM = 0;
    out.climbSpeedMps = 0;
    out.climbAccelMps2 = 0;
    out.trackSinTheta = 1;
    out.localGravityMps2 = 0;
    out.coriolisLateralAccelMps2 = 0;
    out.feltGLoad = 0;
    out.gravityForceN = 0;
    out.inertialForceN = 0;
    out.aeroDragForceN = 0;
    out.maglevDragForceN = 0;
    out.totalThrustN = 0;
    out.mechanicalPowerW = 0;
    out.electricalPowerW = 0;
    out.dynamicPressurePa = 0;
    out.earthRelativeDensity = 0;
    out.requiresPressurization = true;
    out.inVacuum = true;
    return out;
  }

  const h = clamp(input.altitudeM, 0, spec.rimWallHeightM);
  const vClimb = Math.max(0, input.climbSpeedMps);
  const aClimb = Number.isFinite(input.climbAccelMps2) ? (input.climbAccelMps2 as number) : 0;
  const sinTheta = clamp(input.trackSinTheta ?? 1, 0.1, 1);
  const cosTheta = exactAscenderSqrt(Math.max(0, 1 - sinTheta * sinTheta));
  const rimSide: RimWallSide = input.rimSide === 'south' ? 'south' : 'north';
  const massKg = clamp(input.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(input.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const driveEff = clamp(input.driveEfficiency ?? RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY, 0.1, 1);
  const maglevCoeff = clamp(
    input.maglevDragCoeff ?? RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF,
    0,
    0.25,
  );

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const surfaceDensityScale = resolveSurfaceDensityScale(spec);
  const densityRatio = surfaceDensityScale > 0 ? exactAscenderExp(-h / scaleHeightM) : 0;
  const earthRelativeDensity = surfaceDensityScale * densityRatio;
  const densityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * earthRelativeDensity;

  const rEff = Math.max(0, spec.radiusM - h);
  const localGravityMps2 = g0 * (rEff / spec.radiusM);
  const verticalSpeedMps = vClimb * sinTheta;
  const coriolisLateralAccelMps2 = 2 * omega * verticalSpeedMps;

  // Felt specific force combines along-track (g*sin + a), normal-to-track (g*cos), and lateral Coriolis.
  const feltAccelMps2 = exactAscenderHypot3(
    localGravityMps2 * sinTheta + aClimb,
    localGravityMps2 * cosTheta,
    coriolisLateralAccelMps2,
  );
  const feltGLoad = feltAccelMps2 / RIM_ASCENDER_STANDARD_G_MPS2;

  const dynamicPressurePa = 0.5 * densityKgM3 * vClimb * vClimb;
  const aeroDragForceN = dynamicPressurePa * dragAreaM2;
  const gravityForceN = massKg * localGravityMps2 * sinTheta;
  const inertialForceN = massKg * aClimb;
  const maglevDragForceN = massKg * localGravityMps2 * maglevCoeff;
  const totalThrustN = gravityForceN + inertialForceN + aeroDragForceN + maglevDragForceN;
  const mechanicalPowerW = Math.max(0, totalThrustN * vClimb);
  const electricalPowerW = mechanicalPowerW / driveEff;

  out.valid = true;
  out.rimWallUM = normZero(resolveRimWallU(spec.widthM, rimSide));
  out.altitudeM = normZero(h);
  out.climbSpeedMps = normZero(vClimb);
  out.climbAccelMps2 = normZero(aClimb);
  out.trackSinTheta = normZero(sinTheta);
  out.localGravityMps2 = normZero(localGravityMps2);
  out.coriolisLateralAccelMps2 = normZero(coriolisLateralAccelMps2);
  out.feltGLoad = normZero(feltGLoad);
  out.gravityForceN = normZero(gravityForceN);
  out.inertialForceN = normZero(inertialForceN);
  out.aeroDragForceN = normZero(aeroDragForceN);
  out.maglevDragForceN = normZero(maglevDragForceN);
  out.totalThrustN = normZero(totalThrustN);
  out.mechanicalPowerW = normZero(mechanicalPowerW);
  out.electricalPowerW = normZero(electricalPowerW);
  out.dynamicPressurePa = normZero(dynamicPressurePa);
  out.earthRelativeDensity = normZero(earthRelativeDensity);
  out.requiresPressurization = earthRelativeDensity <= RIM_ASCENDER_PRESSURIZATION_RATIO;
  out.inVacuum = earthRelativeDensity < RIM_ASCENDER_VACUUM_RATIO;
  return out;
}

/** Allocating convenience wrapper around `evaluateRimClimbInto`. */
export function evaluateRimClimb(
  spec: RimAscenderRingInput | null | undefined,
  input: RimClimbInstantInput | null | undefined,
): RimClimbState {
  return evaluateRimClimbInto(spec, input, createRimClimbState());
}
