// Non-finite and huge-magnitude overflow guard tests for pure cloud math helpers (#984).
import { describe, expect, it } from 'vitest';
import {
  aboveLevel,
  heightAboveFloor,
  henyeyGreenstein,
  historyValid,
  reprojectUv,
  shellConstantM,
  shellSegment,
  starLightEnergy,
} from './model.ts';

const SMALL_RING_R = 1.0e6;
const LOOK_ALONG_Z = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];

describe('cloud model NaN and overflow guards (#984)', () => {
  it('rejects NaN and non-finite UV or depth values in historyValid and reprojectUv', () => {
    expect(historyValid([Number.NaN, 0.5], 100, 100)).toBe(false);
    expect(historyValid([0.5, Number.NaN], 100, 100)).toBe(false);
    expect(historyValid([Number.POSITIVE_INFINITY, 0.5], 100, 100)).toBe(false);
    expect(historyValid([0.5, 0.5], Number.NaN, 100)).toBe(false);
    expect(historyValid([0.5, 0.5], 100, Number.NaN)).toBe(false);

    const nanMat = [Number.NaN, 0, 0, 0, 0, 1, 0, 0, 0, 0, 0, 1, 0, 0, 1, 0];
    expect(reprojectUv(nanMat, 1, 0, 10)).toBeNull();
    expect(reprojectUv(LOOK_ALONG_Z, Number.NaN, 0, 10)).toBeNull();
    expect(reprojectUv(LOOK_ALONG_Z, 0, Number.POSITIVE_INFINITY, 10)).toBeNull();
  });

  it('guards non-finite, non-positive R, and huge finite inputs in heightAboveFloor, shellConstantM, aboveLevel, and shellSegment', () => {
    expect(heightAboveFloor(Number.NaN, 0, 2, SMALL_RING_R)).toBe(0);
    expect(heightAboveFloor(0, 0, 2, 0)).toBe(0);
    expect(heightAboveFloor(0, 0, 2, -SMALL_RING_R)).toBe(0);
    const hugeHeight = heightAboveFloor(1e200, 0, 2, SMALL_RING_R);
    expect(Number.isFinite(hugeHeight)).toBe(true);
    expect(hugeHeight).toBeLessThan(0);

    expect(shellConstantM(Number.NaN, 0, SMALL_RING_R)).toBe(0);
    expect(shellConstantM(1500, 0, 0)).toBe(0);

    expect(aboveLevel(1, 0, 1500, 2, 0)).toBeNull();
    expect(aboveLevel(Number.NaN, 1, 1500, 2, SMALL_RING_R)).toBeNull();
    const hugeRay = aboveLevel(0, 1e200, 1500, 0, SMALL_RING_R);
    expect(hugeRay).not.toBeNull();
    expect(Number.isFinite(hugeRay?.[0] ?? Number.NaN)).toBe(true);
    expect(Number.isFinite(hugeRay?.[1] ?? Number.NaN)).toBe(true);

    const layer = { baseM: 1500, topM: 4000 };
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, Number.NaN)).toBeNull();
    expect(shellSegment(0, 1, layer, 0, SMALL_RING_R, 0)).toBeNull();
    expect(shellSegment(0, 1, layer, 0, -1, 70_000)).toBeNull();
  });

  it('guards non-finite and extreme inputs in henyeyGreenstein and starLightEnergy', () => {
    expect(henyeyGreenstein(Number.NaN, 0.5)).toBe(0);
    expect(henyeyGreenstein(0.5, Number.NaN)).toBe(0);
    expect(Number.isFinite(henyeyGreenstein(0.5, 1e200))).toBe(true);
    expect(henyeyGreenstein(0.5, 1e200)).toBeGreaterThanOrEqual(0);
    expect(Number.isFinite(henyeyGreenstein(1e200, 0.75))).toBe(true);

    expect(starLightEnergy(Number.NaN, 0.5)).toBe(0);
    expect(starLightEnergy(10, Number.NaN)).toBe(0);
    expect(Number.isFinite(starLightEnergy(-100, 0.5))).toBe(true);
    expect(starLightEnergy(-100, 0.5)).toBeCloseTo(starLightEnergy(0, 0.5), 10);
  });
});
