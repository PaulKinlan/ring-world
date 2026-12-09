import { TILE_BASE_M } from '@arcward/core';
import { dexp, dsqrt } from '@arcward/detmath';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import {
  climateInto,
  createClimateSample,
  LAPSE_C_PER_M,
  ringClimate,
} from '../climate/climate.ts';
import { ringContext } from '../context/ring-context.ts';
import {
  createWeatherSample,
  sampleWeatherBand,
  WEATHER_FLAG,
  type WeatherSample,
  weatherAt,
  weatherInto,
} from './index.ts';
import { setWeatherBandWasmDisabled, tryAcquireWeatherBandSynBuffer } from './wasm/runtime.ts';

const ctxFor = (name: string, overrides = presets.small) =>
  ringContext(ringSpecFromName(name, overrides).spec);

function expectFiniteSample(s: WeatherSample, highAlt = false): void {
  expect(Number.isNaN(s.precipRate)).toBe(false);
  expect(Number.isNaN(s.windS_mps)).toBe(false);
  expect(Number.isNaN(s.windU_mps)).toBe(false);
  expect(Number.isNaN(s.cloudCover)).toBe(false);
  expect(Number.isNaN(s.visibilityM)).toBe(false);
  expect(Number.isNaN(s.stormCellDistM)).toBe(false);
  expect(Number.isNaN(s.seasonPhase)).toBe(false);
  expect(Number.isNaN(s.tempC)).toBe(false);
  expect(Number.isNaN(s.airDensity)).toBe(false);

  expect(Number.isFinite(s.precipRate)).toBe(true);
  expect(Number.isFinite(s.windS_mps)).toBe(true);
  expect(Number.isFinite(s.windU_mps)).toBe(true);
  expect(Number.isFinite(s.cloudCover)).toBe(true);
  expect(Number.isFinite(s.seasonPhase)).toBe(true);
  expect(Number.isFinite(s.tempC)).toBe(true);
  expect(Number.isFinite(s.airDensity)).toBe(true);

  expect(s.precipRate).toBeGreaterThanOrEqual(0);
  expect(s.precipRate).toBeLessThanOrEqual(1);
  if (s.precipKind === 'none') {
    expect(s.precipRate).toBe(0);
  } else {
    expect(s.precipRate).toBeGreaterThan(0);
  }
  expect(s.cloudCover).toBeGreaterThanOrEqual(0);
  expect(s.cloudCover).toBeLessThanOrEqual(1);
  expect(s.seasonPhase).toBeGreaterThanOrEqual(0);
  expect(s.seasonPhase).toBeLessThan(1);
  expect(s.airDensity).toBeGreaterThan(0);
  expect(s.airDensity).toBeLessThanOrEqual(1);
  expect(s.stormCellDistM).toBeGreaterThanOrEqual(0);
  if (highAlt) {
    expect(s.precipKind).toBe('none');
    expect(s.precipRate).toBe(0);
    expect(s.cloudCover).toBe(0);
    expect(s.visibilityM).toBe(Number.POSITIVE_INFINITY);
    expect(s.stormCellDistM).toBe(Number.POSITIVE_INFINITY);
  } else {
    expect(s.visibilityM).toBeGreaterThanOrEqual(400);
    expect(s.visibilityM).toBeLessThanOrEqual(120_000);
  }
}

