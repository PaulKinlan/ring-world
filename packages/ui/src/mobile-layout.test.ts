import { describe, expect, it } from 'vitest';
import {
  inThumbZone,
  isPortrait,
  overlaps,
  phoneLayoutApplies,
  thumbZones,
} from './mobile-layout.ts';

describe('mobile-layout defensive guards', () => {
  it('sanitizes zero, negative, NaN, and Infinity viewport sizes in thumbZones and inThumbZone', () => {
    for (const [w, h] of [
      [0, 0],
      [-400, 800],
      [800, -300],
      [Number.NaN, 400],
      [800, Number.POSITIVE_INFINITY],
    ] as const) {
      const [left, right] = thumbZones(w, h);
      expect(left.right).toBeGreaterThanOrEqual(left.left);
      expect(left.bottom).toBeGreaterThanOrEqual(left.top);
      expect(right.right).toBeGreaterThanOrEqual(right.left);
      expect(right.bottom).toBeGreaterThanOrEqual(right.top);
      expect(Number.isFinite(left.left + left.right + left.top + left.bottom)).toBe(true);
      expect(Number.isFinite(right.left + right.right + right.top + right.bottom)).toBe(true);
      expect(inThumbZone({ left: 0, top: 0, right: 100, bottom: 500 }, w, h)).toBe(false);
    }
  });

  it('rejects inverted, zero-area, or non-finite boxes in overlaps and inThumbZone', () => {
    const valid = { left: 10, top: 200, right: 100, bottom: 300 };
    expect(overlaps({ left: 50, top: 210, right: 10, bottom: 250 }, valid)).toBe(false);
    expect(overlaps({ left: Number.NaN, top: 0, right: 50, bottom: 50 }, valid)).toBe(false);
    expect(overlaps(null as unknown as typeof valid, valid)).toBe(false);
    expect(inThumbZone({ left: 50, top: 210, right: 10, bottom: 250 }, 844, 390)).toBe(false);
  });

  it('guards zero/non-finite window dimensions in isPortrait and phoneLayoutApplies', () => {
    const coarseWindow = (innerWidth: number, innerHeight: number) =>
      ({
        innerWidth,
        innerHeight,
        matchMedia: () => ({ matches: true }),
      }) as unknown as Window;

    expect(phoneLayoutApplies(coarseWindow(0, 0))).toBe(false);
    expect(phoneLayoutApplies(coarseWindow(0, 800))).toBe(false);
    expect(phoneLayoutApplies(coarseWindow(-320, 640))).toBe(false);
    expect(phoneLayoutApplies(coarseWindow(Number.NaN, 390))).toBe(false);
    expect(phoneLayoutApplies(coarseWindow(844, 390))).toBe(true);
    expect(phoneLayoutApplies(coarseWindow(1280, 720))).toBe(false);
    expect(phoneLayoutApplies(null as unknown as Window)).toBe(false);

    expect(isPortrait(coarseWindow(Number.NaN, 800))).toBe(false);
    expect(isPortrait(coarseWindow(390, 844))).toBe(true);
    expect(isPortrait(null as unknown as Window)).toBe(false);
  });
});
