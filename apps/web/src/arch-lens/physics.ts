// Exact Ringworld physics & astronomy derivations from docs/design/01-physics-and-scale.md (issue #736).
// Deterministic @arcward/detmath math only: zero banned Math.*/Date/** calls, full seam-wrap & NaN guards.

import { absS, type RingPos, type RingSpec } from '@arcward/core';
import { clamp, dexp, dsin, dsqrt, floorMod } from '@arcward/detmath';

const PI = Math.PI;
const TWO_PI = 2 * Math.PI;
const DEG_PER_RAD = 180 / PI;

/** Standard Earth gravity g_0 in m/s^2 (docs/design/01-physics-and-scale.md). */
export const STANDARD_GRAVITY_MPS2 = 9.80665;

/** Earth-like atmospheric scale height H_0 at 1 g in metres. */
export const EARTH_SCALE_HEIGHT_M = 8500;

export type SpeedProfileId = 'walk' | 'flycycle' | 'ship';

export interface SpeedProfileSpec {
  readonly id: SpeedProfileId;
  readonly label: string;
  readonly speedMps: number;
}

/** Reference locomotion speeds for Coriolis & centrifugal spin-gravity readouts. */
export const ARCH_SPEED_PROFILES: readonly SpeedProfileSpec[] = [
  { id: 'walk', label: 'Walk', speedMps: 5 },
  { id: 'flycycle', label: 'Flycycle', speedMps: 90 },
  { id: 'ship', label: 'Ship', speedMps: 600 },
];

export interface CoriolisSample {
  readonly id: SpeedProfileId;
  readonly label: string;
  readonly speedMps: number;
  /** Change in apparent spinward gravity (g) via (v + dv)^2 / R - v^2 / R. */
  readonly deltaGSpinward: number;
  /** Change in apparent anti-spinward gravity (g) via (v - dv)^2 / R - v^2 / R. */
  readonly deltaGAntiSpinward: number;
  /** Radial/vertical Coriolis acceleration 2 * omega * dv (m/s^2). */
  readonly coriolisMps2: number;
  /** Radial/vertical Coriolis acceleration in g. */
  readonly coriolisG: number;
}

export interface ArchLookGeometry {
  /** Angular separation phi around ring from player position in [0, pi] (rad). */
  readonly phiRad: number;
  /** Apparent angular elevation above local level (phi / 2) in degrees. */
  readonly elevationDeg: number;
  /** Straight-line chord distance 2 * r * sin(phi / 2) in metres. */
  readonly distanceM: number;
  /** Apparent cross-ring width w / distance in degrees. */
  readonly apparentWidthDeg: number;
}

export interface ArchAstronomySnapshot {
  readonly ringRadiusM: number;
  readonly ringWidthM: number;
  readonly circumferenceM: number;
  readonly gravityG: number;
  readonly spinSpeedMps: number;
  readonly omegaRadS: number;
  readonly rotationPeriodS: number;
  /** Effective local spin radius r - hM (clamped >= 1 m). */
  readonly localRadiusM: number;
  /** Apparent effective gravity v^2 / localRadiusM in Earth g at altitude hM. */
  readonly localEffectiveG: number;
  /** Apparent angular width of the arch directly overhead (phi = pi) in radians. */
  readonly archZenithWidthRad: number;
  /** Apparent angular width of the arch directly overhead (phi = pi) in degrees. */
  readonly archZenithWidthDeg: number;
  /** Straight-line distance across the star to the zenith arch (2 * rLocal) in metres. */
  readonly archZenithDistM: number;
  /** Ground rise d^2 / (2 * r) at 10 km ahead in metres. */
  readonly riseAt10KmM: number;
  /** Ground rise d^2 / (2 * r) at 100 km ahead in metres. */
  readonly riseAt100KmM: number;
  /** Atmospheric scale height H = 8500 * (1 / g) in metres. */
  readonly scaleHeightM: number;
  /** Local air density relative to Earth sea level at altitude hM. */
  readonly localAirDensity: number;
  /** Required minimum rimwall height 12 * H to contain atmosphere in metres. */
  readonly minRimContainM: number;
  /** Actual configured rimwall height in metres. */
  readonly rimWallHeightM: number;
  /** Distance along the ground to the nearest rimwall in metres. */
  readonly nearestRimDistM: number;
  readonly nearestRimSide: 'north' | 'south';
  /** Normalized lateral position u / (width / 2) in [-1, 1]. */
  readonly lateralNorm: number;
  /** Apparent haze-limited surface sight distance along the ring floor in metres. */
  readonly opticalHazeHorizonM: number;
  /** Live wrapped s coordinate in [0, circumferenceM). */
  readonly wrappedSM: number;
  readonly safeUM: number;
  readonly safeHM: number;
  readonly archAtLook: ArchLookGeometry;
  readonly coriolis: readonly CoriolisSample[];
}

