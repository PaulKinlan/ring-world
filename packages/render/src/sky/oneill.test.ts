// Unit tests for O'Neill cylinder Option A end-cap geometry, presets, and uniform packing (#2219).
import { CIRC_QUANTUM_M } from '@arcward/core';
import { describe, expect, it } from 'vitest';
import {
  intersectRimWalls,
  makeSkyCameraSetup,
  ringAirThicknessM,
  writeSkyCameraUniforms,
} from './geometry.ts';
import {
  buildOneillCylinderRingSpec,
  CYLINDER_CIRC_QUANTUM_M,
  DEFAULT_RING_ENDS,
  intersectEndCaps,
  isCappedCylinder,
  ONEILL_CYLINDER_PRESETS,
  ringEndsOf,
  SKY_ENDCAP_SENTINEL,
} from './oneill.ts';
import { skyPresetById } from './presets.ts';

describe('render/sky O’Neill cylinder end-cap geometry & presets (#2219)', () => {
  const baseRing = skyPresetById('orbital').spec;

  it('defaults omitted or unknown ends to rim and identifies caps cleanly', () => {
    expect(ringEndsOf(undefined)).toBe(DEFAULT_RING_ENDS);
    expect(ringEndsOf(null)).toBe('rim');
    expect(ringEndsOf(baseRing)).toBe('rim');
    expect(ringEndsOf({ ends: 'rim' })).toBe('rim');
    expect(ringEndsOf({ ends: 'other' })).toBe('rim');
    expect(isCappedCylinder(baseRing)).toBe(false);
    expect(ringEndsOf({ ends: 'caps' })).toBe('caps');
    expect(isCappedCylinder({ ends: 'caps' })).toBe(true);
  });

  it('exposes physically valid Island Three and Rama reference presets', () => {
    const islandThree = ONEILL_CYLINDER_PRESETS['island-three'];
    expect(islandThree.radiusM).toBe(3_200);
    expect(islandThree.widthM).toBe(32_000);
    expect(islandThree.circumferenceM).toBe(20_480);
    expect(islandThree.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);
    expect(islandThree.ends).toBe('caps');

    const rama = ONEILL_CYLINDER_PRESETS.rama;
    expect(rama.radiusM).toBe(8_000);
    expect(rama.widthM).toBe(50_000);
    expect(rama.circumferenceM).toBe(49_152);
    expect(rama.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);
    expect(rama.ends).toBe('caps');

    const spec = buildOneillCylinderRingSpec(baseRing, 'island-three');
    expect(spec.ends).toBe('caps');
    expect(spec.bands).toBe(1);
    expect(spec.generator).toBe('oneill-habitat-v1');
    expect(spec.rimWallHeightM).toBe(0);
    expect(spec.radiusM).toBe(3_200);
    expect(spec.widthM).toBe(32_000);
    expect(spec.circumferenceM).toBe(20_480);
    expect(spec.spinMps).toBeCloseTo(Math.sqrt(9.80665 * 3_200), 5);
    expect(spec.rotationS).toBeCloseTo((2 * Math.PI * 3_200) / spec.spinMps, 4);

    const terrainSafe = buildOneillCylinderRingSpec(baseRing, 'rama', {
      terrainSafeCircumference: true,
    });
    expect(terrainSafe.radiusM).toBe(8_000);
    expect(terrainSafe.widthM).toBe(50_000);
    expect(terrainSafe.circumferenceM).toBe(CIRC_QUANTUM_M);
    expect(terrainSafe.ends).toBe('caps');
  });

  it('fills closed cylinders with interior atmosphere and packs wallOverR = -1 sentinel without altering open rings', () => {
    const openSetup = makeSkyCameraSetup(baseRing, 0, 0, 0, 100);
    expect(openSetup.ends).toBe('rim');
    const openBuf = new Float32Array(16);
    writeSkyCameraUniforms(baseRing, 0, 0, 0, 100, 0, 0.25, openBuf, 0);
    expect(openBuf[8]).toBeGreaterThanOrEqual(0);
    expect(openBuf[9]).toBeCloseTo(ringAirThicknessM(baseRing) / baseRing.radiusM, 6);
    expect(openBuf[11]).toBeCloseTo(0.25, 6);

    const islandThree = buildOneillCylinderRingSpec(baseRing, 'island-three');
    expect(ringAirThicknessM(islandThree)).toBe(3_200);

    const capSetup = makeSkyCameraSetup(islandThree, 0, 0, 0, 100);
    expect(capSetup.ends).toBe('caps');
    const capBuf = new Float32Array(16);
    writeSkyCameraUniforms(islandThree, 0, 0, 0, 100, 0, 0.25, capBuf, 0);
    expect(capBuf[4]).toBeCloseTo(islandThree.widthM / (2 * islandThree.radiusM), 6);
    expect(capBuf[8]).toBe(SKY_ENDCAP_SENTINEL);
    expect(capBuf[9]).toBeCloseTo(1.0, 6);
    expect(capBuf[10]).toBeCloseTo((1 - 100 / 3_200) ** 2, 5);
    // Extinction verticalTau scales down with airM / idealAirM so extinction/m stays physical.
    expect(capBuf[11]).toBeGreaterThan(0);
    expect(capBuf[11]).toBeLessThan(0.25);
  });

  it('hits both +W/2 and -W/2 closed end caps from inside and never hits open rim walls', () => {
    const islandThree = buildOneillCylinderRingSpec(baseRing, 'island-three');
    const setup = makeSkyCameraSetup(islandThree, 0, 0, 0, 100);

    // Looking purely along +u from (u=0, h=100) hits the +W/2 cap at distance = 16,000 m, rNorm = (3200-100)/3200.
    const posHit = intersectEndCaps(setup, 0, 1, 0);
    expect(posHit).not.toBeNull();
    expect(posHit?.sideSign).toBe(1);
    expect(posHit?.outer).toBe(false);
    expect(posHit?.distanceM).toBeCloseTo(16_000, 3);
    expect(posHit?.rNorm).toBeCloseTo(3_100 / 3_200, 5);
    expect(intersectRimWalls(setup, 0, 1, 0)).toBeNull();

    // Looking along -u hits the -W/2 cap.
    const negHit = intersectEndCaps(setup, 0, -1, 0);
    expect(negHit).not.toBeNull();
    expect(negHit?.sideSign).toBe(-1);
    expect(negHit?.outer).toBe(false);
    expect(negHit?.distanceM).toBeCloseTo(16_000, 3);

    // Aiming directly at the central zero-g hub on the +W/2 end cap: (0, +16000, +3100).
    const hubLen = Math.hypot(16_000, 3_100);
    const hubHit = intersectEndCaps(setup, 0, 16_000 / hubLen, 3_100 / hubLen);
    expect(hubHit).not.toBeNull();
    expect(hubHit?.rNorm).toBeLessThan(1e-5);
    expect(hubHit?.distanceM).toBeCloseTo(hubLen, 3);

    // Aiming straight down into the floor misses the end-cap disc (r > R at the end-cap plane).
    expect(intersectEndCaps(setup, 0, 0.1, -0.995)).toBeNull();
    // Open rings never hit end caps.
    const openSetup = makeSkyCameraSetup(baseRing, 0, 0, 0, 100);
    expect(intersectEndCaps(openSetup, 0, 1, 0)).toBeNull();
  });

  it('hits exterior end-cap bulkhead from outside |u| > W/2 and guards non-finite rays', () => {
    const rama = buildOneillCylinderRingSpec(baseRing, 'rama');
    const outsideSetup = makeSkyCameraSetup(rama, 0, 0, 35_000, 8_000);
    const extHit = intersectEndCaps(outsideSetup, 0, -1, 0);
    expect(extHit).not.toBeNull();
    expect(extHit?.sideSign).toBe(1);
    expect(extHit?.outer).toBe(true);
    expect(extHit?.distanceM).toBeCloseTo(10_000, 3);
    expect(extHit?.rNorm).toBeLessThan(1e-5);

    // Looking away from the cylinder from outside misses.
    expect(intersectEndCaps(outsideSetup, 0, 1, 0)).toBeNull();
    // Non-finite and degenerate rays safely return null.
    expect(intersectEndCaps(outsideSetup, Number.NaN, -1, 0)).toBeNull();
    expect(intersectEndCaps(outsideSetup, 0, Number.POSITIVE_INFINITY, 0)).toBeNull();
    expect(intersectEndCaps(outsideSetup, 0, 0, 0)).toBeNull();
  });
});
