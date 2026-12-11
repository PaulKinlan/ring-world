import { describe, expect, it } from 'vitest';
import { type CylinderLightSource, isCylinderLightSource } from './cylinder-light.ts';

const windows: CylinderLightSource = {
  kind: 'sun-through-windows',
  bands: 6,
  dayLengthS: 600,
  phase: 0,
  maxTiltRad: 0.8,
};
const lamp: CylinderLightSource = {
  kind: 'axial-line',
  powerWPerM: 5000,
  dayLengthS: 600,
  phase: 0.25,
};

describe('isCylinderLightSource', () => {
  it('accepts well-formed sources of each kind and survives structuredClone', () => {
    expect(isCylinderLightSource(structuredClone(windows))).toBe(true);
    expect(isCylinderLightSource(structuredClone(lamp))).toBe(true);
  });

  it('rejects an unknown kind, non-objects and non-finite numbers', () => {
    expect(isCylinderLightSource({ ...lamp, kind: 'point' })).toBe(false);
    expect(isCylinderLightSource(null)).toBe(false);
    expect(isCylinderLightSource('axial-line')).toBe(false);
    expect(isCylinderLightSource({ ...lamp, powerWPerM: Number.NaN })).toBe(false);
    expect(isCylinderLightSource({ ...lamp, dayLengthS: 0 })).toBe(false);
  });

  it('rejects out-of-range phase, odd or non-integer strip counts and tilt outside (0, pi/2)', () => {
    expect(isCylinderLightSource({ ...lamp, phase: 1 })).toBe(false);
    expect(isCylinderLightSource({ ...lamp, phase: -0.1 })).toBe(false);
    expect(isCylinderLightSource({ ...windows, bands: 3 })).toBe(false);
    expect(isCylinderLightSource({ ...windows, bands: 1 })).toBe(false);
    expect(isCylinderLightSource({ ...windows, bands: 2.5 })).toBe(false);
    expect(isCylinderLightSource({ ...windows, maxTiltRad: 0 })).toBe(false);
    expect(isCylinderLightSource({ ...windows, maxTiltRad: Math.PI / 2 })).toBe(false);
    expect(isCylinderLightSource({ ...lamp, powerWPerM: -1 })).toBe(false);
  });
});