function sanitizeFinite(x: number, fallback: number): number {
  return Number.isFinite(x) ? x : fallback;
}

/**
 * Evaluates Ringworld arch geometry at angular distance `phiRad` around the ring from docs/design/01:
 * elevation = phi / 2, distance = 2 * r * sin(phi / 2), angular width = w / distance.
 */
export function archGeometryAtAngle(
  radiusM: number,
  widthM: number,
  phiRad: number,
): ArchLookGeometry {
  const safeR = Number.isFinite(radiusM) && radiusM > 0 ? radiusM : 1;
  const safeW = Number.isFinite(widthM) && widthM >= 0 ? widthM : 0;
  const wrappedPhi = floorMod(sanitizeFinite(phiRad, PI), TWO_PI);
  const phi = wrappedPhi > PI ? TWO_PI - wrappedPhi : wrappedPhi;
  const halfPhi = 0.5 * phi;
  const sinHalf = dsin(halfPhi);
  const distM = Math.max(1, 2 * safeR * (sinHalf >= 0 ? sinHalf : -sinHalf));
  const widthRad = clamp(safeW / distM, 0, PI);
  return {
    phiRad: phi,
    elevationDeg: halfPhi * DEG_PER_RAD,
    distanceM: distM,
    apparentWidthDeg: widthRad * DEG_PER_RAD,
  };
}

/**
 * Computes exact Ringworld astronomy, arch geometry, Coriolis/centrifugal profiles, haze horizon,
 * and rimwall atmospheric scale-height readouts from `spec` and player pose.
 */
