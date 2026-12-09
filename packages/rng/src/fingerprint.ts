// The one digest that golden tests use, in every package.
import { fnv1a64, join64 } from './fnv.ts';
import { mix64 } from './seed.ts';

/**
 * A 64-bit fingerprint of `bytes` as 16 lowercase hex characters: FNV-1a 64 over the bytes,
 * then the splitmix64 finaliser. Not cryptographic; it exists so golden tests can store one
 * short line per output instead of the output itself.
 *
 * Golden tests everywhere use this and nothing else. For typed arrays pass
 * `new Uint8Array(a.buffer, a.byteOffset, a.byteLength)`; byte order is little-endian on
 * every platform the game supports.
 *
 * `fingerprint64(utf8(name))` equals `seedFromName(name)` written in hex.
 */
export function fingerprint64(bytes: Uint8Array): string {
  if (!(bytes instanceof Uint8Array)) {
    throw new RangeError('fingerprint64: bytes must be a Uint8Array');
  }
  const [hi, lo] = fnv1a64(bytes);
  return mix64(join64(hi, lo)).toString(16).padStart(16, '0');
}
