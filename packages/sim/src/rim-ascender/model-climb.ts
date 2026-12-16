// Full rim-wall funicular climb trajectory solver.

import {
  createRimAtmosphereState,
  createRimClimbState,
  evaluateRimAtmosphereInto,
  evaluateRimClimbInto,
} from './model-atmosphere.ts';
import {
  clamp,
  exactAscenderSqrt,
  isValidRimAscenderRing,
  normZero,
  resolveRimWallU,
  resolveSurfaceDensityScale,
} from './model-math.ts';
import {
  RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS,
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY,
  RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF,
  RIM_ASCENDER_DEFAULT_MASS_KG,
  RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
  RIM_ASCENDER_STANDARD_G_MPS2,
  type RimAscenderRingInput,
  type RimClimbProfileInput,
  type RimClimbProfileResult,
  type RimClimbSample,
  type RimWallSide,
} from './types.ts';
import { runClimbProfileWasm } from './wasm/runtime.ts';

function trapezoidalTimeAtDistance(
  sTarget: number,
  trackLengthM: number,
  aClimb: number,
  vPeak: number,
  tAccel: number,
  tCruise: number,
): number {
  if (sTarget <= 0) return 0;
  if (sTarget >= trackLengthM) return 2 * tAccel + tCruise;
  const sRamp = 0.5 * aClimb * tAccel * tAccel;
  if (sTarget <= sRamp) {
    return exactAscenderSqrt((2 * sTarget) / aClimb);
  }
  const sCruiseEnd = sRamp + vPeak * tCruise;
  if (sTarget <= sCruiseEnd) {
    return tAccel + (sTarget - sRamp) / vPeak;
  }
  const sRemain = Math.max(0, trackLengthM - sTarget);
  return 2 * tAccel + tCruise - exactAscenderSqrt((2 * sRemain) / aClimb);
}

function trapezoidalKinematicsAtTime(
  t: number,
  aClimb: number,
  vPeak: number,
  tAccel: number,
  tCruise: number,
  trackLengthM: number,
): { distM: number; speedMps: number; accelMps2: number } {
  const totalT = 2 * tAccel + tCruise;
  if (t <= 0) return { distM: 0, speedMps: 0, accelMps2: aClimb };
  if (t >= totalT) return { distM: trackLengthM, speedMps: 0, accelMps2: 0 };
  if (t < tAccel) {
    return { distM: 0.5 * aClimb * t * t, speedMps: aClimb * t, accelMps2: aClimb };
  }
  const sRamp = 0.5 * aClimb * tAccel * tAccel;
  if (t < tAccel + tCruise) {
    return { distM: sRamp + vPeak * (t - tAccel), speedMps: vPeak, accelMps2: 0 };
  }
  const dtEnd = totalT - t;
  return {
    distM: Math.max(0, trackLengthM - 0.5 * aClimb * dtEnd * dtEnd),
    speedMps: aClimb * dtEnd,
    accelMps2: -aClimb,
  };
}

/**
 * Solves a full magnetic funicular climb profile along either rim wall (`u = ±widthM/2`),
 * computing total climb time, peak power, g-load, Coriolis lateral load, cabin pressurization
 * crossing, vacuum-entry altitude/time, and exact potential-energy conservation verification.
 */
