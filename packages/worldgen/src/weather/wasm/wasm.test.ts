import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { floorMod } from '@arcward/core';
import { clamp, dsin, smoothstep } from '@arcward/detmath';
import { fbm2Tile } from '@arcward/noise';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { deriveSeed, seed32 } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { BASE_RAIN_MM, ringClimate } from '../../climate/climate.ts';
import { ringContext } from '../../context/ring-context.ts';
import { deriveSeasonCycle } from '../../ecology/season.ts';
import { sampleWeatherBand } from '../field.ts';
import { WEATHER_BAND_KERNEL_WASM_B64 } from './bytes.ts';
import {
  disposeWeatherBandWasmInstance,
  isWeatherBandWasmActive,
  setWeatherBandWasmDisabled,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const TWO_PI = 2 * Math.PI;
const Q16_INV = 1 / 65_536;
const EARTH_SCALE_HEIGHT_M = 8500;

/** Reference unoptimized scalar oracle using `@arcward/noise` `fbm2Tile` directly. */
function sampleWeatherBandOracle(
  ctx: ReturnType<typeof ringContext>,
  width: number,
  height: number,
  timeS: number,
  outCloud: Uint8Array,
  outPrecip: Uint8Array,
): void {
  const total = width * height;
  if (total === 0) return;
  const climate = ringClimate(ctx);
  const season = deriveSeasonCycle(ctx.spec);
  const safeGravity =
    Number.isFinite(ctx.spec.gravityG) && ctx.spec.gravityG > 0 ? ctx.spec.gravityG : 1;
  const scaleHeightM = EARTH_SCALE_HEIGHT_M / Math.max(0.05, safeGravity);
  const rimEffectM = 8 * scaleHeightM;
  const circM = ctx.spec.circumferenceM;
  const invCircM = 1 / circM;
  const seasonPeriodS = Math.max(1, season.periodGameS);
  const seasonOffset = season.phaseOffsetQ16 * Q16_INV;
  const seasonWetAmp = season.wetnessAmplitudeQ16 * Q16_INV;
  const synPeriod = clamp(Math.round(climate.ns * 0.25), 16, 256);
  const aspectU = clamp(ctx.spec.widthM / Math.max(1, circM / synPeriod), 2, 16);
  const synSeed = seed32(deriveSeed(ctx.spec.seed, 'worldgen:weather:synoptic'));

  const safeTimeS = Number.isFinite(timeS) ? timeS : 0;
  const rawPhase = seasonOffset + safeTimeS / seasonPeriodS;
  const seasonPhase = Number.isFinite(rawPhase)
    ? floorMod(rawPhase, 1)
    : floorMod(seasonOffset + floorMod(safeTimeS, seasonPeriodS) / seasonPeriodS, 1);
  const seasonSin = dsin(TWO_PI * seasonPhase);
  const rawShift = climate.windSign * 14 * safeTimeS * invCircM;
  const synShiftNorm = Number.isFinite(rawShift)
    ? floorMod(rawShift, 1)
    : floorMod(climate.windSign * (floorMod(safeTimeS, circM / 14) / (circM / 14)), 1);
  const rawUDrift = safeTimeS / 28_800;
  const uDriftPhase = Number.isFinite(rawUDrift)
    ? floorMod(rawUDrift, 1)
    : floorMod(floorMod(safeTimeS, 28_800) / 28_800, 1);
  const uDrift = 0.25 * dsin(TWO_PI * uDriftPhase);
  const demandBase = 350 + 45 * Math.max(climate.seaLevelTempC, 0);
  const invWidth = 1 / width;
  const halfAspectU = aspectU * 0.5;
  const seasonWetDelta = seasonWetAmp * seasonSin * 0.25;
  const x0 = floorMod(-synShiftNorm, 1) * synPeriod;
  const dx = synPeriod * invWidth;
  const y0 = height === 1 ? uDrift : -halfAspectU + uDrift;
  const dy = height === 1 ? 0 : (2 * halfAspectU) / (height - 1);

  const syn = fbm2Tile(synSeed, x0, y0, dx, dy, width, height, {
    octaves: 2,
    lacunarity: 2,
    gain: 0.5,
    firstPeriodX: synPeriod,
    firstPeriodY: 0,
  });

  const rainGrid = climate.rain;
  const ns = climate.ns;
  const nu = climate.nu;
  for (let y = 0; y < height; y++) {
    const uNorm = height === 1 ? 0 : -1 + (2 * y) / (height - 1);
    const distToRimM = Math.max(0, ctx.halfWidthM - Math.abs(uNorm) * ctx.halfWidthM);
    const rimProx = 1 - smoothstep(0, rimEffectM, distToRimM);
    const gy = (uNorm + 1) * 0.5 * (nu - 1);
    const j0 = Math.max(0, Math.min(nu - 2, Math.floor(gy)));
    const fy = gy - j0;
    const r0 = j0 * ns;
    const r1 = r0 + ns;
    const oneMinusFy = 1 - fy;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const gx = x * invWidth * ns;
      const i0 = Math.floor(gx);
      const fx = gx - i0;
      const ia = i0 >= ns ? i0 - ns : i0;
      const ib = ia + 1 === ns ? 0 : ia + 1;
      const top = (rainGrid[r0 + ia] as number) * (1 - fx) + (rainGrid[r0 + ib] as number) * fx;
      const bot = (rainGrid[r1 + ia] as number) * (1 - fx) + (rainGrid[r1 + ib] as number) * fx;
      const rainMm = BASE_RAIN_MM * (top * oneMinusFy + bot * fy);
      const wetness = clamp(rainMm / (rainMm + demandBase) + seasonWetDelta, 0.01, 0.99);
      const idx = rowOff + x;
      const syn01 = 0.5 + 0.5 * (syn[idx] as number);
      const baseCloud = clamp(syn01 * 0.45 + wetness * 0.35 - 0.08, 0, 0.82);
      const cloud = clamp(baseCloud + 0.42 * rimProx, 0, 1);
      const wetDrive = syn01 * 0.55 + wetness * 0.65 + rimProx * 0.12;
      const precip = wetDrive <= 0.72 ? 0 : clamp((wetDrive - 0.72) * 2.2, 0.02, 1);
      outCloud[idx] = Math.round(cloud * 255);
      outPrecip[idx] = Math.round(precip * 255);
    }
  }
}

