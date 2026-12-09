import { describe, expect, it } from 'vitest';
import {
  createLodPick,
  ditherKeepRange,
  MODEL_LOD_BAND_OCTAVES,
  MODEL_LOD_THRESHOLDS_PX,
  pickLod,
  projectedSizePx,
} from './lod.ts';

const [T0, T1] = MODEL_LOD_THRESHOLDS_PX as [number, number];
const band = 2 ** MODEL_LOD_BAND_OCTAVES;

describe('pickLod', () => {
  it('picks the finest level for large models and the coarsest for small ones', () => {
    expect(pickLod(T0 * 4)).toEqual({ lod: 0, other: -1, otherWeight: 0 });
    expect(pickLod(Math.sqrt(T0 * T1))).toEqual({ lod: 1, other: -1, otherWeight: 0 });
    expect(pickLod(T1 / 4)).toEqual({ lod: 2, other: -1, otherWeight: 0 });
  });

  it('treats non-finite and non-positive sizes safely', () => {
    expect(pickLod(Number.NaN).lod).toBe(2);
    expect(pickLod(0).lod).toBe(2);
    expect(pickLod(-5).lod).toBe(2);
    expect(pickLod(Number.POSITIVE_INFINITY).lod).toBe(0);
  });

  it('cross-fades inside the band, with the share continuous across the threshold', () => {
    const atThreshold = pickLod(T0);
    expect(atThreshold.otherWeight).toBeCloseTo(0.5, 6);
    expect([atThreshold.lod, atThreshold.other].sort()).toEqual([0, 1]);

    const justAbove = pickLod(T0 * 1.05);
    expect(justAbove.lod).toBe(0);
    expect(justAbove.other).toBe(1);
    expect(justAbove.otherWeight).toBeGreaterThan(0);
    expect(justAbove.otherWeight).toBeLessThan(0.5);

    const justBelow = pickLod(T0 / 1.05);
    expect(justBelow.lod).toBe(1);
    expect(justBelow.other).toBe(0);
    // Symmetric about the threshold in log space.
    expect(justBelow.otherWeight).toBeCloseTo(justAbove.otherWeight, 6);
  });

  it('share of level 0 rises monotonically through the band', () => {
    const out = createLodPick();
    let prev = -1;
    for (let k = 0; k <= 40; k++) {
      const px = (T0 / band) * band ** (k / 20);
      pickLod(px, out);
      const fine = out.lod === 0 ? 1 - out.otherWeight : out.other === 0 ? out.otherWeight : 0;
      expect(fine).toBeGreaterThanOrEqual(prev - 1e-9);
      prev = fine;
    }
    expect(prev).toBeCloseTo(1, 6);
  });

  it('leaves the band edges without a cross-fade', () => {
    expect(pickLod(T0 * band * 1.001).other).toBe(-1);
    expect(pickLod((T0 / band) * 0.999)).toEqual({ lod: 1, other: -1, otherWeight: 0 });
    expect(pickLod((T1 / band) * 0.999)).toEqual({ lod: 2, other: -1, otherWeight: 0 });
  });

  it('writes into the object it is given', () => {
    const out = createLodPick();
    expect(pickLod(T1, out)).toBe(out);
  });
});

describe('projectedSizePx', () => {
  it('matches the pinhole projection of the sphere diameter', () => {
    // 90° vertical fov: focal = 1, so a 1 m radius at 10 m spans 0.1 of the half height.
    expect(projectedSizePx(1, 10, Math.PI / 2, 1000)).toBeCloseTo(100, 6);
  });
  it('is infinite inside the sphere and zero for no radius', () => {
    expect(projectedSizePx(5, 2, 1, 720)).toBe(Number.POSITIVE_INFINITY);
    expect(projectedSizePx(0, 10, 1, 720)).toBe(0);
  });
});

describe('ditherKeepRange', () => {
  it('gives the two levels disjoint ranges that cover everything when fully faded in', () => {
    const a = [0, 0];
    const b = [0, 0];
    ditherKeepRange(true, 0.3, 1, a);
    ditherKeepRange(false, 0.3, 1, b);
    expect(b[0]).toBe(0);
    expect(b[1]).toBeCloseTo(0.3, 6);
    expect(a[0]).toBeCloseTo(0.3, 6);
    expect(a[1]).toBeCloseTo(1, 6);
  });
  it('keeps everything for a single solid copy', () => {
    const r = new Float32Array(2);
    ditherKeepRange(true, 0, 1, r);
    expect([...r]).toEqual([0, 1]);
  });
  it('shrinks both ranges by the draw-distance fade', () => {
    const a = [0, 0];
    const b = [0, 0];
    ditherKeepRange(true, 0.2, 0.5, a);
    ditherKeepRange(false, 0.2, 0.5, b);
    const kept = (a[1] as number) - (a[0] as number) + (b[1] as number) - (b[0] as number);
    expect(kept).toBeCloseTo(0.5, 6);
    expect(b[1] as number).toBeLessThanOrEqual(a[0] as number);
  });
  it('clamps fade and weight', () => {
    const r = [0, 0];
    ditherKeepRange(true, 0.9, 2, r);
    expect(r).toEqual([0.5, 1]);
    ditherKeepRange(false, 0.1, -1, r);
    expect(r).toEqual([0, 0]);
  });
});
