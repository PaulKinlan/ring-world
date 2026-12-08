import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { evalNearAtmosphere, skyVerticalTau } from '../sky/atmosphere.ts';
import {
  airPathAirmasses,
  intersectRing,
  makeSkyCameraSetup,
  ringAirThicknessM,
} from '../sky/geometry.ts';
import { type SkyPresetId, skyPresetById } from '../sky/presets.ts';

const makePresetRing = (id: SkyPresetId) => skyPresetById(id).spec;

import {
  ATMOS_LUT_MAX_M,
  airmassToLutU,
  buildAtmosLutsCpu,
  computeAtmosSunCos,
  computeAtmosWarmth,
  evalTerrainAtmosphereCpu,
  integrateRayLightCpu,
  lutUToAirmass,
  lutVToSunCos,
  sampleAtmosLutsCpu,
  sunCosToLutV,
  terrainAirPathAirmass,
  terrainAirPathAirmassF32,
} from './lut.ts';

const PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small'];

describe('render-atmosphere LUT coordinate mapping', () => {
  it('round-trips airmass <-> u and sunCos <-> v monotonically across full range', () => {
    let prevU = -1;
    for (const m of [0, 0.001, 0.05, 0.25, 1, 2, 5, 13.3, 30, 60, ATMOS_LUT_MAX_M]) {
      const u = airmassToLutU(m);
      expect(u).toBeGreaterThan(prevU);
      prevU = u;
      expect(lutUToAirmass(u)).toBeCloseTo(m, 6);
    }
    for (const c of [-1, -0.5, 0, 0.5, 0.95, 1]) {
      expect(lutVToSunCos(sunCosToLutV(c))).toBeCloseTo(c, 8);
    }
  });
});

