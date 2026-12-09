// Pure CPU uniform packer & regime controller for `CraftAfterburnerPass`
// (`?flags=craft-afterburner`, order 359):
// single center ion jet (`flycycle`) or twin wing-mounted drives (`ship`) smoothly transitioning
// from calm cobalt cruise -> electric cyan boost -> incandescent white-gold overdrive.
// Zero per-frame heap allocations, wrap-safe `deltaPosS`, exact `reducedMotion` freeze.
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec } from '@arcward/core';

/** Feature flag gating procedural glowing afterburner exhaust plumes (`?flags=craft-afterburner`). */
export const CRAFT_AFTERBURNER_FLAG = 'craft-afterburner';
/** Render pass order: unused slot `PASS_ORDER.clouds + 49 = 359`, cleanly before `resolve` (800). */
export const CRAFT_AFTERBURNER_PASS_ORDER = PASS_ORDER.clouds + 49;

/** Uniform buffer size in float32 elements (`7 x vec4f`, strictly 16-byte aligned). */
export const AFTERBURNER_UNIFORM_FLOATS = 28;
/** Uniform buffer size in bytes (`112 B`). */
export const AFTERBURNER_UNIFORM_BYTES = AFTERBURNER_UNIFORM_FLOATS * 4;

/** Minimum translational speed (m/s) for calm cobalt cruise ion glow without boost/overdrive. */
export const CRAFT_AFTERBURNER_MIN_SPEED_MPS = 5;
/** Lateral half-spacing (m) between twin wing-mounted drives on `ship` tier (before scale). */
export const CRAFT_AFTERBURNER_SHIP_WING_HALF_SPAN_M = 1.65;
/** WCAG-safe plasma harmonic pulse rate (Hz <= 0.25 Hz). */
export const CRAFT_AFTERBURNER_WCAG_PULSE_HZ = 0.22;

export type AfterburnerCraftTier = 'none' | 'suit' | 'flycycle' | 'ship';

export interface AfterburnerCraftState {
  readonly tier: AfterburnerCraftTier;
  readonly mounted?: boolean;
  readonly pos: RingPos;
  readonly velS: number;
  readonly velU: number;
  readonly velH: number;
  /** Optional scalar speed override (m/s); defaults to `Math.hypot(velS, velU, velH)`. */
  readonly speedMps?: number;
  readonly rollRad?: number;
  /** Boost ignition intensity in `[0, 1.5]`. */
  readonly boostIntensity: number;
  /** Optional overdrive surge intensity in `[0, 1.5]` (shifts electric cyan -> white-gold). */
  readonly overdriveIntensity?: number;
  /** Optional craft scale multiplier (defaults to `1.0` flycycle, `1.75` ship). */
  readonly craftScaleM?: number;
}

export type AfterburnerSkipReason =
  | 'ok'
  | 'uninitialized'
  | 'inactive'
  | 'unmounted'
  | 'ineligible-tier'
  | 'idle'
  | 'zero-viewport'
  | 'invalid-pos';

