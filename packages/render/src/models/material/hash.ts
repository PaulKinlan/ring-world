// Small integer hashes for deterministic, platform-independent colour choices (no Math.random).

/** Folds a number or 64-bit bigint seed to an unsigned 32-bit integer. */
export function seedToU32(seed: number | bigint): number {
  if (typeof seed === 'bigint') {
    const lo = Number(seed & 0xffffffffn);
    const hi = Number((seed >> 32n) & 0xffffffffn);
    return (lo ^ Math.imul(hi, 0x9e3779b1)) >>> 0;
  }
  if (!Number.isFinite(seed)) return 0;
  // Fractional seeds (0..1 tint seeds) and large integers both map to distinct words.
  const whole = Math.floor(seed);
  const frac = Math.floor((seed - whole) * 0x100000000);
  return (whole ^ Math.imul(frac, 0x85ebca6b)) >>> 0;
}

/** lowbias32 (Chris Wellons): a good 32-bit integer mix. */
export function hashU32(x: number): number {
  let h = x >>> 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** A tiny deterministic stream of floats in [0, 1) from one seed. */
export function seededStream(seed: number): () => number {
  let state = hashU32(seed ^ 0x6d2b79f5);
  return () => {
    state = (state + 0x9e3779b9) >>> 0;
    return hashU32(state) / 0x100000000;
  };
}
