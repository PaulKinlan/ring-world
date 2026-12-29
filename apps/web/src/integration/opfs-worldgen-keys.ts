import type { RingKey, TileKey } from '@arcward/core';

/** Deterministic 64-bit FNV-1a hex digest producing safe OPFS filenames (`[0-9a-f]{16}`). */
export function hashCacheKey64(input: string): string {
  let hi = 0xcbf29ce4;
  let lo = 0x84222325;
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i);
    lo ^= code & 0xff;
    hi ^= (code >>> 8) & 0xff;
    // Multiply (hi, lo) by 0x00000100_000001b3 mod 2^64 using 32-bit math.
    const lo0 = lo & 0xffff;
    const lo1 = lo >>> 16;
    const p0 = lo0 * 0x01b3;
    const p1 = lo1 * 0x01b3 + (p0 >>> 16);
    const nextLo = ((p1 & 0xffff) << 16) | (p0 & 0xffff);
    const carry = p1 >>> 16;
    const nextHi = (Math.imul(hi, 0x01b3) + Math.imul(lo, 0x0100) + carry) >>> 0;
    lo = nextLo >>> 0;
    hi = nextHi >>> 0;
  }
  return `${hi.toString(16).padStart(8, '0')}${lo.toString(16).padStart(8, '0')}`;
}

export function buildOverviewCacheFileName(
  genVersion: string,
  ringKey: RingKey,
  width: number,
  height: number,
  rows: readonly [number, number],
): string {
  const key = `overview|${genVersion}|${ringKey}|${width}x${height}|${rows[0]}..${rows[1]}`;
  return `ov_${hashCacheKey64(key)}.bin`;
}

export function buildInlandCacheFileName(
  genVersion: string,
  key: RingKey,
  width: number,
  height: number,
): string {
  return `iw_${hashCacheKey64(`inland-v1|${genVersion}|${key}|${width}x${height}`)}.bin`;
}

export function buildTileCacheFileName(
  genVersion: string,
  ringKey: RingKey,
  tileKey: TileKey,
): string {
  const key = `tile|${genVersion}|${ringKey}|${tileKey.level}/${tileKey.ts}/${tileKey.tu}`;
  return `tl_${hashCacheKey64(key)}.bin`;
}
