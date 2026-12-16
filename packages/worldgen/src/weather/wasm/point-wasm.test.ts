import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type RingPos, TILE_BASE_M } from '@arcward/core';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { Pcg32, seedFromName } from '@arcward/rng';
import { describe, expect, it, vi } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { weatherInto } from '../field.ts';
import { createWeatherSample, type WeatherSample } from '../types.ts';
import { WEATHER_POINT_KERNEL_WASM_B64 } from './point-bytes.ts';
import {
  disposeWeatherPointWasmInstance,
  getWeatherPointWasmModule,
  isWeatherPointWasmActive,
  setWeatherPointWasmDisabled,
  tryEvalWeatherPointWasm,
  type WeatherPointWasmRingConfig,
} from './point-runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

function hasWat2Wasm(): boolean {
  if (existsSync('/opt/homebrew/bin/wat2wasm')) return true;
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

function expectBitExactSample(actual: WeatherSample, expected: WeatherSample): void {
  expect(actual.precipKind).toBe(expected.precipKind);
  expect(Object.is(actual.precipRate, expected.precipRate)).toBe(true);
  expect(Object.is(actual.windS_mps, expected.windS_mps)).toBe(true);
  expect(Object.is(actual.windU_mps, expected.windU_mps)).toBe(true);
  expect(Object.is(actual.cloudCover, expected.cloudCover)).toBe(true);
  expect(Object.is(actual.visibilityM, expected.visibilityM)).toBe(true);
  expect(Object.is(actual.stormCellDistM, expected.stormCellDistM)).toBe(true);
  expect(Object.is(actual.seasonPhase, expected.seasonPhase)).toBe(true);
  expect(Object.is(actual.tempC, expected.tempC)).toBe(true);
  expect(Object.is(actual.airDensity, expected.airDensity)).toBe(true);
}

describe('weather-point WAT/WASM kernel', () => {
  it('stays <= 4,096 B with zero imports, validates cleanly, and matches committed .wasm + bytes.ts', async () => {
    const bin = Buffer.from(WEATHER_POINT_KERNEL_WASM_B64, 'base64');
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bin)).toBe(true);
    const mod = await WebAssembly.compile(bin);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const onDisk = readFileSync(join(wasmDir, 'point-kernel.wasm'));
    expect(Buffer.compare(bin, onDisk)).toBe(0);
    expect(isWeatherPointWasmActive()).toBe(true);
    if (hasWat2Wasm()) {
      execFileSync(process.execPath, [join(wasmDir, 'point-build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches scalar TS fallback bit-for-bit (0-ULP Object.is) across all presets, precipitation modes, and ring switches', () => {
    const wasmOut = createWeatherSample();
    const tsOut = createWeatherSample();

    try {
      for (const name of Object.keys(presets).sort() as Array<keyof typeof presets>) {
        const ctx = ringContext(ringSpecFromName(`point-wasm-${name}`, presets[name]).spec);
        const rng = new Pcg32(seedFromName(`point-wasm-parity-${name}`));
        const scaleH = 8500 / ctx.spec.gravityG;

        for (let k = 0; k < 96; k++) {
          const ts0 = Math.floor(rng.nextFloat() * ctx.tilesAround0);
          const s = rng.nextFloat() * TILE_BASE_M;
          const u = (rng.nextFloat() * 2 - 1) * ctx.halfWidthM;
          const h =
            k % 12 === 0
              ? scaleH * 5.2
              : k % 9 === 0
                ? -250
                : k % 7 === 0
                  ? 5500
                  : rng.nextFloat() * 3500;
          const timeS = k % 15 === 0 ? -0 : (rng.nextFloat() * 2 - 0.5) * 172_800;
          const lit =
            k % 5 === 0
              ? undefined
              : { lit: rng.nextFloat(), litGradS: (rng.nextFloat() * 2 - 1) * 4e-4 };

          setWeatherPointWasmDisabled(false);
          weatherInto(ctx, { ts0, s, u, h }, timeS, wasmOut, lit);

          setWeatherPointWasmDisabled(true);
          weatherInto(ctx, { ts0, s, u, h }, timeS, tsOut, lit);

          expectBitExactSample(wasmOut, tsOut);
        }
      }

      // Alternating contexts & extreme edge cases (-0, 1e308, negative terminator grad)
      const ctxA = ringContext(ringSpecFromName('point-alt-a', presets.small).spec);
      const ctxB = ringContext(ringSpecFromName('point-alt-b', presets.great).spec);
      const edgePoints = [
        { ctx: ctxA, pos: { ts0: 0, s: 0, u: -0, h: 0 }, t: 0, lit: { lit: 0, litGradS: -0 } },
        {
          ctx: ctxB,
          pos: { ts0: 1e308, s: 1e308, u: 1e308, h: 1e308 },
          t: 1e308,
          lit: { lit: 1, litGradS: -1 },
        },
        {
          ctx: ctxA,
          pos: { ts0: 42, s: 12.5, u: ctxA.halfWidthM, h: -1e6 },
          t: -86_400,
          lit: undefined,
        },
        {
          ctx: ctxB,
          pos: { ts0: 99, s: 3.25, u: -ctxB.halfWidthM * 0.99, h: 150 },
          t: 12_345,
          lit: { lit: 0.4, litGradS: 2e-4 },
        },
      ];
      for (const tc of edgePoints) {
        setWeatherPointWasmDisabled(false);
        weatherInto(tc.ctx, tc.pos, tc.t, wasmOut, tc.lit);
        setWeatherPointWasmDisabled(true);
        weatherInto(tc.ctx, tc.pos, tc.t, tsOut, tc.lit);
        expectBitExactSample(wasmOut, tsOut);
      }
    } finally {
      setWeatherPointWasmDisabled(false);
    }
  });

  it('degrades cleanly to TS fallback on disabled flag or out-of-range coordinates/ring geometry', () => {
    const validCfg: WeatherPointWasmRingConfig = {
      stateId: 999_001,
      halfWidthM: 1000,
      invScaleHeightM: 1 / 8500,
      thinAirHeightM: 42_500,
      rimFadeStartM: 29_750,
      rimEffectM: 68_000,
      circM: 1_000_000,
      halfCircM: 500_000,
      hazeNorm: 0.2,
      seasonTempAmpC: 4,
      seasonWetAmp: 0.1,
      windSign: 1,
      aspectU: 4,
      stormCellSizeS: 62_500,
      stormCellSizeU: 666,
      stormRangeM: 566,
      stormCoreM: 166,
      synPeriodS: 32,
      gustPeriodS: 64,
      stormCellsS: 0x7fff_ffff, // exceeds MAX_SAFE_CELLS
      stormCellsU: 3,
      stormSeed: 1,
      synOct0: 1,
      synOct1: 2,
      gustOct0: 3,
    };
    const out = createWeatherSample();
    expect(
      tryEvalWeatherPointWasm(validCfg, 0.5, 0, 0, 1, 0, 0.4, 15, 0.2, 0.5, 0, 0, 0, 0, 0, out),
    ).toBe(false);
    expect(
      tryEvalWeatherPointWasm(
        { ...validCfg, stormCellsS: 16 },
        Number.NaN,
        0,
        0,
        1,
        0,
        0.4,
        15,
        0.2,
        0.5,
        0,
        0,
        0,
        0,
        0,
        out,
      ),
    ).toBe(false);
  });

  it('accelerates weatherInto cleanly under Rule-9 10x CI budget via measureBudget', async () => {
    const ctx = ringContext(ringSpecFromName('weather-point-perf', presets.great).spec);
    const out = createWeatherSample();
    const n = 20_000;
    const tileMax = ctx.tilesAround0;
    const pos = Array.from({ length: n }, (_, k) => ({
      ts0: (k * 131) % tileMax,
      s: k & 63,
      u: (((k * 7) % 200) / 100 - 1) * ctx.halfWidthM,
      h: (k % 7) * 500,
    }));
    const light = { lit: 0.65, litGradS: 5e-5 };

    try {
      setWeatherPointWasmDisabled(false);
      for (let k = 0; k < 200; k++) weatherInto(ctx, pos[k % n] as RingPos, 12_345, out, light);
      const wasmM = await measureBudget(
        () => {
          for (let k = 0; k < n; k++) weatherInto(ctx, pos[k] as RingPos, 12_345, out, light);
        },
        { warmups: 2, rounds: 8 },
      );

      setWeatherPointWasmDisabled(true);
      for (let k = 0; k < 200; k++) weatherInto(ctx, pos[k % n] as RingPos, 12_345, out, light);
      const tsM = await measureBudget(
        () => {
          for (let k = 0; k < n; k++) weatherInto(ctx, pos[k] as RingPos, 12_345, out, light);
        },
        { warmups: 2, rounds: 5 },
      );

      const wasmNs = (wasmM.ms * 1e6) / n;
      const wasmNormNs = (wasmM.normalisedMs * 1e6) / n;
      const tsNs = (tsM.ms * 1e6) / n;
      const speedup = tsM.ms / Math.max(1e-6, wasmM.ms);
      // Real budget: < 2,000 ns/sample; CI 10x ceiling: < 20,000 ns/sample.
      console.log(
        `[weather-point-wasm] weatherInto WASM=${wasmNs.toFixed(0)} ns/sample (norm ${wasmNormNs.toFixed(0)} ns, factor ${wasmM.runnerFactor.toFixed(2)}) vs TS=${tsNs.toFixed(0)} ns (${speedup.toFixed(2)}x faster)`,
      );
      expect(wasmNormNs).toBeLessThan(20_000);
    } finally {
      setWeatherPointWasmDisabled(false);
    }
  });

  it('uses fixed-width SIMD (v128 > 0, relaxed == 0) and releases/re-instantiates idle instance', () => {
    const wat = readFileSync(join(wasmDir, 'point-kernel.wat'), 'utf8');
    const v128Ops = wat.match(/\b(?:v128|i32x4|i64x2|f32x4|f64x2)\.[a-z0-9_]+/g) ?? [];
    const relaxedOps = wat.match(/\b[a-z0-9_]+\.relaxed_[a-z0-9_]+/g) ?? [];
    expect(v128Ops.length).toBeGreaterThan(0);
    expect(relaxedOps.length).toBe(0);

    const ctx = ringContext(ringSpecFromName('point-idle', presets.small).spec);
    const outA = createWeatherSample();
    const outB = createWeatherSample();

    vi.useFakeTimers();
    try {
      disposeWeatherPointWasmInstance();
      const mod = getWeatherPointWasmModule();
      expect(mod).not.toBeNull();
      const OrigInstance = WebAssembly.Instance;
      let instCount = 0;
      const spy = vi.spyOn(WebAssembly, 'Instance').mockImplementation(function MockInstance(
        m: WebAssembly.Module,
        imports?: WebAssembly.Imports,
      ) {
        if (m === mod) instCount++;
        return new OrigInstance(m, imports);
      } as unknown as typeof WebAssembly.Instance);
      try {
        weatherInto(ctx, { ts0: 3, s: 12, u: 0, h: 100 }, 12_345, outA);
        expect(instCount).toBe(1);
        vi.advanceTimersByTime(500);
        weatherInto(ctx, { ts0: 3, s: 12, u: 0, h: 100 }, 12_345, outB);
        expect(instCount).toBe(1);
        expectBitExactSample(outB, outA);
        vi.advanceTimersByTime(2000);
        weatherInto(ctx, { ts0: 3, s: 12, u: 0, h: 100 }, 12_345, outB);
        expect(instCount).toBe(2);
        expectBitExactSample(outB, outA);
      } finally {
        spy.mockRestore();
      }
    } finally {
      vi.useRealTimers();
      disposeWeatherPointWasmInstance();
    }
  });
});
