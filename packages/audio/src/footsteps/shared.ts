// Lock-free seqlock parameter transport for `FootstepVoice` (`#1172`, Rank #6 SAB migration).
// Uses signed int32 wraparound and ARM64 release-acquire Atomics (`Atomics.add` / `Atomics.or`)
// with zero allocations on the AudioWorklet read path.
import { SEQ_INDEX } from '@arcward/core';
import { emptyFootstepParams, type FootstepParams, sanitizeFootstepParams } from './types.ts';

const FLOAT_BASE = 2;
const MIN_FOOTSTEP_F32_LEN = FLOAT_BASE + 5;
const MAX_SEQLOCK_TRIES = 1024;

/** Cache-line aligned byte size (>= 28) holding seqlock + 5 `FootstepParams` float32 slots. */
export const FOOTSTEP_SNAPSHOT_BYTES = 64;

export interface FootstepViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createFootstepBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: FootstepViews;
} {
  let shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  let buffer: ArrayBufferLike;
  if (shared) {
    try {
      buffer = new SharedArrayBuffer(FOOTSTEP_SNAPSHOT_BYTES);
    } catch {
      shared = false;
      buffer = new ArrayBuffer(FOOTSTEP_SNAPSHOT_BYTES);
    }
  } else {
    buffer = new ArrayBuffer(FOOTSTEP_SNAPSHOT_BYTES);
  }
  return { shared, buffer, views: footstepViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function footstepViews(buffer: ArrayBufferLike): FootstepViews {
  if (!buffer || typeof buffer.byteLength !== 'number') {
    throw new RangeError(`Footstep buffer too small: invalid buffer < ${FOOTSTEP_SNAPSHOT_BYTES}`);
  }
  if (buffer.byteLength < FOOTSTEP_SNAPSHOT_BYTES || (buffer.byteLength & 3) !== 0) {
    throw new RangeError(
      `Footstep buffer invalid size: ${buffer.byteLength} (requires >= ${FOOTSTEP_SNAPSHOT_BYTES} and 4-byte aligned)`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: FootstepViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads the raw seqlock word for distinguishing virgin `seq === 0` from torn contention. */
export function readFootstepSeq(views: FootstepViews): number {
  if (!views?.i32 || views.i32.length <= SEQ_INDEX) return 0;
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: FootstepParams = emptyFootstepParams();

/** Publishes sanitized `params` into `views` under an even/odd seqlock fence. */
export function writeFootstepParams(views: FootstepViews, params: Readonly<FootstepParams>): void {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_FOOTSTEP_F32_LEN
  ) {
    return;
  }
  sanitizeFootstepParams(params, writeScratch);
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;

  let prevEven = 0;
  if (shared) {
    prevEven = Atomics.add(i32, SEQ_INDEX, 1);
  } else {
    prevEven = i32[SEQ_INDEX] ?? 0;
    i32[SEQ_INDEX] = (prevEven + 1) | 0;
  }

  f32[FLOAT_BASE + 0] = writeScratch.airDensity;
  f32[FLOAT_BASE + 1] = writeScratch.airThicknessM;
  f32[FLOAT_BASE + 2] = writeScratch.heightM;
  f32[FLOAT_BASE + 3] = writeScratch.gain;
  f32[FLOAT_BASE + 4] = writeScratch.mono ? 1 : 0;

  const finishDelta = prevEven === -2 ? 3 : 1;
  if (shared) {
    Atomics.add(i32, SEQ_INDEX, finishDelta);
  } else {
    i32[SEQ_INDEX] = ((i32[SEQ_INDEX] ?? 0) + finishDelta) | 0;
  }
}

/**
 * Allocation-free seqlock read into `out`. Leaves `out` untouched and returns `false`
 * when uncommitted (`seq === 0`) or contended beyond `maxTries`.
 */
export function readFootstepParams(
  views: FootstepViews,
  out: FootstepParams,
  maxTries = 32,
): boolean {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_FOOTSTEP_F32_LEN ||
    !out ||
    !Number.isFinite(maxTries) ||
    maxTries <= 0
  ) {
    return false;
  }
  const tries = Math.min(Math.floor(maxTries), MAX_SEQLOCK_TRIES);
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;

  for (let i = 0; i < tries; i++) {
    const before = shared ? Atomics.load(i32, SEQ_INDEX) : (i32[SEQ_INDEX] ?? 0);
    if (before === 0 || (before & 1) !== 0) continue;

    const airDensity = f32[FLOAT_BASE + 0] ?? 1;
    const airThicknessM = f32[FLOAT_BASE + 1] ?? 30_000;
    const heightM = f32[FLOAT_BASE + 2] ?? 0;
    const gain = f32[FLOAT_BASE + 3] ?? 1;
    const mono = (f32[FLOAT_BASE + 4] ?? 0) >= 0.5;

    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.airDensity = airDensity;
    out.airThicknessM = airThicknessM;
    out.heightM = heightM;
    out.gain = gain;
    out.mono = mono;
    sanitizeFootstepParams(out, out);
    return true;
  }
  return false;
}
