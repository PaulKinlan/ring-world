// Lock-free seqlock parameter transport for `FaunaVoice` (`#1309`, Rank #6 SAB migration).
// Uses signed int32 wraparound and ARM64 release-acquire Atomics (`Atomics.add` / `Atomics.or`)
// with zero allocations on the AudioWorklet read path.
import { SEQ_INDEX } from '@arcward/core';
import { emptyFaunaAudioParams, type FaunaAudioParams, sanitizeFaunaAudioParams } from './types.ts';

const FLOAT_BASE = 2;
const MIN_FAUNA_F32_LEN = FLOAT_BASE + 17;
const MAX_SEQLOCK_TRIES = 1024;

/** Cache-line aligned byte size (>= 76) holding seqlock + 17 `FaunaAudioParams` float32 slots. */
export const FAUNA_SNAPSHOT_BYTES = 128;

export interface FaunaViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createFaunaBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: FaunaViews;
} {
  let shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  let buffer: ArrayBufferLike;
  if (shared) {
    try {
      buffer = new SharedArrayBuffer(FAUNA_SNAPSHOT_BYTES);
    } catch {
      shared = false;
      buffer = new ArrayBuffer(FAUNA_SNAPSHOT_BYTES);
    }
  } else {
    buffer = new ArrayBuffer(FAUNA_SNAPSHOT_BYTES);
  }
  return { shared, buffer, views: faunaViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function faunaViews(buffer: ArrayBufferLike): FaunaViews {
  if (!buffer || typeof buffer.byteLength !== 'number') {
    throw new RangeError(`Fauna buffer too small: invalid buffer < ${FAUNA_SNAPSHOT_BYTES}`);
  }
  if (buffer.byteLength < FAUNA_SNAPSHOT_BYTES || (buffer.byteLength & 3) !== 0) {
    throw new RangeError(
      `Fauna buffer invalid size: ${buffer.byteLength} (requires >= ${FAUNA_SNAPSHOT_BYTES} and 4-byte aligned)`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: FaunaViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads the raw seqlock word for distinguishing virgin `seq === 0` from torn contention. */
export function readFaunaSeq(views: FaunaViews): number {
  if (!views?.i32 || views.i32.length <= SEQ_INDEX) return 0;
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: FaunaAudioParams = emptyFaunaAudioParams();

/** Publishes sanitized `params` into `views` under an even/odd seqlock fence. */
export function writeFaunaParams(views: FaunaViews, params: Readonly<FaunaAudioParams>): void {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_FAUNA_F32_LEN
  ) {
    return;
  }
  sanitizeFaunaAudioParams(params, writeScratch);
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

  f32[FLOAT_BASE + 0] = writeScratch.faunaDensity;
  f32[FLOAT_BASE + 1] = writeScratch.ecologyHealth;
  f32[FLOAT_BASE + 2] = writeScratch.birdActivity;
  f32[FLOAT_BASE + 3] = writeScratch.insectActivity;
  f32[FLOAT_BASE + 4] = writeScratch.gliderActivity;
  f32[FLOAT_BASE + 5] = writeScratch.gliderPan;
  f32[FLOAT_BASE + 6] = writeScratch.herdProximity;
  f32[FLOAT_BASE + 7] = writeScratch.herdPan;
  f32[FLOAT_BASE + 8] = writeScratch.daylight;
  f32[FLOAT_BASE + 9] = writeScratch.dawnDuskFactor;
  f32[FLOAT_BASE + 10] = writeScratch.shelter;
  f32[FLOAT_BASE + 11] = writeScratch.submerged;
  f32[FLOAT_BASE + 12] = writeScratch.airDensity;
  f32[FLOAT_BASE + 13] = writeScratch.airThicknessM;
  f32[FLOAT_BASE + 14] = writeScratch.heightM;
  f32[FLOAT_BASE + 15] = writeScratch.faunaGain;
  f32[FLOAT_BASE + 16] = writeScratch.mono ? 1 : 0;

  // Single atomic release: when `prevEven === -2` (seq currently `-1`), add `3` so we land on `2`
  // directly without exposing virgin `seq === 0`.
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
export function readFaunaParams(views: FaunaViews, out: FaunaAudioParams, maxTries = 32): boolean {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_FAUNA_F32_LEN ||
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

    const faunaDensity = f32[FLOAT_BASE + 0] ?? 0;
    const ecologyHealth = f32[FLOAT_BASE + 1] ?? 0.65;
    const birdActivity = f32[FLOAT_BASE + 2] ?? 0;
    const insectActivity = f32[FLOAT_BASE + 3] ?? 0;
    const gliderActivity = f32[FLOAT_BASE + 4] ?? 0;
    const gliderPan = f32[FLOAT_BASE + 5] ?? 0;
    const herdProximity = f32[FLOAT_BASE + 6] ?? 0;
    const herdPan = f32[FLOAT_BASE + 7] ?? 0;
    const daylight = f32[FLOAT_BASE + 8] ?? 0.75;
    const dawnDuskFactor = f32[FLOAT_BASE + 9] ?? 0;
    const shelter = f32[FLOAT_BASE + 10] ?? 0;
    const submerged = f32[FLOAT_BASE + 11] ?? 0;
    const airDensity = f32[FLOAT_BASE + 12] ?? 1;
    const airThicknessM = f32[FLOAT_BASE + 13] ?? 30_000;
    const heightM = f32[FLOAT_BASE + 14] ?? 0;
    const faunaGain = f32[FLOAT_BASE + 15] ?? 1;
    const mono = (f32[FLOAT_BASE + 16] ?? 0) >= 0.5;

    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.faunaDensity = faunaDensity;
    out.ecologyHealth = ecologyHealth;
    out.birdActivity = birdActivity;
    out.insectActivity = insectActivity;
    out.gliderActivity = gliderActivity;
    out.gliderPan = gliderPan;
    out.herdProximity = herdProximity;
    out.herdPan = herdPan;
    out.daylight = daylight;
    out.dawnDuskFactor = dawnDuskFactor;
    out.shelter = shelter;
    out.submerged = submerged;
    out.airDensity = airDensity;
    out.airThicknessM = airThicknessM;
    out.heightM = heightM;
    out.faunaGain = faunaGain;
    out.mono = mono;
    sanitizeFaunaAudioParams(out, out);
    return true;
  }
  return false;
}
