// Exact deterministic rim-wall vacuum sky-track & spill-mountain ascender physics
// (docs/design/01-physics-and-scale.md, docs/design/13-fast-travel.md, Refs #173 Mechanic #3).
// Pure IEEE-754 float64 arithmetic with zero banned transcendental/clock/random calls.
import {
  createRimAtmosphereState,
  createRimClimbState,
  evaluateRimAtmosphere,
  evaluateRimAtmosphereInto,
  evaluateRimClimb,
  evaluateRimClimbInto,
} from './model-atmosphere.ts';
import { solveRimClimbProfile } from './model-climb.ts';
import {
  exactAscenderExp,
  exactAscenderHypot2,
  exactAscenderHypot3,
  exactAscenderLn,
  exactAscenderSqrt,
  isFiniteRimAscenderPos,
  isValidRimAscenderRing,
  normZero,
  offsetRimAscenderPosInPlace,
} from './model-math.ts';
import {
  createRimReentryStepState,
  solveRimReentryProfile,
  stepRimReentry,
} from './model-reentry.ts';
import { solveRimSkyTrackLaunch } from './model-skytrack.ts';
import type {
  RimAscenderRingInput,
  RimVsSeaLevelComparison,
  RimWallSide,
  SkyTrackDirection,
} from './types.ts';

export {
  createRimAtmosphereState,
  createRimClimbState,
  createRimReentryStepState,
  evaluateRimAtmosphere,
  evaluateRimAtmosphereInto,
  evaluateRimClimb,
  evaluateRimClimbInto,
  exactAscenderExp,
  exactAscenderHypot2,
  exactAscenderHypot3,
  exactAscenderLn,
  exactAscenderSqrt,
  isFiniteRimAscenderPos,
  isValidRimAscenderRing,
  offsetRimAscenderPosInPlace,
  solveRimClimbProfile,
  solveRimReentryProfile,
  solveRimSkyTrackLaunch,
  stepRimReentry,
};

/**
 * End-to-end mission comparison of rim-wall climb, near-vacuum sky-track cruise,
 * sea-level aerodynamic drag flight, and controlled comfort-limited re-entry on `spec`.
 */
export function compareRimVsSeaLevelFlight(
  spec: RimAscenderRingInput | null | undefined,
  cruiseSpeedMps: number,
  targetArcDistanceM: number,
  options: {
    readonly rimSide?: RimWallSide;
    readonly direction?: SkyTrackDirection;
    readonly maxComfortG?: number;
  } = {},
): RimVsSeaLevelComparison {
  const atmos = evaluateRimAtmosphere(spec, 0, cruiseSpeedMps);
  const climb = solveRimClimbProfile(spec, {
    rimSide: options.rimSide,
    maxComfortG: options.maxComfortG,
  });
  const skyTrack = solveRimSkyTrackLaunch(spec, {
    rimSide: options.rimSide,
    direction: options.direction,
    cruiseSpeedMps,
    targetArcDistanceM,
    maxLaunchG: options.maxComfortG,
  });
  const reentry = solveRimReentryProfile(spec, {
    rimSide: options.rimSide,
    direction: options.direction,
    entrySpeedMps: cruiseSpeedMps,
    maxComfortG: options.maxComfortG,
  });

  const valid = atmos.valid && climb.valid && skyTrack.valid && reentry.valid;
  return {
    valid,
    ringRadiusM: valid && spec ? normZero(spec.radiusM) : 0,
    rimWallHeightM: valid && spec ? normZero(spec.rimWallHeightM) : 0,
    scaleHeightM: atmos.scaleHeightM,
    vacuumEntryAltitudeM: atmos.vacuumEntryAltitudeM,
    cabinPressurizationAltitudeM: atmos.cabinPressurizationAltitudeM,
    climb,
    skyTrack,
    reentry,
    aeroDragReductionFactor: skyTrack.aeroDragReductionFactor,
    ballisticRangeMultiplier: skyTrack.ballisticRangeMultiplier,
    energySavingsFraction: skyTrack.energySavingsFraction,
  };
}
