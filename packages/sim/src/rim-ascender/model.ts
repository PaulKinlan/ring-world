// Exact deterministic rim-wall vacuum sky-track & spill-mountain ascender physics
// (docs/design/01-physics-and-scale.md, docs/design/13-fast-travel.md, Refs #173 Mechanic #3).
// Pure IEEE-754 float64 arithmetic with zero banned transcendental/clock/random calls.
import { floorMod, type RingPos, TILE_BASE_M } from '@arcward/core';
import {
  type MutableRimAtmosphereState,
  type MutableRimClimbState,
  RIM_ASCENDER_BASE_SCALE_HEIGHT_M,
  RIM_ASCENDER_DEFAULT_CLIMB_SPEED_MPS,
  RIM_ASCENDER_DEFAULT_DRAG_AREA_M2,
  RIM_ASCENDER_DEFAULT_DRIVE_EFFICIENCY,
  RIM_ASCENDER_DEFAULT_MAGLEV_DRAG_COEFF,
  RIM_ASCENDER_DEFAULT_MASS_KG,
  RIM_ASCENDER_DEFAULT_MAX_COMFORT_G,
  RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY,
  RIM_ASCENDER_MIN_AXIS_CLEARANCE_M,
  RIM_ASCENDER_PRESSURIZATION_RATIO,
  RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3,
  RIM_ASCENDER_STANDARD_G_MPS2,
  RIM_ASCENDER_VACUUM_RATIO,
  type RimAscenderRingInput,
  type RimAtmosphereState,
  type RimClimbInstantInput,
  type RimClimbProfileInput,
  type RimClimbProfileResult,
  type RimClimbSample,
  type RimClimbState,
  type RimReentryInput,
  type RimReentryResult,
  type RimReentrySample,
  type RimReentryStepState,
  type RimSkyTrackLaunchInput,
  type RimSkyTrackLaunchResult,
  type RimVsSeaLevelComparison,
  type RimWallSide,
  type SkyTrackDirection,
} from './types.ts';
import { runClimbProfileWasm, runReentryProfileWasm } from './wasm/runtime.ts';

const bitBuf = new ArrayBuffer(8);
const bitF64 = new Float64Array(bitBuf);
const bitI32 = new Int32Array(bitBuf);
const HI_WORD = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1 ? 1 : 0;
const LO_WORD = 1 - HI_WORD;
const SQRT_BIAS_HALF_HI = 0x1ff8_0000;
const LN2_HI = 0.6931471803691238;
const LN2_LO = 1.9082149292705877e-10;
const INV_LN2 = Math.LOG2E;
const SQRT2 = Math.SQRT2;
const EXP_MAX_ARG = 709.782712893384;
const EXP_MIN_ARG = -745.1332191019412;

function normZero(n: number): number {
  return !Number.isFinite(n) || n === 0 ? 0 : n;
}

function clamp(v: number, lo: number, hi: number): number {
  if (!Number.isFinite(v)) return lo;
  return Math.max(lo, Math.min(v, hi));
}

function pow2Exact(expInt: number): number {
  bitI32[LO_WORD] = 0;
  bitI32[HI_WORD] = (expInt + 1023) << 20;
  return bitF64[0] ?? 1;
}

function scaleByPow2(value: number, expInt: number): number {
  if (expInt >= -1022 && expInt <= 1023) {
    return value * pow2Exact(expInt);
  }
  if (expInt < -1022) {
    const rem = expInt + 1022;
    if (rem < -54) return 0;
    return value * pow2Exact(-1022) * pow2Exact(rem);
  }
  const rem = expInt - 512;
  if (rem > 1023) return Number.POSITIVE_INFINITY;
  return value * pow2Exact(512) * pow2Exact(rem);
}

/**
 * Pure IEEE-754 bit-exact square root via binary64 exponent halving + 6 Newton-Raphson steps.
 * Converges to full 53-bit double precision across all positive finite floats with zero Math.sqrt.
 */
