// Test support (not exported from the package): the functions covered by the golden
// vectors, and helpers for float64 bit patterns and ulp distances.
import {
  clamp,
  datan,
  datan2,
  dcos,
  dexp,
  dhypot,
  dlog,
  dpow,
  dsin,
  dtan,
  floorMod,
  fract,
  lerp,
  smoothstep,
} from '../index.ts';

type Fn = (...args: number[]) => number;

export const FUNCTIONS: Record<string, Fn> = {
  dsin: (x) => dsin(x as number),
  dcos: (x) => dcos(x as number),
  dtan: (x) => dtan(x as number),
  datan: (x) => datan(x as number),
  datan2: (y, x) => datan2(y as number, x as number),
  dexp: (x) => dexp(x as number),
  dlog: (x) => dlog(x as number),
  dpow: (x, y) => dpow(x as number, y as number),
  dhypot: (x, y) => dhypot(x as number, y as number),
  clamp: (x, lo, hi) => clamp(x as number, lo as number, hi as number),
  lerp: (a, b, t) => lerp(a as number, b as number, t as number),
  smoothstep: (e0, e1, x) => smoothstep(e0 as number, e1 as number, x as number),
  fract: (x) => fract(x as number),
  floorMod: (a, n) => floorMod(a as number, n as number),
};

export interface GoldenRow {
  in: string[];
  /** Correctly rounded value from the mpmath reference (transcendental functions only). */
  ref?: string;
  /** The bits our implementation returns, pinned. */
  out?: string;
}

const DV = new DataView(new ArrayBuffer(8));

/** Upper-case 16-digit hex of a float64's bits. */
export function toHex(x: number): string {
  DV.setFloat64(0, x);
  return DV.getBigUint64(0).toString(16).toUpperCase().padStart(16, '0');
}

export function fromHex(h: string): number {
  DV.setBigUint64(0, BigInt(`0x${h}`));
  return DV.getFloat64(0);
}

/** Ordered integer key: adjacent doubles differ by 1, and -0 and +0 are both 0. */
function key(x: number): bigint {
  DV.setFloat64(0, x);
  const b = DV.getBigInt64(0);
  return b < 0n ? -(b & 0x7fffffffffffffffn) : b;
}

/** Distance in units in the last place. Two NaNs are 0 apart; NaN and a number are infinitely far. */
export function ulpDistance(a: number, b: number): number {
  const na = Number.isNaN(a);
  const nb = Number.isNaN(b);
  if (na || nb) return na && nb ? 0 : Number.POSITIVE_INFINITY;
  if (a === b) return 0;
  const d = key(a) - key(b);
  return Number(d < 0n ? -d : d);
}

/** Bits equal, treating every NaN as the same value (engines may differ in NaN payloads). */
export function sameBits(a: number, b: number): boolean {
  return Number.isNaN(a) ? Number.isNaN(b) : toHex(a) === toHex(b);
}
