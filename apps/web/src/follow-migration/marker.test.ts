// Tests first for the herd marker (#4948): where a place on the ring falls on the screen.
import { describe, expect, it } from 'vitest';
import { markerOnScreen, vectorTo } from './marker.ts';
import { at, TEST_C } from './test-journey.ts';

const R = TEST_C / (2 * Math.PI);
const W = 1280;
const H = 720;

describe('herd marker maths (#4948)', () => {
  it('points along the ground for a near place and up the arch for a far one', () => {
    const eye = at(1000, 0, 2);
    const near = vectorTo(R, TEST_C, eye, at(1100, 0, 2));
    expect(near[0]).toBeCloseTo(100, 0);
    expect(near[1]).toBeCloseTo(0, 6);
    expect(Math.abs(near[2])).toBeLessThan(2);
    // A quarter of the way round: as far forward as it is up.
    const quarter = vectorTo(R, TEST_C, eye, at(1000 + TEST_C / 4, 300, 2));
    expect(quarter[0]).toBeCloseTo(R - 2, 0);
    expect(quarter[2]).toBeCloseTo(R - 2, 0);
    expect(quarter[1]).toBeCloseTo(300, 6);
    // The short way round is behind.
    expect(vectorTo(R, TEST_C, eye, at(1000 - 500, 0, 2))[0]).toBeLessThan(0);
  });

  it('puts a place straight ahead at the middle of the screen', () => {
    const out = { x: 0, y: 0, visible: false };
    markerOnScreen(R, TEST_C, at(1000, 0, 2), [0, 0], at(1200, 0, 2), W, H, out);
    expect(out.visible).toBe(true);
    expect(out.x).toBeCloseTo(W / 2, 0);
    expect(Math.abs(out.y - H / 2)).toBeLessThan(20);
  });

  it('puts a place towards +u on the right, and hides one behind the camera', () => {
    const out = { x: 0, y: 0, visible: false };
    markerOnScreen(R, TEST_C, at(1000, 0, 2), [0, 0], at(1200, 60, 2), W, H, out);
    expect(out.visible).toBe(true);
    // +u is on the right when looking along +s, as in the render camera.
    expect(out.x).toBeGreaterThan(W / 2);
    markerOnScreen(R, TEST_C, at(1000, 0, 2), [0, 0], at(800, 0, 2), W, H, out);
    expect(out.visible).toBe(false);
    // Turn round and it is ahead again.
    markerOnScreen(R, TEST_C, at(1000, 0, 2), [Math.PI, 0], at(800, 0, 2), W, H, out);
    expect(out.visible).toBe(true);
    expect(out.x).toBeCloseTo(W / 2, 0);
  });

  it('is hidden for bad input', () => {
    const out = { x: 5, y: 5, visible: true };
    markerOnScreen(R, TEST_C, at(0), [Number.NaN, 0], at(100), W, H, out);
    expect(out.visible).toBe(false);
    markerOnScreen(0, TEST_C, at(0), [0, 0], at(100), W, H, out);
    expect(out.visible).toBe(false);
  });
});
