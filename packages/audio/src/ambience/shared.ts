// Lock-free seqlock buffer carrying AmbienceParams from the main thread into the
// AudioWorklet with zero allocations on the reader side (docs/design/14-threads-and-workers.md).
import { SEQ_INDEX } from '@arcward/core';
import { createSnapshotBuffer } from '@arcward/transport';
import { type AmbienceParams, sanitizeAmbienceParams } from './params.ts';

/** Cache-line-padded byte size: 4-byte sequence counter + 4-byte pad + 10 float32 slots. */
export const AMBIENCE_SNAPSHOT_BYTES = 64;

const FLOAT_BASE = 2; // byte offset 8

export interface AmbienceViews {
  readonly i32: Int32Array;
  readonly f32: Float32Array;
}

export function ambienceViews(buffer: ArrayBufferLike): AmbienceViews {
  if (buffer.byteLength < AMBIENCE_SNAPSHOT_BYTES) {
    throw new RangeError(
      `ambience buffer must be at least ${AMBIENCE_SNAPSHOT_BYTES} bytes, got ${buffer.byteLength}`,
    );
  }
  return {
    i32: new Int32Array(buffer),
    f32: new Float32Array(buffer),
  };
}

export function createAmbienceBuffer(): {
  shared: boolean;
  buffer: ArrayBufferLike;
  views: AmbienceViews;
} {
  const { shared, buffer } = createSnapshotBuffer(AMBIENCE_SNAPSHOT_BYTES);
  return { shared, buffer, views: ambienceViews(buffer) };
}

function isSharedViews(views: AmbienceViews): boolean {
  return typeof SharedArrayBuffer !== 'undefined' && views.i32.buffer instanceof SharedArrayBuffer;
}

const writeScratch: AmbienceParams = {
  shelter: 0,
  waterProximity: 0,
  waterFlow: 0.2,
  waterPan: 0,
  airDensity: 1,
  airThicknessM: 30_000,
  submerged: 0,
  windGain: 1,
  waterGain: 1,
  mono: false,
};

/** Publishes sanitized `params` into `views` using an even/odd seqlock sequence number. */
export function writeAmbienceParams(views: AmbienceViews, params: Readonly<AmbienceParams>): void {
  sanitizeAmbienceParams(params, writeScratch);
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;
  const prev = shared ? Atomics.load(i32, SEQ_INDEX) : (i32[SEQ_INDEX] ?? 0);
  const odd = (prev + 1) | 1;
  if (shared) Atomics.store(i32, SEQ_INDEX, odd);
  else i32[SEQ_INDEX] = odd;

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

  const even = (odd + 1) >>> 0;
  if (shared) Atomics.store(i32, SEQ_INDEX, even);
  else i32[SEQ_INDEX] = even;
}

/**
 * Closure-free seqlock read into `out`. Returns `false` (leaving `out` unchanged) if no
 * snapshot has been committed yet (`seq === 0`) or a writer stayed active for `maxTries`.
 */
export function readAmbienceParams(
  views: AmbienceViews,
  out: AmbienceParams,
  maxTries = 32,
): boolean {
  const shared = isSharedViews(views);
  const i32 = views.i32;
  const f32 = views.f32;
  for (let i = 0; i < maxTries; i++) {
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
    const after = shared ? Atomics.load(i32, SEQ_INDEX) : (i32[SEQ_INDEX] ?? 0);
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
    sanitizeAmbienceParams(out, out);
    return true;
  }
  return false;
}
