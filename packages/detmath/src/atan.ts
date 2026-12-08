// datan, datan2: deterministic arctangent.
//
// Ported from FreeBSD msun / fdlibm (s_atan.c, e_atan2.c). Original notice: Copyright (C)
// 1993 by Sun Microsystems, Inc. All rights reserved. Developed at SunSoft, a Sun
// Microsystems, Inc. business. Permission to use, copy, modify, and distribute this
// software is freely granted, provided that this notice is preserved.
//
// The argument is reduced to [0, 7/16] using atan(x) = atan(c) + atan((x - c)/(1 + x*c))
// for c in {0.5, 1, 1.5, inf}, then a degree-22 odd polynomial is evaluated.

import { highWord, lowWord } from './bits.ts';

// atan(0.5), atan(1), atan(1.5), atan(inf) as hi + lo
const ATANHI0 = 0.4636476090008061; // 0x3FDDAC67_0561BB4F
const ATANHI1 = 0.7853981633974483; // 0x3FE921FB_54442D18
const ATANHI2 = 0.982793723247329; // 0x3FEF730B_D281F69B
const ATANHI3 = 1.5707963267948966; // 0x3FF921FB_54442D18
const ATANLO0 = 2.2698777452961687e-17; // 0x3C7A2B7F_222F65E2
const ATANLO1 = 3.061616997868383e-17; // 0x3C81A626_33145C07
const ATANLO2 = 1.3903311031230998e-17; // 0x3C700788_7AF0CBBD
const ATANLO3 = 6.123233995736766e-17; // 0x3C91A626_33145C07

const AT0 = 0.3333333333333293; // 0x3FD55555_5555550D
const AT1 = -0.19999999999876483; // 0xBFC99999_9998EBC4
const AT2 = 0.14285714272503466; // 0x3FC24924_920083FF
const AT3 = -0.11111110405462356; // 0xBFBC71C6_FE231671
const AT4 = 0.09090887133436507; // 0x3FB745CD_C54C206E
const AT5 = -0.0769187620504483; // 0xBFB3B0F2_AF749A6D
const AT6 = 0.06661073137387531; // 0x3FB10D66_A0D03D51
const AT7 = -0.058335701337905735; // 0xBFADDE2D_52DEFD9A
const AT8 = 0.049768779946159324; // 0x3FA97B4B_24760DEB
const AT9 = -0.036531572744216916; // 0xBFA2B444_2C6A6C2F
const AT10 = 0.016285820115365782; // 0x3F90AD3A_E322DA11

// biome-ignore lint/suspicious/noApproximativeNumericConstant: written out with its bits like every coefficient
const PI = 3.141592653589793; // 0x400921FB_54442D18
const PI_LO = 1.2246467991473532e-16; // 0x3CA1A626_33145C07
const PIO2 = 1.5707963267948966; // 0x3FF921FB_54442D18
const PIO4 = 0.7853981633974483; // 0x3FE921FB_54442D18

/** Deterministic arctangent, in (-pi/2, pi/2). Error < 1 ulp. */
export function datan(xIn: number): number {
  let x = xIn;
  const hx = highWord(x);
  const ix = hx & 0x7fffffff;
  if (ix >= 0x44100000) {
    // |x| >= 2^66, or NaN, or infinity
    if (Number.isNaN(x)) return x;
    return hx > 0 ? ATANHI3 + ATANLO3 : -ATANHI3 - ATANLO3;
  }
  let id: number;
  if (ix < 0x3fdc0000) {
    // |x| < 0.4375
    if (ix < 0x3e400000) return x; // |x| < 2^-27
    id = -1;
  } else {
    x = Math.abs(x);
    if (ix < 0x3ff30000) {
      // |x| < 1.1875
      if (ix < 0x3fe60000) {
        // 7/16 <= |x| < 11/16
        id = 0;
        x = (2 * x - 1) / (2 + x);
      } else {
        // 11/16 <= |x| < 19/16
        id = 1;
        x = (x - 1) / (x + 1);
      }
    } else if (ix < 0x40038000) {
      // |x| < 2.4375
      id = 2;
      x = (x - 1.5) / (1 + 1.5 * x);
    } else {
      // 2.4375 <= |x| < 2^66
      id = 3;
      x = -1 / x;
    }
  }
  const z = x * x;
  const w = z * z;
  // Odd and even terms summed separately.
  const s1 = z * (AT0 + w * (AT2 + w * (AT4 + w * (AT6 + w * (AT8 + w * AT10)))));
  const s2 = w * (AT1 + w * (AT3 + w * (AT5 + w * (AT7 + w * AT9))));
  if (id < 0) return x - x * (s1 + s2);
  let hi: number;
  let lo: number;
  if (id === 0) {
    hi = ATANHI0;
    lo = ATANLO0;
  } else if (id === 1) {
    hi = ATANHI1;
    lo = ATANLO1;
  } else if (id === 2) {
    hi = ATANHI2;
    lo = ATANLO2;
  } else {
    hi = ATANHI3;
    lo = ATANLO3;
  }
  const r = hi - (x * (s1 + s2) - lo - x);
  return hx < 0 ? -r : r;
}

/**
 * Deterministic two-argument arctangent: the angle of the point (x, y), in [-pi, pi].
 * Same special cases as Math.atan2. Error < 2 ulp.
 */
export function datan2(y: number, x: number): number {
  if (Number.isNaN(x) || Number.isNaN(y)) return x + y;
  const hx = highWord(x);
  const lx = lowWord(x);
  const hy = highWord(y);
  const ix = hx & 0x7fffffff;
  const iy = hy & 0x7fffffff;
  if (((hx - 0x3ff00000) | lx) === 0) return datan(y); // x = 1
  const m = ((hy >>> 31) & 1) | ((hx >>> 30) & 2); // 2 * sign(x) + sign(y)
  if (y === 0) {
    switch (m) {
      case 0:
      case 1:
        return y; // atan(+-0, +anything) = +-0
      case 2:
        return PI; // atan(+0, -anything) = pi
      default:
        return -PI; // atan(-0, -anything) = -pi
    }
  }
  if (x === 0) return hy < 0 ? -PIO2 : PIO2;
  if (ix === 0x7ff00000) {
    // x is infinite
    if (iy === 0x7ff00000) {
      switch (m) {
        case 0:
          return PIO4;
        case 1:
          return -PIO4;
        case 2:
          return 3 * PIO4;
        default:
          return -3 * PIO4;
      }
    }
    switch (m) {
      case 0:
        return 0;
      case 1:
        return -0;
      case 2:
        return PI;
      default:
        return -PI;
    }
  }
  if (iy === 0x7ff00000) return hy < 0 ? -PIO2 : PIO2;
  // Compute y/x.
  const k = (iy - ix) >> 20;
  let z: number;
  if (k > 60) {
    z = PIO2 + 0.5 * PI_LO; // |y/x| > 2^60
  } else if (hx < 0 && k < -60) {
    z = 0; // 0 > |y|/x > -2^-60
  } else {
    z = datan(Math.abs(y / x));
  }
  switch (m) {
    case 0:
      return z;
    case 1:
      return -z;
    case 2:
      return PI - (z - PI_LO);
    default:
      return z - PI_LO - PI;
  }
}
