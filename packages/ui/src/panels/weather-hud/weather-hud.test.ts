import { describe, expect, it } from 'vitest';
import {
  BAROMETER_MAX_HPA,
  BAROMETER_MIN_HPA,
  deriveStormSeverity,
  formatForecastBanner,
  formatPressureReadout,
  formatStormProximity,
  formatWindReadout,
  normalizeWeatherHudDetail,
  pressureFraction,
} from './types.ts';

describe('ui-weather-hud sanitization & synoptic formatting', () => {
  it('rejects non-object payloads and clamps non-finite/out-of-range inputs', () => {
    expect(normalizeWeatherHudDetail(null)).toBeNull();
    expect(normalizeWeatherHudDetail('bad')).toBeNull();

    const norm = normalizeWeatherHudDetail({
      active: true,
      pressureHpa: Number.NaN,
      windSpeedMps: 999,
      windDirDeg: -45,
      cloudCover: 3.5,
      precipRate: -2,
      precipKind: 'unknown',
      stormCellDistM: 4_500,
      visibilityM: -50,
      tempC: 250,
      airDensity: 1.2,
    });
    expect(norm).not.toBeNull();
    if (!norm) return;

    expect(norm.active).toBe(true);
    expect(norm.visible).toBe(true);
    expect(norm.pressureHpa).toBeCloseTo(1013.2, 4);
    expect(norm.windSpeedMps).toBe(120);
    expect(norm.windDirDeg).toBe(315);
    expect(norm.cloudCover).toBe(1);
    expect(norm.precipRate).toBe(0);
    expect(norm.precipKind).toBe('none');
    expect(norm.visibilityM).toBe(10);
    expect(norm.tempC).toBe(90);
    expect(deriveStormSeverity(norm)).toBe('warning');
    expect(formatWindReadout(norm)).toBe('120 m/s NW');
    expect(formatStormProximity(norm)).toContain('Storm 4.5 km');
  });

  it('normalizes vacuum rings cleanly and scales barometer fraction within [0, 1]', () => {
    const vac = normalizeWeatherHudDetail({
      active: true,
      airDensity: 0,
      precipKind: 'rain',
      precipRate: 0.9,
      windSpeedMps: 30,
      pressureHpa: 1030,
      stormCellDistM: 500,
    });
    expect(vac).not.toBeNull();
    if (!vac) return;

    expect(vac.frontPhase).toBe('vacuum');
    expect(vac.precipKind).toBe('none');
    expect(vac.precipRate).toBe(0);
    expect(vac.windSpeedMps).toBe(0);
    expect(deriveStormSeverity(vac)).toBe('calm');
    expect(formatForecastBanner(vac)).toBe('Vacuum Ring');
    expect(formatPressureReadout(vac)).toBe('Vacuum · 0 hPa');
    expect(pressureFraction(BAROMETER_MAX_HPA, 0)).toBe(0);

    expect(pressureFraction(BAROMETER_MIN_HPA, 1.2)).toBe(0);
    expect(pressureFraction(BAROMETER_MAX_HPA, 1.2)).toBe(1);
    expect(pressureFraction((BAROMETER_MIN_HPA + BAROMETER_MAX_HPA) / 2, 1.2)).toBeCloseTo(0.5, 4);

    // Reject array payloads, guard nullish/non-finite formatter inputs, and wrap negative windDirDeg.
    expect(normalizeWeatherHudDetail([])).toBeNull();
    expect(pressureFraction(Number.NaN, 1.2)).toBe(0);
    expect(pressureFraction(1013, Number.NaN)).toBe(0);
    expect(deriveStormSeverity(null as never)).toBe('calm');
    expect(formatPressureReadout(null as never)).toBe('Vacuum · 0 hPa');
    expect(formatWindReadout(null as never)).toBe('0 m/s · Airless');
    expect(formatStormProximity(null as never)).toBe('Airless ring envelope');
    expect(formatForecastBanner(null as never)).toBe('Vacuum Ring');
    const negWind = {
      ...vac,
      airDensity: 1.2,
      frontPhase: 'clear' as const,
      windDirDeg: -45,
      windSpeedMps: Number.NaN,
      pressureHpa: Number.NaN,
      stormCellDistM: Number.NaN,
      visibilityM: Number.NaN,
      cloudCover: Number.NaN,
    };
    expect(formatWindReadout(negWind)).toBe('0 m/s NW');
    expect(formatPressureReadout(negWind)).toBe('1013 hPa →');
    expect(formatStormProximity(negWind)).toBe('Clear 0% cloud · Vis 20.0 km');
  });
});
