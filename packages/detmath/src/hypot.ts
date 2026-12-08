// dhypot: deterministic sqrt(x^2 + y^2) without undue overflow or underflow.
//
// After musl's hypot.c (MIT licence, Copyright 2005-2020 Rich Felker et al.): the squares
// are formed exactly as hi + lo pairs with Veltkamp splitting, summed, and square-rooted
// once. Math.sqrt is correctly rounded by IEEE 754, so the result is deterministic.

import { highWord } from './bits.ts';

const SPLIT = 134217729; // 2^27 + 1
const TWO700 = 5.260135901548374e210; // 0x6BB00000_00000000 2^700
const TWOM700 = 1.90109156629516e-211; // 0x14300000_00000000 2^-700

/** Deterministic hypotenuse, same special cases as Math.hypot(x, y). Error < 1 ulp. */
export function dhypot(xIn: number, yIn: number): number {
  let x = Math.abs(xIn);
  let y = Math.abs(yIn);
  if (x === Number.POSITIVE_INFINITY || y === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  if (Number.isNaN(x) || Number.isNaN(y)) return Number.NaN;
  if (x < y) {
    const t = x;
    x = y;
    y = t;
  }
  if (y === 0) return x;
  const ex = highWord(x) >> 20;
  const ey = highWord(y) >> 20;
  if (ex - ey > 64) return x + y; // y is negligible
  // Scale so that the squares neither overflow nor lose bits to underflow.
  let z = 1;
  if (ex > 0x3ff + 510) {
    z = TWO700;
    x *= TWOM700;
    y *= TWOM700;
  } else if (ey < 0x3ff - 450) {
    z = TWOM700;
    x *= TWO700;
    y *= TWO700;
  }
  // x^2 = hx + lx and y^2 = hy + ly exactly.
  let c = x * SPLIT;
  let h = x - c + c;
  let l = x - h;
  const hx = x * x;
  const lx = h * h - hx + 2 * h * l + l * l;
  c = y * SPLIT;
  h = y - c + c;
  l = y - h;
  const hy = y * y;
  const ly = h * h - hy + 2 * h * l + l * l;
  return z * Math.sqrt(ly + lx + hy + hx);
}
