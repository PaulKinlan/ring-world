// Argument reduction for sin, cos and tan: x = n * (pi/2) + (y0 + y1), |y0 + y1| <= pi/4.
//
// Ported from FreeBSD msun / fdlibm (e_rem_pio2.c, k_rem_pio2.c) by way of the stdlib-js
// port (Apache-2.0). Original notice: Copyright (C) 1993 by Sun Microsystems, Inc. All
// rights reserved. Developed at SunSoft, a Sun Microsystems, Inc. business. Permission
// to use, copy, modify, and distribute this software is freely granted, provided that
// this notice is preserved.
//
// The medium path (Cody-Waite with three 31-bit pieces of pi/2) covers |x| < 2^21 * pi, so
// the whole range generation needs (2^20 * pi) takes the fast path; beyond that the
// Payne-Hanek path below reduces any finite x exactly, using 1584 bits of 2/pi. Only + - * /, floor and integer operations are used.

import { fromWords, highWord, lowWord, scalbn } from './bits.ts';

/** The reduced argument: REM[0] + REM[1], written by `rempio2`. */
export const REM = new Float64Array(2);

const INVPIO2 = 0.6366197723675814; // 0x3FE45F30_6DC9C883 53 bits of 2/pi
// pi/2 in 31-bit pieces, so n * PIO2_k is exact for n < 2^22, i.e. |x| < 2^21 * pi.
// fdlibm's PIO2_1 already has 31 significant bits; its second and third pieces have 33,
// which limits it to n < 2^20. Ours are cut from pi/2 with mpmath at 400 bits.
const PIO2_1 = 1.5707963267341256; // 0x3FF921FB_54400000 first 31 bits of pi/2
const PIO2_1T = 6.077100506506192e-11; // 0x3DD0B461_1A626331 pi/2 - PIO2_1
const PIO2_2 = 6.07710050359346e-11; // 0x3DD0B461_1A400000 second 31 bits
const PIO2_2T = 2.912732056093356e-20; // 0x3BE13198_A2E03707 pi/2 - (PIO2_1 + PIO2_2)
const PIO2_3 = 2.9127320548227e-20; // 0x3BE13198_A2C00000 third 31 bits
const PIO2_3T = 1.2706558760139879e-29; // 0x39F01B83_9A25204A pi/2 - (PIO2_1 + PIO2_2 + PIO2_3)
const TWO24 = 16777216; // 2^24
const TWON24 = 1 / 16777216; // 2^-24, exact

function medium(x: number, ix: number): number {
  const n = Math.round(x * INVPIO2);
  let r = x - n * PIO2_1;
  let w = n * PIO2_1T; // first round, good to 84 bits
  const j = ix >> 20;
  let y0 = r - w;
  let i = j - ((highWord(y0) >> 20) & 0x7ff);
  if (i > 16) {
    // second round, good to 115 bits
    let t = r;
    w = n * PIO2_2;
    r = t - w;
    w = n * PIO2_2T - (t - r - w);
    y0 = r - w;
    i = j - ((highWord(y0) >> 20) & 0x7ff);
    if (i > 46) {
      // third round, good to 146 bits: enough for |x| < 2^21 * pi, whose worst
      // cancellation loses about 22 + 61 bits
      t = r;
      w = n * PIO2_3;
      r = t - w;
      w = n * PIO2_3T - (t - r - w);
      y0 = r - w;
    }
  }
  REM[0] = y0;
  REM[1] = r - y0 - w;
  return n;
}

/**
 * Reduce x modulo pi/2. Returns n (only n mod 4 matters to callers) and writes the
 * remainder to REM. x must be finite.
 */