export function solveRimClimbProfile(
  spec: RimAscenderRingInput | null | undefined,
  input: RimClimbProfileInput = {},
): RimClimbProfileResult {
  const rimSide: RimWallSide = input.rimSide === 'south' ? 'south' : 'north';
  if (!isValidRimAscenderRing(spec)) {
    return {
      valid: false,
      rimSide,
      rimWallUM: 0,
      startAltitudeM: 0,
      targetAltitudeM: 0,
      verticalGainM: 0,
      trackLengthM: 0,
      totalTimeS: 0,
      peakSpeedMps: 0,
      peakGLoad: 0,
      peakCoriolisAccelMps2: 0,
      peakMechanicalPowerW: 0,
      peakElectricalPowerW: 0,
      peakDynamicPressurePa: 0,
      totalGravityWorkJ: 0,
      totalDragEnergyJ: 0,
      totalElectricalEnergyJ: 0,
      cabinPressurizationAltitudeM: 0,
      cabinPressurizationTimeS: -1,
      vacuumEntryAltitudeM: 0,
      vacuumEntryTimeS: -1,
      reachesVacuum: false,
      withinComfortLimit: false,
      potentialEnergyRelErr: 0,
      samples: [],
    };
  }

  const startAlt = clamp(input.startAltitudeM ?? 0, 0, spec.rimWallHeightM);
  const targetAlt = clamp(
    input.targetAltitudeM ?? spec.rimWallHeightM,
    startAlt,
    spec.rimWallHeightM,
  );
  const verticalGainM = Math.max(0, targetAlt - startAlt);
  const sinTheta = clamp(input.trackSinTheta ?? 1, 0.1, 1);
  const cosTheta = exactAscenderSqrt(Math.max(0, 1 - sinTheta * sinTheta));
  const trackLengthM = verticalGainM / sinTheta;

  const massKg = clamp(input.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(input.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const driveEff = clamp(input.driveEfficiency ?? RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY, 0.1, 1);
  const maglevCoeff = clamp(
    input.maglevDragCoeff ?? RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF,
    0,
    0.25,
  );
  const maxComfortG = clamp(input.maxComfortG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 10);
  const cruiseSpeed = clamp(input.cruiseSpeedMps ?? RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS, 1, 5000);
  const userMaxAccel = Number.isFinite(input.maxAccelMps2)
    ? clamp(input.maxAccelMps2 as number, 0.1, 50)
    : 6.0;
  const segments = Math.round(clamp(input.segments ?? 48, 16, 128));
  const sampleCount = Math.round(clamp(input.recordSamples ?? 0, 0, 128));

  if (trackLengthM > 1e-6) {
    const wasmResult = runClimbProfileWasm(
      rimSide,
      resolveRimWallU(spec.widthM, rimSide),
      spec.radiusM,
      spec.rimWallHeightM,
      spec.gravityG,
      resolveSurfaceDensityScale(spec),
      startAlt,
      targetAlt,
      verticalGainM,
      trackLengthM,
      sinTheta,
      massKg,
      dragAreaM2,
      driveEff,
      maglevCoeff,
      maxComfortG,
      cruiseSpeed,
      userMaxAccel,
      segments,
      sampleCount,
    );
    if (wasmResult) return wasmResult;
  }

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const maxCoriolis = 2 * omega * cruiseSpeed * sinTheta;
  const maxComfortAccel = maxComfortG * RIM_ASCENDER_STANDARD_G_MPS2;
  const normalG = g0 * cosTheta;
  const alongTrackBudgetSq =
    maxComfortAccel * maxComfortAccel - normalG * normalG - maxCoriolis * maxCoriolis;
  const comfortAccelCap =
    alongTrackBudgetSq > 0
      ? Math.max(0.2, exactAscenderSqrt(alongTrackBudgetSq) - g0 * sinTheta)
      : 0.2;
  const aClimb = Math.max(0.1, Math.min(userMaxAccel, comfortAccelCap * 0.96));

  const atmosScratch = createRimAtmosphereState();
  evaluateRimAtmosphereInto(spec, startAlt, 0, dragAreaM2, atmosScratch);
  const pressAlt = atmosScratch.cabinPressurizationAltitudeM;
  const vacAlt = atmosScratch.vacuumEntryAltitudeM;

  if (trackLengthM <= 1e-6) {
    const endAtmos = evaluateRimAtmosphereInto(spec, targetAlt, 0, dragAreaM2, atmosScratch);
    return {
      valid: true,
      rimSide,
      rimWallUM: normZero(resolveRimWallU(spec.widthM, rimSide)),
      startAltitudeM: normZero(startAlt),
      targetAltitudeM: normZero(targetAlt),
      verticalGainM: 0,
      trackLengthM: 0,
      totalTimeS: 0,
      peakSpeedMps: 0,
      peakGLoad: normZero(endAtmos.localGravityMps2 / RIM_ASCENDER_STANDARD_G_MPS2),
      peakCoriolisAccelMps2: 0,
      peakMechanicalPowerW: 0,
      peakElectricalPowerW: 0,
      peakDynamicPressurePa: 0,
      totalGravityWorkJ: 0,
      totalDragEnergyJ: 0,
      totalElectricalEnergyJ: 0,
      cabinPressurizationAltitudeM: normZero(pressAlt),
      cabinPressurizationTimeS: targetAlt >= pressAlt ? 0 : -1,
      vacuumEntryAltitudeM: normZero(vacAlt),
      vacuumEntryTimeS: endAtmos.inVacuum ? 0 : -1,
      reachesVacuum: endAtmos.inVacuum,
      withinComfortLimit: endAtmos.localGravityMps2 / RIM_ASCENDER_STANDARD_G_MPS2 <= maxComfortG,
      potentialEnergyRelErr: 0,
      samples: [],
    };
  }

  const rampDistFull = (cruiseSpeed * cruiseSpeed) / (2 * aClimb);
  let vPeak: number;
  let tAccel: number;
  let tCruise: number;
  if (2 * rampDistFull >= trackLengthM) {
    vPeak = exactAscenderSqrt(aClimb * trackLengthM);
    tAccel = vPeak / aClimb;
    tCruise = 0;
  } else {
    vPeak = cruiseSpeed;
    tAccel = vPeak / aClimb;
    tCruise = (trackLengthM - 2 * rampDistFull) / vPeak;
  }
  const totalTimeS = 2 * tAccel + tCruise;

  const dt = totalTimeS / segments;
  const climbScratch = createRimClimbState();
  const instantIn = {
    altitudeM: 0,
    climbSpeedMps: 0,
    climbAccelMps2: 0,
    trackSinTheta: sinTheta,
    rimSide,
    massKg,
    dragAreaM2,
    driveEfficiency: driveEff,
    maglevDragCoeff: maglevCoeff,
  };

  let peakGLoad = 0;
  let peakCoriolisAccelMps2 = 0;
  let peakMechanicalPowerW = 0;
  let peakElectricalPowerW = 0;
  let peakDynamicPressurePa = 0;
  let totalGravityWorkJ = 0;
  let totalDragEnergyJ = 0;
  let totalElectricalEnergyJ = 0;

  for (let i = 0; i < segments; i++) {
    const tStart = i * dt;
    const tMid = (i + 0.5) * dt;
    const tEnd = (i + 1) * dt;
    const kinStart = trapezoidalKinematicsAtTime(
      tStart,
      aClimb,
      vPeak,
      tAccel,
      tCruise,
      trackLengthM,
    );
    const kinMid = trapezoidalKinematicsAtTime(tMid, aClimb, vPeak, tAccel, tCruise, trackLengthM);
    const kinEnd = trapezoidalKinematicsAtTime(tEnd, aClimb, vPeak, tAccel, tCruise, trackLengthM);
    const ds = Math.max(0, kinEnd.distM - kinStart.distM);
    instantIn.altitudeM = startAlt + 0.5 * (kinStart.distM + kinEnd.distM) * sinTheta;
    instantIn.climbSpeedMps = kinMid.speedMps;
    instantIn.climbAccelMps2 = kinMid.accelMps2;
    evaluateRimClimbInto(spec, instantIn, climbScratch);

    if (climbScratch.feltGLoad > peakGLoad) peakGLoad = climbScratch.feltGLoad;
    if (climbScratch.coriolisLateralAccelMps2 > peakCoriolisAccelMps2) {
      peakCoriolisAccelMps2 = climbScratch.coriolisLateralAccelMps2;
    }
    if (climbScratch.mechanicalPowerW > peakMechanicalPowerW) {
      peakMechanicalPowerW = climbScratch.mechanicalPowerW;
    }
    if (climbScratch.electricalPowerW > peakElectricalPowerW) {
      peakElectricalPowerW = climbScratch.electricalPowerW;
    }
    if (climbScratch.dynamicPressurePa > peakDynamicPressurePa) {
      peakDynamicPressurePa = climbScratch.dynamicPressurePa;
    }
    totalGravityWorkJ += climbScratch.gravityForceN * ds;
    totalDragEnergyJ += climbScratch.aeroDragForceN * ds;
    totalElectricalEnergyJ += climbScratch.electricalPowerW * dt;
  }

  // Evaluate exact ramp-end corner (t = tAccel) so peak power, g-load, and Coriolis are never missed.
  const rampDist = 0.5 * aClimb * tAccel * tAccel;
  instantIn.altitudeM = startAlt + rampDist * sinTheta;
  instantIn.climbSpeedMps = vPeak;
  instantIn.climbAccelMps2 = aClimb;
  evaluateRimClimbInto(spec, instantIn, climbScratch);
  if (climbScratch.feltGLoad > peakGLoad) peakGLoad = climbScratch.feltGLoad;
  if (climbScratch.coriolisLateralAccelMps2 > peakCoriolisAccelMps2) {
    peakCoriolisAccelMps2 = climbScratch.coriolisLateralAccelMps2;
  }
  if (climbScratch.mechanicalPowerW > peakMechanicalPowerW) {
    peakMechanicalPowerW = climbScratch.mechanicalPowerW;
  }
  if (climbScratch.electricalPowerW > peakElectricalPowerW) {
    peakElectricalPowerW = climbScratch.electricalPowerW;
  }
  if (climbScratch.dynamicPressurePa > peakDynamicPressurePa) {
    peakDynamicPressurePa = climbScratch.dynamicPressurePa;
  }

  // Closed-form gravitational potential energy integral: integral(m * g0 * (1 - h / r) dh).
  const exactGravityWorkJ =
    massKg * g0 * verticalGainM * (1 - (0.5 * (startAlt + targetAlt)) / spec.radiusM);
  const potentialEnergyRelErr =
    exactGravityWorkJ > 1e-9
      ? Math.abs(totalGravityWorkJ - exactGravityWorkJ) / exactGravityWorkJ
      : 0;

  const pressTimeS =
    pressAlt <= startAlt
      ? 0
      : pressAlt <= targetAlt
        ? trapezoidalTimeAtDistance(
            (pressAlt - startAlt) / sinTheta,
            trackLengthM,
            aClimb,
            vPeak,
            tAccel,
            tCruise,
          )
        : -1;
  const vacTimeS =
    vacAlt <= startAlt
      ? 0
      : vacAlt <= targetAlt
        ? trapezoidalTimeAtDistance(
            (vacAlt - startAlt) / sinTheta,
            trackLengthM,
            aClimb,
            vPeak,
            tAccel,
            tCruise,
          )
        : -1;

  const endAtmos = evaluateRimAtmosphereInto(spec, targetAlt, 0, dragAreaM2, atmosScratch);
  const samples: RimClimbSample[] = [];
  if (sampleCount >= 2) {
    for (let j = 0; j < sampleCount; j++) {
      const t = (j / (sampleCount - 1)) * totalTimeS;
      const kin = trapezoidalKinematicsAtTime(t, aClimb, vPeak, tAccel, tCruise, trackLengthM);
      instantIn.altitudeM = startAlt + kin.distM * sinTheta;
      instantIn.climbSpeedMps = kin.speedMps;
      instantIn.climbAccelMps2 = kin.accelMps2;
      evaluateRimClimbInto(spec, instantIn, climbScratch);
      samples.push({
        timeS: normZero(t),
        altitudeM: climbScratch.altitudeM,
        speedMps: climbScratch.climbSpeedMps,
        feltGLoad: climbScratch.feltGLoad,
        electricalPowerW: climbScratch.electricalPowerW,
        earthRelativeDensity: climbScratch.earthRelativeDensity,
        requiresPressurization: climbScratch.requiresPressurization,
        inVacuum: climbScratch.inVacuum,
      });
    }
  }

  return {
    valid: true,
    rimSide,
    rimWallUM: normZero(resolveRimWallU(spec.widthM, rimSide)),
    startAltitudeM: normZero(startAlt),
    targetAltitudeM: normZero(targetAlt),
    verticalGainM: normZero(verticalGainM),
    trackLengthM: normZero(trackLengthM),
    totalTimeS: normZero(totalTimeS),
    peakSpeedMps: normZero(vPeak),
    peakGLoad: normZero(peakGLoad),
    peakCoriolisAccelMps2: normZero(peakCoriolisAccelMps2),
    peakMechanicalPowerW: normZero(peakMechanicalPowerW),
    peakElectricalPowerW: normZero(peakElectricalPowerW),
    peakDynamicPressurePa: normZero(peakDynamicPressurePa),
    totalGravityWorkJ: normZero(totalGravityWorkJ),
    totalDragEnergyJ: normZero(totalDragEnergyJ),
    totalElectricalEnergyJ: normZero(totalElectricalEnergyJ),
    cabinPressurizationAltitudeM: normZero(pressAlt),
    cabinPressurizationTimeS: normZero(pressTimeS),
    vacuumEntryAltitudeM: normZero(vacAlt),
    vacuumEntryTimeS: normZero(vacTimeS),
    reachesVacuum: endAtmos.inVacuum || vacTimeS >= 0,
    withinComfortLimit: peakGLoad <= maxComfortG + 1e-6,
    potentialEnergyRelErr: normZero(potentialEnergyRelErr),
    samples,
  };
}
