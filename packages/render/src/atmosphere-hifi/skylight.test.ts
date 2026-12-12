// Unit tests for render-atmosphere-hifi SkyLight irradiance (docs/tasks/render-atmosphere-hifi.md Step 1):
// - Continuity as the star crosses the horizon (no step jump at el = 0)
// - Includes arch contribution & archBrightness dial modulation
import { timeForDayFraction } from '@arcward/light';
import { describe, expect, it } from 'vitest';
import { skyPresetById } from '../sky/presets.ts';
import { buildMultiScatterLutCpu, buildSkyViewLutCpu, buildTransmittanceLutCpu } from './luts.ts';
import { hifiAtmosParams } from './model.ts';
import { integrateSkyLightCpu } from './skylight.ts';

describe('render-atmosphere-hifi SkyLight irradiance', () => {
  it('stays strictly continuous and monotonic across star horizon crossing', () => {
    const orbital = skyPresetById('orbital').spec;
    const params = hifiAtmosParams(orbital);
    const transLut = buildTransmittanceLutCpu(params, 128, 32, 32);
    const msLut = buildMultiScatterLutCpu(params, transLut, 32, 16);
    const timeNoon = timeForDayFraction(orbital, 0, 0.5);

    const elevations = [-0.1, -0.06, -0.02, -0.005, 0, 0.005, 0.02, 0.06, 0.1];
    const results = elevations.map((el) => {
      const cosEl = Math.sqrt(Math.max(0, 1 - el * el));
      const sunDir: [number, number, number] = [cosEl, 0, el];
      const skyView = buildSkyViewLutCpu(params, transLut, msLut, 2, sunDir, 1, 64, 32, 16);
      return integrateSkyLightCpu(
        orbital,
        params,
        transLut,
        skyView,
        0,
        0,
        2,
        timeNoon,
        sunDir,
        1,
        false,
      );
    });

    const lum = (rgb: readonly [number, number, number]) =>
      0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];

    for (let i = 0; i < results.length; i++) {
      const r = results[i];
      expect(Number.isFinite(lum(r?.up ?? [0, 0, 0]))).toBe(true);
      expect(Number.isFinite(lum(r?.side ?? [0, 0, 0]))).toBe(true);
      expect(Number.isFinite(lum(r?.down ?? [0, 0, 0]))).toBe(true);
      if (i > 0) {
        const prevUp = lum(results[i - 1]?.up ?? [0, 0, 0]);
        const curUp = lum(r?.up ?? [0, 0, 0]);
        // Up-facing sky irradiance increases monotonically as sun rises across the horizon
        // with smooth finite steps (no discontinuous cliff at el = 0).
        expect(curUp).toBeGreaterThanOrEqual(prevUp - 1e-4);
        const stepDelta = curUp - prevUp;
        expect(stepDelta).toBeLessThan(0.25);
      }
    }
    // Check continuity right across el = -0.005 -> +0.005 specifically.
    const justBelow = lum(results[3]?.up ?? [0, 0, 0]);
    const atHorizon = lum(results[4]?.up ?? [0, 0, 0]);
    const justAbove = lum(results[5]?.up ?? [0, 0, 0]);
    expect(Math.abs(atHorizon - justBelow)).toBeLessThan(0.03);
    expect(Math.abs(justAbove - atHorizon)).toBeLessThan(0.03);
  });

  it('includes curved arch radiance modulated by archBrightness dial', () => {
    const small = skyPresetById('small').spec;
    const noonS = timeForDayFraction(small, 0, 0.5);
    const sunDir: [number, number, number] = [0, 0, 1];

    const pOff = hifiAtmosParams(small, {
      hazeScale: 1,
      archBrightness: 0,
    });
    const pOne = hifiAtmosParams(small, {
      hazeScale: 1,
      archBrightness: 1,
    });
    const pHigh = hifiAtmosParams(small, {
      hazeScale: 1,
      archBrightness: 2.5,
    });

    const tLut = buildTransmittanceLutCpu(pOne, 64, 16, 24);
    const msLut = buildMultiScatterLutCpu(pOne, tLut, 16, 12);
    const skyView = buildSkyViewLutCpu(pOne, tLut, msLut, 2, sunDir, 1, 64, 32, 16);

    const sOff = integrateSkyLightCpu(small, pOff, tLut, skyView, 0, 0, 2, noonS, sunDir, 1, false);
    const sOne = integrateSkyLightCpu(small, pOne, tLut, skyView, 0, 0, 2, noonS, sunDir, 1, false);
    const sHigh = integrateSkyLightCpu(
      small,
      pHigh,
      tLut,
      skyView,
      0,
      0,
      2,
      noonS,
      sunDir,
      1,
      false,
    );

    expect(sOne.up[0]).toBeGreaterThan(sOff.up[0]);
    expect(sHigh.up[0]).toBeGreaterThan(sOne.up[0]);
  });
});
