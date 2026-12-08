// dlog: deterministic natural logarithm.
//
// Ported from FreeBSD msun / fdlibm (e_log.c), the algorithm V8 uses for Math.log.
// Original notice: Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved.
// Developed at SunSoft, a Sun Microsystems, Inc. business. Permission to use, copy,
// modify, and distribute this software is freely granted, provided that this notice is
// preserved.
//
// x = 2^k * (1 + f) with sqrt(2)/2 < 1 + f < sqrt(2), then log(1 + f) = f - s*(f - R)
// where s = f/(2 + f) and R is a degree-14 polynomial in s (Remez, error below 2^-58.45).

import { highWord, POW2 } from './bits.ts';

const LN2_HI = 0.6931471803691238; // 0x3FE62E42_FEE00000
const LN2_LO = 1.9082149292705877e-10; // 0x3DEA39EF_35793C76
const TWO54 = 18014398509481984; // 0x43500000_00000000
const LG1 = 0.6666666666666735; // 0x3FE55555_55555593
const LG2 = 0.3999999999940942; // 0x3FD99999_9997FA04
const LG3 = 0.2857142874366239; // 0x3FD24924_94229359
const LG4 = 0.22222198432149784; // 0x3FCC71C5_1D8E78AF
const LG5 = 0.1818357216161805; // 0x3FC74664_96CB03DE
const LG6 = 0.15313837699209373; // 0x3FC39A09_D078C69F
const LG7 = 0.14798198605116586; // 0x3FC2F112_DF3E5244
const THIRD = 0.3333333333333333; // 0x3FD55555_55555555

/** Deterministic natural logarithm. Error < 1 ulp. */
export function dlog(xIn: number): number {
  let x = xIn;
  let hx = highWord(x);
  let k = 0;
  if (hx < 0x00100000) {
    // x < 2^-1022: zero, negative, subnormal (or NaN with the sign bit set)
    if (x === 0) return Number.NEGATIVE_INFINITY;
    if (!(x > 0)) return Number.NaN;
    k -= 54;
    x *= TWO54; // scale up a subnormal
    hx = highWord(x);
  }
  if (hx >= 0x7ff00000) return x + x; // infinity or NaN
  let e = (hx >> 20) - 1023; // exponent of x
  hx &= 0x000fffff;
  const i = (hx + 0x95f64) & 0x100000;
  e += i >> 20;
  x *= POW2[1074 - e] as number; // normalise x or x/2 into [sqrt(2)/2, sqrt(2)), exactly
  k += e;
  const f = x - 1;
  if ((0x000fffff & (2 + hx)) < 3) {
    // -2^-20 <= f < 2^-20
    if (f === 0) {
      if (k === 0) return 0;
      return k * LN2_HI + k * LN2_LO;
    }
    const R = f * f * (0.5 - THIRD * f);
    if (k === 0) return f - R;
    return k * LN2_HI - (R - k * LN2_LO - f);
  }
  const s = f / (2 + f);
  const z = s * s;
  let ii = hx - 0x6147a;
  const w = z * z;
  const j = 0x6b851 - hx;
  const t1 = w * (LG2 + w * (LG4 + w * LG6));
  const t2 = z * (LG1 + w * (LG3 + w * (LG5 + w * LG7)));
  ii |= j;
  const R = t2 + t1;
  if (ii > 0) {
    const hfsq = 0.5 * f * f;
    if (k === 0) return f - (hfsq - s * (hfsq + R));
    return k * LN2_HI - (hfsq - (s * (hfsq + R) + k * LN2_LO) - f);
  }
  if (k === 0) return f - s * (f - R);
  return k * LN2_HI - (s * (f - R) - k * LN2_LO - f);
}
