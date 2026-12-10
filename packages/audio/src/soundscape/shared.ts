// Lock-free seqlock parameter transport for `SoundscapeVoice`, using signed int32 wraparound
// and ARM64 release-acquire Atomics (`Atomics.add` / `Atomics.or`) matching `ambience/shared.ts`.
import { SEQ_INDEX } from '@arcward/core';
import {
  emptySoundscapeParams,
  type SoundscapeParams,
  sanitizeSoundscapeParams,
} from './params.ts';

const FLOAT_BASE = 2;
const MIN_SOUNDSCAPE_F32_LEN = FLOAT_BASE + 27;
const MAX_SEQLOCK_TRIES = 1024;

/** Cache-line aligned byte size (>= 116) holding seqlock + 27 `SoundscapeParams` float32 slots. */
export const SOUNDSCAPE_SNAPSHOT_BYTES = 128;

/** Typed views over a `SoundscapeParams` shared snapshot buffer. */
export interface SoundscapeViews {
  readonly buffer: ArrayBufferLike;
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

/** Allocates a cross-origin-isolated `SharedArrayBuffer` when available, else an `ArrayBuffer`. */
export function createSoundscapeBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: SoundscapeViews;
} {
  let shared =
    typeof SharedArrayBuffer !== 'undefined' &&
    (typeof crossOriginIsolated === 'undefined' || crossOriginIsolated);
  let buffer: ArrayBufferLike;
  if (shared) {
    try {
      buffer = new SharedArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES);
    } catch {
      shared = false;
      buffer = new ArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES);
    }
  } else {
    buffer = new ArrayBuffer(SOUNDSCAPE_SNAPSHOT_BYTES);
  }
  return { shared, buffer, views: soundscapeViews(buffer) };
}

