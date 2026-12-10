// Reading and writing the two 32-bit halves of a float64. Reinterpreting bits is exact,
// so everything built on these helpers is as deterministic as `+ - * /`.

const F64 = new Float64Array(1);
const I32 = new Int32Array(F64.buffer);
// Every engine we ship on is little-endian, but check once rather than assume.
const LITTLE = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const HI = LITTLE ? 1 : 0;
const LO = LITTLE ? 0 : 1;

/** High 32 bits (sign, exponent, top 20 significand bits) as a signed int32. */
export function highWord(x: number): number {
  F64[0] = x;
  return I32[HI] as number;
}

/** Low 32 bits of the significand as a signed int32. */
export function lowWord(x: number): number {
  F64[0] = x;
  return I32[LO] as number;
}

/** The float64 whose high and low words are `hi` and `lo`. */
export function fromWords(hi: number, lo: number): number {
  I32[HI] = hi;
  I32[LO] = lo;
  return F64[0] as number;
}

/** `x` with its low word replaced (fdlibm's SET_LOW_WORD). */
export function setLowWord(x: number, lo: number): number {
  F64[0] = x;
  I32[LO] = lo;
  return F64[0] as number;
}

/** `x` with its high word replaced (fdlibm's SET_HIGH_WORD). */
export function setHighWord(x: number, hi: number): number {
  F64[0] = x;
  I32[HI] = hi;
  return F64[0] as number;
}

/** POW2[k + 1074] = 2^k exactly, for k in [-1074, 1023]. A load is much faster than building it from bits. */
export const POW2 = new Float64Array(2098);
{
  let p = 1;
  for (let k = 0; k <= 1023; k++, p *= 2) POW2[k + 1074] = p;
  p = 0.5;
  for (let k = -1; k >= -1074; k--, p *= 0.5) POW2[k + 1074] = p;
}

const TWO1023 = fromWords(0x7fe00000, 0); // 2^1023
const TWOM1022 = fromWords(0x00100000, 0); // 2^-1022
const TWO53 = 9007199254740992; // 2^53

/**
 * `y * 2^n`, rounded once (musl `scalbn`). Exact unless the result is subnormal, where
 * the scaling is split so that only the last multiplication rounds.
 */
export function scalbn(y: number, n: number): number {
  if (n >= -1022 && n <= 1023 && (n | 0) === n) return y * (POW2[n + 1074] as number); // one rounding
  if (Number.isNaN(n)) return Number.NaN;
  if (Number.isFinite(n)) {
    n = Math.trunc(n);
    if (n >= -1022 && n <= 1023) return y * (POW2[n + 1074] as number);
  }
  if (n > 1023) {
    y *= TWO1023;
    n -= 1023;
    if (n > 1023) {
      y *= TWO1023;
      n -= 1023;
      if (n > 1023) n = 1023;
    }
  } else if (n < -1022) {
    y *= TWOM1022 * TWO53;
    n += 1022 - 53;
    if (n < -1022) {
      y *= TWOM1022 * TWO53;
      n += 1022 - 53;
      if (n < -1022) n = -1022;
    }
  }
  return y * fromWords((0x3ff + n) << 20, 0);
}
