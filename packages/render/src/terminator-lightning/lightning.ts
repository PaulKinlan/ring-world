// Shared CPU/GPU packing types and constants for `?flags=rim-lightning` (Refs #736).
import { deltaPosS, PASS_ORDER, type RingPos, type RingSpec, type ViewState } from '@arcward/core';

export const RIM_LIGHTNING_FLAG = 'rim-lightning';
export const TERMINATOR_LIGHTNING_PASS_ORDER = PASS_ORDER.clouds + 42; // 352

export const LIGHTNING_MAX_CELLS = 16;
export const LIGHTNING_ELEMENTS_PER_CELL = 2; // 0: cloud arc sheet, 1: upper-atmosphere sprite halo
export const LIGHTNING_SEGMENTS = 6;
export const LIGHTNING_VERTICES_PER_INSTANCE = (LIGHTNING_SEGMENTS + 1) * 2;
export const LIGHTNING_MAX_RANGE_M = 260_000;
export const LIGHTNING_MIN_AIR_DENSITY = 0.005;
export const LIGHTNING_MIN_STORM_ACTIVITY = 0.02;
export const LIGHTNING_WCAG_MAX_RATE_HZ = 0.22; // Strict <= 0.25 Hz slow atmospheric bloom (WCAG 2.3.1)

// 3 vec4<f32> = 12 floats = 48 bytes
export const LIGHTNING_UNIFORM_FLOATS = 12;
export const LIGHTNING_UNIFORM_BYTES = LIGHTNING_UNIFORM_FLOATS * 4;

// Per storm cell: base(4) + axis(4) + attrs(4) = 12 floats = 48 bytes
export const LIGHTNING_NODE_FLOATS = 12;
export const LIGHTNING_STORAGE_FLOATS = LIGHTNING_MAX_CELLS * LIGHTNING_NODE_FLOATS;
export const LIGHTNING_STORAGE_BYTES = LIGHTNING_STORAGE_FLOATS * 4;

export interface TerminatorStormCellInput {
  readonly pos: RingPos;
  readonly axisS: number;
  readonly axisU: number;
  readonly axisH: number;
  readonly heightM: number;
  readonly widthM: number;
  readonly spriteOffsetM: number;
  readonly intensity: number;
  readonly phaseSeed?: number;
}

export type LightningSkipReason = 'ok' | 'empty' | 'vacuum' | 'clear-sky' | 'out-of-range';

export interface PackedLightningResult {
  readonly instances: number;
  readonly reason: LightningSkipReason;
}

function clampFinite(value: number, lo: number, hi: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const clamped = Math.min(Math.max(value, lo), hi);
  return clamped === 0 ? 0 : clamped;
}

function isFiniteRingPos(pos: RingPos | null | undefined): pos is RingPos {
  return (
    !!pos &&
    typeof pos.ts0 === 'number' &&
    typeof pos.s === 'number' &&
    typeof pos.u === 'number' &&
    typeof pos.h === 'number' &&
    Number.isFinite(pos.ts0) &&
    Number.isFinite(pos.s) &&
    Number.isFinite(pos.u) &&
    Number.isFinite(pos.h)
  );
}

/**
 * Packs active Terminator storm-front electrical arcs & red-violet upper-atmosphere sprite halos
 * into preallocated uniform/storage buffers with zero heap allocations and strict <= 0.22 Hz blooms.
 */