export function rempio2(x: number): number {
  const hx = highWord(x);
  const ix = hx & 0x7fffffff;
  if (ix <= 0x3fe921fb) {
    // |x| ~<= pi/4
    REM[0] = x;
    REM[1] = 0;
    return 0;
  }
  if (ix <= 0x400f6a7a) {
    // |x| ~<= 5pi/4
    if ((ix & 0xfffff) === 0x921fb) return medium(x, ix); // |x| ~= pi/2 or pi: cancellation
    if (ix <= 0x4002d97c) {
      // |x| ~<= 3pi/4
      if (hx > 0) {
        const z = x - PIO2_1;
        REM[0] = z - PIO2_1T;
        REM[1] = z - (REM[0] as number) - PIO2_1T;
        return 1;
      }
      const z = x + PIO2_1;
      REM[0] = z + PIO2_1T;
      REM[1] = z - (REM[0] as number) + PIO2_1T;
      return -1;
    }
    if (hx > 0) {
      const z = x - 2 * PIO2_1;
      REM[0] = z - 2 * PIO2_1T;
      REM[1] = z - (REM[0] as number) - 2 * PIO2_1T;
      return 2;
    }
    const z = x + 2 * PIO2_1;
    REM[0] = z + 2 * PIO2_1T;
    REM[1] = z - (REM[0] as number) + 2 * PIO2_1T;
    return -2;
  }
  if (ix <= 0x401c463b) {
    // |x| ~<= 9pi/4
    if (ix <= 0x4015fdbc) {
      // |x| ~<= 7pi/4
      if (ix === 0x4012d97c) return medium(x, ix); // |x| ~= 3pi/2
      if (hx > 0) {
        const z = x - 3 * PIO2_1;
        REM[0] = z - 3 * PIO2_1T;
        REM[1] = z - (REM[0] as number) - 3 * PIO2_1T;
        return 3;
      }
      const z = x + 3 * PIO2_1;
      REM[0] = z + 3 * PIO2_1T;
      REM[1] = z - (REM[0] as number) + 3 * PIO2_1T;
      return -3;
    }
    if (ix === 0x401921fb) return medium(x, ix); // |x| ~= 2pi
    if (hx > 0) {
      const z = x - 4 * PIO2_1;
      REM[0] = z - 4 * PIO2_1T;
      REM[1] = z - (REM[0] as number) - 4 * PIO2_1T;
      return 4;
    }
    const z = x + 4 * PIO2_1;
    REM[0] = z + 4 * PIO2_1T;
    REM[1] = z - (REM[0] as number) + 4 * PIO2_1T;
    return -4;
  }
  if (ix < 0x415921fb) return medium(x, ix); // |x| ~< 2^21 * pi
  return large(x, hx, ix);
}

// ---- Payne-Hanek reduction for |x| >= 2^20 * pi/2 (k_rem_pio2.c) ----

// 2/pi in 24-bit chunks.
const IPIO2 = new Int32Array([
  0xa2f983, 0x6e4e44, 0x1529fc, 0x2757d1, 0xf534dd, 0xc0db62, 0x95993c, 0x439041, 0xfe5163,
  0xabdebb, 0xc561b7, 0x246e3a, 0x424dd2, 0xe00649, 0x2eea09, 0xd1921c, 0xfe1deb, 0x1cb129,
  0xa73ee8, 0x8235f5, 0x2ebb44, 0x84e99c, 0x7026b4, 0x5f7e41, 0x3991d6, 0x398353, 0x39f49c,
  0x845f8b, 0xbdf928, 0x3b1ff8, 0x97ffde, 0x05980f, 0xef2f11, 0x8b5a0a, 0x6d1f6d, 0x367ecf,
  0x27cb09, 0xb74f46, 0x3f669e, 0x5fea2d, 0x7527ba, 0xc7ebe5, 0xf17b3d, 0x0739f7, 0x8a5292,
  0xea6bfb, 0x5fb11f, 0x8d5d08, 0x560330, 0x46fc7b, 0x6babf0, 0xcfbc20, 0x9af436, 0x1da9e3,
  0x91615e, 0xe61b08, 0x659985, 0x5f14a0, 0x68408d, 0xffd880, 0x4d7327, 0x310606, 0x1556ca,
  0x73a8c9, 0x60e27b, 0xc08c6b,
]);

// pi/2 cut into 24-bit chunks.
const PIO2 = new Float64Array([
  1.570796251296997, // 0x3FF921FB_40000000
  7.549789415861596e-8, // 0x3E74442D_00000000
  5.390302529957765e-15, // 0x3CF84698_80000000
  3.282003415807913e-22, // 0x3B78CC51_60000000
  1.270655753080676e-29, // 0x39F01B83_80000000
  1.2293330898111133e-36, // 0x387A2520_40000000
  2.7337005381646456e-44, // 0x36E38222_80000000
  2.1674168387780482e-51, // 0x3569F31D_00000000
]);

const JK = 4; // terms of PIO2 needed, for double precision
const TX = new Float64Array(3);
const F = new Float64Array(20);
const Q = new Float64Array(20);
const FQ = new Float64Array(20);
const IQ = new Int32Array(20);

function large(x: number, hx: number, ix: number): number {
  // z = scalbn(|x|, ilogb(x) - 23), split into three 24-bit chunks
  const e0 = (ix >> 20) - 1046;
  let z = fromWords(ix - (e0 << 20), lowWord(x));
  for (let i = 0; i < 2; i++) {
    TX[i] = z | 0;
    z = (z - (TX[i] as number)) * TWO24;
  }
  TX[2] = z;
  let nx = 3;
  while (TX[nx - 1] === 0) nx--;
  const n = kernel(e0, nx);
  if (hx < 0) {
    REM[0] = -(REM[0] as number);
    REM[1] = -(REM[1] as number);
    return -n;
  }
  return n;
}

