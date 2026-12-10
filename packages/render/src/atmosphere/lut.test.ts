import { createLightSample, lightAtInto, timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { evalFarAtmosphere, evalNearAtmosphere, skyVerticalTau } from '../sky/atmosphere.ts';
import {
  airPathAirmasses,
  intersectRing,
  makeSkyCameraSetup,
  ringAirThicknessM,
} from '../sky/geometry.ts';
import { type SkyPresetId, skyPresetById } from '../sky/presets.ts';
import {
  ATMOS_LUT_HEIGHT,
  ATMOS_LUT_MAX_M,
  ATMOS_LUT_U_BIAS,
  ATMOS_LUT_U_SCALE,
  ATMOS_LUT_V_BIAS,
  ATMOS_LUT_V_SCALE,
  ATMOS_LUT_WIDTH,
  airmassToLutU,
  buildAtmosLutsCpu,
  computeAtmosSunCos,
  computeAtmosWarmth,
  evalTerrainAtmosphereCpu,
  lutUToAirmass,
  lutVToSunCos,
  sampleAtmosLutsCpu,
  sunCosToLutV,
  terrainAirPathAirmasses,
  terrainAirPathAirmassesF32,
  texelCenterUv,
} from './lut.ts';
import {
  atmosPipelineKey,
  PRECOMPILED_ATMOS_KEYS,
  selectAtmosPipelineKey,
  shouldClampAtmosLut,
} from './pass.ts';

const PRESETS: readonly SkyPresetId[] = ['great', 'orbital', 'tuned', 'small'];
const makePresetRing = (id: SkyPresetId) => skyPresetById(id).spec;

/**
 * Exact reference of SkyPass's composed atmospheric extinction and in-scatter
 * (`skyFarAtmosphere` on hit surface followed by `skyNearAtmosphere` on the local air slab).
 */
function evalSkyPassAtmosRef(
  ring: ReturnType<typeof makePresetRing>,
  setup: ReturnType<typeof makeSkyCameraSetup>,
  timeS: number,
  dx: number,
  dy: number,
  dz: number,
  distM: number,
): { transmittance: number; inScatter: [number, number, number] } {
  const skyAir = airPathAirmasses(
    setup,
    dx,
    dy,
    dz,
    distM / ring.radiusM,
    Number.POSITIVE_INFINITY,
    true,
  );
  const verticalTau = skyVerticalTau(ring);
  const halfW = 0.5 * ring.widthM;
  const camU = Math.min(halfW, Math.max(-halfW, setup.u0Norm * halfW));

  let T2 = 1;
  let farScatter: [number, number, number] = [0, 0, 0];
  if (skyAir.m2 > 0 && verticalTau > 0) {
    const tHit = distM / ring.radiusM;
    const phiHit = Math.atan2(tHit * dx, -(tHit * dz - setup.rc));
    const hitSNorm = (((setup.camSNorm + phiHit / (2 * Math.PI)) % 1) + 1) % 1;
    const hitUM = Math.min(halfW, Math.max(-halfW, camU + distM * dy));
    const hitLight = createLightSample();
    lightAtInto(ring, hitSNorm * ring.circumferenceM, hitUM, timeS, hitLight);
    const surfaceLit = hitLight.sunVisible * (0.35 + 0.65 * Math.max(hitLight.sunDirLocal[2], 0));
    const far = evalFarAtmosphere(
      skyAir.m2 * verticalTau,
      ring.atmosphere.tintRGB,
      ring.star.colorRGB,
      surfaceLit,
    );
    T2 = far.transmittance;
    farScatter = far.inScatter;
  }

  let T1 = 1;
  let nearScatter: [number, number, number] = [0, 0, 0];
  if (skyAir.m1 > 0 && verticalTau > 0) {
    const localLight = createLightSample();
    lightAtInto(ring, setup.camSNorm * ring.circumferenceM, camU, timeS, localLight);
    const warmth = computeAtmosWarmth(
      ring.light.kind,
      localLight.sunVisible,
      localLight.sunDirLocal[2],
    );
    const sunCos = computeAtmosSunCos(ring.light.kind, setup, localLight.sunDirLocal, dx, dy, dz);
    const near = evalNearAtmosphere(
      skyAir.m1 * verticalTau,
      ring.atmosphere.tintRGB,
      ring.star.colorRGB,
      localLight.skyLight,
      warmth,
      sunCos,
    );
    T1 = near.transmittance;
    nearScatter = near.inScatter;
  }

  return {
    transmittance: T1 * T2,
    inScatter: [
      farScatter[0] * T1 + nearScatter[0],
      farScatter[1] * T1 + nearScatter[1],
      farScatter[2] * T1 + nearScatter[2],
    ],
  };
}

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
      const noonS = timeForDayFraction(ring, 0, 0.5);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 300, noonS);

      const dir = [Math.cos(-0.002), 0, Math.sin(-0.002)] as const;
      let prevT = 1.0001;
      for (const distM of distancesM) {
        const res = evalTerrainAtmosphereCpu(
          ring,
          setup,
          luts,
          noonS,
          dir[0],
          dir[1],
          dir[2],
          distM,
        );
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

  it('matches sky pass haze (evalNearAtmosphere) within 1% across airmasses, solar angles, and warmth', () => {
    const airmasses = [0.05, 0.5, 1.5, 4.0, 10.0, 15.0, 25.0];
    const sunCoses = [-0.9, -0.3, 0.0, 0.45, 0.85, 0.99];
    const states: readonly [number, number][] = [
      [1.0, 0.0],
      [0.45, 0.8],
      [0.02, 0.1],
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

  it('matches SkyPass through full evalTerrainAtmosphereCpu at noon, dawn, dusk, and eclipse across all presets', () => {
    const dayFracsByPreset: Record<SkyPresetId, readonly number[]> = {
      great: [0.5, 0.225, 0.775, 0.0], // noon, eclipse edge, opposite edge, night
      orbital: [0.5, 0.252, 0.748, 0.0], // noon, dusk, dawn, night
      tuned: [0.5, 0.252, 0.748, 0.0],
      small: [0.5, 0.252, 0.748, 0.0],
      bishop: [0.5, 0.252, 0.748, 0.0],
    };

    for (const preset of PRESETS) {
      const ring = makePresetRing(preset);
      const luts = buildAtmosLutsCpu(ring);

      for (const frac of dayFracsByPreset[preset]) {
        const timeS = timeForDayFraction(ring, 0, frac);
        const setup = makeSkyCameraSetup(ring, 0, 0, 0, 320, timeS);

        for (const pitch of [-0.03, -0.008, -0.002, 0.001, 0.015]) {
          const dx = Math.cos(pitch);
          const dz = Math.sin(pitch);
          const hit = intersectRing(setup, dx, 0, dz);
          if (!hit || hit.distanceM > 1_000_000) continue;

          const skyRef = evalSkyPassAtmosRef(ring, setup, timeS, dx, 0, dz, hit.distanceM);
          const terrainRes = evalTerrainAtmosphereCpu(
            ring,
            setup,
            luts,
            timeS,
            dx,
            0,
            dz,
            hit.distanceM,
          );

          expect(
            Math.abs(terrainRes.transmittance - skyRef.transmittance),
            `${preset} frac=${frac} pitch=${pitch} T`,
          ).toBeLessThan(0.01);

          const skyMag = Math.max(
            0.01,
            Math.hypot(skyRef.inScatter[0], skyRef.inScatter[1], skyRef.inScatter[2]),
          );
          const errMag = Math.hypot(
            terrainRes.inScatter[0] - skyRef.inScatter[0],
            terrainRes.inScatter[1] - skyRef.inScatter[1],
            terrainRes.inScatter[2] - skyRef.inScatter[2],
          );
          expect(
            errMag / skyMag,
            `${preset} frac=${frac} pitch=${pitch} inScatter relErr`,
          ).toBeLessThan(0.01);
        }
      }
    }
  });

  it('matches SkyPass colour for above-atmosphere flight (50 km) and small-ring far-shell re-entry', () => {
    // 1. Above-atmosphere entry (h = 50 km > 30 km air shell): m1 = 0, m2 > 0 shaded via skyFarAtmosphere.
    for (const preset of PRESETS) {
      const ring = makePresetRing(preset);
      const luts = buildAtmosLutsCpu(ring);
      const noonS = timeForDayFraction(ring, 0, 0.5);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 50_000, noonS);

      for (const pitch of [-1.2, -0.5, -0.25]) {
        const dx = Math.cos(pitch);
        const dz = Math.sin(pitch);
        const hit = intersectRing(setup, dx, 0, dz);
        expect(hit, `${preset} hit at 50 km pitch=${pitch}`).not.toBeNull();
        if (!hit) continue;

        const path = terrainAirPathAirmasses(ring, setup, dx, 0, dz, hit.distanceM);
        expect(path.m1, `${preset} above-atmos m1`).toBe(0);
        expect(path.m2, `${preset} above-atmos m2`).toBeGreaterThan(0);

        const skyRef = evalSkyPassAtmosRef(ring, setup, noonS, dx, 0, dz, hit.distanceM);
        const terrainRes = evalTerrainAtmosphereCpu(
          ring,
          setup,
          luts,
          noonS,
          dx,
          0,
          dz,
          hit.distanceM,
        );

        expect(
          Math.abs(terrainRes.transmittance - skyRef.transmittance),
          `${preset} 50km T`,
        ).toBeLessThan(0.005);
        for (let c = 0; c < 3; c++) {
          expect(
            Math.abs((terrainRes.inScatter[c] ?? 0) - (skyRef.inScatter[c] ?? 0)),
            `${preset} 50km inScatter[${c}]`,
          ).toBeLessThan(0.005);
        }
      }
    }

    // 2. Small-ring far-shell re-entry (camera inside air slab, upward ray exits air then re-enters).
    const small = makePresetRing('small');
    const luts = buildAtmosLutsCpu(small);
    const noonS = timeForDayFraction(small, 0, 0.5);
    const setup = makeSkyCameraSetup(small, 0, 0, 0, 320, noonS);
    const pitch = 0.12; // ~7 deg upward: exits 30 km near slab then hits inner arch ~1,200 km away
    const dx = Math.cos(pitch);
    const dz = Math.sin(pitch);
    const hit = intersectRing(setup, dx, 0, dz);
    expect(hit).not.toBeNull();
    if (hit) {
      const path = terrainAirPathAirmasses(small, setup, dx, 0, dz, hit.distanceM);
      expect(path.m1).toBeGreaterThan(0);
      expect(path.m2).toBeGreaterThan(0);

      const skyRef = evalSkyPassAtmosRef(small, setup, noonS, dx, 0, dz, hit.distanceM);
      const terrainRes = evalTerrainAtmosphereCpu(
        small,
        setup,
        luts,
        noonS,
        dx,
        0,
        dz,
        hit.distanceM,
      );
      expect(Math.abs(terrainRes.transmittance - skyRef.transmittance)).toBeLessThan(0.01);
      const skyMag = Math.max(
        0.01,
        Math.hypot(skyRef.inScatter[0], skyRef.inScatter[1], skyRef.inScatter[2]),
      );
      const errMag = Math.hypot(
        terrainRes.inScatter[0] - skyRef.inScatter[0],
        terrainRes.inScatter[1] - skyRef.inScatter[1],
        terrainRes.inScatter[2] - skyRef.inScatter[2],
      );
      expect(errMag / skyMag).toBeLessThan(0.01);
    }
  });

  it('produces exact zero attenuation and zero in-scatter on a vacuum ring (haze = 0 or density = 0)', () => {
    const base = makePresetRing('great');
    for (const ring of [
      { ...base, atmosphere: { ...base.atmosphere, density: 0 } },
      { ...base, atmosphere: { ...base.atmosphere, haze: 0 } },
    ]) {
      const luts = buildAtmosLutsCpu(ring);
      const noonS = timeForDayFraction(ring, 0, 0.5);
      const setup = makeSkyCameraSetup(ring, 0, 0, 0, 200, noonS);
      const res = evalTerrainAtmosphereCpu(ring, setup, luts, noonS, 1, 0, 0, 250_000);
      expect(res.transmittance).toBe(1);
      expect(res.inScatter).toEqual([0, 0, 0]);
    }
  });

  it('maintains float32 cancellation-free airmass accuracy on a great ring at 2 m, 50 km, basin, and rim wall', () => {
    const great = makePresetRing('great');
    const airH = ringAirThicknessM(great);

    // Flying at 50 km above the floor looking straight down at terrain (h = 0, dist = 50 km):
    // ray traverses 20 km vacuum then 30 km air => exact far-shell airmass m2 = 1.0, m1 = 0.
    const highSetup = makeSkyCameraSetup(great, 0, 0, 0, 50_000, 0);
    const f64Down = terrainAirPathAirmasses(great, highSetup, 0, 0, -1, 50_000);
    const f32Down = terrainAirPathAirmassesF32(great, highSetup, 0, 0, -1, 50_000);
    expect(f64Down.m1).toBe(0);
    expect(f64Down.m2).toBeCloseTo(1.0, 5);
    expect(f32Down.m1).toBe(0);
    expect(Math.abs(f32Down.m2 - 1.0)).toBeLessThan(1e-4);

    // Ground level (h = 2 m) looking at 30 deg up to a mountain peak at 20 km distance:
    const lowSetup = makeSkyCameraSetup(great, 0, 0, 0, 2, 0);
    const f64Up = terrainAirPathAirmasses(great, lowSetup, Math.cos(0.5), 0, Math.sin(0.5), 20_000);
    const f32Up = terrainAirPathAirmassesF32(
      great,
      lowSetup,
      Math.cos(0.5),
      0,
      Math.sin(0.5),
      20_000,
    );
    expect(f64Up.m1).toBeCloseTo(20_000 / airH, 4);
    expect(Math.abs(f32Up.m1 - f64Up.m1)).toBeLessThan(1e-3);

    // Ground level (h = 2 m) looking straight up to a sky-scraping peak at 100 km (> air slab):
    // clamped at air exit (H_air - 2 m) => m1 ≈ 1.0, m2 = 0.
    const f32Vert = terrainAirPathAirmassesF32(great, lowSetup, 0, 0, 1, 100_000);
    expect(Math.abs(f32Vert.m1 - (airH - 2) / airH)).toBeLessThan(1e-4);
    expect(f32Vert.m2).toBe(0);

    // Dry basin slightly below h = 0 datum (h = -50 m): still inside air slab smoothly.
    const basinSetup = makeSkyCameraSetup(great, 0, 0, 0, -50, 0);
    const basinAir = terrainAirPathAirmassesF32(great, basinSetup, 0, 0, 1, 100_000);
    expect(Math.abs(basinAir.m1 - (airH + 50) / airH)).toBeLessThan(1e-4);

    // Standing right on the +W/2 rim wall looking outward into vacuum: zero air path.
    const rimSetup = makeSkyCameraSetup(great, 0, 0, 0.5 * great.widthM, 300, 0);
    expect(terrainAirPathAirmasses(great, rimSetup, 0, 1, 0, 50_000)).toEqual({ m1: 0, m2: 0 });
    expect(terrainAirPathAirmassesF32(great, rimSetup, 0, 1, 0, 50_000)).toEqual({ m1: 0, m2: 0 });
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

    expect(nightRes.transmittance).toBeCloseTo(noonRes.transmittance, 6);
    expect(lum(edgeRes.inScatter)).toBeLessThan(lum(noonRes.inScatter));
    expect(lum(nightRes.inScatter)).toBeLessThan(lum(noonRes.inScatter) * 0.1);
  });

  it('matches analytic evalNearAtmosphere accurately at thin-ring extreme airmasses', () => {
    const base = makePresetRing('great');
    const thinRing = {
      ...base,
      atmosphere: { ...base.atmosphere, density: 0.02, haze: 0.5 },
    };
    const luts = buildAtmosLutsCpu(thinRing);
    const tauPerM = skyVerticalTau(thinRing);

    const midFar = sampleAtmosLutsCpu(luts, 160, 0.5, 1.0, 0.25);
    const expectedMidFar = evalNearAtmosphere(
      160 * tauPerM,
      thinRing.atmosphere.tintRGB,
      thinRing.star.colorRGB,
      1.0,
      0.25,
      0.5,
    );
    expect(Math.abs(midFar.transmittance - expectedMidFar.transmittance)).toBeLessThan(0.01);
    const midMag = Math.max(0.01, Math.hypot(...expectedMidFar.inScatter));
    const midErr = Math.hypot(
      midFar.inScatter[0] - expectedMidFar.inScatter[0],
      midFar.inScatter[1] - expectedMidFar.inScatter[1],
      midFar.inScatter[2] - expectedMidFar.inScatter[2],
    );
    expect(midErr / midMag).toBeLessThan(0.01);

    const edgeLut = sampleAtmosLutsCpu(luts, ATMOS_LUT_MAX_M, 0.5, 1.0, 0.25);
    const farAnalytic = sampleAtmosLutsCpu(luts, 320, 0.5, 1.0, 0.25);
    const expectedFar = evalNearAtmosphere(
      320 * tauPerM,
      thinRing.atmosphere.tintRGB,
      thinRing.star.colorRGB,
      1.0,
      0.25,
      0.5,
    );

    expect(farAnalytic.transmittance).toBeCloseTo(expectedFar.transmittance, 6);
    expect(farAnalytic.transmittance).toBeLessThan(edgeLut.transmittance);
    for (let c = 0; c < 3; c++) {
      expect(farAnalytic.inScatter[c]).toBeCloseTo(expectedFar.inScatter[c] ?? 0, 6);
      expect(farAnalytic.inScatter[c]).toBeGreaterThan(edgeLut.inScatter[c] ?? 0);
    }
  });

  it('selects specialized atmosphere pipeline keys matching saturation and slab predicates', () => {
    for (const id of ['great', 'orbital', 'tuned', 'small', 'bishop'] as const) {
      expect(shouldClampAtmosLut(skyVerticalTau(makePresetRing(id))), id).toBe(true);
    }
    expect(shouldClampAtmosLut(0.07999)).toBe(false);
    expect(shouldClampAtmosLut(0.08001)).toBe(true);
    expect(shouldClampAtmosLut(0.01)).toBe(false);

    // Inside slab, lit/night, saturated vs thin.
    expect(selectAtmosPipelineKey(1, 0.001, 29_400, 0.999, Math.fround(0.16), 0.5)).toBe(
      atmosPipelineKey(1, 1, true),
    );
    expect(selectAtmosPipelineKey(1, 0.001, 29_400, 0.999, Math.fround(0.16), 0)).toBe(
      atmosPipelineKey(1, 2, true),
    );
    expect(selectAtmosPipelineKey(1, 0.001, 29_400, 0.999, Math.fround(0.01), 0.5)).toBe(
      atmosPipelineKey(1, 1, false),
    );
    // Float32 skyLight boundary matches WGSL `skyLight > 1e-5`.
    expect(
      selectAtmosPipelineKey(1, 0.001, 29_400, 0.999, Math.fround(0.16), Math.fround(1e-5)),
    ).toBe(atmosPipelineKey(1, 2, true));
    // Above/outside slab collapses near-slab axes and specializes ATMOS_LIGHT_KIND (0/1/2/3).
    expect(selectAtmosPipelineKey(0, 0.001, -20_000, 0.998, Math.fround(0.01), 1)).toBe(
      atmosPipelineKey(2, 2, true),
    );
    expect(selectAtmosPipelineKey(0, 0.001, -20_000, 0.998, Math.fround(0.01), 1, 0)).toBe(
      atmosPipelineKey(2, 2, true, 0),
    );
    expect(selectAtmosPipelineKey(0, 0.001, -20_000, 0.998, Math.fround(0.01), 1, 1)).toBe(
      atmosPipelineKey(2, 2, true, 1),
    );
    expect(selectAtmosPipelineKey(0, 0.001, -20_000, 0.998, Math.fround(0.01), 1, 2)).toBe(
      atmosPipelineKey(2, 2, true, 2),
    );
    // Degenerate microscopic ring (airOverR >= 0.99) collapses to the precompiled dynamic key.
    expect(selectAtmosPipelineKey(1, 0.995, 100, 0.5, Math.fround(0.16), 1)).toBe(
      atmosPipelineKey(0, 0, false),
    );
    // Every branch combination emitted by selectAtmosPipelineKey is precompiled asynchronously in init().
    const precompiled = new Set(PRECOMPILED_ATMOS_KEYS);
    for (const inside of [0, 1]) {
      for (const airOverR of [0.001, 0.995]) {
        for (const airMinusH of [-10, 0, 29_400]) {
          for (const rc of [0, 0.999]) {
            for (const tau of [0.01, 0.16]) {
              for (const skyLight of [0, Math.fround(1e-5), 0.5]) {
                for (const lightKind of [0, 1, 2, 3] as const) {
                  expect(
                    precompiled.has(
                      selectAtmosPipelineKey(
                        inside,
                        airOverR,
                        airMinusH,
                        rc,
                        Math.fround(tau),
                        skyLight,
                        lightKind,
                      ),
                    ),
                  ).toBe(true);
                }
              }
            }
          }
        }
      }
    }

    // Saturation error bound across the LUT-clamp threshold (slowest exp is -0.75 * tau).
    const base = makePresetRing('great');
    const atEdge = evalNearAtmosphere(
      ATMOS_LUT_MAX_M * Math.fround(0.08001),
      base.atmosphere.tintRGB,
      base.star.colorRGB,
      1,
      1,
      1,
    );
    const asymptotic = evalNearAtmosphere(
      1e5,
      base.atmosphere.tintRGB,
      base.star.colorRGB,
      1,
      1,
      1,
    );
    expect(atEdge.transmittance).toBeLessThan(1e-8);
    for (let c = 0; c < 3; c++) {
      expect(Math.abs((atEdge.inScatter[c] ?? 0) - (asymptotic.inScatter[c] ?? 0))).toBeLessThan(
        1e-6,
      );
    }
  });

  it('guards non-finite LUT coordinates and non-positive texel sizes (#668)', () => {
    expect(lutUToAirmass(Number.NaN)).toBe(0);
    expect(lutUToAirmass(Number.POSITIVE_INFINITY)).toBeCloseTo(ATMOS_LUT_MAX_M, 6);
    expect(airmassToLutU(Number.NaN)).toBe(0);
    expect(airmassToLutU(Number.POSITIVE_INFINITY)).toBe(1);
    expect(lutVToSunCos(Number.NaN)).toBe(-1);
    expect(lutVToSunCos(Number.POSITIVE_INFINITY)).toBe(1);
    expect(sunCosToLutV(Number.NaN)).toBe(0.5);
    expect(sunCosToLutV(Number.POSITIVE_INFINITY)).toBe(1);
    expect(sunCosToLutV(Number.NEGATIVE_INFINITY)).toBe(0);
    expect(texelCenterUv(Number.NaN, 256)).toBeCloseTo(0.5 / 256, 8);
    expect(texelCenterUv(0.5, 0)).toBe(0.5);
    expect(texelCenterUv(0.5, Number.NaN)).toBe(0.5);

    for (const m of [0, 0.25, 1, 4, ATMOS_LUT_MAX_M]) {
      const u = airmassToLutU(m);
      expect(u * ATMOS_LUT_U_SCALE + ATMOS_LUT_U_BIAS).toBeCloseTo(
        texelCenterUv(u, ATMOS_LUT_WIDTH),
        6,
      );
    }
    for (const sunCos of [-1, -0.5, 0, 0.5, 1]) {
      expect(sunCos * ATMOS_LUT_V_SCALE + ATMOS_LUT_V_BIAS).toBeCloseTo(
        texelCenterUv(sunCosToLutV(sunCos), ATMOS_LUT_HEIGHT),
        6,
      );
    }
  });

  it('guards non-finite inputs and huge vector overflow in warmth, sunCos, LUT sampling, and airmass paths (#995)', () => {
    const ring = makePresetRing('orbital');
    const setup = makeSkyCameraSetup(ring, 0, 0, 0, 100);
    const luts = buildAtmosLutsCpu(ring);

    expect(computeAtmosWarmth('squares', Number.NaN, 0)).toBe(0);
    expect(computeAtmosWarmth('orbital', 1, Number.NaN)).toBe(0);

    expect(computeAtmosSunCos('squares', setup, [0, 0, 1], Number.NaN, 0, 1)).toBe(0);
    expect(computeAtmosSunCos('orbital', setup, [Number.NaN, 0, 1], 1, 0, 0)).toBe(0);
    expect(computeAtmosSunCos('artificial', setup, [0, 0, 1], 0, 0, Number.NaN)).toBe(0);
    // Huge-magnitude orthogonal/collinear vectors must not overflow dot*invLen to Infinity - Infinity = NaN.
    const hugeCos = computeAtmosSunCos('orbital', setup, [1e200, -1e200, 0], 1e200, 1e200, 0);
    expect(Number.isFinite(hugeCos)).toBe(true);
    expect(Math.abs(hugeCos)).toBeLessThan(1e-6);

    const nanLut = sampleAtmosLutsCpu(luts, Number.NaN, Number.NaN, Number.NaN, Number.NaN);
    expect(nanLut).toEqual({ transmittance: 1, inScatter: [0, 0, 0] });
    const nanLightLut = sampleAtmosLutsCpu(luts, 2, 0.5, Number.NaN, Number.NaN);
    expect(Number.isFinite(nanLightLut.transmittance)).toBe(true);
    expect(nanLightLut.inScatter.every((c) => Number.isFinite(c))).toBe(true);

    expect(terrainAirPathAirmasses(ring, setup, 1, 0, 0, Number.NaN)).toEqual({ m1: 0, m2: 0 });
    expect(terrainAirPathAirmasses(ring, setup, Number.NaN, 0, 0, 5000)).toEqual({ m1: 0, m2: 0 });
    const hugePath = terrainAirPathAirmasses(ring, setup, 1e200, 0, 1e200, 5000);
    expect(Number.isFinite(hugePath.m1)).toBe(true);
    expect(Number.isFinite(hugePath.m2)).toBe(true);

    expect(terrainAirPathAirmassesF32(ring, setup, 1, 0, 0, Number.NaN)).toEqual({ m1: 0, m2: 0 });
    expect(terrainAirPathAirmassesF32(ring, setup, Number.NaN, 0, 0, 5000)).toEqual({
      m1: 0,
      m2: 0,
    });

    const evalNan = evalTerrainAtmosphereCpu(ring, setup, luts, Number.NaN, 1, 0, 0, Number.NaN);
    expect(evalNan).toEqual({ transmittance: 1, inScatter: [0, 0, 0] });
    const evalNanTime = evalTerrainAtmosphereCpu(ring, setup, luts, Number.NaN, 1, 0, 0, 5000);
    expect(Number.isFinite(evalNanTime.transmittance)).toBe(true);
    expect(evalNanTime.inScatter.every((c) => Number.isFinite(c))).toBe(true);
  });
});
