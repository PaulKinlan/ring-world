// dsin, dcos, dtan: deterministic sine, cosine and tangent.
//
// Ported from FreeBSD msun / fdlibm (s_sin.c, s_cos.c, s_tan.c, k_sin.c, k_cos.c,
// k_tan.c), the same algorithms V8 uses for Math.sin and friends. Original notice:
// Copyright (C) 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunSoft,
// a Sun Microsystems, Inc. business. Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice is preserved.
//
// Error < 1 ulp for every finite argument. Only + - * /, integer operations and bit
// reinterpretation are used, and the evaluation order is fixed, so results are
// bit-identical on every IEEE 754 engine.

import { highWord, setLowWord } from './bits.ts';
import { REM, rempio2 } from './rempio2.ts';

// sin(x) ~ x + S1*x^3 + ... + S6*x^13 on [-pi/4, pi/4]
const S1 = -0.16666666666666632; // 0xBFC55555_55555549
const S2 = 0.00833333333332249; // 0x3F811111_1110F8A6
const S3 = -0.0001984126982985795; // 0xBF2A01A0_19C161D5
const S4 = 0.0000027557313707070068; // 0x3EC71DE3_57B1FE7D
const S5 = -2.5050760253406863e-8; // 0xBE5AE5E6_8A2B9CEB
const S6 = 1.58969099521155e-10; // 0x3DE5D93A_5ACFD57C

// cos(x) ~ 1 - x^2/2 + C1*x^4 + ... + C6*x^14 on [-pi/4, pi/4]
const C1 = 0.0416666666666666; // 0x3FA55555_5555554C
const C2 = -0.001388888888887411; // 0xBF56C16C_16C15177
const C3 = 0.00002480158728947673; // 0x3EFA01A0_19CB1590
const C4 = -2.7557314351390663e-7; // 0xBE927E4F_809C52AD
const C5 = 2.087572321298175e-9; // 0x3E21EE9E_BDB4B1C4
const C6 = -1.1359647557788195e-11; // 0xBDA8FAE9_BE8838D4

// tan(x) ~ x + T0*x^3 + ... + T12*x^27 on [-0.67434, 0.67434]
const T0 = 0.3333333333333341; // 0x3FD55555_55555563
const T1 = 0.13333333333320124; // 0x3FC11111_1110FE7A
const T2 = 0.05396825397622605; // 0x3FABA1BA_1BB341FE
const T3 = 0.021869488294859542; // 0x3F9664F4_8406D637
const T4 = 0.0088632398235993; // 0x3F8226E3_E96E8493
const T5 = 0.0035920791075913124; // 0x3F6D6D22_C9560328
const T6 = 0.0014562094543252903; // 0x3F57DBC8_FEE08315
const T7 = 0.0005880412408202641; // 0x3F4344D8_F2F26501
const T8 = 0.0002464631348184699; // 0x3F3026F7_1A8D1068
const T9 = 0.00007817944429395571; // 0x3F147E88_A03792A6
const T10 = 0.00007140724913826082; // 0x3F12B80F_32F0A7E9
const T11 = -0.000018558637485527546; // 0xBEF375CB_DB605373
const T12 = 0.00002590730518636337; // 0x3EFB2A70_74BF7AD4
const PIO4 = 0.7853981633974483; // 0x3FE921FB_54442D18
const PIO4LO = 3.061616997868383e-17; // 0x3C81A626_33145C07

/** sin(x + y) for |x + y| <= pi/4, y the tail of x. */
function kernelSin(x: number, y: number, iy: boolean): number {
  const z = x * x;
  const w = z * z;
  const r = S2 + z * (S3 + z * S4) + z * w * (S5 + z * S6);
  const v = z * x;
  if (!iy) return x + v * (S1 + z * r);
  return x - (z * (0.5 * y - v * r) - y - v * S1);
}

/** cos(x + y) for |x + y| <= pi/4, y the tail of x. */
function kernelCos(x: number, y: number): number {
  const z = x * x;
  let w = z * z;
  const r = z * (C1 + z * (C2 + z * C3)) + w * w * (C4 + z * (C5 + z * C6));
  const hz = 0.5 * z;
  w = 1 - hz;
  return w + (1 - w - hz + (z * r - x * y));
}

/** tan(x + y) if k = 1, -1/tan(x + y) if k = -1, for |x + y| <= pi/4. */
function kernelTan(xIn: number, yIn: number, k: number): number {
  let x = xIn;
  let y = yIn;
  const hx = highWord(x);
  const big = (hx & 0x7fffffff) >= 0x3fe59428; // |x| >= 0.6744
  if (big) {
    if (x < 0) {
      x = -x;
      y = -y;
    }
    x = PIO4 - x + (PIO4LO - y);
    y = 0;
  }
  const z = x * x;
  let w = z * z;
  // Odd and even powers summed separately to shorten the dependency chain.
  let r = T1 + w * (T3 + w * (T5 + w * (T7 + w * (T9 + w * T11))));
  let v = z * (T2 + w * (T4 + w * (T6 + w * (T8 + w * (T10 + w * T12)))));
  let s = z * x;
  r = y + z * (s * (r + v) + y);
  r += T0 * s;
  w = x + r;
  if (big) {
    v = k;
    return (1 - ((hx >> 30) & 2)) * (v - 2 * (x - ((w * w) / (w + v) - r)));
  }
  if (k === 1) return w;
  // -1/(x + r), computed accurately
  const zz = setLowWord(w, 0);
  v = r - (zz - x);
  const a = -1 / w;
  const t = setLowWord(a, 0);
  s = 1 + t * zz;
  return t + a * (s + t * v);
}

/** Deterministic sine. Error < 1 ulp. */
export function dsin(x: number): number {
  const ix = highWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    // |x| ~<= pi/4
    if (ix < 0x3e500000) return x; // |x| < 2^-26
    return kernelSin(x, 0, false);
  }
  if (ix >= 0x7ff00000) return Number.NaN; // NaN or infinity
  const n = rempio2(x);
  const y0 = REM[0] as number;
  const y1 = REM[1] as number;
  switch (n & 3) {
    case 0:
      return kernelSin(y0, y1, true);
    case 1:
      return kernelCos(y0, y1);
    case 2:
      return -kernelSin(y0, y1, true);
    default:
      return -kernelCos(y0, y1);
  }
}

/** Deterministic cosine. Error < 1 ulp. */
export function dcos(x: number): number {
  const ix = highWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e46a09e) return 1; // |x| < 2^-27 * sqrt(2)
    return kernelCos(x, 0);
  }
  if (ix >= 0x7ff00000) return Number.NaN;
  const n = rempio2(x);
  const y0 = REM[0] as number;
  const y1 = REM[1] as number;
  switch (n & 3) {
    case 0:
      return kernelCos(y0, y1);
    case 1:
      return -kernelSin(y0, y1, true);
    case 2:
      return -kernelCos(y0, y1);
    default:
      return kernelSin(y0, y1, true);
  }
}

/** Deterministic tangent. Error < 1 ulp. */
export function dtan(x: number): number {
  const ix = highWord(x) & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    if (ix < 0x3e400000) return x; // |x| < 2^-27
    return kernelTan(x, 0, 1);
  }
  if (ix >= 0x7ff00000) return Number.NaN;
  const n = rempio2(x);
  return kernelTan(REM[0] as number, REM[1] as number, 1 - ((n & 1) << 1));
}
