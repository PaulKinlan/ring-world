// dpow: deterministic x^y.
//
// Ported from FreeBSD msun / fdlibm (e_pow.c), by way of the stdlib-js port (Apache-2.0).
// Original notice: Copyright (C) 2004 by Sun Microsystems, Inc. All rights reserved.
// Permission to use, copy, modify, and distribute this software is freely granted,
// provided that this notice is preserved.
//
// log2(x) is computed in extra precision as t1 + t2, multiplied by y in extra precision,
// then 2^(y*log2(x)) is evaluated like exp. Special cases follow ECMAScript
// Number::exponentiate (Math.pow), which differs from C pow for 1^NaN and (+-1)^+-inf.

import { highWord, POW2, scalbn } from './bits.ts';
import { EXP_P1, EXP_P2, EXP_P3, EXP_P4, EXP_P5 } from './exp.ts';

const TWO53 = 9007199254740992; // 2^53
const DP_H1 = 0.5849624872207642; // 0x3FE2B803_40000000 log2(1.5) high
const DP_L1 = 1.350039202129749e-8; // 0x3E4CFDEB_43CFD006 log2(1.5) low
const L1 = 0.5999999999999946; // 0x3FE33333_33333303
const L2 = 0.4285714285785502; // 0x3FDB6DB6_DB6FABFF
const L3 = 0.33333332981837743; // 0x3FD55555_518F264D
const L4 = 0.272728123808534; // 0x3FD17460_A91D4101
const L5 = 0.23066074577556175; // 0x3FCD864A_93C9DB65
const L6 = 0.20697501780033842; // 0x3FCA7E28_4A454EEF
// biome-ignore lint/suspicious/noApproximativeNumericConstant: written out with its bits like every coefficient
const LG2 = 0.6931471805599453; // 0x3FE62E42_FEFA39EF
const LG2_H = 0.6931471824645996; // 0x3FE62E43_00000000
const LG2_L = -1.904654299957768e-9; // 0xBE205C61_0CA86C39
const OVT = 8.008566259537294e-17; // 0x3C971547_652B82FE -(1024 - log2(ovfl + 0.5ulp))
const CP = 0.9617966939259756; // 0x3FEEC709_DC3A03FD 2/(3 ln2)
const CP_H = 0.9617967009544373; // 0x3FEEC709_E0000000
const CP_L = -7.028461650952758e-9; // 0xBE3E2FE0_145B01F5
// biome-ignore lint/suspicious/noApproximativeNumericConstant: written out with its bits like every coefficient
const IVLN2 = 1.4426950408889634; // 0x3FF71547_652B82FE 1/ln2
const IVLN2_H = 1.4426950216293335; // 0x3FF71547_60000000
const IVLN2_L = 1.9259629911266175e-8; // 0x3E54AE0B_F85DDF44
const THIRD = 0.3333333333333333; // 0x3FD55555_55555555

const SPLIT32 = 4294967297; // 2^32 + 1

/**
 * The high part of v with at most 21 significant bits (Veltkamp splitting). fdlibm clears
 * the low word instead; any split with a short enough high part keeps the products below
 * exact, and this one avoids reinterpreting bits, which is slow in JavaScript engines.
 */
function split21(v: number): number {
  const c = v * SPLIT32;
  return c - (c - v);
}

/** 0 if y is not an integer, 1 if it is an odd integer, 2 if an even integer. */
function intKind(y: number): number {
  if (Math.floor(y) !== y) return 0;
  // Every double of magnitude 2^53 or more is even.
  return Math.abs(y) < TWO53 && Math.abs(y % 2) === 1 ? 1 : 2;
}

/**
 * Deterministic x^y, with the special cases of Math.pow. Error < 1 ulp for |y| < 2^31.
 * For larger |y| with x within 2^-20 of 1 (the only case where the result is neither
 * 0, 1 nor infinite) fdlibm's shortcut log loses accuracy, up to a few hundred ulp; V8's
 * Math.pow behaves the same. Still deterministic.
 */
export function dpow(x: number, y: number): number {
  // Fast path: finite x > 0, x != 1, finite y != 0 (y - y is NaN for NaN and infinities).
  if (x > 0 && x !== Number.POSITIVE_INFINITY && x !== 1 && y - y === 0 && y !== 0) {
    if (y === 1) return x;
    if (y === 2) return x * x;
    if (y === -1) return 1 / x;
    return powPositive(x, y);
  }
  // ---- special cases (ECMAScript Number::exponentiate) ----
  if (Number.isNaN(y)) return Number.NaN;
  if (y === 0) return 1;
  if (Number.isNaN(x)) return Number.NaN;
  if (y === 1) return x;
  const ax = Math.abs(x);
  if (y === Number.POSITIVE_INFINITY) {
    if (ax === 1) return Number.NaN;
    return ax > 1 ? Number.POSITIVE_INFINITY : 0;
  }
  if (y === Number.NEGATIVE_INFINITY) {
    if (ax === 1) return Number.NaN;
    return ax > 1 ? 0 : Number.POSITIVE_INFINITY;
  }
  const kind = intKind(y); // y is finite here
  if (x === 0 || ax === Number.POSITIVE_INFINITY) {
    // +-0 and +-inf: magnitude 0 or inf, sign from x only when y is an odd integer
    const mag = (x === 0) === y > 0 ? 0 : Number.POSITIVE_INFINITY;
    return kind === 1 && (x < 0 || Object.is(x, -0)) ? -mag : mag;
  }
  if (x < 0 && kind === 0) return Number.NaN;
  if (ax === 1) return x < 0 && kind === 1 ? -1 : 1;
  if (y === -1) return 1 / x;
  if (y === 2) return x * x;
  // From here x and y are finite and non-zero, |x| != 1, and x > 0 or y is an integer.
  const sign = x < 0 && kind === 1 ? -1 : 1;
  return sign * powPositive(ax, y);
}

