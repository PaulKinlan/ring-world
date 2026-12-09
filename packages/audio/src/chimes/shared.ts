// Lock-free seqlock parameter transport for `ChimeVoice` (`docs/tasks/physical-artifacts.md`).
// Uses signed int32 wraparound, ARM64 release-acquire Atomics, and an exact int32 seed slot.
import { SEQ_INDEX } from '@arcward/core';
import { type ChimeParams, emptyChimeParams, sanitizeChimeParams } from './params.ts';

const SEED_INDEX = 1;
const FLOAT_BASE = 2;

/** Cache-line aligned byte size (>= 36) holding seqlock, uint32 seed, and 7 float32 chime slots. */
export const CHIME_SNAPSHOT_BYTES = 64;

export interface ChimeViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createChimeBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: ChimeViews;
} {
  const shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  const buffer: ArrayBufferLike = shared
    ? new SharedArrayBuffer(CHIME_SNAPSHOT_BYTES)
    : new ArrayBuffer(CHIME_SNAPSHOT_BYTES);
  return { shared, buffer, views: chimeViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function chimeViews(buffer: ArrayBufferLike): ChimeViews {
  if (buffer.byteLength < CHIME_SNAPSHOT_BYTES || (buffer.byteLength & 3) !== 0) {
    throw new RangeError(
      `Chime buffer invalid size: ${buffer.byteLength} (requires >= ${CHIME_SNAPSHOT_BYTES} and 4-byte aligned)`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: ChimeViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads raw seqlock sequence word for distinguishing virgin `seq === 0` from torn contention. */
export function readChimeSeq(views: ChimeViews): number {
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: ChimeParams = emptyChimeParams();

/** Publishes sanitized `params` into `views` under an even/odd seqlock fence. */
export function writeChimeParams(views: ChimeViews, params: Readonly<ChimeParams>): void {
  sanitizeChimeParams(params, writeScratch);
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

  i32[SEED_INDEX] = writeScratch.seed | 0;
  f32[FLOAT_BASE + 0] = writeScratch.scaleId;
  f32[FLOAT_BASE + 1] = writeScratch.materialId;
  f32[FLOAT_BASE + 2] = writeScratch.gain;
  f32[FLOAT_BASE + 3] = writeScratch.pan;
  f32[FLOAT_BASE + 4] = writeScratch.windStrength;
  f32[FLOAT_BASE + 5] = writeScratch.gustStrength;
  f32[FLOAT_BASE + 6] = writeScratch.mono ? 1 : 0;

  // Single atomic release: when `prevEven === -2` (seq currently `-1`), add `3` to land on `2`
  // directly without ever exposing `seq === 0` to concurrent readers.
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
export function readChimeParams(views: ChimeViews, out: ChimeParams, maxTries = 32): boolean {
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;

  for (let i = 0; i < maxTries; i++) {
    const before = shared ? Atomics.load(i32, SEQ_INDEX) : (i32[SEQ_INDEX] ?? 0);
    if (before === 0 || (before & 1) !== 0) continue;

    const rawSeed = (i32[SEED_INDEX] ?? 1) >>> 0;
    const scaleId = f32[FLOAT_BASE + 0] ?? 0;
    const materialId = f32[FLOAT_BASE + 1] ?? 0;
    const gain = f32[FLOAT_BASE + 2] ?? 0;
    const pan = f32[FLOAT_BASE + 3] ?? 0;
    const windStrength = f32[FLOAT_BASE + 4] ?? 0;
    const gustStrength = f32[FLOAT_BASE + 5] ?? 0;
    const mono = (f32[FLOAT_BASE + 6] ?? 0) >= 0.5;

    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.seed = rawSeed === 0 ? 1 : rawSeed;
    out.scaleId = scaleId;
    out.materialId = materialId;
    out.gain = gain;
    out.pan = pan;
    out.windStrength = windStrength;
    out.gustStrength = gustStrength;
    out.mono = mono;
    return true;
  }

  return false;
}
