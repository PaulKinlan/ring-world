import { describe, expect, it } from 'vitest';
import {
  atmosTransmittance,
  evalFarAtmosphere,
  evalNearAtmosphere,
  skyAtmosParams,
} from './atmosphere.ts';
import { skyPresetById } from './presets.ts';

describe('sky shared atmosphere model', () => {
  it('computes monotonically decreasing transmittance with airmass', () => {
    const p = skyAtmosParams(skyPresetById('great').spec);
    let prev = 1.0001;
    for (const m of [0, 0.5, 1, 2, 5, 20, 100]) {
      const T = atmosTransmittance(m, p.verticalTau);
      expect(T).toBeGreaterThanOrEqual(0);
      expect(T).toBeLessThanOrEqual(prev);
      prev = T;
    }
    expect(atmosTransmittance(0, p.verticalTau)).toBe(1);
  });

  it('approaches zero in-scatter in vacuum and bounded luminance at thick horizon', () => {
    const tint: [number, number, number] = [0.175, 0.41, 1];
    const star: [number, number, number] = [1, 0.882, 0.828];

    const vac = evalNearAtmosphere(0, tint, star, 1, 0, 0.5);
    expect(vac.transmittance).toBe(1);
    expect(vac.inScatter).toEqual([0, 0, 0]);

    const zenith = evalNearAtmosphere(0.16, tint, star, 1, 0, 0.2);
    const horizon = evalNearAtmosphere(6.0, tint, star, 1, 0, 0.2);
    // Zenith is bluer (higher B/R ratio) than horizon haze; horizon is brighter overall.
    expect(zenith.inScatter[2] / zenith.inScatter[0]).toBeGreaterThan(
      horizon.inScatter[2] / horizon.inScatter[0],
    );
    expect(horizon.inScatter[0]).toBeGreaterThan(zenith.inScatter[0]);
    expect(horizon.transmittance).toBeLessThan(0.01);

    // Warm twilight shifts horizon toward warmer R/B ratio.
    const twilight = evalNearAtmosphere(4.0, tint, star, 0.6, 0.9, 0.8);
    expect(twilight.inScatter[0] / twilight.inScatter[2]).toBeGreaterThan(
      horizon.inScatter[0] / horizon.inScatter[2],
    );
  });

  it('preserves zero optical depth for vacuum rings (density = 0 or haze = 0)', () => {
    const base = skyPresetById('great').spec;
    const vacDensity = skyAtmosParams({
      ...base,
      atmosphere: { ...base.atmosphere, density: 0, haze: 0.3 },
    });
    expect(vacDensity.verticalTau).toBe(0);
    expect(atmosTransmittance(1000, vacDensity.verticalTau)).toBe(1);
    const scatter = evalNearAtmosphere(0, base.atmosphere.tintRGB, base.star.colorRGB, 1, 0, 1);
    expect(scatter.transmittance).toBe(1);
    expect(scatter.inScatter).toEqual([0, 0, 0]);

    const vacHaze = skyAtmosParams({
      ...base,
      atmosphere: { ...base.atmosphere, density: 1, haze: 0 },
    });
    expect(vacHaze.verticalTau).toBe(0);
  });

  it('produces thin blue far-arch limb scattering without washing out dark ocean albedos', () => {
    const tint: [number, number, number] = [0.175, 0.41, 1];
    const star: [number, number, number] = [1, 0.9, 0.85];
    const lit = evalFarAtmosphere(0.4, tint, star, 1);
    const hazyLit = evalFarAtmosphere(0.6, tint, star, 1);
    const dark = evalFarAtmosphere(0.4, tint, star, 0);
    expect(lit.inScatter[2]).toBeGreaterThan(lit.inScatter[0]);
    expect(hazyLit.inScatter[2]).toBeLessThan(0.2);
    expect(dark.inScatter).toEqual([0, 0, 0]);
  });
});
