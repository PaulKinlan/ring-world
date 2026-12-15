// Known-answer vectors from the published algorithms, and cross-checks of the fast
// uint32-halves code against plain BigInt reference implementations.
import { describe, expect, it } from 'vitest';
import { fnv1a64, join64, utf8Bytes } from './fnv.ts';
import { fingerprint64, hash2, hash3, Pcg32, seedFromName, toUnit } from './index.ts';
import { mix64 } from './seed.ts';

const M64 = (1n << 64n) - 1n;

function fnvRef(bytes: Uint8Array): bigint {
  let h = 0xcbf29ce484222325n;
  for (const b of bytes) h = ((h ^ BigInt(b)) * 0x100000001b3n) & M64;
  return h;
}

/** Byte-level xxHash32, written from the spec (inputs under 16 bytes only). */
function xxh32Ref(bytes: Uint8Array, seed: number): number {
  const P1 = 0x9e3779b1;
  const P2 = 0x85ebca77;
  const P3 = 0xc2b2ae3d;
  const P4 = 0x27d4eb2f;
  const P5 = 0x165667b1;
  const rotl = (x: number, r: number) => (x << r) | (x >>> (32 - r));
  let h = (seed + P5 + bytes.length) | 0;
  let i = 0;
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (; i + 4 <= bytes.length; i += 4) {
    h = Math.imul(rotl((h + Math.imul(dv.getUint32(i, true), P3)) | 0, 17), P4);
  }
  for (; i < bytes.length; i++) {
    h = Math.imul(rotl((h + Math.imul(bytes[i] as number, P5)) | 0, 11), P1);
  }
  h ^= h >>> 15;
  h = Math.imul(h, P2);
  h ^= h >>> 13;
  h = Math.imul(h, P3);
  h ^= h >>> 16;
  return h >>> 0;
}

function ints(...xs: number[]): Uint8Array {
  const dv = new DataView(new ArrayBuffer(xs.length * 4));
  xs.forEach((x, i) => {
    dv.setInt32(i * 4, x, true);
  });
  return new Uint8Array(dv.buffer);
}

/** pcg32 with BigInt state, as in pcg-c-basic. */
function* pcgRef(initState: bigint, initSeq: bigint) {
  const inc = ((initSeq << 1n) | 1n) & M64;
  let state = 0n;
  const step = () => {
    state = (state * 6364136223846793005n + inc) & M64;
  };
  step();
  state = (state + initState) & M64;
  step();
  for (;;) {
    const old = state;
    step();
    const xs = Number((((old >> 18n) ^ old) >> 27n) & 0xffffffffn);
    const rot = Number(old >> 59n);
    yield ((xs >>> rot) | (xs << (-rot & 31))) >>> 0;
  }
}

/** A tiny deterministic source of test inputs that does not depend on the code under test. */
function lcg(seed: number) {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s;
  };
}

describe('FNV-1a 64', () => {
  it('matches the published vectors', () => {
    const h = (s: string) => join64(...fnv1a64(utf8Bytes(s)));
    expect(h('')).toBe(0xcbf29ce484222325n);
    expect(h('a')).toBe(0xaf63dc4c8601ec8cn);
    expect(h('foobar')).toBe(0x85944171f73967e8n);
  });

  it('matches the BigInt reference on random buffers', () => {
    const next = lcg(1);
    for (let n = 0; n < 200; n++) {
      const bytes = new Uint8Array(n);
      for (let i = 0; i < n; i++) bytes[i] = next() >>> 24;
      expect(join64(...fnv1a64(bytes))).toBe(fnvRef(bytes));
    }
  });

  it('has 0-bit diff against BigInt reference on boundary, UTF-8, 755 B, 4 KiB, subarray, and 1,024 random buffers (#6588)', () => {
    const check = (bytes: Uint8Array) => {
      const [hi, lo] = fnv1a64(bytes);
      expect(hi >>> 0).toBe(hi);
      expect(lo >>> 0).toBe(lo);
      expect(join64(hi, lo)).toBe(fnvRef(bytes));
    };
    const next = lcg(0x6588);
    const fill = (len: number, fn: (i: number) => number) => {
      const b = new Uint8Array(len);
      for (let i = 0; i < len; i++) b[i] = fn(i) & 0xff;
      return b;
    };
    for (const s of ['', 'a', 'ascii-0123456789', 'café', '日本語の環世界', '🌍🚀✨']) {
      check(utf8Bytes(s));
    }
    for (const len of [0, 1, 2, 3, 7, 8, 15, 16, 63, 64, 755, 1024, 4096]) {
      check(fill(len, () => 0x00));
      check(fill(len, () => 0xff));
      check(fill(len, (i) => (i & 1 ? 0xff : 0x00)));
      check(fill(len, (i) => i));
    }
    const backing = fill(128, () => next() >>> 24);
    for (const offset of [0, 1, 3, 7, 16, 63]) {
      check(backing.subarray(offset, offset + 41));
    }
    for (let k = 0; k < 1024; k++) {
      const len = next() % 257;
      check(fill(len, () => next() >>> 24));
    }
  });
});

