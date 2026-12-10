// Small helpers built from exactly specified operations only. Each one fixes its
// evaluation order, so the same inputs give the same bits everywhere.

/** Square root. Math.sqrt is correctly rounded by IEEE 754, so it is already deterministic. */
export const dsqrt: (x: number) => number = Math.sqrt;

/** x limited to [lo, hi]. NaN stays NaN. Expects lo <= hi. */
export function clamp(x: number, lo: number, hi: number): number {
  // biome-ignore lint/complexity/useMathMinMax: one compare each way, and NaN passes through
  return x < lo ? lo : x > hi ? hi : x;
}

/**
 * Linear interpolation from a (t = 0) to b (t = 1). Exact at both ends and monotonic in t,
 * so values shared across a tile seam match on both sides. If b - a overflows, a weighted
 * sum is used instead: still exact at both ends, but not guaranteed monotonic.
 */
export function lerp(a: number, b: number, t: number): number {
  const d = b - a;
  // b - a overflows for huge endpoints of opposite sign (or an input is not finite):
  // fall back to the weighted sum, still exact at both ends.
  if (d - d !== 0) return (1 - t) * a + t * b;
  return t < 0.5 ? a + d * t : b - d * (1 - t);
}

/** Hermite smoothstep: 0 below edge0, 1 above edge1, 3t^2 - 2t^3 between (as GLSL). */
export function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  // If edge1 - edge0 overflows f64 for huge finite endpoints of opposite sign,
  // halve all three inputs once (exact exponent shift) so the ratio stays finite.
  const t =
    span === Number.POSITIVE_INFINITY || span === Number.NEGATIVE_INFINITY
      ? clamp((x * 0.5 - edge0 * 0.5) / (edge1 * 0.5 - edge0 * 0.5), 0, 1)
      : clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

const ONE_MINUS_ULP = 0.9999999999999999; // 0x3FEFFFFF_FFFFFFFF largest double below 1

/** x - floor(x), in [0, 1). A tiny negative x gives the largest double below 1, never 1. */
export function fract(x: number): number {
  const r = x - Math.floor(x);
  return r < 1 ? r : r === 1 ? ONE_MINUS_ULP : r;
}

/**
 * a mod n with the sign of n (floored modulo), for wrapping coordinates such as position
 * along the ring. `%` is exact in IEEE 754; only the final correction can round, and a
 * result that would round up to n is returned as 0, which is the same point after wrapping.
 * -0 is returned as +0.
 */
export function floorMod(a: number, n: number): number {
  let r = a % n;
  if (r !== 0 && r < 0 !== n < 0) {
    r += n;
    if (r === n) return 0;
  }
  return r + 0;
}