export function packTerminatorLightningInto(
  uniforms: Float32Array,
  storage: Float32Array,
  cells: readonly TerminatorStormCellInput[],
  ring: RingSpec,
  view: ViewState,
  stormActivity: number,
  timeS: number,
  reducedMotion: boolean,
): PackedLightningResult {
  const circM =
    ring && Number.isFinite(ring.circumferenceM) && ring.circumferenceM > 0
      ? ring.circumferenceM
      : 0;
  if (circM <= 0 || !view) {
    uniforms.fill(0);
    return { instances: 0, reason: 'empty' };
  }

  const airDensity = Number.isFinite(ring.atmosphere?.density)
    ? Math.max(0, ring.atmosphere.density)
    : 0;
  if (airDensity <= LIGHTNING_MIN_AIR_DENSITY) {
    uniforms.fill(0);
    return { instances: 0, reason: 'vacuum' };
  }

  const activity = clampFinite(stormActivity, 0, 1.5, 0);
  if (activity <= LIGHTNING_MIN_STORM_ACTIVITY) {
    uniforms.fill(0);
    return { instances: 0, reason: 'clear-sky' };
  }

  if (!Array.isArray(cells) || cells.length === 0) {
    uniforms.fill(0);
    return { instances: 0, reason: 'empty' };
  }

  const maxRangeSq = LIGHTNING_MAX_RANGE_M * LIGHTNING_MAX_RANGE_M;
  let count = 0;

  for (let i = 0; i < cells.length && count < LIGHTNING_MAX_CELLS; i++) {
    const cell = cells[i];
    if (!cell || !isFiniteRingPos(cell.pos)) continue;

    const intensity = clampFinite(cell.intensity, 0, 2.0, 0) * activity;
    if (intensity <= 0.02) continue;

    const heightM = clampFinite(cell.heightM, 0, 24_000, 0);
    if (heightM <= 1) continue;

    const ax = Number.isFinite(cell.axisS) ? cell.axisS : 0;
    const ay = Number.isFinite(cell.axisU) ? cell.axisU : 0;
    const az = Number.isFinite(cell.axisH) ? cell.axisH : 0;
    const len2 = ax * ax + ay * ay + az * az;
    if (!Number.isFinite(len2) || len2 <= 1e-8) continue;

    const ds = deltaPosS(view, cell.pos, circM);
    const du = cell.pos.u - view.u;
    if (!Number.isFinite(ds) || !Number.isFinite(du)) continue;
    if (ds * ds + du * du > maxRangeSq) continue;

    const invLen = 1 / Math.sqrt(len2);
    const ux = ax * invLen;
    const uy = ay * invLen;
    const uz = az * invLen;

    const widthM = clampFinite(cell.widthM, 8, 1_600, 220);
    const spriteOffsetM = clampFinite(cell.spriteOffsetM, 400, 16_000, 2_800);
    const phaseSeed = clampFinite(cell.phaseSeed ?? 0, -100, 100, 0);

    const off = count * LIGHTNING_NODE_FLOATS;
    storage[off] = ds;
    storage[off + 1] = du;
    storage[off + 2] = cell.pos.h;
    storage[off + 3] = widthM;

    storage[off + 4] = ux * heightM;
    storage[off + 5] = uy * heightM;
    storage[off + 6] = uz * heightM;
    storage[off + 7] = intensity;

    storage[off + 8] = spriteOffsetM;
    storage[off + 9] = phaseSeed;
    storage[off + 10] = 1;
    storage[off + 11] = 0;

    count++;
  }

  if (count <= 0) {
    uniforms.fill(0);
    return { instances: 0, reason: 'out-of-range' };
  }

  const safeTime = Number.isFinite(timeS) ? timeS : 0;
  const reduced = reducedMotion ? 1 : 0;
  const bloomHz = reducedMotion ? 0 : LIGHTNING_WCAG_MAX_RATE_HZ;

  uniforms[0] = count;
  uniforms[1] = safeTime;
  uniforms[2] = reduced;
  uniforms[3] = bloomHz;

  uniforms[4] = 1.0;
  uniforms[5] = 0.98;
  uniforms[6] = 1.0;
  uniforms[7] = LIGHTNING_SEGMENTS;

  uniforms[8] = activity;
  uniforms[9] = LIGHTNING_ELEMENTS_PER_CELL;
  uniforms[10] = 0;
  uniforms[11] = 0;

  return { instances: count * LIGHTNING_ELEMENTS_PER_CELL, reason: 'ok' };
}