describe('weather-band WAT/WASM kernel (#1388, #6694)', () => {
  it('stays <= 4,096 B, uses zero Relaxed SIMD, enforces bounded memory (3/128 pages), and matches committed .wasm', () => {
    const bin = Buffer.from(WEATHER_BAND_KERNEL_WASM_B64, 'base64');
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bin)).toBe(true);
    const onDisk = readFileSync(join(wasmDir, 'weather-band-kernel.wasm'));
    expect(Buffer.compare(bin, onDisk)).toBe(0);

    const mod = new WebAssembly.Module(bin);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(3 * 65_536);
    expect(() => mem.grow(126)).toThrow(RangeError);

    // Verify Fixed-Width SIMD is active in the WAT source and zero Relaxed SIMD opcodes exist.
    const wat = readFileSync(join(wasmDir, 'weather-band-kernel.wat'), 'utf8');
    expect(wat).toContain('f64x2.');
    expect(wat).toContain('i32x4.');
    expect(wat).not.toMatch(/\brelaxed_/);
    expect(isWeatherBandWasmActive()).toBe(true);
  });

  it('matches both optimized TS fallback and unoptimized fbm2Tile scalar oracle bit-for-bit across presets, odd dims, and moving time', () => {
    const cases: ReadonlyArray<{
      preset: keyof typeof presets;
      w: number;
      h: number;
      timeS: number;
    }> = [
      { preset: 'bishop', w: 256, h: 16, timeS: 0 },
      { preset: 'small', w: 1024, h: 32, timeS: 12_345 },
      { preset: 'small', w: 256, h: 32, timeS: 120 },
      { preset: 'small', w: 256, h: 32, timeS: 6_420 },
      { preset: 'tuned', w: 128, h: 8, timeS: -7_200 },
      { preset: 'orbital', w: 1024, h: 1, timeS: 43_200 },
      { preset: 'great', w: 1024, h: 32, timeS: 98_765 },
      { preset: 'small', w: 1, h: 1, timeS: 5_000 },
      { preset: 'small', w: 1, h: 17, timeS: 5_123 },
      { preset: 'small', w: 3, h: 5, timeS: 7_777 },
      { preset: 'small', w: 17, h: 13, timeS: 19_999 },
      { preset: 'great', w: 257, h: 33, timeS: 88_888 },
      { preset: 'small', w: 0, h: 32, timeS: 5_000 },
    ];

    try {
      for (const tc of cases) {
        const ctx = ringContext(
          ringSpecFromName(`wasm-parity-${tc.preset}`, presets[tc.preset]).spec,
        );
        const total = tc.w * tc.h;
        const wasmCloud = new Uint8Array(total);
        const wasmPrecip = new Uint8Array(total);
        const tsCloud = new Uint8Array(total);
        const tsPrecip = new Uint8Array(total);
        const refCloud = new Uint8Array(total);
        const refPrecip = new Uint8Array(total);

        setWeatherBandWasmDisabled(false);
        sampleWeatherBand(ctx, tc.w, tc.h, tc.timeS, wasmCloud, wasmPrecip);

        setWeatherBandWasmDisabled(true);
        sampleWeatherBand(ctx, tc.w, tc.h, tc.timeS, tsCloud, tsPrecip);

        sampleWeatherBandOracle(ctx, tc.w, tc.h, tc.timeS, refCloud, refPrecip);

        expect(Buffer.compare(wasmCloud, refCloud)).toBe(0);
        expect(Buffer.compare(wasmPrecip, refPrecip)).toBe(0);
        expect(Buffer.compare(tsCloud, refCloud)).toBe(0);
        expect(Buffer.compare(tsPrecip, refPrecip)).toBe(0);
      }

      // Exercise advancing time across idle dispose/re-instantiation on one ring context.
      const smallCtx = ringContext(ringSpecFromName('wasm-parity-moving', presets.small).spec);
      const w = 256;
      const h = 32;
      const wc = new Uint8Array(w * h);
      const wp = new Uint8Array(w * h);
      const tc = new Uint8Array(w * h);
      const tp = new Uint8Array(w * h);
      for (let step = 0; step < 5; step++) {
        if (step === 2) disposeWeatherBandWasmInstance();
        const t = 1_000 + step * 3_731;
        setWeatherBandWasmDisabled(false);
        sampleWeatherBand(smallCtx, w, h, t, wc, wp);
        setWeatherBandWasmDisabled(true);
        sampleWeatherBand(smallCtx, w, h, t, tc, tp);
        expect(Buffer.compare(wc, tc)).toBe(0);
        expect(Buffer.compare(wp, tp)).toBe(0);
      }
    } finally {
      setWeatherBandWasmDisabled(false);
    }
  });

  it('accelerates sampleWeatherBand(1024x32) cleanly under budget (< 0.6 ms real / < 6 ms CI 10x cap) via measureBudget', async () => {
    const ctx = ringContext(ringSpecFromName('weather-wasm-perf', presets.great).spec);
    const width = 1024;
    const height = 32;
    const outCloud = new Uint8Array(width * height);
    const outPrecip = new Uint8Array(width * height);

    try {
      setWeatherBandWasmDisabled(false);
      for (let i = 0; i < 4; i++) {
        sampleWeatherBand(ctx, width, height, 12_345 + i * 300, outCloud, outPrecip);
      }
      const wasmM = await measureBudget(
        () => {
          sampleWeatherBand(ctx, width, height, 12_345, outCloud, outPrecip);
        },
        { warmups: 2, rounds: 8, pauseMs: 5 },
      );

      setWeatherBandWasmDisabled(true);
      for (let i = 0; i < 3; i++) {
        sampleWeatherBand(ctx, width, height, 12_345 + i * 300, outCloud, outPrecip);
      }
      const tsM = await measureBudget(
        () => {
          sampleWeatherBand(ctx, width, height, 12_345, outCloud, outPrecip);
        },
        { warmups: 2, rounds: 5, pauseMs: 5 },
      );

      const speedup = tsM.ms / Math.max(1e-6, wasmM.ms);
      // Real target < 0.60 ms; 10x CI limit 6.0 ms.
      console.log(
        `[weather-wasm] 1024x32 WASM=${wasmM.ms.toFixed(4)} ms (norm ${wasmM.normalisedMs.toFixed(4)} ms, factor ${wasmM.runnerFactor.toFixed(2)}) vs TS=${tsM.ms.toFixed(4)} ms (${speedup.toFixed(2)}x faster)`,
      );
      expect(wasmM.normalisedMs).toBeLessThan(6.0);
    } finally {
      setWeatherBandWasmDisabled(false);
    }
  });

  it('keeps WASM instance warm under active calls and disposes automatically on idle without Date.now()', () => {
    vi.useFakeTimers();
    disposeWeatherBandWasmInstance();
    const OrigInstance = WebAssembly.Instance;
    let instCount = 0;
    const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
      mod: WebAssembly.Module,
      imports?: WebAssembly.Imports,
    ) {
      instCount++;
      return new OrigInstance(mod, imports);
    } as unknown as typeof WebAssembly.Instance);

    try {
      const ctx = ringContext(ringSpecFromName('wasm-idle-second-chance', presets.small).spec);
      const w = 32;
      const h = 8;
      const cA = new Uint8Array(w * h);
      const pA = new Uint8Array(w * h);
      const cB = new Uint8Array(w * h);
      const pB = new Uint8Array(w * h);

      // Cold instantiate + sustained calls past the 1s idle window stay warm (0 re-instantiations).
      sampleWeatherBand(ctx, w, h, 100, cA, pA);
      expect(instCount).toBe(1);
      for (let i = 1; i <= 4; i++) {
        vi.advanceTimersByTime(500);
        sampleWeatherBand(ctx, w, h, 100 + i * 60, cB, pB);
      }
      expect(instCount).toBe(1);

      // After full inactivity past 2 idle ticks, the cached instance is released cleanly.
      vi.advanceTimersByTime(2_500);
      sampleWeatherBand(ctx, w, h, 100, cB, pB);
      expect(instCount).toBe(2);
      expect(Buffer.compare(cB, cA)).toBe(0);
      expect(Buffer.compare(pB, pA)).toBe(0);

      // Explicit dispose releases immediately and synchronously.
      disposeWeatherBandWasmInstance();
      sampleWeatherBand(ctx, w, h, 100, cB, pB);
      expect(instCount).toBe(3);
      expect(Buffer.compare(cB, cA)).toBe(0);
    } finally {
      spy.mockRestore();
      disposeWeatherBandWasmInstance();
      vi.useRealTimers();
    }
  });
});
