import { describe, expect, it } from 'vitest';
import { padCode, shapeStick } from './gamepad.ts';

describe('shapeStick', () => {
  const out = { x: 0, y: 0 };

  it('gives zero inside the dead zone', () => {
    shapeStick(0.1, -0.05, 0.15, 1, out);
    expect(out).toEqual({ x: 0, y: 0 });
  });

  it('rescales so the edge of the dead zone is 0 and full tilt is 1', () => {
    shapeStick(1, 0, 0.15, 1, out);
    expect(out.x).toBeCloseTo(1);
    shapeStick(0, 0.575, 0.15, 1, out);
    expect(out.y).toBeCloseTo(0.5);
  });

  it('keeps direction and applies the curve to the magnitude', () => {
    shapeStick(-0.4, 0.3, 0, 2, out); // magnitude 0.5, squared 0.25
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(0.25);
    expect(out.x / out.y).toBeCloseTo(-0.4 / 0.3);
  });

  it('caps diagonals of square-gated sticks at magnitude 1', () => {
    shapeStick(1, 1, 0.15, 1, out);
    expect(Math.hypot(out.x, out.y)).toBeCloseTo(1);
  });

  it('zeros output instead of producing NaN on non-finite inputs, deadZone >= 1, or exponent <= 0', () => {
    const cases: [number, number, number, number][] = [
      [Number.NaN, 0, 0.15, 1],
      [0, Number.POSITIVE_INFINITY, 0.15, 2],
      [1.5e308, 1.5e308, 0.15, 1],
      [1, 0, 1, 1],
      [1, 0, 1.5, 2],
      [1, 0, Number.NaN, 1],
      [0.5, 0.5, 0.15, Number.NaN],
      [0.5, 0.5, 0.15, 0],
      [0.5, 0.5, 0.15, -2],
    ];
    for (const [x, y, dz, exp] of cases) {
      out.x = 99;
      out.y = 99;
      shapeStick(x, y, dz, exp, out);
      expect(out).toEqual({ x: 0, y: 0 });
    }
    // Negative dead zone clamps to 0 instead of inflating magnitude beyond 1.
    shapeStick(0.5, 0, -0.5, 1, out);
    expect(out.x).toBeCloseTo(0.5);
    expect(out.y).toBe(0);
  });

  it('stays finite for subnormal stick vectors with fractional exponents, normalizes -0, and guards null out', () => {
    shapeStick(1e-320, 0, 0, 0.001, out);
    expect(Number.isFinite(out.x)).toBe(true);
    expect(Number.isFinite(out.y)).toBe(true);
    expect(out.x).toBeGreaterThan(0);
    expect(out.x).toBeLessThanOrEqual(1);
    expect(Object.is(out.y, 0)).toBe(true);

    shapeStick(-0, 1, 0.15, 1, out);
    expect(Object.is(out.x, 0)).toBe(true);
    expect(out.y).toBeCloseTo(1);

    expect(() =>
      shapeStick(0.5, 0.5, 0.15, 1, null as unknown as { x: number; y: number }),
    ).not.toThrow();
  });
});

describe('padCode', () => {
  it('names standard buttons Pad<n>', () => {
    expect(padCode(0)).toBe('Pad0');
    expect(padCode(16)).toBe('Pad16');
  });

  it('returns empty string for negative, non-integer, or non-finite button indexes', () => {
    expect(padCode(-1)).toBe('');
    expect(padCode(1.25)).toBe('');
    expect(padCode(Number.NaN)).toBe('');
    expect(padCode(Number.POSITIVE_INFINITY)).toBe('');
  });
});
