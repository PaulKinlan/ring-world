import { describe, expect, it } from 'vitest';
import { WEATHER_HUD_CSS } from './panel.ts';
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
  });

  it('rejects array payloads and guards NaN/Infinity/-0 across direct formatter calls', () => {
    expect(normalizeWeatherHudDetail([])).toBeNull();
    const negZero = normalizeWeatherHudDetail({
      active: true,
      windDirDeg: -0,
      tempC: -0,
      windSpeedMps: -0,
    });
    expect(negZero).not.toBeNull();
    if (!negZero) return;
    expect(Object.is(negZero.windDirDeg, 0)).toBe(true);
    expect(Object.is(negZero.tempC, 0)).toBe(true);

    const poisoned = {
      ...negZero,
      pressureHpa: Number.NaN,
      windSpeedMps: Number.NaN,
      windDirDeg: Number.POSITIVE_INFINITY,
      cloudCover: Number.NaN,
      visibilityM: Number.NaN,
      stormCellDistM: Number.NaN,
      airDensity: Number.NaN,
    };
    expect(pressureFraction(Number.NaN, 1.2)).toBeGreaterThanOrEqual(0);
    expect(deriveStormSeverity(poisoned)).toBe('calm');
    expect(formatPressureReadout(poisoned)).toBe('1013 hPa →');
    expect(formatWindReadout(poisoned)).toBe('0 m/s N');
    expect(formatStormProximity(poisoned)).not.toContain('NaN');
    expect(formatStormProximity({ ...negZero, visibilityM: 999.6 })).toContain('Vis 1.0 km');
    expect(formatForecastBanner(null as never)).toBe('Fair Sky');
    expect(formatForecastBanner([] as never)).toBe('Fair Sky');

    const protoPayload = Object.create({
      active: true,
      frontPhase: 'squall',
      precipKind: 'rain',
      windSpeedMps: 40,
      pressureHpa: 980,
      forecastSummary: `Storm${String.fromCharCode(0x00, 0x7f, 0x85)}Alert`,
    });
    const normProto = normalizeWeatherHudDetail(protoPayload);
    expect(normProto?.active).toBe(false);
    expect(normProto?.frontPhase).toBe('clear');
    expect(deriveStormSeverity(protoPayload)).toBe('calm');
    expect(formatPressureReadout(protoPayload)).toBe('1013 hPa →');
    expect(formatWindReadout(protoPayload)).toBe('0 m/s N');
    expect(formatForecastBanner(protoPayload)).toBe('Fair Sky');

    const ctrlSummary = normalizeWeatherHudDetail({
      active: true,
      forecastSummary: `${String.fromCharCode(0x07)}Squall${String.fromCharCode(0x7f, 0x85)}Front\n`,
    });
    expect(ctrlSummary?.forecastSummary).toBe('SquallFront');
  });

  it('includes zero-!important Clean View, #3053/#3088 HUD-yield, and complete forced-colors hover/disabled CSS rules', () => {
    expect(WEATHER_HUD_CSS).not.toContain('!important');
    expect(WEATHER_HUD_CSS).toContain(':focus-visible');
    expect(WEATHER_HUD_CSS).toContain('@media (prefers-reduced-motion: reduce)');
    expect(WEATHER_HUD_CSS).toContain('html.aw-clean .aw-panel.aw-p-weather-hud');
    expect(WEATHER_HUD_CSS).toContain('body.aw-clean .aw-panel.aw-p-weather-hud');
    expect(WEATHER_HUD_CSS).toContain('body:has(.aw-ui.aw-clean) .aw-panel.aw-p-weather-hud');
    expect(WEATHER_HUD_CSS).toContain('.aw-ui.aw-clean .aw-panel.aw-p-weather-hud');
    expect(WEATHER_HUD_CSS).toContain('.aw-clean .aw-panel.aw-p-weather-hud');
    expect(WEATHER_HUD_CSS).toContain('100dvw');
    expect(WEATHER_HUD_CSS).toContain('calc(100dvh - 328px)');
    const fcBlock = WEATHER_HUD_CSS.slice(
      WEATHER_HUD_CSS.indexOf('@media (forced-colors: active)'),
    );
    expect(fcBlock).toContain('forced-color-adjust: auto');
    expect(fcBlock).toContain('forced-color-adjust: none');
    expect(fcBlock).toContain('.aw-ui button.aw-wh-btn:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-wh-btn[aria-pressed="true"]:hover:not(:disabled)');
    expect(fcBlock).toContain('.aw-ui button.aw-wh-btn:disabled');
    expect(fcBlock).toContain('color: GrayText;');
    expect(fcBlock).toContain('outline: 2px solid Highlight;');
  });
});
