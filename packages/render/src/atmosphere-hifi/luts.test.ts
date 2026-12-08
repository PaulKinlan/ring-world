// Unit tests for render-atmosphere-hifi CPU mirrors (docs/tasks/render-atmosphere-hifi.md Step 1):
// - Transmittance matches closed-form analytic flat-slab formula within < 0.5%
// - Multiple-scattering table conserves energy (albedo = 1 gives no gain, f_ms < 1)
// - Sky-view & froxel distances increase optical scatter and decrease transmittance monotonically
import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import { HIFI_ATMOS_QUALITY_SETTINGS } from './contracts.ts';
import {
  buildFroxelRaySlicesCpu,
  buildMultiScatterLutCpu,
  buildSkyViewLutCpu,
  buildTransmittanceLutCpu,
  evalMultiScatterPointCpu,
  sampleMultiScatterCpu,
  sampleSkyViewLutCpu,
  sampleTransmittanceLutCpu,
  skyViewElToV,
  transCosToU,
  uToTransCos,
  vToSkyViewEl,
} from './luts.ts';
import { analyticFlatSlabTransmittance, type HifiAtmosParams, hifiAtmosParams } from './model.ts';

describe('render-atmosphere-hifi LUT math & energy conservation', () => {
  it('inverts non-linear transmittance and sky-view coordinate warps accurately', () => {
    for (const cosZ of [-0.15, -0.05, 0, 0.02, 0.25, 0.7, 1.0]) {
      const u = transCosToU(cosZ);
      expect(uToTransCos(u)).toBeCloseTo(cosZ, 6);
    }
    for (const el of [-1.4, -0.4, -0.05, 0, 0.05, 0.4, 1.4]) {
      const v = skyViewElToV(el);
      expect(vToSkyViewEl(v)).toBeCloseTo(el, 6);
    }
  });

  it('matches analytic flat-slab transmittance within 0.5% across heights and zenith angles', () => {
    const great = skyPresetById('great').spec;
    const params = hifiAtmosParams(great);
    const transLut = buildTransmittanceLutCpu(params, 128, 32, 48);

    for (const h of [0, 2_500, 8_000, 18_000]) {
      for (const cosZ of [0.1, 0.25, 0.5, 0.85, 1.0]) {
        const analytic = analyticFlatSlabTransmittance(params, h, cosZ);
        const sampled = sampleTransmittanceLutCpu(transLut, params, h, cosZ);
        for (let c = 0; c < 3; c++) {
          const ref = analytic[c] ?? 1;
          const got = sampled[c] ?? 1;
          const relErr = Math.abs(got - ref) / Math.max(0.05, ref);
          expect(relErr).toBeLessThan(0.005);
        }
      }
    }
  });

  it('conserves energy in the multiple-scattering LUT even at single-scattering albedo = 1', () => {
    const great = skyPresetById('great').spec;
    const base = hifiAtmosParams(great);
    // Construct a lossless, purely conservative medium: albedo = 1 (zero absorption).
    const conservative: HifiAtmosParams = {
      ...base,
      mieExtinction: base.mieScattering,
      ozoneExtinction: [0, 0, 0],
      groundAlbedo: [1, 1, 1],
      starRadiance: [1, 1, 1],
    };
    const transLut = buildTransmittanceLutCpu(conservative, 128, 32, 48);
    const msLut = buildMultiScatterLutCpu(conservative, transLut, 32, 20);

    // Every LUT texel must remain finite, non-negative, and strictly sub-critical (f_ms < 1).
    for (let i = 0; i < msLut.data.length; i += 4) {
      const psiR = msLut.data[i] ?? 0;
      const psiG = msLut.data[i + 1] ?? 0;
      const psiB = msLut.data[i + 2] ?? 0;
      const fAvg = msLut.data[i + 3] ?? 0;
      expect(Number.isFinite(psiR)).toBe(true);
      expect(Number.isFinite(psiG)).toBe(true);
      expect(Number.isFinite(psiB)).toBe(true);
      expect(psiR).toBeGreaterThanOrEqual(0);
      expect(psiG).toBeGreaterThanOrEqual(0);
      expect(psiB).toBeGreaterThanOrEqual(0);
      expect(fAvg).toBeGreaterThanOrEqual(0);
      expect(fAvg).toBeLessThan(1.0);
    }

    // With albedo = 1 in an optically thin slab, scattered power never exceeds incident unit radiance
    // (multiple scattering satisfies radiative balance psi_ms * (1 - f_ms) = L_2nd with no energy gain).
    const thinBase = hifiAtmosParams({
      ...great,
      atmosphere: { ...great.atmosphere, density: 0.15, haze: 0.05 },
    });
    const thinConservative: HifiAtmosParams = {
      ...thinBase,
      mieExtinction: thinBase.mieScattering,
      ozoneExtinction: [0, 0, 0],
      groundAlbedo: [1, 1, 1],
      starRadiance: [1, 1, 1],
    };
    const thinTrans = buildTransmittanceLutCpu(thinConservative, 128, 32, 48);
    const pt = evalMultiScatterPointCpu(thinConservative, thinTrans, 4_000, 0.8, 24);
    for (let c = 0; c < 3; c++) {
      expect(pt.fMs[c]).toBeLessThan(1.0);
      expect(pt.psiMs[c]).toBeGreaterThanOrEqual(pt.l2[c] ?? 0);
      expect((pt.psiMs[c] ?? 0) * (1 - (pt.fMs[c] ?? 0))).toBeCloseTo(pt.l2[c] ?? 0, 6);
      // Bounded by unit collimated irradiance / pi (no runaway amplification).
      expect(pt.psiMs[c]).toBeLessThan(1 / Math.PI + 0.02);
    }
  });

  it('produces monotonic froxel haze & zero attenuation/scatter in vacuum rings', () => {
    const orbital = skyPresetById('orbital').spec;
    const params = hifiAtmosParams(orbital);
    const transLut = buildTransmittanceLutCpu(params);
    const msLut = buildMultiScatterLutCpu(params, transLut);
    const dir: [number, number, number] = [0.996, 0, 0.089];
    const sunDir: [number, number, number] = [0.6, 0, 0.8];

    const froxel = buildFroxelRaySlicesCpu(
      params,
      transLut,
      msLut,
      HIFI_ATMOS_QUALITY_SETTINGS.hero,
      200,
      dir,
      sunDir,
      1.0,
    );
    expect(froxel.distancesM.length).toBe(32);
    expect(froxel.distancesM[0]).toBe(0);
    expect(froxel.transmittances[0]).toBe(1);
    expect(froxel.inScatter[0]).toEqual([0, 0, 0]);
    for (let i = 1; i < froxel.transmittances.length; i++) {
      expect(froxel.transmittances[i]).toBeLessThanOrEqual(
        (froxel.transmittances[i - 1] ?? 1) + 1e-6,
      );
      const prevL = Math.hypot(...(froxel.inScatter[i - 1] ?? [0, 0, 0]));
      const curL = Math.hypot(...(froxel.inScatter[i] ?? [0, 0, 0]));
      expect(curL + 1e-6).toBeGreaterThanOrEqual(prevL);
    }

    // Horizon sky-view sample shows warm low sun vs cool noon sky.
    const skyNoon = buildSkyViewLutCpu(params, transLut, msLut, 2, [0, 0, 1], 1, 96, 48, 20);
    const skyLow = buildSkyViewLutCpu(params, transLut, msLut, 2, [0.999, 0, 0.04], 1, 96, 48, 20);
    const sNoon = sampleSkyViewLutCpu(skyNoon, [0.998, 0, 0.06]);
    const sLow = sampleSkyViewLutCpu(skyLow, [0.998, 0, 0.06]);
    expect(sNoon.inScatter[2]).toBeGreaterThan(sNoon.inScatter[0]);
    expect(sLow.inScatter[0] / Math.max(1e-5, sLow.inScatter[2])).toBeGreaterThan(
      sNoon.inScatter[0] / Math.max(1e-5, sNoon.inScatter[2]),
    );
    expect(sampleMultiScatterCpu(msLut, params, 1000, 0.8)[2]).toBeGreaterThan(0);

    // Vacuum ring: exact zero multi-scatter and unit transmittance.
    const vacParams = hifiAtmosParams({
      ...orbital,
      atmosphere: { ...orbital.atmosphere, haze: 0 },
    });
    const vacTrans = buildTransmittanceLutCpu(vacParams);
    const vacMs = buildMultiScatterLutCpu(vacParams, vacTrans);
    expect(sampleTransmittanceLutCpu(vacTrans, vacParams, 100, 0.1)).toEqual([1, 1, 1]);
    expect(sampleMultiScatterCpu(vacMs, vacParams, 100, 0.5)).toEqual([0, 0, 0]);
  });
});