describe('splitmix64 finaliser', () => {
  it('gives the published first output of splitmix64 seeded with 0', () => {
    expect(mix64(0x9e3779b97f4a7c15n)).toBe(0xe220a8397b1dcdafn);
  });
});

describe('seedFromName and fingerprint64', () => {
  it('agree: fingerprint of the UTF-8 bytes is the seed in hex', () => {
    for (const name of ['', 'amber-hollow', 'tavu-mirel', 'ü-ring', '環']) {
      expect(fingerprint64(utf8Bytes(name))).toBe(
        seedFromName(name).toString(16).padStart(16, '0'),
      );
    }
  });

  it('is 16 lowercase hex characters', () => {
    expect(fingerprint64(new Uint8Array(0))).toMatch(/^[0-9a-f]{16}$/);
  });
});

describe('hash2 and hash3', () => {
  it('the reference xxHash32 matches the published vectors', () => {
    expect(xxh32Ref(utf8Bytes(''), 0)).toBe(0x02cc5d05);
    expect(xxh32Ref(utf8Bytes('a'), 0)).toBe(0x550d7456);
    expect(xxh32Ref(utf8Bytes('abc'), 0)).toBe(0x32d153ff);
  });

  it('equal xxHash32 of the little-endian int32 coordinates', () => {
    const next = lcg(2);
    for (let i = 0; i < 2000; i++) {
      const s = next();
      const x = next() | 0;
      const y = next() | 0;
      const z = next() | 0;
      expect(hash2(s, x, y)).toBe(xxh32Ref(ints(x, y), s));
      expect(hash3(s, x, y, z)).toBe(xxh32Ref(ints(x, y, z), s));
    }
  });

  it('toUnit maps the uint32 range onto [0, 1)', () => {
    expect(toUnit(0)).toBe(0);
    expect(toUnit(0x80000000)).toBe(0.5);
    expect(toUnit(0xffffffff)).toBeLessThan(1);
  });
});

describe('Pcg32', () => {
  it('matches the pcg32-demo vector (initstate 42, initseq 54)', () => {
    const r = Pcg32.withStream(42n, 54n);
    const out = Array.from({ length: 6 }, () => r.nextU32());
    expect(out).toEqual([0xa15c02b7, 0x7b47f409, 0xba1d3330, 0x83d2f293, 0xbfa4784b, 0xcbed606e]);
  });

  it('matches the BigInt reference for many seeds and steps', () => {
    const next = lcg(3);
    for (let k = 0; k < 50; k++) {
      const st = join64(next(), next());
      const sq = join64(next(), next());
      const fast = Pcg32.withStream(st, sq);
      const ref = pcgRef(st, sq);
      for (let i = 0; i < 200; i++) expect(fast.nextU32()).toBe(ref.next().value);
    }
  });

  it('range and pick stay in bounds', () => {
    const r = new Pcg32(7n);
    const xs = ['a', 'b', 'c'] as const;
    const seen = new Set<string>();
    for (let i = 0; i < 1000; i++) {
      const v = r.range(-2, 3);
      expect(v).toBeGreaterThanOrEqual(-2);
      expect(v).toBeLessThan(3);
      seen.add(r.pick(xs));
    }
    expect([...seen].sort()).toEqual(['a', 'b', 'c']);
    expect(() => r.pick([])).toThrow(RangeError);
  });

  it('guards range span overflow, non-bigint seeds, null pick, and non-Uint8Array bytes (#2053)', () => {
    const r = new Pcg32(7n);
    for (let i = 0; i < 64; i++) {
      const v = r.range(-1e308, 1e308);
      expect(Number.isFinite(v)).toBe(true);
      expect(v).toBeGreaterThanOrEqual(-1e308);
      expect(v).toBeLessThanOrEqual(1e308);
    }
    expect(() => new Pcg32(42 as unknown as bigint)).toThrow(RangeError);
    expect(() => Pcg32.withStream(42 as unknown as bigint, 54n)).toThrow(RangeError);
    expect(() => Pcg32.withStream(42n, null as unknown as bigint)).toThrow(RangeError);
    expect(() => r.pick(null as unknown as readonly string[])).toThrow(RangeError);
    expect(() => mix64(null as unknown as bigint)).toThrow(RangeError);
    expect(() => fingerprint64(null as unknown as Uint8Array)).toThrow(RangeError);
    expect(() => fingerprint64({ length: 3 } as unknown as Uint8Array)).toThrow(RangeError);
    expect(() => fnv1a64(null as unknown as Uint8Array)).toThrow(RangeError);
    expect(() => utf8Bytes(null as unknown as string)).toThrow(RangeError);

    // Infinite / identical non-finite range endpoints avoid 0 * Infinity -> NaN when u === 0.
    const rInf = Pcg32.withStream(42n, 54n);
    for (let i = 0; i < 64; i++) {
      expect(rInf.range(Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY)).toBe(
        Number.POSITIVE_INFINITY,
      );
      expect(Number.isNaN(rInf.range(Number.NaN, 1))).toBe(true);
    }
    const zeroSpanStream = Pcg32.withStream(0n, 0n);
    const infCheck = zeroSpanStream.range(0, Number.POSITIVE_INFINITY);
    expect(Number.isNaN(infCheck)).toBe(false);
  });
});