function kernel(e0: number, nx: number): number {
  const jx = nx - 1;
  let jv = ((e0 - 3) / 24) | 0;
  if (jv < 0) jv = 0;
  const q0 = e0 - 24 * (jv + 1);
  // F[0..jx+JK] = IPIO2[jv-jx .. jv+JK]
  let j = jv - jx;
  const m = jx + JK;
  for (let i = 0; i <= m; i++, j++) F[i] = j < 0 ? 0 : (IPIO2[j] as number);
  for (let i = 0; i <= JK; i++) {
    let fw = 0;
    for (let k = 0; k <= jx; k++) fw += (TX[k] as number) * (F[jx + i - k] as number);
    Q[i] = fw;
  }
  return compute(JK, q0, jv, jx);
}

function compute(jzIn: number, q0In: number, jv: number, jx: number): number {
  let jz = jzIn;
  let q0 = q0In;
  for (;;) {
    // Distill Q[] into IQ[] in reverse order.
    let z = Q[jz] as number;
    for (let i = 0, j = jz; j > 0; i++, j--) {
      const fw = (TWON24 * z) | 0;
      IQ[i] = (z - TWO24 * fw) | 0;
      z = (Q[j - 1] as number) + fw;
    }
    // Compute n.
    z = scalbn(z, q0);
    z -= 8 * Math.floor(z * 0.125); // trim off integer >= 8
    let n = z | 0;
    z -= n;
    let ih = 0;
    if (q0 > 0) {
      // need IQ[jz-1] to determine n
      const i = (IQ[jz - 1] as number) >> (24 - q0);
      n += i;
      IQ[jz - 1] = (IQ[jz - 1] as number) - (i << (24 - q0));
      ih = (IQ[jz - 1] as number) >> (23 - q0);
    } else if (q0 === 0) {
      ih = (IQ[jz - 1] as number) >> 23;
    } else if (z >= 0.5) {
      ih = 2;
    }
    if (ih > 0) {
      // q > 0.5
      n += 1;
      let carry = 0;
      for (let i = 0; i < jz; i++) {
        const v = IQ[i] as number;
        if (carry === 0) {
          if (v !== 0) {
            carry = 1;
            IQ[i] = 0x1000000 - v;
          }
        } else {
          IQ[i] = 0xffffff - v;
        }
      }
      if (q0 === 1) IQ[jz - 1] = (IQ[jz - 1] as number) & 0x7fffff;
      else if (q0 === 2) IQ[jz - 1] = (IQ[jz - 1] as number) & 0x3fffff;
      if (ih === 2) {
        z = 1 - z;
        if (carry !== 0) z -= scalbn(1, q0);
      }
    }
    // Check if recomputation is needed.
    if (z === 0) {
      let v = 0;
      for (let i = jz - 1; i >= JK; i--) v |= IQ[i] as number;
      if (v === 0) {
        let k = 1;
        while (IQ[JK - k] === 0) k++; // k = number of extra terms needed
        for (let i = jz + 1; i <= jz + k; i++) {
          F[jx + i] = IPIO2[jv + i] as number;
          let fw = 0;
          for (let t = 0; t <= jx; t++) fw += (TX[t] as number) * (F[jx + i - t] as number);
          Q[i] = fw;
        }
        jz += k;
        continue;
      }
      // Chop off zero terms.
      jz -= 1;
      q0 -= 24;
      while (IQ[jz] === 0) {
        jz -= 1;
        q0 -= 24;
      }
    } else {
      // Break z into 24-bit pieces if necessary.
      z = scalbn(z, -q0);
      if (z >= TWO24) {
        const fw = (TWON24 * z) | 0;
        IQ[jz] = (z - TWO24 * fw) | 0;
        jz += 1;
        q0 += 24;
        IQ[jz] = fw;
      } else {
        IQ[jz] = z | 0;
      }
    }
    // Convert integer chunks to floating point.
    let fw = scalbn(1, q0);
    for (let i = jz; i >= 0; i--) {
      Q[i] = fw * (IQ[i] as number);
      fw *= TWON24;
    }
    // FQ = PIO2[0..JK] * Q[jz..0]
    for (let i = jz; i >= 0; i--) {
      fw = 0;
      for (let k = 0; k <= JK && k <= jz - i; k++) fw += (PIO2[k] as number) * (Q[i + k] as number);
      FQ[jz - i] = fw;
    }
    // Compress FQ into REM.
    fw = 0;
    for (let i = jz; i >= 0; i--) fw += FQ[i] as number;
    REM[0] = ih === 0 ? fw : -fw;
    fw = (FQ[0] as number) - fw;
    for (let i = 1; i <= jz; i++) fw += FQ[i] as number;
    REM[1] = ih === 0 ? fw : -fw;
    return n & 7;
  }
}
