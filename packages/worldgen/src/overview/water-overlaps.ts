import type { OverviewInlandWater } from './inland-water.ts';

// 'OVW1', province, width, height. Each ordered overlap is (u32 index, f32 level, f64 area).
// Summing by province would change Float32 rounding when neighbours share a texel.
export const OVERLAP_MAGIC = 0x4f565731;
const STRIDE = 16;

export function waterOverlapWriter(province: number, width: number, height: number) {
  let view = new DataView(new ArrayBuffer(1024));
  view.setUint32(0, OVERLAP_MAGIC);
  view.setUint32(4, province);
  view.setUint32(8, width);
  view.setUint32(12, height);
  let pos = STRIDE;
  return {
    emit(index: number, area: number, level: number) {
      if (pos === view.byteLength) {
        const next = new ArrayBuffer(pos * 2);
        new Uint8Array(next).set(new Uint8Array(view.buffer));
        view = new DataView(next);
      }
      view.setUint32(pos, index);
      view.setFloat32(pos + 4, level);
      view.setFloat64(pos + 8, area);
      pos += STRIDE;
    },
    finish: () => view.buffer.slice(0, pos),
  };
}

export function applyWaterOverlaps(
  w: OverviewInlandWater,
  buf: ArrayBuffer,
): [number, number] | null {
  const v = new DataView(buf);
  if (buf.byteLength % STRIDE || v.getUint32(8) !== w.width || v.getUint32(12) !== w.height) {
    throw new RangeError('Invalid overview water dimensions');
  }
  const province = v.getUint32(4);
  if (w.added.has(province)) return null;
  let lo = w.height;
  let hi = -1;
  for (let p = STRIDE; p < buf.byteLength; p += STRIDE) {
    const index = v.getUint32(p);
    const area = v.getFloat64(p + 8);
    if (index >= w.coverM2.length || !Number.isFinite(area) || area < 0)
      throw new RangeError('Invalid water overlap');
    const y = Math.floor(index / w.width);
    lo = Math.min(lo, y);
    hi = Math.max(hi, y + 1);
  }
  for (let p = STRIDE; p < buf.byteLength; p += STRIDE) {
    const index = v.getUint32(p);
    const level = v.getFloat32(p + 4);
    w.coverM2[index] = (w.coverM2[index] as number) + v.getFloat64(p + 8);
    if (Number.isFinite(level) && level < (w.levelM[index] as number)) w.levelM[index] = level;
  }
  w.added.add(province);
  return hi > lo ? [lo, hi] : null;
}
