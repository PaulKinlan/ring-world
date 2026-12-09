// FNV-1a 64 over bytes, computed in two uint32 halves so that long buffers (golden
// heightmaps) do not pay for a BigInt per byte. Internal to @arcward/rng.
//
// The 64-bit FNV prime is 2^40 + 0x1b3, so h * prime = h * 0x1b3 + (h << 40). Every
// partial product below is under 2^53 and therefore exact in a double.

const OFFSET_HI = 0xcbf29ce4;
const OFFSET_LO = 0x84222325;
const TWO_32 = 0x1_0000_0000;

/** FNV-1a 64 of `bytes`. Returns the hash as [hi, lo] uint32 halves. */
export function fnv1a64(bytes: Uint8Array): [number, number] {
  if (!(bytes instanceof Uint8Array)) {
    throw new RangeError('fnv1a64: bytes must be a Uint8Array');
  }
  let hi = OFFSET_HI;
  let lo = OFFSET_LO;
  for (let i = 0; i < bytes.length; i++) {
    lo = (lo ^ (bytes[i] as number)) >>> 0;
    const loMul = lo * 0x1b3; // < 2^41
    const carry = Math.floor(loMul / TWO_32);
    hi = (hi * 0x1b3 + carry + ((lo << 8) >>> 0)) % TWO_32;
    lo = loMul >>> 0;
  }
  return [hi >>> 0, lo];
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
