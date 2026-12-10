// Mouse look: input pixels to radians. Render applies the same rule to the look input sim
// has not consumed yet (lookAccum - lookConsumed), so the two must agree exactly.
// The constants come from @arcward/core, which render imports too.
import { LOOK_PITCH_LIMIT_RAD, LOOK_RAD_PER_PX } from '@arcward/core';
import { CORE_WASM_MAX_BATCH, getCoreMathWasmRuntime } from './wasm/runtime.ts';

const TWO_PI = Math.PI * 2;

/** Pure-TS reference for `wrapAngle`. */
export function wrapAngleTs(a: number): number {
  if (!Number.isFinite(a)) return 0;
  let r = (a + Math.PI) % TWO_PI;
  if (r <= 0) r += TWO_PI;
  return r - Math.PI;
}

/** Pure-TS reference for `clampPitch`. */
export function clampPitchTs(p: number): number {
  if (!Number.isFinite(p)) return 0;
  return Math.min(LOOK_PITCH_LIMIT_RAD, Math.max(-LOOK_PITCH_LIMIT_RAD, p));
}

/** Pure-TS reference for `applyLook`. */
export function applyLookTs(
  yaw: number,
  pitch: number,
  dxPx: number,
  dyPx: number,
  out: { yaw: number; pitch: number },
): void {
  if (!out || typeof out !== 'object') return;
  if (Number.isFinite(dxPx)) {
    out.yaw = wrapAngleTs((Number.isFinite(yaw) ? yaw : 0) + dxPx * LOOK_RAD_PER_PX);
  }
  if (Number.isFinite(dyPx)) {
    out.pitch = clampPitchTs((Number.isFinite(pitch) ? pitch : 0) - dyPx * LOOK_RAD_PER_PX);
  }
}

/** Wraps an angle into (-π, π]. */
export function wrapAngle(a: number): number {
  const rt = getCoreMathWasmRuntime();
  if (rt) return rt.exports.wrapAngle(a);
  return wrapAngleTs(a);
}

export function clampPitch(p: number): number {
  const rt = getCoreMathWasmRuntime();
  if (rt) return rt.exports.clampPitch(p, LOOK_PITCH_LIMIT_RAD);
  return clampPitchTs(p);
}

/**
 * Folds pointer movement into yaw and pitch. Moving the pointer right turns toward +u
 * (yaw up); moving it down (positive y, as the browser reports it) looks down.
 */
export function applyLook(
  yaw: number,
  pitch: number,
  dxPx: number,
  dyPx: number,
  out: { yaw: number; pitch: number },
): void {
  if (!out || typeof out !== 'object') return;
  if (Number.isFinite(dxPx)) {
    out.yaw = wrapAngle((Number.isFinite(yaw) ? yaw : 0) + dxPx * LOOK_RAD_PER_PX);
  }
  if (Number.isFinite(dyPx)) {
    out.pitch = clampPitch((Number.isFinite(pitch) ? pitch : 0) - dyPx * LOOK_RAD_PER_PX);
  }
}

/**
 * Wraps `count` angles into `(-pi, pi]` via linear-memory chunks up to 512.
 */
export function wrapAngleBatch(
  angles: ArrayLike<number>,
  count: number,
  outAngles: Float64Array,
): number {
  if (!angles || !outAngles) return 0;
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const n = Math.min(safeCount, angles.length, outAngles.length);
  if (n <= 0) return 0;
  const rt = getCoreMathWasmRuntime();
  if (rt) {
    const { exports, in0, out0 } = rt;
    for (let base = 0; base < n; base += CORE_WASM_MAX_BATCH) {
      const chunk = Math.min(CORE_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        in0[i] = angles[base + i] ?? Number.NaN;
      }
      exports.wrapAngleBatch(chunk);
      outAngles.set(out0.subarray(0, chunk), base);
    }
    return n;
  }
  for (let i = 0; i < n; i++) {
    outAngles[i] = wrapAngleTs(angles[i] ?? Number.NaN);
  }
  return n;
}

/**
 * Sequentially integrates `count` `(dxPx, dyPx)` pointer deltas starting from `(yaw0, pitch0)`
 * into `(outYaw, outPitch)`.
 */
export function integrateLookBatch(
  yaw0: number,
  pitch0: number,
  dxPx: ArrayLike<number>,
  dyPx: ArrayLike<number>,
  count: number,
  outYaw: Float64Array,
  outPitch: Float64Array,
): number {
  if (!dxPx || !dyPx || !outYaw || !outPitch) return 0;
  const safeCount = Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
  const n = Math.min(safeCount, dxPx.length, dyPx.length, outYaw.length, outPitch.length);
  if (n <= 0) return 0;
  const rt = getCoreMathWasmRuntime();
  if (rt) {
    const { exports, in2, in3, out0, out1 } = rt;
    let curY = yaw0;
    let curP = pitch0;
    for (let base = 0; base < n; base += CORE_WASM_MAX_BATCH) {
      const chunk = Math.min(CORE_WASM_MAX_BATCH, n - base);
      for (let i = 0; i < chunk; i++) {
        in2[i] = dxPx[base + i] ?? Number.NaN;
        in3[i] = dyPx[base + i] ?? Number.NaN;
      }
      exports.integrateLookBatch(chunk, curY, curP, LOOK_RAD_PER_PX, LOOK_PITCH_LIMIT_RAD);
      outYaw.set(out0.subarray(0, chunk), base);
      outPitch.set(out1.subarray(0, chunk), base);
      curY = out0[chunk - 1] ?? curY;
      curP = out1[chunk - 1] ?? curP;
    }
    return n;
  }

  const cur = { yaw: yaw0, pitch: pitch0 };
  for (let i = 0; i < n; i++) {
    applyLookTs(cur.yaw, cur.pitch, dxPx[i] ?? Number.NaN, dyPx[i] ?? Number.NaN, cur);
    outYaw[i] = cur.yaw;
    outPitch[i] = cur.pitch;
  }
  return n;
}
