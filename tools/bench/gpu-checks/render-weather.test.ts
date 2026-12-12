import { describe, expect, it } from 'vitest';
import type { HistSummary } from '../src/types.ts';
import gpuCheck, {
  CLOUD_PRECIP_CEILING_M,
  CLOUD_PRECIP_FADE_START_M,
  clearFastSkipHero,
  hifiStormFlashHero,
  rainStormLaptop,
  snowSquallHero,
  validateWeatherBenchSummary,
  type WeatherBenchValidationInput,
} from './render-weather.ts';

function healthySummary(
  overrides: {
    laptopPass?: HistSummary | null;
    heroSnowPass?: HistSummary | null;
    heroSkipPass?: HistSummary | null;
    flashPassed?: boolean;
  } = {},
): WeatherBenchValidationInput {
  return {
    laptop: [
      {
        scene: rainStormLaptop.id,
        errors: [],
        isSoftwareAdapter: false,
        pass:
          overrides.laptopPass !== undefined
            ? overrides.laptopPass
            : { count: 73, p50: 0.564, p95: 1.358, p99: 2.094, max: 2.127 },
      },
    ],
    hero: [
      {
        scene: snowSquallHero.id,
        errors: [],
        isSoftwareAdapter: false,
        pass:
          overrides.heroSnowPass !== undefined
            ? overrides.heroSnowPass
            : { count: 73, p50: 0.943, p95: 1.803, p99: 1.938, max: 1.949 },
      },
      {
        scene: clearFastSkipHero.id,
        errors: [],
        isSoftwareAdapter: false,
        pass:
          overrides.heroSkipPass !== undefined
            ? overrides.heroSkipPass
            : { count: 72, p50: 0, p95: 0, p99: 0, max: 0 },
      },
    ],
    flashPassed: overrides.flashPassed ?? true,
  };
}

describe('render-weather gpu-check (#1987)', () => {
  it('positions rain, snow, hifi flash, and >5H clear-skip scenes with explicit non-empty keyframes', () => {
    for (const scene of [rainStormLaptop, snowSquallHero, hifiStormFlashHero, clearFastSkipHero]) {
      expect(scene.keyframes.length).toBeGreaterThanOrEqual(2);
      expect(scene.keyframes[0]?.atS).toBe(0);
      expect(scene.keyframes.at(-1)?.atS).toBe(scene.durationS);
    }

    // Active rain/snow scenes sit inside verified storm cells rather than resting at (s=0, u=0).
    expect(rainStormLaptop.keyframes[0]?.pos.ts0).toBe(215_000);
    expect(rainStormLaptop.keyframes[0]?.pos.u).toBe(188_094);
    expect(rainStormLaptop.keyframes[0]?.pos.h).toBe(40);
    expect(rainStormLaptop.flags).toContain('no-render-hifi');
    expect(rainStormLaptop.flags).toContain('no-render-atmosphere');
    expect(rainStormLaptop.flags).toContain('weather-precip');

    expect(snowSquallHero.keyframes[0]?.pos.ts0).toBe(21_500);
    expect(snowSquallHero.keyframes[0]?.pos.u).toBe(153_611);
    expect(snowSquallHero.keyframes[0]?.pos.h).toBe(1_750);
    expect(snowSquallHero.address).toContain('alt=1750');
    // Keep active snow scene below the cloud-deck fade/ceiling so WeatherPass draws snow (#5485).
    for (const kf of snowSquallHero.keyframes) {
      expect(kf.pos.h).toBeLessThanOrEqual(CLOUD_PRECIP_FADE_START_M);
      expect(kf.pos.h).toBeLessThan(CLOUD_PRECIP_CEILING_M);
    }
    expect(snowSquallHero.flags).toContain('no-render-hifi');
    expect(snowSquallHero.flags).toContain('no-render-atmosphere');
    expect(snowSquallHero.flags).toContain('weather-precip');

    expect(clearFastSkipHero.keyframes[0]?.pos.h).toBe(52_000);
    expect(hifiStormFlashHero.flags).toContain('render-hifi');
    expect(gpuCheck.scenes).toHaveLength(3);
  });

  it('rejects 0.000 ms silent zero-draw / coalesced passes while accepting measured active storms', () => {
    expect(() => validateWeatherBenchSummary(healthySummary())).not.toThrow();

    expect(() =>
      validateWeatherBenchSummary(
        healthySummary({ laptopPass: { count: 68, p50: 0, p95: 0, p99: 0, max: 0 } }),
      ),
    ).toThrow(/recorded zero GPU work/i);

    expect(() =>
      validateWeatherBenchSummary(
        healthySummary({ heroSnowPass: { count: 60, p50: 0, p95: 0, p99: 0, max: 0 } }),
      ),
    ).toThrow(/recorded zero GPU work/i);

    expect(() => validateWeatherBenchSummary(healthySummary({ heroSkipPass: null }))).toThrow(
      /did not record any gpu\.weather frames/i,
    );

    expect(() =>
      validateWeatherBenchSummary(
        healthySummary({ heroSkipPass: { count: 60, p50: 0.08, p95: 0.1, p99: 0.12, max: 0.12 } }),
      ),
    ).toThrow(/>5H fast-skip emitted GPU work/i);

    expect(() =>
      validateWeatherBenchSummary(
        healthySummary({ laptopPass: { count: 60, p50: 1.5, p95: 2.2, p99: 2.4, max: 2.5 } }),
      ),
    ).toThrow(/exceeds 2\.00 ms/i);

    expect(() =>
      validateWeatherBenchSummary(
        healthySummary({ heroSnowPass: { count: 60, p50: 1.8, p95: 2.7, p99: 2.9, max: 3.1 } }),
      ),
    ).toThrow(/exceeds 2\.50 ms/i);

    expect(() => validateWeatherBenchSummary(healthySummary({ flashPassed: false }))).toThrow(
      /WCAG <= 3 Hz flash check failed/i,
    );
  });
});
