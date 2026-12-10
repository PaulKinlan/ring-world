// Pure CPU Mach vapor cone & afterburner shock-diamond uniform packer
// (`?flags=craft-sonic-cone`, order 347, Refs #736).
// Zero per-frame heap allocations, wrap-safe `deltaPosS`, exact `reducedMotion` freeze.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec, TILE_BASE_M } from '@arcward/core';

/** Feature flag gating procedural Mach sonic shock cones (`?flags=craft-sonic-cone`). */
export const CRAFT_SONIC_CONE_FLAG = 'craft-sonic-cone';
/** Render pass order: right after `craft-slipstream` (346), well before `resolve` (800). */
export const CRAFT_SONIC_CONE_PASS_ORDER = PASS_ORDER.clouds + 37;
/** Hue-preserving linear HDR output ceiling matching `SC_MAX_HDR` in `sonic-cone.wgsl`. */
export const CRAFT_SONIC_CONE_MAX_HDR = 2.8;

/** Uniform buffer size in float32 elements (`7 x vec4f`, strictly 16-byte aligned). */
export const SONIC_CONE_UNIFORM_FLOATS = 28;
/** Uniform buffer size in bytes (`112 B`). */
export const SONIC_CONE_UNIFORM_BYTES = SONIC_CONE_UNIFORM_FLOATS * 4;

/** Speed threshold (m/s) above which transonic Mach vapor condensation forms without boost. */
export const SONIC_CONE_SPEED_THRESHOLD_MPS = 120;
/** Nominal atmospheric sound speed `c_s` (m/s) used for `sin(alpha) = clamp(c_s / speed, 0.22, 0.82)`. */
export const SONIC_CONE_SOUND_SPEED_MPS = 340;
/** Minimum Mach cone `sin(alpha)` (hypersonic floor ~12.7 deg half-angle). */
export const SONIC_CONE_SIN_ALPHA_MIN = 0.22;
/** Maximum Mach cone `sin(alpha)` (transonic ceiling ~55.1 deg half-angle). */
export const SONIC_CONE_SIN_ALPHA_MAX = 0.82;
/** Minimum atmospheric density required for vapor condensation (vacuum fast-skip below this). */
export const SONIC_CONE_MIN_AIR_DENSITY = 0.005;
/** WCAG-safe maximum afterburner plasma pulse frequency (Hz). */
export const SONIC_CONE_WCAG_MAX_PULSE_HZ = 0.25;

export type SonicConeCraftTier = 'none' | 'suit' | 'flycycle' | 'ship';

export interface SonicConeCraftState {
  readonly tier: SonicConeCraftTier;
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  /** Optional scalar speed override (m/s); defaults to `Math.hypot(velS, velU, velH)`. */
  readonly speedMps?: number;
  readonly rollRad?: number;
  /** Boost ignition intensity in `[0, 1.5]` (`> 0` activates shock diamonds & vapor collar). */
  readonly boostIntensity: number;
  /** Optional craft scale multiplier in metres (defaults to `1.0` flycycle, `2.2` ship). */
  readonly craftScaleM?: number;
}

export type SonicConeSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'ineligible-tier'
  | 'low-speed'
  | 'vacuum'
  | 'zero-viewport'
  | 'invalid-pos';

export interface SonicConePackResult {
  readonly active: boolean;
  readonly reason: SonicConeSkipReason;
  readonly sinAlpha: number;
  readonly vaporIntensity: number;
  readonly diamondIntensity: number;
}

function floorMod(value: number, period: number): number {
  if (!Number.isFinite(value) || !Number.isFinite(period) || period <= 0) return 0;
  const r = ((value % period) + period) % period;
  return r === 0 ? 0 : r;
}

/**
 * Overflow-safe wrapped along-ring distance `to - from` in `[-circM/2, circM/2]`.
 * Uses exact `deltaPosS` on canonical tile-quantised rings and falls back cleanly to modular
 * `TILE_BASE_M` arithmetic on non-quantised cylinder circumferences or extreme `ts0` values.
 */
