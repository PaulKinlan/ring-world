// Deterministic helical dust-devil vortex packing & coordinate math
// (`?flags=dust-devils`, order 354, Refs #736). Zero GPU API dependencies.
import { deltaPosS, PASS_ORDER, type RingPos } from '@arcward/core';

export const DUST_DEVILS_FLAG = 'dust-devils';
export const DUST_DEVILS_PASS_ORDER = PASS_ORDER.clouds + 44; // 354, < PASS_ORDER.resolve (800)
export const MAX_DUST_DEVILS = 12;
export const DUST_RIBBONS_PER_DEVIL = 14;
export const DUST_DEVILS_WCAG_MAX_PULSE_HZ = 0.25;
export const DUST_DEVILS_UNIFORM_FLOATS = 12; // 48 bytes (info, camRight, camUp)
export const DUST_DEVILS_UNIFORM_BYTES = DUST_DEVILS_UNIFORM_FLOATS * 4;
export const DUST_DEVILS_FLOATS_PER_ITEM = 8; // 32 bytes (2 x vec4f)
export const DUST_DEVILS_STORAGE_FLOATS = MAX_DUST_DEVILS * DUST_DEVILS_FLOATS_PER_ITEM;
export const DUST_DEVILS_STORAGE_BYTES = DUST_DEVILS_STORAGE_FLOATS * 4;

export type DustDevilToneId = 'ochre' | 'terracotta' | 'limestone' | 'silt';

export interface DustDevilRenderInput {
  readonly pos: RingPos;
  readonly radiusM: number;
  readonly heightM: number;
  readonly strength: number;
  readonly tone: DustDevilToneId;
  readonly phaseOffset?: number;
}

const TONE_ID_MAP: Readonly<Record<DustDevilToneId, number>> = {
  ochre: 0,
  terracotta: 1,
  limestone: 2,
  silt: 3,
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

export function dustToneToId(tone: unknown): number {
  if (typeof tone === 'string' && Object.hasOwn(TONE_ID_MAP, tone)) {
    return TONE_ID_MAP[tone as DustDevilToneId];
  }
  return 0;
}

/**
 * Packs up to `MAX_DUST_DEVILS` sunlit dust vortices in float64-wrapped ring coordinates without
 * heap allocation, returning total ribbon instances (`0` when empty, vacuum, or full umbra).
 */
export function packDustDevilsInto(
  uniformOut: Float32Array,
  storageOut: Float32Array,
  devils: readonly DustDevilRenderInput[],
  viewPos: Readonly<RingPos>,
  circumferenceM: number,
  airDensity: number,
  sunVisible: number,
  timeS: number,
  yaw: number,
  pitch: number,
  reducedMotion: boolean,
): number {
  if (
    !uniformOut ||
    uniformOut.length < DUST_DEVILS_UNIFORM_FLOATS ||
    !storageOut ||
    storageOut.length < DUST_DEVILS_STORAGE_FLOATS
  ) {
    return 0;
  }

  const safeDensity = Number.isFinite(airDensity) ? Math.max(0, airDensity) : 0;
  const safeSun = Number.isFinite(sunVisible) ? clamp(sunVisible, 0, 1) : 0;
  if (safeDensity <= 0.005 || safeSun <= 0.12 || !Array.isArray(devils) || devils.length === 0) {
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
  for (let i = 0; i < devils.length && count < MAX_DUST_DEVILS; i++) {
    const item = devils[i];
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
    const radiusM = clamp(item.radiusM, 3, 180);
    const heightM = clamp(item.heightM, 14, 900);
    const strength = clamp(item.strength, 0, 2);
    if (strength <= 0.04) continue;

    const ds = deltaPosS(viewPos, p, circumferenceM);
    const du = p.u - viewPos.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    if (ds * ds + du * du > 6500 * 6500) continue;

    const phaseOffset = clamp(item.phaseOffset ?? (i * 0.6180339887) % 1, 0, 1);
    const toneId = dustToneToId(item.tone);
    const base = count * DUST_DEVILS_FLOATS_PER_ITEM;
    storageOut[base] = cleanFinite(ds, 0);
    storageOut[base + 1] = cleanFinite(du, 0);
    storageOut[base + 2] = cleanFinite(p.h, 0);
    storageOut[base + 3] = radiusM;
    storageOut[base + 4] = heightM;
    storageOut[base + 5] = clamp(strength * safeSun, 0, 2);
    storageOut[base + 6] = toneId;
    storageOut[base + 7] = phaseOffset;
    count++;
  }

  if (count === 0) return 0;

  const safeYaw = Number.isFinite(yaw) ? yaw : 0;
  const safePitch = Number.isFinite(pitch) ? pitch : 0;
  const cy = Math.cos(safeYaw);
  const sy = Math.sin(safeYaw);
  const cp = Math.cos(safePitch);
  const sp = Math.sin(safePitch);

  const safeTime = Number.isFinite(timeS) && !reducedMotion ? timeS % 3600 : 0;
  uniformOut[0] = count;
  uniformOut[1] = cleanFinite(safeTime, 0);
  uniformOut[2] = reducedMotion ? 1 : 0;
  uniformOut[3] = reducedMotion ? 0 : DUST_DEVILS_WCAG_MAX_PULSE_HZ;

  writeNormalizedBasisVec(
    -sy,
    cy,
    0,
    0,
    1,
    0,
    uniformOut,
    4,
    clamp(safeDensity * safeSun, 0.05, 1.5),
  );
  writeNormalizedBasisVec(-cy * sp, -sy * sp, cp, 0, 0, 1, uniformOut, 8, DUST_RIBBONS_PER_DEVIL);

  return count * DUST_RIBBONS_PER_DEVIL;
}