/** |x|^y for finite x > 0, x != 1, finite y != 0. */
function powPositive(axIn: number, y: number): number {
  let ax = axIn;
  const ay = Math.abs(y);
  let ix = highWord(ax);
  let t1: number;
  let t2: number;
  if (ay > 2147483648) {
    // |y| > 2^31
    if (ay > 4294967296 * 4294967296) {
      // |y| > 2^64: must overflow or underflow
      if (ix <= 0x3fefffff) return y < 0 ? Number.POSITIVE_INFINITY : 0;
      return y > 0 ? Number.POSITIVE_INFINITY : 0;
    }
    // overflow or underflow if x is not close to one
    if (ix < 0x3fefffff) return y < 0 ? Number.POSITIVE_INFINITY : 0;
    if (ix > 0x3ff00000) return y > 0 ? Number.POSITIVE_INFINITY : 0;
    // |1 - x| <= 2^-20: log(x) by x - x^2/2 + x^3/3 - x^4/4
    const t = ax - 1;
    const w = t * t * (0.5 - t * (THIRD - t * 0.25));
    const u = IVLN2_H * t; // IVLN2_H has 21 significant bits
    const v = t * IVLN2_L - w * IVLN2;
    t1 = split21(u + v);
    t2 = v - (t1 - u);
  } else {
    let n = 0;
    if (ix < 0x00100000) {
      // subnormal x
      ax *= TWO53;
      n -= 53;
      ix = highWord(ax);
    }
    let e = (ix >> 20) - 0x3ff; // exponent of ax
    const j = ix & 0x000fffff;
    let k: number;
    if (j <= 0x3988e) {
      k = 0; // |x| < sqrt(3/2)
    } else if (j < 0xbb67a) {
      k = 1; // |x| < sqrt(3)
    } else {
      k = 0;
      e += 1;
    }
    n += e;
    ax *= POW2[1074 - e] as number; // exact: normalise to [1, sqrt(3)) or [sqrt(3)/2, 1)
    // ss = s_h + s_l = (x - bp)/(x + bp), bp = 1 or 1.5
    const bp = k === 0 ? 1 : 1.5;
    const axbp = ax + bp;
    let u = ax - bp;
    let v = 1 / axbp;
    const ss = u * v;
    const sh = split21(ss);
    // t_h = ax + bp, high part (21 bits); fdlibm builds it from bits, a split is faster
    let th = split21(axbp);
    let tl = ax - (th - bp);
    const sl = v * (u - sh * th - sh * tl);
    // log(ax)
    let s2 = ss * ss;
    let r = s2 * s2 * (L1 + s2 * (L2 + s2 * (L3 + s2 * (L4 + s2 * (L5 + s2 * L6)))));
    r += sl * (sh + ss);
    s2 = sh * sh;
    th = split21(3 + s2 + r);
    tl = r - (th - 3 - s2);
    // u + v = ss * (1 + ...)
    u = sh * th;
    v = sl * th + tl * ss;
    // 2/(3 ln2) * (ss + ...)
    const ph = split21(u + v);
    const pl = v - (ph - u);
    const zh = CP_H * ph; // CP_H + CP_L = 2/(3 ln2)
    const zl = CP_L * ph + pl * CP + (k === 0 ? 0 : DP_L1);
    // log2(ax) = (ss + ...) * 2/(3 ln2) = n + dp_h + z_h + z_l
    const dph = k === 0 ? 0 : DP_H1;
    t1 = split21(zl + zh + dph + n);
    t2 = zl - (t1 - n - dph - zh);
  }
  // Split y into y1 + y2 and compute (y1 + y2) * (t1 + t2).
  const y1 = split21(y);
  const pl = (y - y1) * t1 + y * t2;
  let ph = y1 * t1;
  let z = pl + ph;
  // log2 of the result is z = ph + pl; check for overflow and underflow.
  if (z >= 1024) {
    if (z > 1024 || pl + OVT > z - ph) return Number.POSITIVE_INFINITY;
  } else if (z <= -1075) {
    if (z < -1075 || pl <= z - ph) return 0;
  }
  // 2^(ph + pl) = 2^n * 2^(ph - n + pl), n = z rounded half away from zero when |z| > 0.5
  let n = 0;
  if (z > 0.5) {
    n = (z + 0.5) | 0; // |z| < 1076 here, so truncation to int32 is floor
    ph -= n;
  } else if (z < -0.5) {
    n = -((0.5 - z) | 0);
    ph -= n;
  }
  let t = split21(pl + ph);
  const u = t * LG2_H;
  const v = (pl - (t - ph)) * LG2 + t * LG2_L;
  z = u + v;
  const w = v - (z - u);
  t = z * z;
  const tt = z - t * (EXP_P1 + t * (EXP_P2 + t * (EXP_P3 + t * (EXP_P4 + t * EXP_P5))));
  const r = (z * tt) / (tt - 2) - (w + z * w);
  z = 1 - (r - z);
  return scalbn(z, n);
}
