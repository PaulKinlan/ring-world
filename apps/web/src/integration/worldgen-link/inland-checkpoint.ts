import type { OverviewInlandWater } from '@arcward/worldgen';

// All words are 32 bits: checksum, width, height, total, added count, province IDs,
// then (texel, Float32 cover, Float32 level) triples. Stamps belong to the base
// bands, not the accumulator: on restore we stamp the pristine bands anew.
const HEADER = 5;

function checksum(words: Uint32Array): number {
  let hash = 0x811c9dc5;
  for (let i = 1; i < words.length; i++) hash = Math.imul(hash ^ (words[i] as number), 0x01000193);
  return hash >>> 0;
}

export function encodeInland(w: OverviewInlandWater, total: number): Uint8Array<ArrayBuffer> {
  let count = 0;
  for (let i = 0; i < w.coverM2.length; i++) if (w.coverM2[i]) count++;
  const words = new Uint32Array(HEADER + w.added.size + 3 * count);
  const floats = new Float32Array(words.buffer);
  words.set([0, w.width, w.height, total, w.added.size]);
  let pos = HEADER;
  for (const id of w.added) words[pos++] = id;
  for (let i = 0; i < w.coverM2.length; i++) {
    if (!w.coverM2[i]) continue;
    words[pos++] = i;
    floats[pos++] = w.coverM2[i] as number;
    floats[pos++] = w.levelM[i] as number;
  }
  words[0] = checksum(words);
  return new Uint8Array(words.buffer);
}

/** Validate the entire file before updating an empty accumulator. */
export function restoreInland(w: OverviewInlandWater, total: number, buf: ArrayBuffer): boolean {
  if (buf.byteLength < HEADER * 4 || buf.byteLength % 4 !== 0) return false;
  const words = new Uint32Array(buf);
  const floats = new Float32Array(buf);
  const count = words[4] as number;
  const start = HEADER + count;
  if (
    words[1] !== w.width ||
    words[2] !== w.height ||
    words[3] !== total ||
    count > total ||
    start > words.length ||
    (words.length - start) % 3 !== 0 ||
    words.length > start + 3 * w.coverM2.length ||
    words[0] !== checksum(words)
  )
    return false;
  const ids = new Set(words.subarray(HEADER, start));
  if (ids.size !== count) return false;
  let last = -1;
  for (let i = start; i < words.length; i += 3) {
    const t = words[i] as number;
    const area = floats[i + 1] as number;
    const level = floats[i + 2] as number;
    if (
      t <= last ||
      t >= w.coverM2.length ||
      area <= 0 ||
      !Number.isFinite(area) ||
      !(level > -Infinity)
    )
      return false;
    last = t;
  }
  for (const id of ids) w.added.add(id);
  for (let i = start; i < words.length; i += 3) {
    const t = words[i] as number;
    w.coverM2[t] = floats[i + 1] as number;
    w.levelM[t] = floats[i + 2] as number;
  }
  return true;
}
