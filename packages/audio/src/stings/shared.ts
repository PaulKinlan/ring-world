// Lock-free seqlock parameter transport for `StingPlayer` / `StingVoice` (`#1263`, Rank #6 SAB migration).
// Uses signed int32 wraparound, exact uint32 seed slot, and ARM64 release-acquire Atomics.
import { SEQ_INDEX } from '@arcward/core';
import {
  emptyStingParams,
  ringPaletteFromSeed,
  type StingParams,
  sanitizeStingParams,
} from './types.ts';

const SEED_INDEX = 1;
const FLOAT_BASE = 2;
const MIN_STING_F32_LEN = FLOAT_BASE + 3;
const MAX_SEQLOCK_TRIES = 1024;

/** Cache-line aligned byte size (>= 20) holding seqlock, uint32 seed, and 3 `StingParams` float32 slots. */
export const STING_SNAPSHOT_BYTES = 64;

export interface StingViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

export interface StingSharedState extends StingParams {
  seed: number;
}

export function emptyStingSharedState(): StingSharedState {
  return {
    ...emptyStingParams(),
    seed: ringPaletteFromSeed(0x9e37_79b9).seed,
  };
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createStingBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: StingViews;
} {
  let shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  let buffer: ArrayBufferLike;
  if (shared) {
    try {
      buffer = new SharedArrayBuffer(STING_SNAPSHOT_BYTES);
    } catch {
      shared = false;
      buffer = new ArrayBuffer(STING_SNAPSHOT_BYTES);
    }
  } else {
    buffer = new ArrayBuffer(STING_SNAPSHOT_BYTES);
  }
  return { shared, buffer, views: stingViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function stingViews(buffer: ArrayBufferLike): StingViews {
  if (!buffer || typeof buffer.byteLength !== 'number') {
    throw new RangeError(`Sting buffer too small: invalid buffer < ${STING_SNAPSHOT_BYTES}`);
  }
  if (buffer.byteLength < STING_SNAPSHOT_BYTES || (buffer.byteLength & 3) !== 0) {
    throw new RangeError(
      `Sting buffer invalid size: ${buffer.byteLength} (requires >= ${STING_SNAPSHOT_BYTES} and 4-byte aligned)`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: StingViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads the raw seqlock word for distinguishing virgin `seq === 0` from torn contention. */
export function readStingSeq(views: StingViews): number {
  if (!views?.i32 || views.i32.length <= SEQ_INDEX) return 0;
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: StingParams = emptyStingParams();

/** Publishes sanitized `params` and `seed` into `views` under an even/odd seqlock fence. */
export function writeStingParams(
  views: StingViews,
  params: Readonly<StingParams>,
  seed: bigint | number = 0x9e37_79b9,
): void {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEED_INDEX ||
    views.f32.length < MIN_STING_F32_LEN
  ) {
    return;
  }
  const base = emptyStingParams();
  sanitizeStingParams(params, base);
  writeScratch.uiGain = base.uiGain;
  writeScratch.musicGain = base.musicGain;
  writeScratch.mono = base.mono;
  const safeSeed = ringPaletteFromSeed(seed).seed;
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

  i32[SEED_INDEX] = safeSeed | 0;
  f32[FLOAT_BASE + 0] = writeScratch.uiGain;
  f32[FLOAT_BASE + 1] = writeScratch.musicGain;
  f32[FLOAT_BASE + 2] = writeScratch.mono ? 1 : 0;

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
export function readStingParams(views: StingViews, out: StingSharedState, maxTries = 32): boolean {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEED_INDEX ||
    views.f32.length < MIN_STING_F32_LEN ||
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

    const rawSeed = (i32[SEED_INDEX] ?? 1) >>> 0;
    const uiGain = f32[FLOAT_BASE + 0] ?? 0.7;
    const musicGain = f32[FLOAT_BASE + 1] ?? 0.65;
    const mono = (f32[FLOAT_BASE + 2] ?? 0) >= 0.5;

    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.seed = rawSeed === 0 ? 1 : rawSeed;
    out.uiGain = uiGain;
    out.musicGain = musicGain;
    out.mono = mono;
    sanitizeStingParams(out, out);
    return true;
  }
  return false;
}