export function computeArchAstronomy(
  spec: RingSpec | undefined | null,
  pos: RingPos | undefined | null,
  lookPitchRad = 0,
): ArchAstronomySnapshot {
  const safePos: RingPos =
    pos &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
      ? pos
      : { ts0: 0, s: 0, u: 0, h: 0 };

  const ringRadiusM =
    spec && Number.isFinite(spec.radiusM) && spec.radiusM > 0 ? spec.radiusM : 5_000_000;
  const ringWidthM =
    spec && Number.isFinite(spec.widthM) && spec.widthM > 0 ? spec.widthM : 320_000;
  const circumferenceM =
    spec && Number.isFinite(spec.circumferenceM) && spec.circumferenceM > 0
      ? spec.circumferenceM
      : TWO_PI * ringRadiusM;
  const gravityG = spec && Number.isFinite(spec.gravityG) && spec.gravityG > 0 ? spec.gravityG : 1;

  const wrappedSM = floorMod(absS(safePos), circumferenceM);
  const halfW = 0.5 * ringWidthM;
  const safeUM = clamp(safePos.u, -halfW, halfW);
  const safeHM = sanitizeFinite(safePos.h, 0);

  const gMps2 = gravityG * STANDARD_GRAVITY_MPS2;
  const spinSpeedMps = dsqrt(gMps2 * ringRadiusM);
  const omegaRadS = spinSpeedMps / ringRadiusM;
  const rotationPeriodS = (TWO_PI * ringRadiusM) / spinSpeedMps;

  // Standing or flying at altitude hM decreases effective spin radius toward axis (R - h).
  const localRadiusM = Math.max(1, ringRadiusM - safeHM);
  const localEffectiveG = (spinSpeedMps * spinSpeedMps) / (localRadiusM * STANDARD_GRAVITY_MPS2);

  // Opposite overhead arch (phi = pi -> 2 * R distance).
  const archZenithDistM = 2 * localRadiusM;
  const archZenithWidthRad = clamp(ringWidthM / archZenithDistM, 0, PI);
  const archZenithWidthDeg = archZenithWidthRad * DEG_PER_RAD;

  // Map camera elevation pitch [0, pi/2] to looked ring angle phi = 2 * elev.
  const pitch = clamp(sanitizeFinite(lookPitchRad, 0.4), 0.02, 0.5 * PI);
  const archAtLook = archGeometryAtAngle(localRadiusM, ringWidthM, 2 * pitch);

  // Ground rise formula: rise = d^2 / (2 * r).
  const riseAt10KmM = (10_000 * 10_000) / (2 * ringRadiusM);
  const riseAt100KmM = (100_000 * 100_000) / (2 * ringRadiusM);

  // Atmospheric scale height H = H_0 * (g_0 / g) = 8500 / g.
  const scaleHeightM = EARTH_SCALE_HEIGHT_M / gravityG;
  const surfaceDensity =
    spec?.atmosphere && Number.isFinite(spec.atmosphere.density) && spec.atmosphere.density >= 0
      ? spec.atmosphere.density
      : 1;
  const localAirDensity = surfaceDensity * dexp(-Math.max(0, safeHM) / Math.max(1, scaleHeightM));
  const minRimContainM = 12 * scaleHeightM;
  const rimWallHeightM =
    spec && Number.isFinite(spec.rimWallHeightM) && spec.rimWallHeightM >= 0
      ? spec.rimWallHeightM
      : minRimContainM;

  const nearestRimDistM = Math.max(0, halfW - Math.abs(safeUM));
  const nearestRimSide: 'north' | 'south' = safeUM >= 0 ? 'north' : 'south';
  const lateralNorm = halfW > 0 ? clamp(safeUM / halfW, -1, 1) : 0;

  const haze =
    spec?.atmosphere && Number.isFinite(spec.atmosphere.haze) && spec.atmosphere.haze > 0
      ? spec.atmosphere.haze
      : 0;
  const opticalHazeHorizonM =
    haze > 0
      ? clamp((12 * scaleHeightM) / Math.max(0.05, haze), 12_000, 0.5 * circumferenceM)
      : 0.5 * circumferenceM;

  const baseAcc = (spinSpeedMps * spinSpeedMps) / localRadiusM;
  const coriolis: CoriolisSample[] = ARCH_SPEED_PROFILES.map((prof) => {
    const vPlus = spinSpeedMps + prof.speedMps;
    const vMinus = spinSpeedMps - prof.speedMps;
    const deltaGSpinward = ((vPlus * vPlus) / localRadiusM - baseAcc) / STANDARD_GRAVITY_MPS2;
    const deltaGAntiSpinward = ((vMinus * vMinus) / localRadiusM - baseAcc) / STANDARD_GRAVITY_MPS2;
    const coriolisMps2 = 2 * omegaRadS * prof.speedMps;
    return {
      id: prof.id,
      label: prof.label,
      speedMps: prof.speedMps,
      deltaGSpinward,
      deltaGAntiSpinward,
      coriolisMps2,
      coriolisG: coriolisMps2 / STANDARD_GRAVITY_MPS2,
    };
  });

  return {
    ringRadiusM,
    ringWidthM,
    circumferenceM,
    gravityG,
    spinSpeedMps,
    omegaRadS,
    rotationPeriodS,
    localRadiusM,
    localEffectiveG,
    archZenithWidthRad,
    archZenithWidthDeg,
    archZenithDistM,
    riseAt10KmM,
    riseAt100KmM,
    scaleHeightM,
    localAirDensity,
    minRimContainM,
    rimWallHeightM,
    nearestRimDistM,
    nearestRimSide,
    lateralNorm,
    opticalHazeHorizonM,
    wrappedSM,
    safeUM,
    safeHM,
    archAtLook,
    coriolis,
  };
}
