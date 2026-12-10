// Lock-free seqlock parameter transport for `WeatherVoice` (`#1189`, Rank #6 SAB migration).
// Uses signed int32 wraparound and ARM64 release-acquire Atomics (`Atomics.add` / `Atomics.or`)
// with zero allocations on the AudioWorklet read path.
import { SEQ_INDEX } from '@arcward/core';
import { emptyWeatherParams, sanitizeWeatherParams, type WeatherParams } from './types.ts';

const FLOAT_BASE = 2;
const MIN_WEATHER_F32_LEN = FLOAT_BASE + 9;
const MAX_SEQLOCK_TRIES = 1024;

/** Cache-line aligned byte size (>= 44) holding seqlock + 9 `WeatherParams` float32 slots. */
export const WEATHER_SNAPSHOT_BYTES = 64;

export interface WeatherViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createWeatherBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: WeatherViews;
} {
  let shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  let buffer: ArrayBufferLike;
  if (shared) {
    try {
      buffer = new SharedArrayBuffer(WEATHER_SNAPSHOT_BYTES);
    } catch {
      shared = false;
      buffer = new ArrayBuffer(WEATHER_SNAPSHOT_BYTES);
    }
  } else {
    buffer = new ArrayBuffer(WEATHER_SNAPSHOT_BYTES);
  }
  return { shared, buffer, views: weatherViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function weatherViews(buffer: ArrayBufferLike): WeatherViews {
  if (!buffer || typeof buffer.byteLength !== 'number') {
    throw new RangeError(`Weather buffer too small: invalid buffer < ${WEATHER_SNAPSHOT_BYTES}`);
  }
  if (buffer.byteLength < WEATHER_SNAPSHOT_BYTES || (buffer.byteLength & 3) !== 0) {
    throw new RangeError(
      `Weather buffer invalid size: ${buffer.byteLength} (requires >= ${WEATHER_SNAPSHOT_BYTES} and 4-byte aligned)`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: WeatherViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads the raw seqlock word for distinguishing virgin `seq === 0` from torn contention. */
export function readWeatherSeq(views: WeatherViews): number {
  if (!views?.i32 || views.i32.length <= SEQ_INDEX) return 0;
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: WeatherParams = emptyWeatherParams();

/** Publishes sanitized `params` into `views` under an even/odd seqlock fence. */
export function writeWeatherParams(views: WeatherViews, params: Readonly<WeatherParams>): void {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_WEATHER_F32_LEN
  ) {
    return;
  }
  sanitizeWeatherParams(params, writeScratch);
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

  f32[FLOAT_BASE + 0] = writeScratch.rainIntensity;
  f32[FLOAT_BASE + 1] = writeScratch.shelter;
  f32[FLOAT_BASE + 2] = writeScratch.submerged;
  f32[FLOAT_BASE + 3] = writeScratch.airDensity;
  f32[FLOAT_BASE + 4] = writeScratch.airThicknessM;
  f32[FLOAT_BASE + 5] = writeScratch.heightM;
  f32[FLOAT_BASE + 6] = writeScratch.rainGain;
  f32[FLOAT_BASE + 7] = writeScratch.thunderGain;
  f32[FLOAT_BASE + 8] = writeScratch.mono ? 1 : 0;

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
export function readWeatherParams(views: WeatherViews, out: WeatherParams, maxTries = 32): boolean {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_WEATHER_F32_LEN ||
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

    const rainIntensity = f32[FLOAT_BASE + 0] ?? 0;
    const shelter = f32[FLOAT_BASE + 1] ?? 0;
    const submerged = f32[FLOAT_BASE + 2] ?? 0;
    const airDensity = f32[FLOAT_BASE + 3] ?? 1;
    const airThicknessM = f32[FLOAT_BASE + 4] ?? 30_000;
    const heightM = f32[FLOAT_BASE + 5] ?? 0;
    const rainGain = f32[FLOAT_BASE + 6] ?? 1;
    const thunderGain = f32[FLOAT_BASE + 7] ?? 1;
    const mono = (f32[FLOAT_BASE + 8] ?? 0) >= 0.5;

    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.rainIntensity = rainIntensity;
    out.shelter = shelter;
    out.submerged = submerged;
    out.airDensity = airDensity;
    out.airThicknessM = airThicknessM;
    out.heightM = heightM;
    out.rainGain = rainGain;
    out.thunderGain = thunderGain;
    out.mono = mono;
    sanitizeWeatherParams(out, out);
    return true;
  }
  return false;
}
