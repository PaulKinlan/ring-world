// Unit tests for O'Neill cylinder Option A end-cap geometry, presets, and uniform packing (#2219).
import {
  CIRC_QUANTUM_M,
  CYLINDER_CIRC_QUANTUM_M,
  DEFAULT_RING_ENDS,
  isCylinderLightSource,
} from '@arcward/core';
import { cylinderSourcesFor as shared } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  intersectRimWalls,
  makeSkyCameraSetup,
  ringAirThicknessM,
  writeSkyCameraUniforms,
} from './geometry.ts';
import {
  buildOneillCylinderRingSpec,
  cylinderDayClock,
  cylinderSourcesFor,
  encodeOneillWallSentinel,
  intersectEndCaps,
  intersectExternalSolarMirror,
  isCappedCylinder,
  isOneillWindowStrip,
  ONEILL_CYLINDER_PRESETS,
  ringEndsOf,
  SKY_ENDCAP_SENTINEL,
  windowBandPairCount,
} from './oneill.ts';
import { skyPresetById, withLightKind } from './presets.ts';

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

  it('offers the topopolis preset on closed ends with its own generator, also when banded', () => {
    const topopolis = ONEILL_CYLINDER_PRESETS.topopolis;
    expect(topopolis.ends).toBe('caps');
    expect(topopolis.generator).toBe('topopolis-v1');
    expect(topopolis.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);
    expect(topopolis.circumferenceM).toBeCloseTo(2 * Math.PI * topopolis.radiusM, -4);

    const spec = buildOneillCylinderRingSpec(baseRing, 'topopolis');
    expect(spec.generator).toBe('topopolis-v1');
    expect(spec.radiusM).toBe(topopolis.radiusM);
    // A band count does not turn a topopolis into a banded habitat.
    expect(buildOneillCylinderRingSpec(baseRing, 'topopolis', { bands: 6 }).generator).toBe(
      'topopolis-v1',
    );
  });

  it('exposes physically valid neutral Closed and Deep Cylinder reference presets with legacy aliases (#4855)', () => {
    const closed = ONEILL_CYLINDER_PRESETS['closed-cylinder'];
    expect(closed.label).toBe('Closed Cylinder');
    expect(closed.radiusM).toBe(3_200);
    expect(closed.widthM).toBe(32_000);
    expect(closed.circumferenceM).toBe(20_480);
    expect(closed.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);
    expect(closed.ends).toBe('caps');

    const deep = ONEILL_CYLINDER_PRESETS['deep-cylinder'];
    expect(deep.label).toBe('Deep Cylinder');
    expect(deep.radiusM).toBe(8_000);
    expect(deep.widthM).toBe(50_000);
    expect(deep.circumferenceM).toBe(49_152);
    expect(deep.circumferenceM % CYLINDER_CIRC_QUANTUM_M).toBe(0);
    expect(deep.ends).toBe('caps');

    expect(Object.keys(ONEILL_CYLINDER_PRESETS)).toEqual([
      'closed-cylinder',
      'banded-cylinder',
      'deep-cylinder',
      'topopolis',
    ]);
    expect(ONEILL_CYLINDER_PRESETS['island-three']).toBe(closed);
    expect(ONEILL_CYLINDER_PRESETS['island-three-banded']).toBe(
      ONEILL_CYLINDER_PRESETS['banded-cylinder'],
    );
    expect(ONEILL_CYLINDER_PRESETS.rama).toBe(deep);

    const spec = buildOneillCylinderRingSpec(baseRing, 'closed-cylinder');
    expect(spec.ends).toBe('caps');
    expect(spec.bands).toBe(1);
    expect(spec.generator).toBe('oneill-habitat-v1');
    expect(spec.rimWallHeightM).toBe(0);
    expect(spec.radiusM).toBe(3_200);
    expect(spec.widthM).toBe(32_000);
    expect(spec.circumferenceM).toBe(20_480);
    expect(spec.spinMps).toBeCloseTo(Math.sqrt(9.80665 * 3_200), 5);
    expect(spec.rotationS).toBeCloseTo((2 * Math.PI * 3_200) / spec.spinMps, 4);

    const terrainSafe = buildOneillCylinderRingSpec(baseRing, 'deep-cylinder', {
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

  it('encodes Option B window bands (bands = 6 -> 3 land + 3 window strips) and intersects external 45° solar mirrors', () => {
    // Open ring & Option A continuous land have 0 window pairs.
    expect(windowBandPairCount(baseRing)).toBe(0);
    expect(windowBandPairCount({ ends: 'caps', bands: 1 })).toBe(0);
    expect(windowBandPairCount({ ends: 'caps', bands: 1, generator: 'oneill-banded-v1' })).toBe(0);
    expect(encodeOneillWallSentinel({ ends: 'caps', bands: 1 })).toBe(SKY_ENDCAP_SENTINEL);

    // Defaulted Option B (`ends: 'caps'` + `oneill-banded-v1` with omitted or NaN `bands`) normalizes to 3 pairs (3L+3W).
    expect(windowBandPairCount({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(3);
    expect(
      windowBandPairCount({ ends: 'caps', bands: Number.NaN, generator: ' ONeill-Banded-V1 ' }),
    ).toBe(3);
    expect(encodeOneillWallSentinel({ ends: 'caps', generator: 'oneill-banded-v1' })).toBe(-4);
    expect(isOneillWindowStrip({ ends: 'caps', generator: 'oneill-banded-v1' }, 0.25)).toBe(true);
    expect(isOneillWindowStrip({ ends: 'caps', generator: 'oneill-banded-v1' }, 0.05)).toBe(false);
    // Open rings never activate Option B window strips even if generator is set.
    expect(windowBandPairCount({ ends: 'rim', generator: 'oneill-banded-v1' })).toBe(0);

    const banded = buildOneillCylinderRingSpec(baseRing, 'island-three-banded');
    expect(banded.ends).toBe('caps');
    expect(banded.bands).toBe(6);
    expect(banded.generator).toBe('oneill-banded-v1');
    expect(windowBandPairCount(banded)).toBe(3);
    expect(encodeOneillWallSentinel(banded)).toBe(-4);

    // Exact 60° alternating land (even 1/6) vs window (odd 1/6) strip predicate matching oneill-banded-v1.
    expect(isOneillWindowStrip(banded, 0.05)).toBe(false); // Strip 0: Land
    expect(isOneillWindowStrip(banded, 0.25)).toBe(true); // Strip 1: Window
    expect(isOneillWindowStrip(banded, 0.4)).toBe(false); // Strip 2: Land
    expect(isOneillWindowStrip(banded, 0.58)).toBe(true); // Strip 3: Window
    expect(isOneillWindowStrip(banded, 0.75)).toBe(false); // Strip 4: Land
    expect(isOneillWindowStrip(banded, 0.92)).toBe(true); // Strip 5: Window
    // Wrap-safe negative & >1 sNorm.
    expect(isOneillWindowStrip(banded, -0.08)).toBe(true);
    expect(isOneillWindowStrip(banded, 1.25)).toBe(true);
    expect(isOneillWindowStrip(baseRing, 0.25)).toBe(false);

    // Uniform packing carries -4 in sky.shell.x (zero layout change).
    const buf = new Float32Array(16);
    writeSkyCameraUniforms(banded, 0, 0, 0, 100, 0, 0.25, buf, 0);
    expect(buf[8]).toBe(-4);

    // Ray passing through the overhead window strip (sNorm = 0.58, stripIdx = 1, sCenter = 0.5833)
    // aimed outward toward the +W/2 hinged 45° external solar mirror hits cleanly at tMirror > tRing.
    const setup = makeSkyCameraSetup(banded, 0, 0, 0, 1_600);
    // Overhead window center is at phi = (0.583333 - 0)*2pi ≈ 3.665 rad; outward radial (sin(phi), 0, -cos(phi)).
    const phiWin = (1.75 / 3) * 2 * Math.PI;
    const outX = Math.sin(phiWin);
    const outZ = -Math.cos(phiWin);
    const dy = 0.35;
    const len = Math.hypot(outX, dy, outZ);
    const hit = intersectExternalSolarMirror(
      setup,
      outX / len,
      dy / len,
      outZ / len,
      0.5,
      1.75 / 3,
      3,
    );
    expect(hit).not.toBeNull();
    expect(hit?.tRadius).toBeGreaterThan(0.5);
    expect(hit?.uPanel).toBeGreaterThan(0);
    expect(hit?.uPanel).toBeLessThan(1);
    expect(Math.abs(hit?.vPanel ?? 99)).toBeLessThan(1);

    // Ray pointing away from the mirror misses cleanly; open rings & NaN inputs return null.
    expect(
      intersectExternalSolarMirror(setup, -outX / len, -0.8, -outZ / len, 0.5, 1.75 / 3, 3),
    ).toBeNull();
    expect(intersectExternalSolarMirror(setup, Number.NaN, 0, 1, 0.5, 0.58, 3)).toBeNull();
  });
});

describe('O’Neill cylinder light source lists (decision 2026-12-11-cylinder-light-scenario-sources)', () => {
  const baseRing = skyPresetById('orbital').spec;
  const orbital = baseRing.light.kind === 'orbital' ? baseRing.light.orbit : null;

  it('leaves the open ring and any spec not built from a cylinder preset without sources', () => {
    expect(baseRing.lightSources).toBeUndefined();
    expect(withLightKind(baseRing, 'artificial').lightSources).toBeUndefined();
  });

  it('takes the day clock from the base light scheme, else the spin period', () => {
    expect(orbital).not.toBeNull();
    expect(cylinderDayClock(baseRing)).toEqual({
      dayLengthS: orbital?.dayLengthS,
      phase: (orbital?.phase ?? 0) / (2 * Math.PI),
    });
    const artificial = withLightKind(baseRing, 'artificial');
    const art = artificial.light.kind === 'artificial' ? artificial.light.artificial : null;
    expect(cylinderDayClock(artificial)).toEqual({
      dayLengthS: art?.dayLengthS,
      phase: (art?.phase ?? 0) / (2 * Math.PI),
    });
    const squares = withLightKind(baseRing, 'squares');
    expect(cylinderDayClock(squares)).toEqual({ dayLengthS: squares.rotationS, phase: 0 });
  });

  it('converts the scheme phase from radians to a day fraction, as the light package reads it', () => {
    // OrbitalLight.phase and ArtificialLight.phase are radians (safeDayFrac divides by 2 pi).
    if (baseRing.light.kind !== 'orbital') throw new Error('orbital preset expected');
    const quarter = {
      ...baseRing,
      light: { kind: 'orbital' as const, orbit: { ...baseRing.light.orbit, phase: Math.PI / 2 } },
    };
    expect(cylinderDayClock(quarter).phase).toBeCloseTo(0.25, 12);
    const negative = {
      ...baseRing,
      light: { kind: 'orbital' as const, orbit: { ...baseRing.light.orbit, phase: -Math.PI / 2 } },
    };
    expect(cylinderDayClock(negative).phase).toBeCloseTo(0.75, 12);
    const wrapped = {
      ...baseRing,
      light: { kind: 'orbital' as const, orbit: { ...baseRing.light.orbit, phase: 5 * Math.PI } },
    };
    expect(cylinderDayClock(wrapped).phase).toBeCloseTo(0.5, 12);
  });

  it('lights continuous presets with one axial lamp at about one solar constant on the wall', () => {
    for (const id of ['island-three', 'rama', 'topopolis'] as const) {
      const spec = buildOneillCylinderRingSpec(baseRing, id);
      const radiusM = ONEILL_CYLINDER_PRESETS[id].radiusM;
      expect(spec.lightSources).toEqual([
        {
          kind: 'axial-line',
          powerWPerM: 1_000 * 2 * Math.PI * radiusM,
          dayLengthS: orbital?.dayLengthS,
          phase: orbital?.phase,
        },
      ]);
    }
  });

  it('lights the banded preset with one sun-through-windows source and 45 degree mirrors', () => {
    const spec = buildOneillCylinderRingSpec(baseRing, 'island-three-banded');
    expect(spec.lightSources).toEqual([
      {
        kind: 'sun-through-windows',
        bands: 6,
        dayLengthS: orbital?.dayLengthS,
        phase: orbital?.phase,
        maxTiltRad: Math.PI / 4,
      },
    ]);
  });

  it('follows opts.bands: strips give windows, one band gives the lamp', () => {
    const banded = buildOneillCylinderRingSpec(baseRing, 'rama', { bands: 4 });
    expect(banded.lightSources?.map((s) => s.kind)).toEqual(['sun-through-windows']);
    expect(banded.lightSources?.[0]).toMatchObject({ bands: 4 });
    // An odd count means that many land and window pairs, as windowBandPairCount reads it.
    expect(
      buildOneillCylinderRingSpec(baseRing, 'topopolis', { bands: 3 }).lightSources?.[0],
    ).toMatchObject({ kind: 'sun-through-windows', bands: 6 });
    const flat = buildOneillCylinderRingSpec(baseRing, 'island-three-banded', { bands: 1 });
    expect(flat.lightSources?.map((s) => s.kind)).toEqual(['axial-line']);
  });

  it('builds only well-formed sources that survive structuredClone, on every preset and clock', () => {
    const clocks = [
      baseRing,
      withLightKind(baseRing, 'artificial'),
      withLightKind(baseRing, 'squares'),
    ];
    for (const base of clocks) {
      for (const id of Object.keys(
        ONEILL_CYLINDER_PRESETS,
      ) as (keyof typeof ONEILL_CYLINDER_PRESETS)[]) {
        for (const bands of [undefined, 1, 2, 6]) {
          const spec = buildOneillCylinderRingSpec(base, id, bands === undefined ? {} : { bands });
          expect(spec.lightSources?.length).toBe(1);
          for (const src of spec.lightSources ?? []) expect(isCylinderLightSource(src)).toBe(true);
          expect(structuredClone(spec).lightSources).toEqual(spec.lightSources);
        }
      }
    }
  });
});

describe('cylinder light sources agree with @arcward/ringspec (task ringspec-capped-link-defaults)', () => {
  it('builds the same sources as a generated capped spec for every even strip count', () => {
    const clock = { dayLengthS: 86_400, phase: 0.25 };
    for (const bands of [1, 2, 4, 6, 8, 10, 12]) {
      for (const radiusM of [1_000, 3_259.5, 7_822.8, 100_000]) {
        expect(cylinderSourcesFor(radiusM, clock, bands)).toEqual(shared(radiusM, clock, bands));
      }
    }
  });
});