describe('weather fields', () => {
  it('exports WEATHER_FLAG and is bit-for-bit deterministic across all presets', () => {
    expect(WEATHER_FLAG).toBe('weather');
    const outA = createWeatherSample();
    const outB = createWeatherSample();
    for (const [name, overrides] of Object.entries(presets)) {
      const ctxA = ctxFor(`weather-${name}`, overrides);
      const ctxB = ctxFor(`weather-${name}`, overrides);
      for (let k = 0; k < 48; k++) {
        const ts0 = Math.floor(((k * 0.6180339887) % 1) * ctxA.tilesAround0);
        const s = ((k * 19.7) % TILE_BASE_M) - 0.5;
        const u = (((k * 0.414213562) % 1) * 1.9 - 0.95) * ctxA.halfWidthM;
        const h = (k % 5) * 450;
        const t = k * 713.25;
        const lit =
          k % 3 === 0 ? undefined : { lit: (k % 10) / 10, litGradS: (k % 2 === 0 ? 1 : -1) * 8e-5 };
        weatherInto(ctxA, { ts0, s, u, h }, t, outA, lit);
        weatherInto(ctxB, { ts0, s, u, h }, t, outB, lit);
        expect(outA).toEqual(outB);
        expect(weatherAt(ctxA, { ts0, s, u, h }, t, lit)).toEqual(outA);
        expectFiniteSample(outA, false);
      }
    }
  });

  it('wraps bit-for-bit at s = 0 / circumferenceM and stays smooth across the seam', () => {
    const outZero = createWeatherSample();
    const outCirc = createWeatherSample();
    const outNextTile = createWeatherSample();
    const outJustBefore = createWeatherSample();

    for (const [name, overrides] of Object.entries(presets)) {
      const ctx = ctxFor(`weather-seam-${name}`, overrides);
      for (const uFrac of [-0.85, -0.25, 0.1, 0.7]) {
        const u = uFrac * ctx.halfWidthM;
        const t = 14_400;
        weatherInto(ctx, { ts0: 0, s: 0, u, h: 120 }, t, outZero);
        weatherInto(ctx, { ts0: ctx.tilesAround0, s: 0, u, h: 120 }, t, outCirc);
        weatherInto(ctx, { ts0: ctx.tilesAround0 - 1, s: TILE_BASE_M, u, h: 120 }, t, outNextTile);

        expect(outCirc).toEqual(outZero);
        expect(outNextTile).toEqual(outZero);

        weatherInto(
          ctx,
          { ts0: ctx.tilesAround0 - 1, s: TILE_BASE_M - 0.5, u, h: 120 },
          t,
          outJustBefore,
        );
        expect(Math.abs(outJustBefore.cloudCover - outZero.cloudCover)).toBeLessThan(0.01);
        expect(Math.abs(outJustBefore.windS_mps - outZero.windS_mps)).toBeLessThan(0.2);
        expect(Math.abs(outJustBefore.tempC - outZero.tempC)).toBeLessThan(0.05);
      }
    }
  });

  it('cools with altitude at lapse rate, sets exponential airDensity, and suppresses weather above 5 H', () => {
    const ctx = ctxFor('weather-altitude', presets.small);
    const scaleH = 8500 / ctx.spec.gravityG;
    const low = weatherAt(ctx, { ts0: 40, s: 12, u: 1200, h: 0 }, 5400);
    const mid = weatherAt(ctx, { ts0: 40, s: 12, u: 1200, h: 3000 }, 5400);
    expect(low.tempC - mid.tempC).toBeCloseTo(3000 * LAPSE_C_PER_M, 4);
    expect(low.airDensity).toBeCloseTo(1, 12);
    expect(mid.airDensity).toBeCloseTo(dexp(-3000 / scaleH), 10);

    const space = weatherAt(ctx, { ts0: 40, s: 12, u: 1200, h: scaleH * 5.2 }, 5400, {
      lit: 0.5,
      litGradS: 2e-4,
    });
    expect(space.airDensity).toBeLessThan(0.007);
    expectFiniteSample(space, true);
  });

  it('rains more often in wet provinces than deserts, snows below freezing, and raises desert dust in dry gusts', () => {
    const wetTimes = { rain: 0, snow: 0, total: 0 };
    const dryTimes = { rain: 0, dust: 0, total: 0 };
    const snowCounts = { snow: 0, rain: 0 };
    const climate = createClimateSample();
    const out = createWeatherSample();

    for (const [seedName, ov] of [
      ['weather-wet-small', presets.small],
      ['weather-wet-tuned', presets.tuned],
    ] as const) {
      const ctx = ctxFor(seedName, ov);
      for (let j = 0; j < 18; j++) {
        const uNorm = -0.85 + (1.7 * j) / 17;
        const u = uNorm * ctx.halfWidthM;
        for (let i = 0; i < 64; i++) {
          const sNorm = (i + 0.31) / 64;
          const ts0 = Math.floor(sNorm * ctx.tilesAround0);
          climateInto(ctx, sNorm, uNorm, climate, 0);

          for (let ti = 0; ti < 6; ti++) {
            const t = ti * 7_200;
            weatherInto(ctx, { ts0, s: 0, u, h: 0 }, t, out);
            if (climate.wetness > 0.48) {
              wetTimes.total++;
              if (out.precipKind === 'rain') wetTimes.rain++;
              if (out.precipKind === 'snow') wetTimes.snow++;
            } else if (climate.wetness < 0.25) {
              dryTimes.total++;
              if (out.precipKind === 'rain') dryTimes.rain++;
              if (out.precipKind === 'dust') dryTimes.dust++;
            }

            // At high altitude (cold sub-zero air within troposphere), wet precip transitions to snow.
            weatherInto(ctx, { ts0, s: 0, u, h: 5500 }, t, out);
            if (out.tempC <= 0.5 && out.precipRate > 0 && out.precipKind !== 'dust') {
              if (out.precipKind === 'snow') snowCounts.snow++;
              else snowCounts.rain++;
            }
          }
        }
      }
    }

    expect(wetTimes.total).toBeGreaterThan(20);
    expect(dryTimes.total).toBeGreaterThan(20);
    const wetRainFreq = (wetTimes.rain + wetTimes.snow) / wetTimes.total;
    const dryRainFreq = dryTimes.rain / dryTimes.total;
    expect(wetRainFreq).toBeGreaterThan(dryRainFreq * 2 + 0.05);
    expect(dryTimes.dust).toBeGreaterThan(0);
    expect(snowCounts.snow).toBeGreaterThan(0);
    expect(snowCounts.rain).toBe(0);
  });

  it('increases cloud cover and inward katabatic flow near both rim walls', () => {
    for (const [name, overrides] of Object.entries(presets)) {
      const ctx = ctxFor(`weather-rim-${name}`, overrides);
      const scaleH = 8500 / ctx.spec.gravityG;
      // Probe within 8 * H of the rim wall across all ring widths (from bishop to great).
      const rimU = ctx.halfWidthM - Math.min(ctx.halfWidthM * 0.05, 2 * scaleH);
      let centerCloud = 0;
      let rimCloud = 0;
      let inwardPos = 0;
      let inwardNeg = 0;
      const samples = 24;
      for (let k = 0; k < samples; k++) {
        const ts0 = Math.floor(((k + 0.25) / samples) * ctx.tilesAround0);
        const c = weatherAt(ctx, { ts0, s: 0, u: 0, h: 0 }, 3600);
        const posRim = weatherAt(ctx, { ts0, s: 0, u: rimU, h: 0 }, 3600);
        const negRim = weatherAt(ctx, { ts0, s: 0, u: -rimU, h: 0 }, 3600);
        centerCloud += c.cloudCover;
        rimCloud += 0.5 * (posRim.cloudCover + negRim.cloudCover);
        if (posRim.windU_mps < 0) inwardPos++;
        if (negRim.windU_mps > 0) inwardNeg++;
      }
      expect(rimCloud / samples).toBeGreaterThan(centerCloud / samples + 0.08);
      expect(inwardPos).toBe(samples);
      expect(inwardNeg).toBe(samples);
    }
  });

  it('boosts terminator cloud cover and wind speed where |litGradS| is high', () => {
    const ctx = ctxFor('weather-terminator', presets.orbital);
    let calmWind = 0;
    let termWind = 0;
    let calmCloud = 0;
    let termCloud = 0;
    const samples = 20;
    for (let k = 0; k < samples; k++) {
      const ts0 = Math.floor(((k + 0.5) / samples) * ctx.tilesAround0);
      const calm = weatherAt(ctx, { ts0, s: 0, u: 0.1 * ctx.halfWidthM, h: 0 }, 1800, {
        lit: 0.5,
        litGradS: 0,
      });
      const front = weatherAt(ctx, { ts0, s: 0, u: 0.1 * ctx.halfWidthM, h: 0 }, 1800, {
        lit: 0.5,
        litGradS: (k % 2 === 0 ? 1 : -1) * 2.5e-4,
      });
      calmWind += dsqrt(calm.windS_mps * calm.windS_mps + calm.windU_mps * calm.windU_mps);
      termWind += dsqrt(front.windS_mps * front.windS_mps + front.windU_mps * front.windU_mps);
      calmCloud += calm.cloudCover;
      termCloud += front.cloudCover;
    }
    expect(termWind / samples).toBeGreaterThan(calmWind / samples + 4);
    expect(termCloud / samples).toBeGreaterThan(calmCloud / samples + 0.12);
  });

  it('sanitizes non-finite inputs without ever emitting NaN', () => {
    const ctx = ctxFor('weather-guards');
    const out = createWeatherSample();
    const badNums = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY];
    for (const bad of badNums) {
      weatherInto(ctx, { ts0: bad, s: bad, u: bad, h: bad }, bad, out, { lit: bad, litGradS: bad });
      expectFiniteSample(out, false);
    }

    const empty = new Uint8Array(0);
    sampleWeatherBand(ctx, 0, 32, 0, empty, empty);
    expect(() => sampleWeatherBand(ctx, -1, 32, 0, empty, empty)).toThrow(RangeError);
    expect(() => sampleWeatherBand(ctx, 16, 4, 0, new Uint8Array(8), new Uint8Array(64))).toThrow(
      RangeError,
    );
  });

  it('meets CPU budgets via measureBudget (weatherInto < 2.0 us/sample, sampleWeatherBand < 6 ms; fails at 10x)', async () => {
    const ctx = ctxFor('weather-perf', presets.great);
    const out = createWeatherSample();
    const n = 50_000;
    const tileMax = ctx.tilesAround0;

    // Warm up context state and JIT.
    for (let k = 0; k < 200; k++) {
      weatherInto(
        ctx,
        { ts0: (k * 97) % tileMax, s: 13.5, u: ((k % 20) - 10) * 50_000, h: 100 },
        12_345,
        out,
        { lit: 0.65, litGradS: 5e-5 },
      );
    }

    const sampleM = await measureBudget(
      () => {
        for (let k = 0; k < n; k++) {
          weatherInto(
            ctx,
            {
              ts0: (k * 131) % tileMax,
              s: k & 63,
              u: (((k * 7) % 200) / 100 - 1) * ctx.halfWidthM,
              h: 150,
            },
            12_345,
            out,
            { lit: 0.65, litGradS: 5e-5 },
          );
        }
      },
      { rounds: 4, warmups: 1 },
    );
    const nsPerSample = (sampleM.ms * 1e6) / n;
    const normNsPerSample = (sampleM.normalisedMs * 1e6) / n;
    // Real budget 2.0 us (2,000 ns) per sample; CI 10x limit 20,000 ns.
    console.log(
      `weatherInto: ${nsPerSample.toFixed(0)} ns/sample (${normNsPerSample.toFixed(0)} ns norm, runner ${sampleM.runnerFactor.toFixed(2)})`,
    );
    expect(normNsPerSample).toBeLessThan(20_000);

    const width = 1024;
    const height = 32;
    const outCloud = new Uint8Array(width * height);
    const outPrecip = new Uint8Array(width * height);
    const bandM = await measureBudget(
      () => {
        sampleWeatherBand(ctx, width, height, 12_345, outCloud, outPrecip);
      },
      { rounds: 5, warmups: 2 },
    );
    // Real budget 6 ms for 1024x32 band; CI 10x limit 60 ms.
    console.log(
      `sampleWeatherBand(1024x32): ${bandM.ms.toFixed(2)} ms (${bandM.normalisedMs.toFixed(2)} ms norm, runner ${bandM.runnerFactor.toFixed(2)})`,
    );
    expect(bandM.normalisedMs).toBeLessThan(60);
    // Verify non-trivial cloud/precip patterns populated.
    let cloudSum = 0;
    for (let i = 0; i < outCloud.length; i++) cloudSum += outCloud[i] as number;
    expect(cloudSum).toBeGreaterThan(0);
    expect(ringClimate(ctx).windSign).toBe(1);
  });

  it('guards extreme timeS/pos advection overflow in weatherInto & sampleWeatherBand and WASM bounds (#1805)', () => {
    const ctx = ringContext(ringSpecFromName('weather-guard-1805', presets.small).spec);
    const sample = createWeatherSample();

    // 1. Extreme finite timeS (1e308) and extreme finite coordinates (1e308) must never NaN-poison WeatherSample.
    weatherInto(ctx, { ts0: 1e308, s: 1e308, u: 1e308, h: 120 }, 1e308, sample, {
      lit: Number.NaN,
      litGradS: Number.POSITIVE_INFINITY,
    });
    expect(Number.isFinite(sample.windS_mps)).toBe(true);
    expect(Number.isFinite(sample.windU_mps)).toBe(true);
    expect(Number.isFinite(sample.cloudCover)).toBe(true);
    expect(Number.isFinite(sample.precipRate)).toBe(true);
    expect(Number.isFinite(sample.visibilityM)).toBe(true);
    expect(Number.isFinite(sample.seasonPhase)).toBe(true);
    expect(Number.isFinite(sample.tempC)).toBe(true);
    expect(Number.isFinite(sample.airDensity)).toBe(true);

    // 2. sampleWeatherBand at extreme timeS (1e308) produces finite, WASM/TS-identical bands.
    const w = 64;
    const h = 8;
    const cloudWasm = new Uint8Array(w * h);
    const precipWasm = new Uint8Array(w * h);
    const cloudTs = new Uint8Array(w * h);
    const precipTs = new Uint8Array(w * h);

    sampleWeatherBand(ctx, w, h, 1e308, cloudWasm, precipWasm);
    setWeatherBandWasmDisabled(true);
    try {
      sampleWeatherBand(ctx, w, h, 1e308, cloudTs, precipTs);
    } finally {
      setWeatherBandWasmDisabled(false);
    }
    expect(cloudWasm).toEqual(cloudTs);
    expect(precipWasm).toEqual(precipTs);
    let bandSum = 0;
    for (let i = 0; i < cloudWasm.length; i++) bandSum += cloudWasm[i] as number;
    expect(bandSum).toBeGreaterThan(0);

    // 3. Oversized or non-integer WASM buffer requests degrade cleanly to null without throwing.
    const rain = ringClimate(ctx).rain;
    expect(tryAcquireWeatherBandSynBuffer(rain, 16, 4, 1_000_000, 1_000_000)).toBeNull();
    expect(tryAcquireWeatherBandSynBuffer(rain, 16, 4, Number.NaN, 8)).toBeNull();
  });

  it('guards nullish/array ctx, pos, light, out, buffer overflows, and degenerate specs', () => {
    const ctx = ctxFor('weather-null-guards', presets.small);
    const out = createWeatherSample();

    // Nullish/array structural guards throw RangeError explicitly.
    expect(() =>
      weatherInto(null as unknown as typeof ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 0, out),
    ).toThrow(RangeError);
    expect(() =>
      weatherInto([] as unknown as typeof ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 0, out),
    ).toThrow(RangeError);
    expect(() =>
      weatherInto(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 0, null as unknown as WeatherSample),
    ).toThrow(RangeError);
    expect(() =>
      weatherInto(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 0, [] as unknown as WeatherSample),
    ).toThrow(RangeError);

    expect(() =>
      sampleWeatherBand(
        null as unknown as typeof ctx,
        8,
        4,
        0,
        new Uint8Array(32),
        new Uint8Array(32),
      ),
    ).toThrow(RangeError);
    expect(() =>
      sampleWeatherBand(ctx, 8, 4, 0, null as unknown as Uint8Array, new Uint8Array(32)),
    ).toThrow(RangeError);
    expect(() =>
      sampleWeatherBand(ctx, 1e10, 1e10, 0, new Uint8Array(0), new Uint8Array(0)),
    ).toThrow(RangeError);

    // Nullish / array pos and light sanitize cleanly instead of throwing TypeError.
    weatherInto(
      ctx,
      null as unknown as Parameters<typeof weatherInto>[1],
      0,
      out,
      null as unknown as Parameters<typeof weatherInto>[4],
    );
    expectFiniteSample(out, false);

    // -0 inputs normalize cleanly to +0 without altering valid finite behavior.
    const posZero = weatherAt(ctx, { ts0: 0, s: 0, u: 0, h: 0 }, 0, { lit: 1, litGradS: 0 });
    const negZero = weatherAt(ctx, { ts0: -0, s: -0, u: -0, h: -0 }, -0, { lit: 1, litGradS: -0 });
    expect(negZero).toEqual(posZero);
    expect(Object.is(negZero.windU_mps, -0)).toBe(false);

    // Degenerate RingContext spec fields (NaN gravity/haze) stay finite.
    const degCtx = {
      ...ctx,
      spec: {
        ...ctx.spec,
        gravityG: Number.NaN,
        atmosphere: {
          ...ctx.spec.atmosphere,
          haze: Number.NaN,
        },
      },
    };
    const degSample = weatherAt(degCtx, { ts0: 10, s: 5, u: 200, h: 100 }, 3600);
    expectFiniteSample(degSample, false);
    const degCloud = new Uint8Array(8 * 4);
    const degPrecip = new Uint8Array(8 * 4);
    sampleWeatherBand(degCtx, 8, 4, 3600, degCloud, degPrecip);
    expect(degCloud.length).toBe(32);
  });
});
