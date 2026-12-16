// FNV-1a 64 over bytes, computed in two uint32 halves so that long buffers (golden
// heightmaps) do not pay for a BigInt per byte. Internal to @arcward/rng.
//
// The 64-bit FNV prime is 2^40 + 0x1b3, so h * prime = h * 0x1b3 + (h << 40).
// Splitting `lo` into 16-bit halves keeps every partial product under 2^25 so the loop
// runs in exact 32-bit integer arithmetic (`Math.imul`) with no float64 div/mod (#6588).

const OFFSET_HI = 0xcbf29ce4 | 0;
const OFFSET_LO = 0x84222325 | 0;

/** FNV-1a 64 of `bytes`. Returns the hash as [hi, lo] uint32 halves. */
export function fnv1a64(bytes: Uint8Array): [number, number] {
  if (!(bytes instanceof Uint8Array)) {
    throw new RangeError('fnv1a64: bytes must be a Uint8Array');
  }
  let hi = OFFSET_HI;
  let lo = OFFSET_LO;
  for (let i = 0, len = bytes.length; i < len; i++) {
    const x = lo ^ (bytes[i] as number);
    // Compute the next `lo` directly via `Math.imul` so its dependency chain doesn't wait on carry.
    lo = Math.imul(x, 0x1b3);
    const carry = (Math.imul(x >>> 16, 0x1b3) + (Math.imul(x & 0xffff, 0x1b3) >>> 16)) >>> 16;
    hi = (Math.imul(hi, 0x1b3) + (x << 8) + carry) | 0;
  }
  return [hi >>> 0, lo >>> 0];
}

/** Join two uint32 halves into a 64-bit bigint. */
export function join64(hi: number, lo: number): bigint {
  return (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
}

const utf8 = new TextEncoder();

/** UTF-8 bytes of a string. TextEncoder output is specified exactly, so this is the same everywhere. */
export function utf8Bytes(s: string): Uint8Array {
  if (typeof s !== 'string') {
    throw new RangeError('utf8Bytes: input must be a string');
  }
  return utf8.encode(s);
}