export function exactAscenderSqrt(x: number): number {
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

/** Overflow-safe 2D Euclidean norm built strictly on `exactAscenderSqrt`. */
export function exactAscenderHypot2(a: number, b: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const m = Math.max(ax, bx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  return normZero(m * exactAscenderSqrt(ra * ra + rb * rb));
}

/** Overflow-safe 3D Euclidean norm built strictly on `exactAscenderSqrt`. */
export function exactAscenderHypot3(a: number, b: number, c: number): number {
  if (!Number.isFinite(a) || !Number.isFinite(b) || !Number.isFinite(c)) return Number.NaN;
  const ax = Math.abs(a);
  const bx = Math.abs(b);
  const cx = Math.abs(c);
  const m = Math.max(ax, bx, cx);
  if (m === 0) return 0;
  const ra = ax / m;
  const rb = bx / m;
  const rc = cx / m;
  return normZero(m * exactAscenderSqrt(ra * ra + rb * rb + rc * rc));
}

/**
 * Pure IEEE-754 deterministic `exp(x)` via Cody-Waite `ln(2)` range reduction,
 * 13-term Horner Taylor polynomial on `|r| <= ln(2)/2`, and exact binary64 exponent scaling.
 */
export function exactAscenderExp(x: number): number {
  if (Number.isNaN(x)) return Number.NaN;
  if (x === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (x === Number.NEGATIVE_INFINITY || x <= EXP_MIN_ARG) return 0;
  if (x > EXP_MAX_ARG) return Number.POSITIVE_INFINITY;
  if (x === 0) return 1;

  const k = Math.round(x * INV_LN2);
  const r = x - k * LN2_HI - k * LN2_LO;
  const poly =
    1 +
    r *
      (1 +
        r *
          (0.5 +
            r *
              (1 / 6 +
                r *
                  (1 / 24 +
                    r *
                      (1 / 120 +
                        r *
                          (1 / 720 +
                            r *
                              (1 / 5040 +
                                r *
                                  (1 / 40320 +
                                    r *
                                      (1 / 362880 +
                                        r *
                                          (1 / 3628800 +
                                            r * (1 / 39916800 + r * (1 / 479001600))))))))))));
  const scaled = scaleByPow2(poly, k);
  return scaled === 0 ? 0 : scaled;
}

/**
 * Pure IEEE-754 deterministic natural logarithm `ln(x)` via binary64 exponent extraction
 * and 8-term odd series in `t = (m - 1) / (m + 1)` on `m in [sqrt(0.5), sqrt(2)]`.
 */
export function exactAscenderLn(x: number): number {
  if (Number.isNaN(x) || x < 0) return Number.NaN;
  if (x === 0) return Number.NEGATIVE_INFINITY;
  if (x === Number.POSITIVE_INFINITY) return Number.POSITIVE_INFINITY;
  if (x === 1) return 0;

  let v = x;
  let expAdjust = 0;
  if (v < 1e-300) {
    v *= pow2Exact(64);
    expAdjust = -64;
  }
  bitF64[0] = v;
  const hi = bitI32[HI_WORD] ?? 0;
  let e = ((hi >>> 20) & 0x7ff) - 1023 + expAdjust;
  bitI32[HI_WORD] = (hi & 0x000f_ffff) | 0x3ff0_0000;
  let m = bitF64[0] ?? 1;
  if (m > SQRT2) {
    m *= 0.5;
    e += 1;
  }
  const t = (m - 1) / (m + 1);
  const t2 = t * t;
  const series =
    1 +
    t2 *
      (1 / 3 +
        t2 *
          (1 / 5 +
            t2 *
              (1 / 7 +
                t2 * (1 / 9 + t2 * (1 / 11 + t2 * (1 / 13 + t2 * (1 / 15 + t2 * (1 / 17))))))));
  return normZero(2 * t * series + e * LN2_HI + e * LN2_LO);
}

/** Validates the minimal structural `RingSpec` fields required by rim-ascender physics. */
export function isValidRimAscenderRing(
  spec: RimAscenderRingInput | null | undefined,
): spec is RimAscenderRingInput {
  return (
    !!spec &&
    typeof spec === 'object' &&
    !Array.isArray(spec) &&
    Number.isFinite(spec.radiusM) &&
    spec.radiusM > RIM_ASCENDER_MIN_AXIS_CLEARANCE_M &&
    Number.isFinite(spec.widthM) &&
    spec.widthM > 0 &&
    Number.isFinite(spec.circumferenceM) &&
    spec.circumferenceM > 0 &&
    Number.isFinite(spec.gravityG) &&
    spec.gravityG > 0 &&
    Number.isFinite(spec.rimWallHeightM) &&
    spec.rimWallHeightM > 0
  );
}

/** Checks whether all 4 numeric fields of a `RingPos` are finite. */
export function isFiniteRimAscenderPos(pos: Readonly<RingPos> | null | undefined): pos is RingPos {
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
 * Overflow-safe & `s = 0` seam-safe circumferential offset from `base` by `deltaSM` at `(uM, hM)`
 * into `out`, remaining finite even when `base.ts0 = 1e308`.
 */
export function offsetRimAscenderPosInPlace(
  base: Readonly<RingPos> | null | undefined,
  deltaSM: number,
  uM: number,
  hM: number,
  circumferenceM: number,
  out: RingPos,
): RingPos {
  if (!out || typeof out !== 'object') return out;
  const safeU = Number.isFinite(uM) ? uM : 0;
  const safeH = Number.isFinite(hM) ? hM : 0;
  if (
    !isFiniteRimAscenderPos(base) ||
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

function resolveRimWallU(widthM: number, rimSide: RimWallSide): number {
  return rimSide === 'south' ? -0.5 * widthM : 0.5 * widthM;
}

function resolveSurfaceDensityScale(spec: RimAscenderRingInput): number {
  const raw = spec.atmosphere?.density;
  if (raw === undefined) return 1;
  return clamp(raw, 0, 10);
}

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

/** Creates a reusable mutable `RimReentryStepState` for zero-alloc live stepping. */
export function createRimReentryStepState(
  spec: RimAscenderRingInput | null | undefined,
  input: RimReentryInput | null | undefined,
): RimReentryStepState {
  const valid =
    isValidRimAscenderRing(spec) &&
    !!input &&
    Number.isFinite(input.entrySpeedMps) &&
    input.entrySpeedMps >= 0;
  if (!valid || !spec || !input) {
    return {
      valid: false,
      active: false,
      timeS: 0,
      altitudeM: 0,
      speedMps: 0,
      descentSpeedMps: 0,
      arcDistanceM: 0,
      feltGLoad: 0,
      aeroDecelMps2: 0,
      retroDecelMps2: 0,
      dynamicPressurePa: 0,
      heatFluxProxyWm2: 0,
      regenEnergyJ: 0,
      aeroDissipatedEnergyJ: 0,
      peakGLoad: 0,
      peakDynamicPressurePa: 0,
      peakHeatFluxProxyWm2: 0,
      pos: { ts0: 0, s: 0, u: 0, h: 0 },
    };
  }

  const rimSide: RimWallSide = input.rimSide === 'south' ? 'south' : 'north';
  const rimWallUM = resolveRimWallU(spec.widthM, rimSide);
  const startAlt = clamp(input.startAltitudeM ?? spec.rimWallHeightM, 0, spec.rimWallHeightM);
  const pos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
  offsetRimAscenderPosInPlace(
    isFiniteRimAscenderPos(input.startPos)
      ? input.startPos
      : { ts0: 0, s: 0, u: rimWallUM, h: startAlt },
    0,
    rimWallUM,
    startAlt,
    spec.circumferenceM,
    pos,
  );
  return {
    valid: true,
    active: true,
    timeS: 0,
    altitudeM: normZero(startAlt),
    speedMps: normZero(input.entrySpeedMps),
    descentSpeedMps: 0,
    arcDistanceM: 0,
    feltGLoad: 0,
    aeroDecelMps2: 0,
    retroDecelMps2: 0,
    dynamicPressurePa: 0,
    heatFluxProxyWm2: 0,
    regenEnergyJ: 0,
    aeroDissipatedEnergyJ: 0,
    peakGLoad: 0,
    peakDynamicPressurePa: 0,
    peakHeatFluxProxyWm2: 0,
    pos,
  };
}

function stepRimReentryCore(
  radiusM: number,
  circumferenceM: number,
  rimWallUM: number,
  omega: number,
  scaleHeightM: number,
  surfaceDensityKgM3: number,
  state: RimReentryStepState,
  dtS: number,
  directionSign: number,
  targetAlt: number,
  targetSpeed: number,
  maxTotalAccel: number,
  maxDescentSpeed: number,
  massKg: number,
  dragAreaM2: number,
  regenEff: number,
  updatePos: boolean,
): boolean {
  const h = Math.max(targetAlt, state.altitudeM);
  const v = Math.max(0, state.speedMps);
  const rEff = Math.max(RIM_ASCENDER_MIN_AXIS_CLEARANCE_M, radiusM - h);
  const signedV = directionSign * v;
  const vTheta = omega * rEff + signedV;
  const gEff = (vTheta * vTheta) / rEff;

  const tangentialBudgetSq = maxTotalAccel * maxTotalAccel - gEff * gEff;
  const tangentialBudget = tangentialBudgetSq > 0 ? exactAscenderSqrt(tangentialBudgetSq) : 0;

  const rho = surfaceDensityKgM3 > 0 ? surfaceDensityKgM3 * exactAscenderExp(-h / scaleHeightM) : 0;
  const q = 0.5 * rho * v * v;
  const aeroDecel = (q * dragAreaM2) / massKg;

  // Safe tangential deceleration keeps combined load <= maxComfortG (including Coriolis from descent).
  const safeTangentialCap = tangentialBudget * 0.94;
  const neededDecel = v > targetSpeed ? (v - targetSpeed) / dtS : 0;
  const retroCap = Math.max(0, safeTangentialCap - aeroDecel);
  const retroDecel = Math.min(retroCap, Math.max(0, neededDecel - aeroDecel));
  const totalDecel = aeroDecel + retroDecel;

  const vNext = Math.max(targetSpeed, v - totalDecel * dtS);
  const vAvg = 0.5 * (v + vNext);

  // Closed-form barometric altitude floor so next-step aero drag stays <= 55% of comfort budget.
  let hFloor = targetAlt;
  const aeroAllowance = Math.max(0.5, safeTangentialCap * 0.55);
  if (surfaceDensityKgM3 > 0 && dragAreaM2 > 0 && vNext > targetSpeed + 1) {
    const seaAeroNext = (0.5 * surfaceDensityKgM3 * vNext * vNext * dragAreaM2) / massKg;
    if (seaAeroNext > aeroAllowance) {
      hFloor = Math.max(targetAlt, scaleHeightM * exactAscenderLn(seaAeroNext / aeroAllowance));
    }
  }

  const maxDropM = Math.max(0, h - hFloor);
  // Keep vertical Coriolis (2 * omega * vDown) inside remaining g-load headroom.
  const usedSq = gEff * gEff + totalDecel * totalDecel;
  const corHeadroom =
    usedSq < maxTotalAccel * maxTotalAccel
      ? exactAscenderSqrt(maxTotalAccel * maxTotalAccel - usedSq)
      : 0;
  const corDescentCap = omega > 1e-12 ? (corHeadroom * 0.9) / (2 * omega) : maxDescentSpeed;
  const allowedDescentSpeed = Math.min(maxDescentSpeed, corDescentCap);
  const dropM = Math.min(maxDropM, allowedDescentSpeed * dtS);
  const vDown = dropM / dtS;
  const hNext = Math.max(targetAlt, h - dropM);

  const coriolisAccel = 2 * omega * vDown;
  const feltGLoad =
    exactAscenderHypot3(gEff, totalDecel, coriolisAccel) / RIM_ASCENDER_STANDARD_G_MPS2;
  const heatFluxProxyWm2 = 0.5 * rho * v * v * v;
  const ds = vAvg * dtS;

  state.timeS = normZero(state.timeS + dtS);
  state.altitudeM = normZero(hNext);
  state.speedMps = normZero(vNext);
  state.descentSpeedMps = normZero(vDown);
  state.arcDistanceM = normZero(state.arcDistanceM + ds);
  state.feltGLoad = normZero(feltGLoad);
  state.aeroDecelMps2 = normZero(aeroDecel);
  state.retroDecelMps2 = normZero(retroDecel);
  state.dynamicPressurePa = normZero(q);
  state.heatFluxProxyWm2 = normZero(heatFluxProxyWm2);
  state.regenEnergyJ = normZero(
    state.regenEnergyJ + regenEff * (massKg * retroDecel * ds + massKg * gEff * dropM),
  );
  state.aeroDissipatedEnergyJ = normZero(state.aeroDissipatedEnergyJ + massKg * aeroDecel * ds);
  if (feltGLoad > state.peakGLoad) state.peakGLoad = normZero(feltGLoad);
  if (q > state.peakDynamicPressurePa) state.peakDynamicPressurePa = normZero(q);
  if (heatFluxProxyWm2 > state.peakHeatFluxProxyWm2) {
    state.peakHeatFluxProxyWm2 = normZero(heatFluxProxyWm2);
  }

  if (updatePos) {
    offsetRimAscenderPosInPlace(
      state.pos,
      directionSign * ds,
      rimWallUM,
      hNext,
      circumferenceM,
      state.pos,
    );
  }

  if (hNext <= targetAlt + 1e-4 && vNext <= targetSpeed + 1e-4) {
    state.altitudeM = normZero(targetAlt);
    state.speedMps = normZero(targetSpeed);
    state.pos.h = normZero(targetAlt);
    state.active = false;
  }
  return state.active;
}

/**
 * Advances a controlled rim-to-surface re-entry deceleration state in place by `dtS` seconds.
 * Modulates descent rate against the exact barometric safe-altitude floor so aerodynamic drag
 * plus magnetic retro-braking strictly stay inside `maxComfortG`.
 */
export function stepRimReentry(
  spec: RimAscenderRingInput | null | undefined,
  state: RimReentryStepState | null | undefined,
  dtS: number,
  options: {
    readonly rimSide?: RimWallSide;
    readonly direction?: SkyTrackDirection;
    readonly targetAltitudeM?: number;
    readonly targetSpeedMps?: number;
    readonly maxComfortG?: number;
    readonly maxDescentSpeedMps?: number;
    readonly massKg?: number;
    readonly dragAreaM2?: number;
    readonly regenEfficiency?: number;
  } = {},
): boolean {
  if (!isValidRimAscenderRing(spec) || !state?.valid || !state.active) return false;
  if (!Number.isFinite(dtS) || dtS <= 0) return state.active;

  const rimSide: RimWallSide = options.rimSide === 'south' ? 'south' : 'north';
  const directionSign = options.direction === 'spinward' ? 1 : -1;
  const targetAlt = clamp(options.targetAltitudeM ?? 0, 0, spec.rimWallHeightM);
  const targetSpeed = clamp(options.targetSpeedMps ?? 40, 0, 1000);
  const maxComfortG = clamp(options.maxComfortG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 10);
  const maxDescentSpeed = clamp(options.maxDescentSpeedMps ?? 160, 5, 2000);
  const massKg = clamp(options.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(options.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const regenEff = clamp(options.regenEfficiency ?? RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY, 0, 0.95);

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const surfaceDensityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * resolveSurfaceDensityScale(spec);

  return stepRimReentryCore(
    spec.radiusM,
    spec.circumferenceM,
    resolveRimWallU(spec.widthM, rimSide),
    omega,
    scaleHeightM,
    surfaceDensityKgM3,
    state,
    dtS,
    directionSign,
    targetAlt,
    targetSpeed,
    maxComfortG * RIM_ASCENDER_STANDARD_G_MPS2,
    maxDescentSpeed,
    massKg,
    dragAreaM2,
    regenEff,
    true,
  );
}

/**
 * Solves a full controlled rim-to-surface re-entry deceleration trajectory from the rim wall
 * back to the surface datum while keeping peak passenger g-load strictly within `maxComfortG`.
 */
export function solveRimReentryProfile(
  spec: RimAscenderRingInput | null | undefined,
  input: RimReentryInput | null | undefined,
): RimReentryResult {
  const rimSide: RimWallSide = input?.rimSide === 'south' ? 'south' : 'north';
  const direction: SkyTrackDirection = input?.direction === 'spinward' ? 'spinward' : 'anti-spin';
  const maxComfortG = clamp(input?.maxComfortG ?? RIM_ASCENDER_DEFAULT_MAX_COMFORT_G, 1.1, 10);

  if (
    !isValidRimAscenderRing(spec) ||
    !input ||
    !Number.isFinite(input.entrySpeedMps) ||
    input.entrySpeedMps < 0
  ) {
    return {
      valid: false,
      completed: false,
      rimSide,
      direction,
      startAltitudeM: 0,
      targetAltitudeM: 0,
      entrySpeedMps: 0,
      finalSpeedMps: 0,
      maxComfortG: normZero(maxComfortG),
      withinComfortLimit: false,
      durationS: 0,
      arcDistanceM: 0,
      peakGLoad: 0,
      peakDynamicPressurePa: 0,
      peakHeatFluxProxyWm2: 0,
      regenEnergyRecoveredJ: 0,
      aeroDissipatedEnergyJ: 0,
      landedPos: { ts0: 0, s: 0, u: 0, h: 0 },
      samples: [],
    };
  }

  const startAlt = clamp(input.startAltitudeM ?? spec.rimWallHeightM, 0, spec.rimWallHeightM);
  const targetAlt = clamp(input.targetAltitudeM ?? 0, 0, startAlt);
  const targetSpeed = clamp(input.targetSpeedMps ?? 40, 0, 1000);
  const maxDescentSpeed = clamp(input.maxDescentSpeedMps ?? 160, 5, 2000);

  // Auto-select a fast bounded step size if caller omitted `stepS` (keeps Rule-9 <= 0.05 ms).
  const estBrakeS =
    Math.max(0, input.entrySpeedMps - targetSpeed) / Math.max(4, (maxComfortG - 1) * 7);
  const estDropS = Math.max(0, startAlt - targetAlt) / maxDescentSpeed;
  const autoStepS = clamp((estBrakeS + estDropS) / 48, 0.25, 40);
  const stepS = Number.isFinite(input.stepS) ? clamp(input.stepS as number, 0.05, 40) : autoStepS;

  const sampleCap = Math.round(clamp(input.recordSamples ?? 0, 0, 128));
  const rimWallUM = resolveRimWallU(spec.widthM, rimSide);
  const directionSign = direction === 'spinward' ? 1 : -1;
  const massKg = clamp(input.massKg ?? RIM_ASCENDER_DEFAULT_MASS_KG, 50, 1e9);
  const dragAreaM2 = clamp(input.dragAreaM2 ?? RIM_ASCENDER_DEFAULT_DRAG_AREA_M2, 0, 1e4);
  const regenEff = clamp(input.regenEfficiency ?? RIM_ASCENDER_DEFAULT_REGEN_EFFICIENCY, 0, 0.95);
  const surfaceDensityKgM3 = RIM_ASCENDER_SEA_LEVEL_DENSITY_KGM3 * resolveSurfaceDensityScale(spec);

  const wasmSamples: RimReentrySample[] = [];
  const wasmOut = runReentryProfileWasm(
    spec.radiusM,
    spec.gravityG,
    surfaceDensityKgM3,
    startAlt,
    targetAlt,
    input.entrySpeedMps,
    targetSpeed,
    directionSign,
    maxComfortG,
    maxDescentSpeed,
    massKg,
    dragAreaM2,
    regenEff,
    stepS,
    sampleCap,
    wasmSamples,
  );
  if (wasmOut) {
    const landedPos: RingPos = { ts0: 0, s: 0, u: 0, h: 0 };
    offsetRimAscenderPosInPlace(
      isFiniteRimAscenderPos(input.startPos)
        ? input.startPos
        : { ts0: 0, s: 0, u: rimWallUM, h: startAlt },
      0,
      rimWallUM,
      startAlt,
      spec.circumferenceM,
      landedPos,
    );
    offsetRimAscenderPosInPlace(
      landedPos,
      directionSign * wasmOut.arcDistanceM,
      rimWallUM,
      wasmOut.altitudeM,
      spec.circumferenceM,
      landedPos,
    );
    return {
      valid: true,
      completed: wasmOut.completed,
      rimSide,
      direction,
      startAltitudeM: normZero(startAlt),
      targetAltitudeM: normZero(targetAlt),
      entrySpeedMps: normZero(input.entrySpeedMps),
      finalSpeedMps: wasmOut.finalSpeedMps,
      maxComfortG: normZero(maxComfortG),
      withinComfortLimit: wasmOut.withinComfortLimit,
      durationS: wasmOut.durationS,
      arcDistanceM: wasmOut.arcDistanceM,
      peakGLoad: wasmOut.peakGLoad,
      peakDynamicPressurePa: wasmOut.peakDynamicPressurePa,
      peakHeatFluxProxyWm2: wasmOut.peakHeatFluxProxyWm2,
      regenEnergyRecoveredJ: wasmOut.regenEnergyRecoveredJ,
      aeroDissipatedEnergyJ: wasmOut.aeroDissipatedEnergyJ,
      landedPos,
      samples: wasmSamples,
    };
  }

  const state = createRimReentryStepState(spec, {
    ...input,
    rimSide,
    direction,
    startAltitudeM: startAlt,
  });

  const rawSamples: RimReentrySample[] = [];
  if (sampleCap >= 2) {
    rawSamples.push({
      timeS: 0,
      altitudeM: state.altitudeM,
      speedMps: state.speedMps,
      descentSpeedMps: 0,
      feltGLoad: 0,
      aeroDecelMps2: 0,
      retroDecelMps2: 0,
      dynamicPressurePa: 0,
      heatFluxProxyWm2: 0,
    });
  }

  const g0 = spec.gravityG * RIM_ASCENDER_STANDARD_G_MPS2;
  const omega = exactAscenderSqrt(g0 * spec.radiusM) / spec.radiusM;
  const scaleHeightM = RIM_ASCENDER_BASE_SCALE_HEIGHT_M / spec.gravityG;
  const maxTotalAccel = maxComfortG * RIM_ASCENDER_STANDARD_G_MPS2;

  const maxSteps = 2000;
  for (let i = 0; i < maxSteps && state.active; i++) {
    stepRimReentryCore(
      spec.radiusM,
      spec.circumferenceM,
      rimWallUM,
      omega,
      scaleHeightM,
      surfaceDensityKgM3,
      state,
      stepS,
      directionSign,
      targetAlt,
      targetSpeed,
      maxTotalAccel,
      maxDescentSpeed,
      massKg,
      dragAreaM2,
      regenEff,
      false,
    );
    if (sampleCap >= 2) {
      rawSamples.push({
        timeS: state.timeS,
        altitudeM: state.altitudeM,
        speedMps: state.speedMps,
        descentSpeedMps: state.descentSpeedMps,
        feltGLoad: state.feltGLoad,
        aeroDecelMps2: state.aeroDecelMps2,
        retroDecelMps2: state.retroDecelMps2,
        dynamicPressurePa: state.dynamicPressurePa,
        heatFluxProxyWm2: state.heatFluxProxyWm2,
      });
    }
  }
  offsetRimAscenderPosInPlace(
    state.pos,
    directionSign * state.arcDistanceM,
    rimWallUM,
    state.altitudeM,
    spec.circumferenceM,
    state.pos,
  );

  let samples: RimReentrySample[] = [];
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

  return {
    valid: true,
    completed: !state.active,
    rimSide,
    direction,
    startAltitudeM: normZero(startAlt),
    targetAltitudeM: normZero(targetAlt),
    entrySpeedMps: normZero(input.entrySpeedMps),
    finalSpeedMps: state.speedMps,
    maxComfortG: normZero(maxComfortG),
    withinComfortLimit: state.peakGLoad <= maxComfortG + 1e-4,
    durationS: state.timeS,
    arcDistanceM: state.arcDistanceM,
    peakGLoad: state.peakGLoad,
    peakDynamicPressurePa: state.peakDynamicPressurePa,
    peakHeatFluxProxyWm2: state.peakHeatFluxProxyWm2,
    regenEnergyRecoveredJ: state.regenEnergyJ,
    aeroDissipatedEnergyJ: state.aeroDissipatedEnergyJ,
    landedPos: {
      ts0: state.pos.ts0,
      s: state.pos.s,
      u: state.pos.u,
      h: state.pos.h,
    },
    samples,
  };
}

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
