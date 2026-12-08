// dexp: deterministic e^x.
//
// Ported from FreeBSD msun / fdlibm (e_exp.c), the algorithm V8 uses for Math.exp.
// Original notice: Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
// Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.
//
// x = k*ln2 + r with |r| <= 0.5*ln2, then e^r from a degree-5 rational form (Remez,
// error below 2^-59), then scaled by 2^k exactly.

import { highWord, scalbn } from './bits.ts';

const O_THRESHOLD = 709.782712893384; // 0x40862E42_FEFA39EF
const U_THRESHOLD = -745.1332191019411; // 0xC0874910_D52D3051
const LN2_HI = 0.6931471803691238; // 0x3FE62E42_FEE00000
const LN2_LO = 1.9082149292705877e-10; // 0x3DEA39EF_35793C76
// biome-ignore lint/suspicious/noApproximativeNumericConstant: written out with its bits like every coefficient
const INVLN2 = 1.4426950408889634; // 0x3FF71547_652B82FE
export const EXP_P1 = 0.16666666666666602; // 0x3FC55555_5555553E
export const EXP_P2 = -0.0027777777777015593; // 0xBF66C16C_16BEBD93
export const EXP_P3 = 0.00006613756321437934; // 0x3F11566A_AF25DE2C
export const EXP_P4 = -0.0000016533902205465252; // 0xBEBBBD41_C5D26BF1
export const EXP_P5 = 4.1381367970572385e-8; // 0x3E663769_72BEA4D0

/** Deterministic e^x. Error < 1 ulp. */
export function dexp(xIn: number): number {
  let x = xIn;
  const hx0 = highWord(x);
  const neg = hx0 < 0;
  const hx = hx0 & 0x7fffffff;
  if (hx >= 0x40862e42) {
    // |x| >= 709.78, NaN or infinity
    if (hx >= 0x7ff00000) {
      if (Number.isNaN(x)) return x;
      return neg ? 0 : x;
    }
    if (x > O_THRESHOLD) return Number.POSITIVE_INFINITY;
    if (x < U_THRESHOLD) return 0;
  }
  let hi = 0;
  let lo = 0;
  let k = 0;
  if (hx > 0x3fd62e42) {
    // |x| > 0.5 ln2
    if (hx < 0x3ff0a2b2) {
      // |x| < 1.5 ln2
      if (neg) {
        hi = x + LN2_HI;
        lo = -LN2_LO;
        k = -1;
      } else {
        hi = x - LN2_HI;
        lo = LN2_LO;
        k = 1;
      }
    } else {
      k = (INVLN2 * x + (neg ? -0.5 : 0.5)) | 0;
      hi = x - k * LN2_HI; // exact: LN2_HI has 32 trailing zero bits
      lo = k * LN2_LO;
    }
    x = hi - lo;
  } else if (hx < 0x3e300000) {
    return 1 + x; // |x| < 2^-28
  }
  const t = x * x;
  const c = x - t * (EXP_P1 + t * (EXP_P2 + t * (EXP_P3 + t * (EXP_P4 + t * EXP_P5))));
  if (k === 0) return 1 - ((x * c) / (c - 2) - x);
  const y = 1 - (lo - (x * c) / (2 - c) - hi);
  return scalbn(y, k);
}
