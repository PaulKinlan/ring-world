import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { presets, ringSpecFromName } from '@arcward/ringspec';
import { describe, expect, it } from 'vitest';
import { ringContext } from '../../context/ring-context.ts';
import { sampleWeatherBand } from '../field.ts';
import { WEATHER_BAND_KERNEL_WASM_B64 } from './bytes.ts';
import {
  isWeatherBandWasmActive,
  setWeatherBandWasmDisabled,
  tryAcquireWeatherBandSynBuffer,
  tryEvalWeatherBandWasm,
} from './runtime.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));

describe('weather-band WAT/WASM kernel (#1388)', () => {
  it('stays <= 4,096 B, validates cleanly, and matches committed .wasm binary byte-for-byte', () => {
    const bin = Buffer.from(WEATHER_BAND_KERNEL_WASM_B64, 'base64');
    expect(bin.byteLength).toBeGreaterThan(0);
    expect(bin.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bin)).toBe(true);
    const onDisk = readFileSync(join(wasmDir, 'weather-band-kernel.wasm'));
    expect(Buffer.compare(bin, onDisk)).toBe(0);
    expect(isWeatherBandWasmActive()).toBe(true);
  });

  it('matches scalar TS fallback bit-for-bit across all 5 ring presets and edge dimensions', () => {
    const cases: ReadonlyArray<{
      preset: keyof typeof presets;
      w: number;
      h: number;
      timeS: number;
    }> = [
      { preset: 'bishop', w: 256, h: 16, timeS: 0 },
      { preset: 'small', w: 1024, h: 32, timeS: 12_345 },
      { preset: 'tuned', w: 128, h: 8, timeS: -7_200 },
      { preset: 'orbital', w: 1024, h: 1, timeS: 43_200 },
      { preset: 'great', w: 1024, h: 32, timeS: 98_765 },
      { preset: 'small', w: 1, h: 1, timeS: 5_000 },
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

        setWeatherBandWasmDisabled(false);
        sampleWeatherBand(ctx, tc.w, tc.h, tc.timeS, wasmCloud, wasmPrecip);

        setWeatherBandWasmDisabled(true);
        sampleWeatherBand(ctx, tc.w, tc.h, tc.timeS, tsCloud, tsPrecip);

        expect(Buffer.compare(wasmCloud, tsCloud)).toBe(0);
        expect(Buffer.compare(wasmPrecip, tsPrecip)).toBe(0);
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
        { warmups: 5, rounds: 30 },
      );

      setWeatherBandWasmDisabled(true);
      for (let i = 0; i < 3; i++) {
        sampleWeatherBand(ctx, width, height, 12_345 + i * 300, outCloud, outPrecip);
      }
      const tsM = await measureBudget(
        () => {
          sampleWeatherBand(ctx, width, height, 12_345, outCloud, outPrecip);
        },
        { warmups: 3, rounds: 10 },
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

  it('rejects nullish, mismatched-dimension, non-finite scalar, and undersized WASM band calls cleanly', () => {
    const rain = new Float32Array(16 * 4);
    expect(tryAcquireWeatherBandSynBuffer(null as unknown as Float32Array, 16, 4, 8, 4)).toBeNull();
    expect(tryAcquireWeatherBandSynBuffer(rain, 16, 1, 8, 4)).toBeNull();

    const syn = tryAcquireWeatherBandSynBuffer(rain, 16, 4, 8, 4);
    expect(syn).not.toBeNull();
    const c = new Uint8Array(32);
    const p = new Uint8Array(32);

    // Mismatched nu or nullish buffers return false instead of trapping or reading OOB.
    expect(tryEvalWeatherBandWasm(8, 4, 16, 999, 1000, 500, 1100, 350, 0, c, p)).toBe(false);
    expect(tryEvalWeatherBandWasm(8, 4, 16, 4, 1000, 500, 1100, Number.NaN, 0, c, p)).toBe(false);
    expect(
      tryEvalWeatherBandWasm(
        8,
        4,
        16,
        4,
        1000,
        500,
        1100,
        350,
        0,
        null as unknown as Uint8Array,
        p,
      ),
    ).toBe(false);
    expect(tryEvalWeatherBandWasm(8, 4, 16, 4, 1000, 500, 1100, 350, 0, new Uint8Array(4), p)).toBe(
      false,
    );
  });
});
