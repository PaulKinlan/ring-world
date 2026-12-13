// Shared DSP utilities, constants, limiters, PRNG, TPT SVF helpers, and zero-alloc
// AudioWorklet mono-to-stereo scratch helpers for `@arcward/audio`.

const DENORMAL_FLOOR_F32 = 1e-20;

export function clamp(x: number, min: number, max: number): number {
  if (!Number.isFinite(x)) return min;
  return x < min ? min : x > max ? max : x;
}

export function clamp01(x: number): number {
  if (!Number.isFinite(x) || x <= 0) return 0;
  return x >= 1 ? 1 : x;
}

export function flushDenormal(x: number): number {
  if (!Number.isFinite(x)) return 0;
  return x > -DENORMAL_FLOOR_F32 && x < DENORMAL_FLOOR_F32 ? 0 : x;
}

export function onePoleAlpha(sampleRate: number, tauSeconds: number): number {
  if (!Number.isFinite(sampleRate) || sampleRate <= 0 || tauSeconds <= 0) return 1;
  return 1 - Math.exp(-1 / (sampleRate * tauSeconds));
}

/** Rational C1 soft-knee limiter bounding output strictly below `ceil`. */
export function softLimitKnee(x: number, knee = 0.72, ceil = 0.94): number {
  if (!Number.isFinite(x)) return 0;
  const ax = x < 0 ? -x : x;
  if (ax <= DENORMAL_FLOOR_F32) return 0;
  if (ax <= knee) return x;
  const headroom = ceil - knee;
  const excess = (ax - knee) / headroom;
  const limited = knee + (headroom * excess) / (1 + excess);
  return x < 0 ? -limited : limited;
}

export function nextXorshift32(state: number): number {
  let x = state | 0;
  if (x === 0) x = 1;
  x ^= x << 13;
  x ^= x >>> 17;
  x ^= x << 5;
  return (x === 0 ? 1 : x) >>> 0;
}

/** Writes exact `a1, a2, a3` Cytomic TPT SVF coefficients into `out[offset..offset+2]`. */
export function computeTptSvfCoeffs(
  cutoffHz: number,
  q: number,
  sampleRate: number,
): readonly [number, number, number] {
  const nyqSafe = Math.max(10, Math.min(cutoffHz, sampleRate * 0.45));
  const g = Math.tan((Math.PI * nyqSafe) / sampleRate);
  const k = 1 / Math.max(0.25, q);
  const a1 = 1 / (1 + g * (g + k));
  const a2 = g * a1;
  const a3 = g * a2;
  return [a1, a2, a3] as const;
}