describe('render-atmosphere LUT transmittance & sky-pass match (< 1%)', () => {
  it('transmittance is strictly monotonic with distance for every preset', () => {
    const distancesM = [0, 50, 250, 1_000, 5_000, 20_000, 60_000, 150_000, 400_000];
    for (const preset of PRESETS) {
      const ring = makePresetRing(preset);
      const luts = buildAtmosLutsCpu(ring);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 300, 0);

      // Slightly downward ray along +s hitting the ring floor across the full range.
      const dir = [Math.cos(-0.002), 0, Math.sin(-0.002)] as const;
      let prevT = 1.0001;
      for (const distM of distancesM) {
        const res = evalTerrainAtmosphereCpu(ring, setup, luts, 0, dir[0], dir[1], dir[2], distM);
        expect(res.transmittance, `${preset} d=${distM}`).toBeLessThanOrEqual(prevT);
        if (distM > 0) {
          expect(res.transmittance, `${preset} d=${distM}`).toBeLessThan(prevT);
        }
        prevT = res.transmittance;
      }
      expect(prevT, `${preset} far`).toBeGreaterThan(0);
      expect(prevT, `${preset} far`).toBeLessThan(1);
    }
  });

  it('matches sky pass haze (evalNearAtmosphere) within 1% at the far plane for every preset, solar angle, and warmth', () => {
    const airmasses = [0.05, 0.5, 1.5, 4.0, 10.0, 15.0, 25.0];
    const sunCoses = [-0.9, -0.3, 0.0, 0.45, 0.85, 0.99];
    const states: readonly [number, number][] = [
      [1.0, 0.0], // noon
      [0.45, 0.8], // eclipse / dusk twilight
      [0.02, 0.1], // night
    ];

    for (const preset of PRESETS) {
      const ring = makePresetRing(preset);
      const luts = buildAtmosLutsCpu(ring);
      const verticalTau = skyVerticalTau(ring);

      for (const m of airmasses) {
        const tau = m * verticalTau;
        for (const sunCos of sunCoses) {
          for (const [skyLight, warmth] of states) {
            const lutRes = sampleAtmosLutsCpu(luts, m, sunCos, skyLight, warmth);
            const skyRes = evalNearAtmosphere(
              tau,
              ring.atmosphere.tintRGB,
              ring.star.colorRGB,
              skyLight,
              warmth,
              sunCos,
            );

            expect(
              Math.abs(lutRes.transmittance - skyRes.transmittance),
              `${preset} T m=${m}`,
            ).toBeLessThan(0.01);

            const skyMag = Math.max(
              0.01,
              Math.hypot(skyRes.inScatter[0], skyRes.inScatter[1], skyRes.inScatter[2]),
            );
            const errMag = Math.hypot(
              lutRes.inScatter[0] - skyRes.inScatter[0],
              lutRes.inScatter[1] - skyRes.inScatter[1],
              lutRes.inScatter[2] - skyRes.inScatter[2],
            );
            expect(
              errMag / skyMag,
              `${preset} inScatter relErr m=${m} cos=${sunCos} sl=${skyLight} w=${warmth}`,
            ).toBeLessThan(0.01);
          }
        }
      }
    }
  });

  it('matches sky pass airPathAirmasses.m1 exactly at the cylinder terrain/sky boundary', () => {
    for (const preset of PRESETS) {
      const ring = makePresetRing(preset);
      const noonS = timeForDayFraction(ring, 0, 0.5);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 320, noonS);
      const luts = buildAtmosLutsCpu(ring);
      const localLight = createLightSample();
      lightAtInto(ring, setup.camSNorm * ring.circumferenceM, 0, noonS, localLight);

      // Test rays hitting the ring floor at distances from ~10 km to ~600 km.
      for (const pitch of [-0.03, -0.008, -0.002, 0.001, 0.015]) {
        const dx = Math.cos(pitch);
        const dz = Math.sin(pitch);
        const hit = intersectRing(setup, dx, 0, dz);
        if (!hit || hit.distanceM > 1_000_000) continue;

        const skyAir = airPathAirmasses(
          setup,
          dx,
          0,
          dz,
          hit.distanceM / ring.radiusM,
          Number.POSITIVE_INFINITY,
          true,
        );
        const terrainAir = terrainAirPathAirmass(ring, setup, dx, 0, dz, hit.distanceM);
        expect(terrainAir.airmass, `${preset} pitch=${pitch}`).toBeCloseTo(skyAir.m1, 4);

        const sunCos = computeAtmosSunCos(
          ring.light.kind,
          setup,
          localLight.sunDirLocal,
          dx,
          0,
          dz,
        );
        const warmth = computeAtmosWarmth(
          ring.light.kind,
          localLight.sunVisible,
          localLight.sunDirLocal[2],
        );
        const skyHaze = evalNearAtmosphere(
          skyAir.m1 * skyVerticalTau(ring),
          ring.atmosphere.tintRGB,
          ring.star.colorRGB,
          localLight.skyLight,
          warmth,
          sunCos,
        );
        const lutHaze = sampleAtmosLutsCpu(
          luts,
          terrainAir.airmass,
          sunCos,
          localLight.skyLight,
          warmth,
        );
        expect(Math.abs(lutHaze.transmittance - skyHaze.transmittance)).toBeLessThan(0.005);
        for (let c = 0; c < 3; c++) {
          expect(Math.abs((lutHaze.inScatter[c] ?? 0) - (skyHaze.inScatter[c] ?? 0))).toBeLessThan(
            0.005,
          );
        }
      }
    }
  });

  it('produces exact zero attenuation and zero in-scatter on a vacuum ring (haze = 0 or density = 0)', () => {
    const base = makePresetRing('great');
    for (const ring of [
      { ...base, atmosphere: { ...base.atmosphere, density: 0 } },
      { ...base, atmosphere: { ...base.atmosphere, haze: 0 } },
    ]) {
      const luts = buildAtmosLutsCpu(ring);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 200, 0);
      const res = evalTerrainAtmosphereCpu(ring, setup, luts, 0, 1, 0, 0, 250_000);
      expect(res.transmittance).toBe(1);
      expect(res.inScatter).toEqual([0, 0, 0]);
    }
  });

  it('maintains float32 cancellation-free airmass accuracy on a great ring at 2 m and 50 km altitude', () => {
    const great = makePresetRing('great');
    const airH = ringAirThicknessM(great);

    // Flying at 50 km above the floor looking straight down at terrain (h = 0, dist = 50 km):
    // ray traverses 20 km vacuum then 30 km air => exact airmass = 1.0.
    const highSetup = makeSkyCameraSetup(great, 0, 0, 0, 50_000, 0);
    const f64Down = terrainAirPathAirmass(great, highSetup, 0, 0, -1, 50_000);
    const f32Down = terrainAirPathAirmassF32(great, highSetup, 0, 0, -1, 50_000);
    expect(f64Down.airmass).toBeCloseTo(1.0, 5);
    expect(Math.abs(f32Down - 1.0)).toBeLessThan(1e-4);

    // Ground level (h = 2 m) looking at 30 deg up to a mountain peak at 20 km distance:
    const lowSetup = makeSkyCameraSetup(great, 0, 0, 0, 2, 0);
    const f64Up = terrainAirPathAirmass(great, lowSetup, Math.cos(0.5), 0, Math.sin(0.5), 20_000);
    const f32Up = terrainAirPathAirmassF32(
      great,
      lowSetup,
      Math.cos(0.5),
      0,
      Math.sin(0.5),
      20_000,
    );
    expect(f64Up.airmass).toBeCloseTo(20_000 / airH, 4);
    expect(Math.abs(f32Up - f64Up.airmass)).toBeLessThan(1e-3);

    // Ground level (h = 2 m) looking straight up to a sky-scraping peak at 100 km (> air slab):
    // clamped at air exit (H_air - 2 m) => airmass ≈ 1.0.
    const f32Vert = terrainAirPathAirmassF32(great, lowSetup, 0, 0, 1, 100_000);
    expect(Math.abs(f32Vert - (airH - 2) / airH)).toBeLessThan(1e-4);

    // Dry basin slightly below h = 0 datum (h = -50 m): still inside air slab smoothly.
    const basinSetup = makeSkyCameraSetup(great, 0, 0, 0, -50, 0);
    const basinAir = terrainAirPathAirmassF32(great, basinSetup, 0, 0, 1, 100_000);
    expect(Math.abs(basinAir - (airH + 50) / airH)).toBeLessThan(1e-4);

    // Standing right on the +W/2 rim wall looking outward into vacuum: zero air path.
    const rimSetup = makeSkyCameraSetup(great, 0, 0, 0.5 * great.widthM, 300, 0);
    expect(terrainAirPathAirmass(great, rimSetup, 0, 1, 0, 50_000).airmass).toBe(0);
    expect(terrainAirPathAirmassF32(great, rimSetup, 0, 1, 0, 50_000)).toBe(0);
  });

  it('dims aerial perspective in-scatter under shadow plates on a great ring', () => {
    const great = makePresetRing('great');
    const luts = buildAtmosLutsCpu(great);
    const setup = makeSkyCameraSetup(great, 0, 0, 0, 300, 0);
    const noonS = timeForDayFraction(great, 0, 0.5);
    const edgeS = timeForDayFraction(great, 0, 0.225);
    const nightS = timeForDayFraction(great, 0, 0.0);

    const noonRes = evalTerrainAtmosphereCpu(great, setup, luts, noonS, 1, 0, 0, 120_000);
    const edgeRes = evalTerrainAtmosphereCpu(great, setup, luts, edgeS, 1, 0, 0, 120_000);
    const nightRes = evalTerrainAtmosphereCpu(great, setup, luts, nightS, 1, 0, 0, 120_000);

    const lum = (rgb: readonly [number, number, number]) =>
      0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

    // Optical transmittance depends only on air path, not plate shadow; in-scatter dims strongly.
    expect(nightRes.transmittance).toBeCloseTo(noonRes.transmittance, 6);
    expect(lum(edgeRes.inScatter)).toBeLessThan(lum(noonRes.inScatter));
    expect(lum(nightRes.inScatter)).toBeLessThan(lum(noonRes.inScatter) * 0.1);

    // Simpson ray-light integration matches local light on uniform daylight.
    const integrated = integrateRayLightCpu(great, setup, noonS, 1, 0, 0, 0, 120_000);
    expect(integrated.skyLight).toBeGreaterThan(0.9);
  });
});