export interface AfterburnerPackResult {
  readonly active: boolean;
  readonly reason: AfterburnerSkipReason;
  readonly instanceCount: number;
  readonly plumeLengthM: number;
  readonly boostFactor: number;
  readonly overdriveFactor: number;
  readonly plumeIntensity: number;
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
 * Computes physical wing-nozzle half-span & draw instance count (`1` for `flycycle` center drive,
 * `2` for `ship` twin wing-mounted drives, `0` otherwise).
 */
export function resolveAfterburnerNozzleLayout(
  tier: AfterburnerCraftTier,
  craftScaleM = 1,
): { readonly instanceCount: number; readonly wingHalfSpanM: number } {
  if (tier === 'ship') {
    const safeScale = clamp(craftScaleM, 0.4, 8.0);
    return {
      instanceCount: 2,
      wingHalfSpanM: CRAFT_AFTERBURNER_SHIP_WING_HALF_SPAN_M * safeScale,
    };
  }
  if (tier === 'flycycle') {
    return { instanceCount: 1, wingHalfSpanM: 0 };
  }
  return { instanceCount: 0, wingHalfSpanM: 0 };
}

/**
 * Pure zero-allocation uniform packer for `CraftAfterburnerPass`.
 *
 * Writes `7 x vec4f` (`112 B`) into `out` when active:
 * - `[0..3] anchor`: `(ds, du, h, craftScaleM)`
 * - `[4..7] fwd`: `(fwdX, fwdY, fwdZ, plumeLengthM)`
 * - `[8..11] right`: `(rightX, rightY, rightZ, nozzleRadiusM)`
 * - `[12..15] up`: `(upX, upY, upZ, wingHalfSpanM)`
 * - `[16..19] regime`: `(cruiseIntensity, boostFactor, overdriveFactor, shockNodeIntensity)`
 * - `[20..23] anim`: `(animTime, motionScale, tierId, plumeIntensity)`
 * - `[24..27] tint`: `(starTintR, starTintG, starTintB, aftOffsetM)`
 */
export function packAfterburnerUniformsInto(
  out: Float32Array,
  craft: Readonly<AfterburnerCraftState> | null | undefined,
  ring: Pick<RingSpec, 'circumferenceM' | 'star'> | null | undefined,
  viewPos: Pick<RingPos, 'ts0' | 's' | 'u' | 'h'>,
  timeS: number,
  reducedMotion: boolean,
  resultOut?: {
    active: boolean;
    reason: AfterburnerSkipReason;
    instanceCount: number;
    plumeLengthM: number;
    boostFactor: number;
    overdriveFactor: number;
    plumeIntensity: number;
  },
): AfterburnerPackResult {
  const res = resultOut ?? {
    active: false,
    reason: 'ineligible-tier' as AfterburnerSkipReason,
    instanceCount: 0,
    plumeLengthM: 0,
    boostFactor: 0,
    overdriveFactor: 0,
    plumeIntensity: 0,
  };
  res.active = false;
  res.instanceCount = 0;
  res.plumeLengthM = 0;
  res.boostFactor = 0;
  res.overdriveFactor = 0;
  res.plumeIntensity = 0;

  if (out.length < AFTERBURNER_UNIFORM_FLOATS || !craft || !ring) {
    res.reason = 'uninitialized';
    return res;
  }

  if (craft.mounted === false) {
    res.reason = 'unmounted';
    return res;
  }

  if (craft.tier !== 'flycycle' && craft.tier !== 'ship') {
    res.reason = 'ineligible-tier';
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

  const boostInput = clamp(craft.boostIntensity, 0, 1.5);
  const overdriveInput = clamp(craft.overdriveIntensity ?? 0, 0, 1.5);

  if (speedMps < CRAFT_AFTERBURNER_MIN_SPEED_MPS && boostInput <= 0.01 && overdriveInput <= 0.01) {
    res.reason = 'idle';
    return res;
  }

  const ds = deltaPosS(viewPos, craft.pos, ring.circumferenceM);
  if (!Number.isFinite(ds)) {
    res.reason = 'invalid-pos';
    return res;
  }
  const du = cleanFinite(craft.pos.u - cleanFinite(viewPos.u, 0), 0);
  const h = cleanFinite(craft.pos.h, 0);

  // Smooth continuous transition: cobalt cruise -> electric cyan boost -> incandescent white-gold overdrive.
  const cruiseNorm = smoothstep(CRAFT_AFTERBURNER_MIN_SPEED_MPS, 140, speedMps);
  const boostFactor = clamp(Math.max(boostInput, smoothstep(135, 360, speedMps) * 0.65), 0, 1.35);
  const overdriveFactor = clamp(
    Math.max(
      overdriveInput,
      smoothstep(380, 680, speedMps) * 0.85 + Math.max(0, boostInput - 1.0) * 1.1,
    ),
    0,
    1.35,
  );
  const cruiseIntensity = clamp(0.28 + 0.52 * cruiseNorm, 0, 1.0);
  const shockNodeIntensity = clamp(
    0.15 * cruiseNorm + 0.82 * boostFactor + 0.72 * overdriveFactor,
    0,
    1.6,
  );
  const plumeIntensity = clamp(
    0.42 + 0.38 * cruiseNorm + 0.55 * boostFactor + 0.45 * overdriveFactor,
    0,
    1.8,
  );

  // Forward flight unit vector (+s fallback when heading is stationary/degenerate during boost ignition).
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
  const craftScaleM = clamp(craft.craftScaleM ?? (isShip ? 1.75 : 1.0), 0.4, 8.0);
  const layout = resolveAfterburnerNozzleLayout(craft.tier, craftScaleM);

  const baseLenM = isShip ? 7.4 : 4.6;
  const plumeLengthM =
    craftScaleM *
    baseLenM *
    (0.75 + 0.45 * cruiseNorm + 0.95 * boostFactor + 0.85 * overdriveFactor);
  const nozzleRadiusM =
    craftScaleM * (isShip ? 0.88 : 0.62) * (1 + 0.28 * boostFactor + 0.22 * overdriveFactor);
  const aftOffsetM = craftScaleM * (isShip ? 3.2 : 1.85);

  const safeTime = cleanFinite(timeS, 0);
  const animTime = reducedMotion ? 0 : ((safeTime % 1024) + 1024) % 1024;
  const motionScale = reducedMotion ? 0 : 1;

  const starRgb = ring.star?.colorRGB;
  const tintR = clamp(starRgb?.[0] ?? 1.0, 0.25, 1.5);
  const tintG = clamp(starRgb?.[1] ?? 0.96, 0.25, 1.5);
  const tintB = clamp(starRgb?.[2] ?? 0.92, 0.25, 1.5);

  out[0] = cleanFinite(ds, 0);
  out[1] = du;
  out[2] = h;
  out[3] = craftScaleM;

  out[4] = cleanFinite(fwdX, 1);
  out[5] = cleanFinite(fwdY, 0);
  out[6] = cleanFinite(fwdZ, 0);
  out[7] = plumeLengthM;

  out[8] = rightX;
  out[9] = rightY;
  out[10] = rightZ;
  out[11] = nozzleRadiusM;

  out[12] = upX;
  out[13] = upY;
  out[14] = upZ;
  out[15] = layout.wingHalfSpanM;

  out[16] = cruiseIntensity;
  out[17] = boostFactor;
  out[18] = overdriveFactor;
  out[19] = shockNodeIntensity;

  out[20] = animTime;
  out[21] = motionScale;
  out[22] = isShip ? 3 : 2;
  out[23] = plumeIntensity;

  out[24] = tintR;
  out[25] = tintG;
  out[26] = tintB;
  out[27] = aftOffsetM;

  res.active = true;
  res.reason = 'ok';
  res.instanceCount = layout.instanceCount;
  res.plumeLengthM = plumeLengthM;
  res.boostFactor = boostFactor;
  res.overdriveFactor = overdriveFactor;
  res.plumeIntensity = plumeIntensity;
  return res;
}
