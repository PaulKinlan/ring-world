// What the wind should sound like, from where the player is and how fast they move.
// Pure functions, shared by the worklet (audio thread) and tests. Nothing here allocates
// after construction, because the worklet calls it from `process` (docs/design/14).
//
// The mapping is a placeholder until the sound design (docs/design/25) says otherwise.
import { SEQ_INDEX, TILE_BASE_M, VIEW_OFFSETS } from '@arcward/core';

/** The sim's fixed step (plan: "60 Hz fixed step"). The view snapshot holds this tick and the one before. */
export const SIM_TICK_S = 1 / 60;
/** Wind strength used when there is no shared memory to read (copy mode, or no snapshot yet). */
export const FIXED_STRENGTH = 0.35;
/** Height (m above the foundation datum) at which height alone gives its full share. */
export const HEIGHT_FULL_M = 2000;
/** Speed (m/s) at which speed alone gives its full share. Roughly a fast glide. */
export const SPEED_FULL_MPS = 60;
/** A move longer than this in one tick is a teleport or a seam wrap, not speed. */
export const TELEPORT_M = 1000;

/** Height and speed read from the view snapshot. Reused; never reallocated. */
export interface Motion {
  heightM: number;
  speedMps: number;
  /** The snapshot's sequence number when read; 0 means the sim has not written yet. */
  seq: number;
}

export function emptyMotion(): Motion {
  return { heightM: 0, speedMps: 0, seq: 0 };
}

/** The views `readMotion` needs: transport's `SnapshotReader.views` (or core's `snapshotViews`). */
export interface MotionViews {
  readonly i32: Int32Array;
  readonly f64: Float64Array;
}

const O = VIEW_OFFSETS;

/**
 * Reads height and speed with the snapshot's seqlock, without a closure (core's
 * `readView` takes one, which allocates on every call). Returns false, leaving `out`
 * as it was, if the writer kept interrupting.
 */
export function readMotion(v: MotionViews, out: Motion, maxTries = 32): boolean {
  if (
    !v ||
    typeof v !== 'object' ||
    Array.isArray(v) ||
    !out ||
    typeof out !== 'object' ||
    Array.isArray(out) ||
    !(v.i32 instanceof Int32Array) ||
    v.i32.length <= SEQ_INDEX ||
    !(v.f64 instanceof Float64Array) ||
    !Number.isFinite(maxTries) ||
    maxTries <= 0
  ) {
    return false;
  }
  const tries = Math.floor(maxTries);
  for (let i = 0; i < tries; i++) {
    const before = Atomics.load(v.i32, SEQ_INDEX);
    if (before & 1) continue;
    const ts0 = v.f64[O.ts0 / 8] ?? 0;
    const s = v.f64[O.s / 8] ?? 0;
    const u = v.f64[O.u / 8] ?? 0;
    const h = v.f64[O.h / 8] ?? 0;
    const pts0 = v.f64[O.prevTs0 / 8] ?? 0;
    const ps = v.f64[O.prevS / 8] ?? 0;
    const pu = v.f64[O.prevU / 8] ?? 0;
    const ph = v.f64[O.prevH / 8] ?? 0;
    // Release-acquire RMW prevents preceding plain f64 loads from sinking past the closing
    // sequence re-check on weakly-ordered CPUs (ARM64) without mutating SEQ_INDEX (#616).
    if (Atomics.or(v.i32, SEQ_INDEX, 0) !== before) continue;
    out.seq = before;
    out.heightM = Number.isFinite(h) ? (h === 0 ? 0 : h) : 0;
    out.speedMps = speedFrom(ts0 - pts0, s - ps, u - pu, h - ph);
    return true;
  }
  return false;
}

/** Speed in m/s from one tick's change in position (tile index, then metres). */
export function speedFrom(dTs0: number, dS: number, dU: number, dH: number): number {
  const along = dTs0 * TILE_BASE_M + dS;
  const d = Math.sqrt(along * along + dU * dU + dH * dH);
  if (!(d < TELEPORT_M)) return 0; // also catches NaN
  return d / SIM_TICK_S;
}

/** Clamps to [0, 1]; NaN becomes 0, so a bad reading cannot poison the filter state. */
function clamp01(x: number): number {
  if (!(x > 0)) return 0;
  return Math.min(x, 1);
}

/** Wind strength in [0, 1]: a floor of breeze, more with height, more with speed. */
export function windStrength(heightM: number, speedMps: number): number {
  const hT = clamp01(heightM / HEIGHT_FULL_M);
  const sT = clamp01(speedMps / SPEED_FULL_MPS);
  return clamp01(0.15 + 0.35 * hT + 0.5 * Math.sqrt(sT));
}

/** Output level for a strength: quiet breeze to loud rush. Linear gain. */
export function windGain(strength: number): number {
  const s = clamp01(strength);
  return 0.03 + 0.27 * s * s;
}

/** Low-pass cutoff (Hz) for a strength: stronger wind is brighter. */
export function windCutoffHz(strength: number): number {
  const s = clamp01(strength);
  return 250 + 2750 * s;
}
