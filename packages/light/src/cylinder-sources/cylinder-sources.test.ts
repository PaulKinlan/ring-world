import type { AxialLine, SunThroughWindows } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  axialLineIrradiance,
  cylinderSourcesIrradiance,
  sunThroughWindowsIrradiance,
  windowMirrorState,
} from './cylinder-sources.ts';

const DAY = 1000;
const windows: SunThroughWindows = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: DAY,
  phase: 0,
  maxTiltRad: 0.6,
};
const noon = 0.5 * DAY;
const STEPS = 3600;

function floorIntegral(src: SunThroughWindows, timeS: number): number {
  let sum = 0;
  for (let i = 0; i < STEPS; i++)
    sum += sunThroughWindowsIrradiance(src, ((i + 0.5) / STEPS) * 2 * Math.PI, timeS);
  return sum * ((2 * Math.PI) / STEPS);
}

describe('window mirror state', () => {
  it('is closed at night, open and untilted at noon, and swings from one side to the other', () => {
    expect(windowMirrorState(windows, 0).open).toBe(0);
    expect(windowMirrorState(windows, 0.9 * DAY).open).toBe(0);
    const mid = windowMirrorState(windows, noon);
    expect(mid.open).toBe(1);
    expect(mid.tiltRad).toBeCloseTo(0, 12);
    expect(windowMirrorState(windows, 0.4 * DAY).tiltRad).toBeLessThan(0);
    expect(windowMirrorState(windows, 0.6 * DAY).tiltRad).toBeGreaterThan(0);
  });
});

describe('sun through windows', () => {
  it('is dark at night and lights the land strip opposite each window at noon', () => {
    expect(sunThroughWindowsIrradiance(windows, 0.3, 0)).toBe(0);
    const strip = (2 * Math.PI) / windows.bands;
    // Window j=1 is centred at 1.5 strips; noon beams land on the opposite side.
    const opposite = 1.5 * strip + Math.PI;
    expect(sunThroughWindowsIrradiance(windows, opposite, noon)).toBeCloseTo(1, 6);
    // The centre of a strip between landing patches is unlit when the patches do not cover it.
    const dark = sunThroughWindowsIrradiance(windows, opposite + strip, noon);
    expect(dark).toBeCloseTo(0, 6);
  });

  it('conserves power: floor flux equals window flux whatever the mirror tilt', () => {
    const windowsFlux = (windows.bands / 2) * ((2 * Math.PI) / windows.bands);
    for (const f of [0.35, 0.45, 0.5, 0.6, 0.7]) {
      const t = f * DAY;
      const { open } = windowMirrorState(windows, t);
      const { tiltRad } = windowMirrorState(windows, t);
      // Window flux entering = open * cos(tilt) * arc width, which is what the floor receives.
      const expected = windowsFlux * open * Math.cos(tiltRad);
      expect(floorIntegral(windows, t)).toBeCloseTo(expected, 1);
    }
  });

  it('moves the lit patch round the floor as the mirror tilts, mirror-symmetrically about noon', () => {
    const strip = (2 * Math.PI) / windows.bands;
    const opposite = 1.5 * strip + Math.PI;
    const before = windowMirrorState(windows, 0.4 * DAY).tiltRad;
    const after = windowMirrorState(windows, 0.6 * DAY).tiltRad;
    expect(before).toBeCloseTo(-after, 9);
    const a = sunThroughWindowsIrradiance(windows, opposite - 2 * before, 0.4 * DAY);
    const b = sunThroughWindowsIrradiance(windows, opposite - 2 * after, 0.6 * DAY);
    expect(a).toBeCloseTo(b, 9);
    expect(a).toBeGreaterThan(0.5);
  });
});

describe('axial line', () => {
  const lamp: AxialLine = { kind: 'axial-line', powerWPerM: 1000, dayLengthS: DAY, phase: 0 };

  it('spreads its power over the wall and follows the day', () => {
    expect(axialLineIrradiance(lamp, 4000, 0)).toBe(0);
    const peak = axialLineIrradiance(lamp, 4000, noon);
    expect(peak).toBeCloseTo(1000 / (2 * Math.PI * 4000), 12);
    expect(axialLineIrradiance(lamp, 8000, noon)).toBeCloseTo(peak / 2, 12);
  });
});

describe('cylinder sources', () => {
  it('adds window fractions and lamp irradiance separately', () => {
    const lamp: AxialLine = { kind: 'axial-line', powerWPerM: 500, dayLengthS: DAY, phase: 0 };
    const out = cylinderSourcesIrradiance([windows, lamp], 4000, 0, noon);
    expect(out.lampWPerM2).toBeGreaterThan(0);
    expect(out.windowFraction).toBeGreaterThanOrEqual(0);
    expect(cylinderSourcesIrradiance([], 4000, 0, noon)).toEqual({
      windowFraction: 0,
      lampWPerM2: 0,
    });
  });
});