export function safeSonicConeDeltaS(
  from: Pick<RingPos, 'ts0' | 's'>,
  to: Pick<RingPos, 'ts0' | 's'>,
  circM: number,
): number {
  if (
    !Number.isFinite(circM) ||
    circM <= 0 ||
    !Number.isFinite(from.ts0) ||
    !Number.isFinite(from.s) ||
    !Number.isFinite(to.ts0) ||
    !Number.isFinite(to.s)
  ) {
    return Number.NaN;
  }
  const tilesPerCirc = circM / TILE_BASE_M;
  if (
    Number.isFinite(tilesPerCirc) &&
    tilesPerCirc > 0 &&
    Math.abs(tilesPerCirc - Math.round(tilesPerCirc)) < 1e-6
  ) {
    try {
      const exact = deltaPosS(
        { ts0: from.ts0, s: from.s, u: 0, h: 0 },
        { ts0: to.ts0, s: to.s, u: 0, h: 0 },
        circM,
      );
      if (Number.isFinite(exact)) return exact === 0 ? 0 : exact;
    } catch {
      // Fall through to modular fallback when deltaPosS throws on edge inputs.
    }
  }
  const tFrom = floorMod(from.ts0, tilesPerCirc);
  const tTo = floorMod(to.ts0, tilesPerCirc);
  const dsTiles = (tTo - tFrom) * TILE_BASE_M;
  const sFrom = floorMod(from.s, circM);
  const sTo = floorMod(to.s, circM);
  let d = floorMod(dsTiles + (sTo - sFrom), circM);
  const halfCirc = circM * 0.5;
  if (d > halfCirc) d -= circM;
  return d === 0 ? 0 : d;
}

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const c = Math.min(Math.max(value, lo), hi);
  return c === 0 ? 0 : c;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  if (!Number.isFinite(x)) return 0;
  const t = clamp((x - edge0) / (edge1 - edge0), 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * Computes physical Mach cone half-angle sine `sin(alpha) = clamp(c_s / speed, 0.22, 0.82)`.
 * Narrows monotonically as craft speed climbs from transonic (`120 m/s`) into hypersonic boost.
 */
export function computeMachSinAlpha(
  speedMps: number,
  soundSpeedMps = SONIC_CONE_SOUND_SPEED_MPS,
): number {
  const safeCs =
    Number.isFinite(soundSpeedMps) && soundSpeedMps > 1
      ? soundSpeedMps
      : SONIC_CONE_SOUND_SPEED_MPS;
  const safeSpeed = Number.isFinite(speedMps)
    ? Math.max(speedMps, SONIC_CONE_SPEED_THRESHOLD_MPS)
    : SONIC_CONE_SPEED_THRESHOLD_MPS;
  return clamp(safeCs / safeSpeed, SONIC_CONE_SIN_ALPHA_MIN, SONIC_CONE_SIN_ALPHA_MAX);
}

/**
 * Pure zero-allocation uniform packer for `CraftSonicConePass`.
 *
 * Writes `7 x vec4f` (`112 B`) into `out` when active:
 * - `[0..3] anchor`: `(ds, du, h, craftScaleM)`
 * - `[4..7] fwd`: `(fwdX, fwdY, fwdZ, coneLengthM)`
 * - `[8..11] right`: `(rightX, rightY, rightZ, tanAlpha)`
 * - `[12..15] up`: `(upX, upY, upZ, sinAlpha)`
 * - `[16..19] mach`: `(cosAlpha, vaporIntensity, diamondIntensity, boostIntensity)`
 * - `[20..23] anim`: `(animTime, motionScale, tierId, airDensity)`
 * - `[24..27] tint`: `(starTintR, starTintG, starTintB, nozzleRadiusM)`
 *
 * Writes `resultOut` in place (or returns a fresh object only when omitted by callers/tests).
 */
export function packSonicConeUniformsInto(
  out: Float32Array,
  craft: Readonly<SonicConeCraftState> | null | undefined,
  ring: Pick<RingSpec, 'circumferenceM' | 'atmosphere' | 'star'> | null | undefined,
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: {
    active: boolean;
    reason: SonicConeSkipReason;
    sinAlpha: number;
    vaporIntensity: number;
    diamondIntensity: number;
  },
): SonicConePackResult {
  const res = resultOut ?? {
    active: false,
    reason: 'ineligible-tier' as SonicConeSkipReason,
    sinAlpha: SONIC_CONE_SIN_ALPHA_MAX,
    vaporIntensity: 0,
    diamondIntensity: 0,
  };
  res.active = false;
  res.sinAlpha = SONIC_CONE_SIN_ALPHA_MAX;
  res.vaporIntensity = 0;
  res.diamondIntensity = 0;

  if (out.length < SONIC_CONE_UNIFORM_FLOATS || !craft || !ring || !viewPos) {
    res.reason = 'uninitialized';
    return res;
  }

  if (craft.tier !== 'flycycle' && craft.tier !== 'ship') {
    res.reason = 'ineligible-tier';
    return res;
  }

  const airDensity = clamp(ring.atmosphere?.density ?? 0, 0, 2);
  if (airDensity <= SONIC_CONE_MIN_AIR_DENSITY) {
    res.reason = 'vacuum';
    return res;
  }

  if (!Number.isFinite(ring.circumferenceM) || ring.circumferenceM <= 0 || !craft.pos) {
    res.reason = 'invalid-pos';
    return res;
  }

  const velS = cleanFinite(craft.velS, 0);
  const velU = cleanFinite(craft.velU, 0);
  const velH = cleanFinite(craft.velH, 0);
  const velMag = Math.hypot(velS, velU, velH);
  const speedMps =
    craft.speedMps !== undefined && Number.isFinite(craft.speedMps)
      ? Math.max(0, craft.speedMps)
      : velMag;
  const boostIntensity = clamp(craft.boostIntensity, 0, 1.5);

  if (speedMps < SONIC_CONE_SPEED_THRESHOLD_MPS && boostIntensity <= 0.01) {
    res.reason = 'low-speed';
    return res;
  }

  const ds = safeSonicConeDeltaS(viewPos, craft.pos, ring.circumferenceM);
  if (!Number.isFinite(ds)) {
    res.reason = 'invalid-pos';
    return res;
  }
  const du = cleanFinite(craft.pos.u - cleanFinite(viewPos.u, 0), 0);
  const h = cleanFinite(craft.pos.h, 0);

  const sinAlpha = computeMachSinAlpha(speedMps);
  const cosAlpha = Math.sqrt(Math.max(1e-4, 1 - sinAlpha * sinAlpha));
  const tanAlpha = sinAlpha / cosAlpha;

  const speedRamp = smoothstep(SONIC_CONE_SPEED_THRESHOLD_MPS, 480, speedMps);
  const atmoScale = clamp(airDensity / 0.85, 0, 1.4);
  const vaporIntensity = clamp((speedRamp * 0.85 + boostIntensity * 0.65) * atmoScale, 0, 1.5);
  const diamondIntensity = clamp(
    boostIntensity * (0.9 + 0.35 * speedRamp) + smoothstep(260, 620, speedMps) * 0.3,
    0,
    1.6,
  );
  if (vaporIntensity <= 0.01 && diamondIntensity <= 0.01) {
    res.reason = 'low-speed';
    return res;
  }

  // Forward heading unit vector (+s fallback when velocity vector is degenerate).
  let fwdX = 1;
  let fwdY = 0;
  let fwdZ = 0;
  if (Number.isFinite(velMag) && velMag > 1e-4) {
    const invVel = 1 / velMag;
    fwdX = velS * invVel;
    fwdY = velU * invVel;
    fwdZ = velH * invVel;
  }

  // Orthonormal lateral/up basis rolled by `rollRad` (right = normalize(fwd x upHint)).
  let baseRightX = fwdY;
  let baseRightY = -fwdX;
  let baseRightZ = 0;
  const rLen2 = baseRightX * baseRightX + baseRightY * baseRightY;
  if (Number.isFinite(rLen2) && rLen2 > 1e-6) {
    const invR = 1 / Math.sqrt(rLen2);
    baseRightX *= invR;
    baseRightY *= invR;
  } else {
    baseRightX = 0;
    baseRightY = 1;
    baseRightZ = 0;
  }
  // baseUp = right x fwd
  const baseUpX = baseRightY * fwdZ - baseRightZ * fwdY;
  const baseUpY = baseRightZ * fwdX - baseRightX * fwdZ;
  const baseUpZ = baseRightX * fwdY - baseRightY * fwdX;

  const rollRad = cleanFinite(craft.rollRad ?? 0, 0);
  const cr = Math.cos(rollRad);
  const sr = Math.sin(rollRad);
  const rightX = cleanFinite(baseRightX * cr + baseUpX * sr, 0);
  const rightY = cleanFinite(baseRightY * cr + baseUpY * sr, 1);
  const rightZ = cleanFinite(baseRightZ * cr + baseUpZ * sr, 0);
  const upX = cleanFinite(baseUpX * cr - baseRightX * sr, 0);
  const upY = cleanFinite(baseUpY * cr - baseRightY * sr, 0);
  const upZ = cleanFinite(baseUpZ * cr - baseRightZ * sr, 1);

  const isShip = craft.tier === 'ship';
  const defaultScale = isShip ? 2.2 : 1.0;
  const craftScaleM = clamp(craft.craftScaleM ?? defaultScale, 0.4, 8.0);
  // Cone length elongates with speed & boost while half-angle narrows.
  const coneLengthM = craftScaleM * (9.5 + 8.5 * speedRamp + 5.0 * boostIntensity);
  const nozzleRadiusM = craftScaleM * (isShip ? 1.55 : 0.85) * (1 + 0.25 * boostIntensity);

  // Reduced motion freezes phase cleanly to 0 for bit-exact static frames.
  const safeTime = cleanFinite(timeS, 0);
  const animTime = reducedMotion ? 0 : floorMod(safeTime, 1024);
  const motionScale = reducedMotion ? 0 : 1;

  const starRgb = ring.star?.colorRGB;
  const tintR = clamp(starRgb?.[0] ?? 1.0, 0.2, 1.5);
  const tintG = clamp(starRgb?.[1] ?? 0.96, 0.2, 1.5);
  const tintB = clamp(starRgb?.[2] ?? 0.92, 0.2, 1.5);

  out[0] = cleanFinite(ds, 0);
  out[1] = du;
  out[2] = h;
  out[3] = craftScaleM;

  out[4] = cleanFinite(fwdX, 1);
  out[5] = cleanFinite(fwdY, 0);
  out[6] = cleanFinite(fwdZ, 0);
  out[7] = coneLengthM;

  out[8] = rightX;
  out[9] = rightY;
  out[10] = rightZ;
  out[11] = tanAlpha;

  out[12] = upX;
  out[13] = upY;
  out[14] = upZ;
  out[15] = sinAlpha;

  out[16] = cosAlpha;
  out[17] = vaporIntensity;
  out[18] = diamondIntensity;
  out[19] = boostIntensity;

  out[20] = animTime;
  out[21] = motionScale;
  out[22] = isShip ? 3 : 2;
  out[23] = airDensity;

  out[24] = tintR;
  out[25] = tintG;
  out[26] = tintB;
  out[27] = nozzleRadiusM;

  res.active = true;
  res.reason = 'ok';
  res.sinAlpha = sinAlpha;
  res.vaporIntensity = vaporIntensity;
  res.diamondIntensity = diamondIntensity;
  return res;
}
