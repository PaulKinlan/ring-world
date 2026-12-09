// Deterministic thermal updraft plume data packing & coordinate math
// (`?flags=thermal-plumes`, Refs #331, #736). Zero GPU API dependencies.
import { deltaPosS, PASS_ORDER, type RingPos } from '@arcward/core';

export const THERMAL_PLUMES_FLAG = 'thermal-plumes';
export const THERMAL_PLUMES_PASS_ORDER = PASS_ORDER.clouds + 28; // 338, < PASS_ORDER.resolve (800)
export const MAX_THERMAL_PLUMES = 12;
export const THERMAL_RIBBONS_PER_PLUME = 16;
export const THERMAL_PLUMES_WCAG_MAX_PULSE_HZ = 0.35;
export const THERMAL_PLUMES_UNIFORM_FLOATS = 12; // 48 bytes (info, camRight, camUp)
export const THERMAL_PLUMES_UNIFORM_BYTES = THERMAL_PLUMES_UNIFORM_FLOATS * 4;
export const THERMAL_PLUMES_FLOATS_PER_ITEM = 8; // 32 bytes (2 x vec4f)
export const THERMAL_PLUMES_STORAGE_FLOATS = MAX_THERMAL_PLUMES * THERMAL_PLUMES_FLOATS_PER_ITEM;
export const THERMAL_PLUMES_STORAGE_BYTES = THERMAL_PLUMES_STORAGE_FLOATS * 4;

export type ThermalPlumeKind = 'spire' | 'cascade' | 'waterfall' | 'terminator';

export interface ThermalPlumeRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly peakLiftMps: number;
  readonly kind: ThermalPlumeKind;
  readonly phaseOffset?: number;
}

const KIND_ID_MAP: Readonly<Record<ThermalPlumeKind, number>> = {
  spire: 0,
  waterfall: 1,
  cascade: 2,
  terminator: 3,
};

function cleanFinite(value: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return value === 0 ? 0 : value;
}

function clamp(value: number, lo: number, hi: number): number {
  if (!Number.isFinite(value)) return lo;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function writeNormalizedBasisVec(
  x: number,
  y: number,
  z: number,
  fx: number,
  fy: number,
  fz: number,
  out: Float32Array,
  offset: number,
  wValue: number,
): void {
  const len = Math.hypot(x, y, z);
  const valid = Number.isFinite(len) && len > 1e-6;
  const inv = valid ? 1 / len : 0;
  out[offset] = cleanFinite(valid ? x * inv : fx, fx);
  out[offset + 1] = cleanFinite(valid ? y * inv : fy, fy);
  out[offset + 2] = cleanFinite(valid ? z * inv : fz, fz);
  out[offset + 3] = cleanFinite(wValue, 0);
}

export function plumeKindToId(kind: unknown): number {
  if (typeof kind === 'string' && Object.hasOwn(KIND_ID_MAP, kind)) {
    return KIND_ID_MAP[kind as ThermalPlumeKind];
  }
  return 0;
}

/**
 * Packs up to `MAX_THERMAL_PLUMES` thermal updraft columns in float64-wrapped camera-relative
 * coordinates without heap allocation, returning total ribbon instances (`0` when empty or vacuum).
 */
export function packThermalPlumesInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  plumes: readonly ThermalPlumeRenderInput[],
  viewPos: Readonly<RingPos>,
  circumferenceM: number,
  airDensity: number,
  timeS: number,
  yaw: number,
  pitch: number,
  reducedMotion: boolean,
): number {
  if (
    !uniformOut ||
    uniformOut.length < THERMAL_PLUMES_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < THERMAL_PLUMES_STORAGE_FLOATS
  ) {
    return 0;
  }

  const safeDensity = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  if (safeDensity <= 0.005 || !Array.isArray(plumes) || plumes.length === 0) {
    return 0;
  }
  if (!Number.isFinite(circumferenceM) || circumferenceM <= 0) {
    return 0;
  }
  if (
    !viewPos ||
    !Number.isFinite(viewPos.ts0) ||
    !Number.isFinite(viewPos.s) ||
    !Number.isFinite(viewPos.u) ||
    !Number.isFinite(viewPos.h)
  ) {
    return 0;
  }

  let count = 0;
  for (let i = 0; i < plumes.length && count < MAX_THERMAL_PLUMES; i++) {
    const item = plumes[i];
    if (!item?.pos) continue;
    const p = item.pos;
    if (
      !Number.isFinite(p.ts0) ||
      !Number.isFinite(p.s) ||
      !Number.isFinite(p.u) ||
      !Number.isFinite(p.h)
    ) {
      continue;
    }
    const radiusM = clamp(item.radiusM, 4, 600);
    const heightM = clamp(item.heightM, 12, 2400);
    const peakLift = clamp(item.peakLiftMps, 0, 20);
    if (peakLift <= 0.05) continue;

    const ds = deltaPosS(viewPos, p, circumferenceM);
    const du = p.u - viewPos.u;
    const dh = p.h - viewPos.h;
    if (!Number.isFinite(ds) || !Number.isFinite(du) || !Number.isFinite(dh)) continue;
    if (ds * ds + du * du > 6500 * 6500) continue;

    const intensity = clamp(peakLift / 6.0, 0.15, 1.35);
    const kindId = plumeKindToId(item.kind);
    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);

    const base = count * THERMAL_PLUMES_FLOATS_PER_ITEM;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = cleanFinite(dh, 0);
    storageOut[base + 3] = radiusM;
    storageOut[base + 4] = heightM;
    storageOut[base + 5] = intensity;
    storageOut[base + 6] = kindId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) return 0;

  const safeYaw = cleanFinite(yaw, 0);
  const safePitch = cleanFinite(pitch, 0);
  const safeTime = cleanFinite(timeS, 0);

  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  const fx = cp * cy;
  const fy = cp * sy;
  const fz = sp;
  const rx = sy;
  const ry = -cy;
  const rz = 0;
  const ux = fy * rz - fz * ry;
  const uy = fz * rx - fx * rz;
  const uz = fx * ry - fy * rx;

  // vec4[0]: info (count, timeS, reducedMotion, maxPulseHz <= 0.35)
  uniformOut[0] = count;
  uniformOut[1] = safeTime;
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : THERMAL_PLUMES_WCAG_MAX_PULSE_HZ;

  // vec4[1]: camRight + airDensity
  writeNormalizedBasisVec(rx, ry, rz, 0, -1, 0, uniformOut, 4, Math.min(safeDensity, 2));

  // vec4[2]: camUp + ribbonsPerPlume
  writeNormalizedBasisVec(ux, uy, uz, 0, 0, 1, uniformOut, 8, THERMAL_RIBBONS_PER_PLUME);

  return count * THERMAL_RIBBONS_PER_PLUME;
}
