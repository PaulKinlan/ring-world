// Bounded terrestrial ground-gradient projection onto creature heading (pitch) and
// cross-slope (roll) axes after yaw changes (#6522). Shared by pure-TS `batch.ts` and
// `modular/draw.ts`, matching `wasm/batch-kernel.wat` and `fauna.wgsl:faunaOrientLocal`.
import {
  FAUNA_INSTANCE_FLOATS,
  type FaunaRenderBatch,
  type FaunaSpeciesRenderSpec,
} from './types.ts';

/** Radial bound on local terrain slope magnitude `hypot(dh/ds, dh/du)` (`1.0` = `45°`). */
export const FAUNA_MAX_GROUND_SLOPE = 1.0;

/** Scale packing clamped terrestrial `rollRad` (`[-1, +1]`) into `accentPlan.w = planId + roll * 0.25`. */
const FAUNA_ROLL_PACK_SCALE = 0.25;

const MAX_SLOPE_SQ = FAUNA_MAX_GROUND_SLOPE * FAUNA_MAX_GROUND_SLOPE;
const sharedOrientScratch = new Float32Array(2);

function clampPbrChannel(v: number): number {
  if (!Number.isFinite(v)) return 0.18;
  return Math.min(0.65, Math.max(0.02, v));
}

function clampPositive(v: number, fallback: number): number {
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

/** True for terrestrial/ground-following render plan IDs (`0` grazer, `3` burrower, `4` construct). */
function isTerrestrialFaunaPlanId(planId: number): boolean {
  return planId === 0 || planId === 3 || planId === 4;
}

/**
 * Projects a world-axis ground gradient `(rawSlopeS, rawSlopeU) = (dh/ds, dh/du)` onto a
 * terrestrial animal's heading (`+x`) and cross-slope (`+y`) axes at `yawRad`, writing
 * `[pitchRad, rollRad]` into `outPitchRoll` without allocating.
 *
 * The resulting rigid rotation `R_z(yaw) * R_y(-pitch) * R_x(roll)` maps every planted sole
 * vertex `(sx, sy, 0)` exactly onto the local ground plane `h = h0 + gs * ds + gu * du`.
 * Non-terrestrial plans (`glider`, `shoaler`) and nonfinite gradients retain flat fallback (`roll = 0`).
 */
export function projectFaunaOrientationInto(
  planId: number,
  yawRad: number,
  explicitPitch: number,
  rawSlopeS: number,
  rawSlopeU: number,
  outPitchRoll: Float32Array,
): void {
  const safeExplicit = Number.isFinite(explicitPitch) ? explicitPitch : 0;
  if (
    !isTerrestrialFaunaPlanId(planId) ||
    !Number.isFinite(rawSlopeS) ||
    !Number.isFinite(rawSlopeU) ||
    (rawSlopeS === 0 && rawSlopeU === 0)
  ) {
    outPitchRoll[0] = safeExplicit;
    outPitchRoll[1] = 0;
    return;
  }

  let gs = rawSlopeS;
  let gu = rawSlopeU;
  const magSq = gs * gs + gu * gu;
  if (magSq > MAX_SLOPE_SQ) {
    const scale = FAUNA_MAX_GROUND_SLOPE / Math.sqrt(magSq);
    gs *= scale;
    gu *= scale;
  }

  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const cosY = Math.cos(safeYaw);
  const sinY = Math.sin(safeYaw);
  const gAlong = gs * cosY + gu * sinY;
  const gCross = -gs * sinY + gu * cosY;
  const slopePitch = Math.atan(gAlong);
  const invSecPitch = 1 / Math.sqrt(1 + gAlong * gAlong);
  const roll = Math.atan(gCross * invSecPitch);

  outPitchRoll[0] = safeExplicit + slopePitch;
  outPitchRoll[1] = roll;
}

/** Encodes integer `planId` (`0..4`) and clamped `rollRad` into one `accentPlan.w` float. */
export function encodeFaunaPlanRoll(planId: number, rollRad: number): number {
  const safeRoll = Number.isFinite(rollRad) ? Math.max(-1, Math.min(1, rollRad)) : 0;
  return safeRoll === 0 ? planId : planId + safeRoll * FAUNA_ROLL_PACK_SCALE;
}

/** Decodes packed `accentPlan.w` identically to `fauna.wgsl` (for unit verification). */
export function decodeFaunaPlanRoll(packed: number): {
  readonly planId: number;
  readonly rollRad: number;
} {
  const safe = Number.isFinite(packed) && packed >= -0.5 && packed <= 4.5 ? packed : 0;
  const planId = Math.max(0, Math.min(4, Math.floor(safe + 0.5)));
  const roll = isTerrestrialFaunaPlanId(planId)
    ? Math.max(-1, Math.min(1, (safe - planId) / FAUNA_ROLL_PACK_SCALE))
    : 0;
  return { planId, rollRad: roll };
}

/**
 * Writes one 16-float (`64 B`) GPU instance record into `out` at `dstIdx`, projecting optional
 * bounded terrestrial slopes onto heading (pitch) and cross-slope (roll) axes after yaw.
 */
export function writeFaunaInstanceRecord(
  out: Float32Array,
  dstIdx: number,
  ds: number,
  du: number,
  i: number,
  planId: number,
  spec: FaunaSpeciesRenderSpec,
  batch: FaunaRenderBatch,
  hasPitch: boolean,
  slopeLen: number,
): void {
  const absH = batch.h[i] as number;
  const scaleM = clampPositive(spec.bodyLengthM, 1.4);
  const heightRatio = clampPositive(spec.shoulderHeightM, scaleM * 0.7) / scaleM;
  const iYaw = Number.isFinite(batch.yawRad[i]) ? (batch.yawRad[i] as number) : 0;
  const rawPitch =
    hasPitch && Number.isFinite(batch.pitchRad?.[i]) ? (batch.pitchRad?.[i] as number) : 0;
  const gs = i < slopeLen ? (batch.groundSlopeS?.[i] ?? 0) : 0;
  const gu = i < slopeLen ? (batch.groundSlopeU?.[i] ?? 0) : 0;
  projectFaunaOrientationInto(planId, iYaw, rawPitch, gs, gu, sharedOrientScratch);
  const iPitch = sharedOrientScratch[0] as number;
  const iPlanRoll = encodeFaunaPlanRoll(planId, sharedOrientScratch[1] as number);

  let iSpeed = 0;
  const speedArr = batch.speedMps;
  if (speedArr && i < speedArr.length) {
    iSpeed = Number.isFinite(speedArr[i]) ? Math.max(0, speedArr[i] as number) : 0;
  } else if (batch.velS && batch.velU && i < batch.velS.length && i < batch.velU.length) {
    const vs = batch.velS[i] ?? 0;
    const vu = batch.velU[i] ?? 0;
    iSpeed = Number.isFinite(vs) && Number.isFinite(vu) ? Math.hypot(vs, vu) : 0;
  }
  const phaseArr = batch.phaseOffset ?? batch.gaitPhase;
  const iPhase =
    phaseArr && i < phaseArr.length && Number.isFinite(phaseArr[i])
      ? (phaseArr[i] as number)
      : (i * 0.73) % (Math.PI * 2);
  const cruise = clampPositive(spec.cruiseSpeedMps, 4.0);
  const speedNorm = Math.min(2.5, iSpeed / cruise);

  const base = dstIdx * FAUNA_INSTANCE_FLOATS;
  out[base + 0] = ds;
  out[base + 1] = du;
  out[base + 2] = absH;
  out[base + 3] = scaleM;
  out[base + 4] = iYaw;
  out[base + 5] = iPitch;
  out[base + 6] = speedNorm;
  out[base + 7] = iPhase;
  out[base + 8] = clampPbrChannel(spec.baseRgb[0]);
  out[base + 9] = clampPbrChannel(spec.baseRgb[1]);
  out[base + 10] = clampPbrChannel(spec.baseRgb[2]);
  out[base + 11] = Math.min(1.6, Math.max(0.5, heightRatio));
  out[base + 12] = clampPbrChannel(spec.accentRgb[0]);
  out[base + 13] = clampPbrChannel(spec.accentRgb[1]);
  out[base + 14] = clampPbrChannel(spec.accentRgb[2]);
  out[base + 15] = iPlanRoll;
}