/** Creates reusable typed-array views over `buffer` once during setup. */
export function soundscapeViews(buffer: ArrayBufferLike): SoundscapeViews {
  if (!buffer || typeof buffer.byteLength !== 'number') {
    throw new RangeError(
      `Soundscape buffer too small: invalid buffer < ${SOUNDSCAPE_SNAPSHOT_BYTES}`,
    );
  }
  if (buffer.byteLength < SOUNDSCAPE_SNAPSHOT_BYTES) {
    throw new RangeError(
      `Soundscape buffer too small: ${buffer.byteLength} < ${SOUNDSCAPE_SNAPSHOT_BYTES}`,
    );
  }
  return {
    buffer,
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

function isSharedViews(views: SoundscapeViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.buffer instanceof SharedArrayBuffer;
}

/** Reads the raw seqlock word for distinguishing virgin `seq === 0` from torn contention. */
export function readSoundscapeSeq(views: SoundscapeViews): number {
  if (!views?.i32 || views.i32.length <= SEQ_INDEX) return 0;
  return isSharedViews(views) ? Atomics.load(views.i32, SEQ_INDEX) : (views.i32[SEQ_INDEX] ?? 0);
}

const writeScratch: SoundscapeParams = emptySoundscapeParams();

/** Publishes sanitized `params` into `views` under an even/odd seqlock fence. */
export function writeSoundscapeParams(
  views: SoundscapeViews,
  params: Readonly<SoundscapeParams>,
): void {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_SOUNDSCAPE_F32_LEN
  ) {
    return;
  }
  sanitizeSoundscapeParams(params, writeScratch);
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;

  if (shared) {
    Atomics.add(i32, SEQ_INDEX, 1);
  } else {
    i32[SEQ_INDEX] = ((i32[SEQ_INDEX] ?? 0) + 1) | 0;
  }

  f32[FLOAT_BASE + 0] = writeScratch.shelter;
  f32[FLOAT_BASE + 1] = writeScratch.waterProximity;
  f32[FLOAT_BASE + 2] = writeScratch.waterFlow;
  f32[FLOAT_BASE + 3] = writeScratch.waterPan;
  f32[FLOAT_BASE + 4] = writeScratch.airDensity;
  f32[FLOAT_BASE + 5] = writeScratch.airThicknessM;
  f32[FLOAT_BASE + 6] = writeScratch.submerged;
  f32[FLOAT_BASE + 7] = writeScratch.windGain;
  f32[FLOAT_BASE + 8] = writeScratch.waterGain;
  f32[FLOAT_BASE + 9] = writeScratch.mono ? 1 : 0;
  f32[FLOAT_BASE + 10] = writeScratch.rimProximity;
  f32[FLOAT_BASE + 11] = writeScratch.rimPan;
  f32[FLOAT_BASE + 12] = writeScratch.highAltitude;
  f32[FLOAT_BASE + 13] = writeScratch.enclosure;
  f32[FLOAT_BASE + 14] = writeScratch.caveDepth;
  f32[FLOAT_BASE + 15] = writeScratch.dripActivity;
  f32[FLOAT_BASE + 16] = writeScratch.daylight;
  f32[FLOAT_BASE + 17] = writeScratch.rimGain;
  f32[FLOAT_BASE + 18] = writeScratch.caveGain;
  f32[FLOAT_BASE + 19] = writeScratch.foliageRustle;
  f32[FLOAT_BASE + 20] = writeScratch.biomeChorus;
  f32[FLOAT_BASE + 21] = writeScratch.waterfallProximity;
  f32[FLOAT_BASE + 22] = writeScratch.waterfallPan;
  f32[FLOAT_BASE + 23] = writeScratch.cliffEcho;
  f32[FLOAT_BASE + 24] = writeScratch.craftAirspeed;
  f32[FLOAT_BASE + 25] = writeScratch.biomeGain;
  f32[FLOAT_BASE + 26] = writeScratch.hallResonance;

  if (shared) {
    const prevOdd = Atomics.add(i32, SEQ_INDEX, 1);
    if (prevOdd === -1) Atomics.add(i32, SEQ_INDEX, 2);
  } else {
    const nextEven = ((i32[SEQ_INDEX] ?? 0) + 1) | 0;
    i32[SEQ_INDEX] = nextEven === 0 ? 2 : nextEven;
  }
}

/**
 * Allocation-free seqlock read into `out`. Leaves `out` untouched and returns `false`
 * when uncommitted (`seq === 0`) or contended beyond `maxTries`.
 */
export function readSoundscapeParams(
  views: SoundscapeViews,
  out: SoundscapeParams,
  maxTries = 32,
): boolean {
  if (
    !views?.i32 ||
    !views.f32 ||
    views.i32.length <= SEQ_INDEX ||
    views.f32.length < MIN_SOUNDSCAPE_F32_LEN ||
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

    const shelter = f32[FLOAT_BASE + 0] ?? 0;
    const waterProximity = f32[FLOAT_BASE + 1] ?? 0;
    const waterFlow = f32[FLOAT_BASE + 2] ?? 0.2;
    const waterPan = f32[FLOAT_BASE + 3] ?? 0;
    const airDensity = f32[FLOAT_BASE + 4] ?? 1;
    const airThicknessM = f32[FLOAT_BASE + 5] ?? 30_000;
    const submerged = f32[FLOAT_BASE + 6] ?? 0;
    const windGain = f32[FLOAT_BASE + 7] ?? 1;
    const waterGain = f32[FLOAT_BASE + 8] ?? 1;
    const mono = (f32[FLOAT_BASE + 9] ?? 0) >= 0.5;
    const rimProximity = f32[FLOAT_BASE + 10] ?? 0;
    const rimPan = f32[FLOAT_BASE + 11] ?? 0;
    const highAltitude = f32[FLOAT_BASE + 12] ?? 0;
    const enclosure = f32[FLOAT_BASE + 13] ?? 0;
    const caveDepth = f32[FLOAT_BASE + 14] ?? 0;
    const dripActivity = f32[FLOAT_BASE + 15] ?? 0;
    const daylight = f32[FLOAT_BASE + 16] ?? 1;
    const rimGain = f32[FLOAT_BASE + 17] ?? 1;
    const caveGain = f32[FLOAT_BASE + 18] ?? 1;
    const foliageRustle = f32[FLOAT_BASE + 19] ?? 0;
    const biomeChorus = f32[FLOAT_BASE + 20] ?? 0;
    const waterfallProximity = f32[FLOAT_BASE + 21] ?? 0;
    const waterfallPan = f32[FLOAT_BASE + 22] ?? 0;
    const cliffEcho = f32[FLOAT_BASE + 23] ?? 0;
    const craftAirspeed = f32[FLOAT_BASE + 24] ?? 0;
    const biomeGain = f32[FLOAT_BASE + 25] ?? 1;
    const hallResonance = f32[FLOAT_BASE + 26] ?? 0;

    // Release-acquire RMW prevents preceding f32 loads from reordering past the closing check.
    const after = shared ? Atomics.or(i32, SEQ_INDEX, 0) : (i32[SEQ_INDEX] ?? 0);
    if (after !== before) continue;

    out.shelter = shelter;
    out.waterProximity = waterProximity;
    out.waterFlow = waterFlow;
    out.waterPan = waterPan;
    out.airDensity = airDensity;
    out.airThicknessM = airThicknessM;
    out.submerged = submerged;
    out.windGain = windGain;
    out.waterGain = waterGain;
    out.mono = mono;
    out.rimProximity = rimProximity;
    out.rimPan = rimPan;
    out.highAltitude = highAltitude;
    out.enclosure = enclosure;
    out.caveDepth = caveDepth;
    out.dripActivity = dripActivity;
    out.daylight = daylight;
    out.rimGain = rimGain;
    out.caveGain = caveGain;
    out.foliageRustle = foliageRustle;
    out.biomeChorus = biomeChorus;
    out.waterfallProximity = waterfallProximity;
    out.waterfallPan = waterfallPan;
    out.cliffEcho = cliffEcho;
    out.craftAirspeed = craftAirspeed;
    out.biomeGain = biomeGain;
    out.hallResonance = hallResonance;
    sanitizeSoundscapeParams(out, out);
    return true;
  }
  return false;
}
