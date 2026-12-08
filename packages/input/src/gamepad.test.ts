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
});

describe('padCode', () => {
  it('names standard buttons Pad<n>', () => {
    expect(padCode(0)).toBe('Pad0');
    expect(padCode(16)).toBe('Pad16');
  });
});
