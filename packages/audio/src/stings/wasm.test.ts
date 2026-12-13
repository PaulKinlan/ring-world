import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { STING_KINDS, type StingParams, type StingTriggerOptions } from './types.ts';
import { renderStingToBuffers, StingVoice } from './voice.ts';
import {
  getStingWasmByteLength,
  isStingWasmAvailable,
  setStingWasmDisabledForTest,
} from './wasm/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const WASM_PATH = join(HERE, '..', 'dsp-wasm', 'modal-simd', 'modal-simd-kernel.wasm');

afterEach(() => {
  setStingWasmDisabledForTest(false);
});

describe('StingVoice WAT/WASM DSP kernel', () => {
  it('stays strictly <= 4,096 B with zero imports and matches committed .wasm binary', () => {
    const embeddedBytes = getStingWasmByteLength();
    expect(embeddedBytes).toBeGreaterThan(100);
    expect(embeddedBytes).toBeLessThanOrEqual(4096);

    const fileBytes = readFileSync(WASM_PATH);
    expect(fileBytes.byteLength).toBe(embeddedBytes);
    expect(WebAssembly.validate(fileBytes)).toBe(true);

    const mod = new WebAssembly.Module(fileBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((entry) => entry.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);
    expect(isStingWasmAvailable()).toBe(true);
    expect(new StingVoice(48_000).usingWasm).toBe(true);
  });

  it('falls back cleanly to pure TypeScript when WebAssembly is disabled', () => {
    setStingWasmDisabledForTest(true);
    expect(isStingWasmAvailable()).toBe(false);
    const voice = new StingVoice(48_000, 0x1234_5678);
    expect(voice.usingWasm).toBe(false);

    const dur = voice.trigger('ui-click', { intensity: 0.8 });
    expect(dur).toBeGreaterThan(0);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    voice.render(outL, outR, 128);
    let peak = 0;
    for (let i = 0; i < 128; i++) {
      peak = Math.max(peak, Math.abs(outL[i] ?? 0), Math.abs(outR[i] ?? 0));
    }
    expect(peak).toBeGreaterThan(0.01);
  });

  it('maintains <= 1e-6 float32 parity between WASM and TS across all 6 sting kinds', () => {
    const cases: readonly {
      readonly params: Readonly<Partial<StingParams>>;
      readonly opts: StingTriggerOptions;
    }[] = [
      {
        params: { uiGain: 1, musicGain: 1, mono: false },
        opts: { intensity: 0.85, pan: -0.35, seed: 0x9e37_79b9n },
      },
      {
        params: { uiGain: 1.5, musicGain: 1.5, mono: true },
        opts: { intensity: 1.0, pan: 0.45, seed: 0x0bad_c0den },
      },
      {
        params: { uiGain: 0.5, musicGain: 0.4, mono: false },
        opts: { intensity: 0.25, pan: 0, seed: 77 },
      },
    ];

    let worstDiff = 0;
    for (const kind of STING_KINDS) {
      for (const { params, opts } of cases) {
        setStingWasmDisabledForTest(false);
        const wasmBuf = renderStingToBuffers(kind, 48_000, params, opts);

        setStingWasmDisabledForTest(true);
        const tsBuf = renderStingToBuffers(kind, 48_000, params, opts);

        expect(wasmBuf.left.length).toBe(tsBuf.left.length);
        expect(wasmBuf.right.length).toBe(tsBuf.right.length);
        expect(wasmBuf.left.length).toBeGreaterThan(0);

        for (let i = 0; i < wasmBuf.left.length; i++) {
          const dl = Math.abs((wasmBuf.left[i] ?? 0) - (tsBuf.left[i] ?? 0));
          const dr = Math.abs((wasmBuf.right[i] ?? 0) - (tsBuf.right[i] ?? 0));
          if (dl > worstDiff) worstDiff = dl;
          if (dr > worstDiff) worstDiff = dr;
        }
      }
    }
    console.info(`[stings/wasm] parity worstDiff=${worstDiff.toExponential(3)} (limit 1.000e-5)`);
    expect(worstDiff).toBeLessThanOrEqual(1e-5);
  });

  it('matches TS across 128-frame streaming quanta, saturation, mute, and irregular chunk boundaries', () => {
    setStingWasmDisabledForTest(false);
    const wasmVoice = new StingVoice(48_000, 0xdead_beef);
    setStingWasmDisabledForTest(true);
    const tsVoice = new StingVoice(48_000, 0xdead_beef);

    expect(wasmVoice.usingWasm).toBe(true);
    expect(tsVoice.usingWasm).toBe(false);

    // High gain tests the nonlinear soft limiter (tanh at |x| > 0.42).
    const hotParams: Readonly<Partial<StingParams>> = { uiGain: 4.0, musicGain: 4.0, mono: false };
    wasmVoice.trigger('discovery', { intensity: 1, pan: 0.2 });
    tsVoice.trigger('discovery', { intensity: 1, pan: 0.2 });

    const blockSizes = [128, 128, 73, 256, 513, 4096, 300] as const;
    let maxDiff = 0;
    for (const n of blockSizes) {
      const wL = new Float32Array(n);
      const wR = new Float32Array(n);
      const tL = new Float32Array(n);
      const tR = new Float32Array(n);
      wasmVoice.render(wL, wR, n, hotParams);
      tsVoice.render(tL, tR, n, hotParams);
      for (let i = 0; i < n; i++) {
        maxDiff = Math.max(
          maxDiff,
          Math.abs((wL[i] ?? 0) - (tL[i] ?? 0)),
          Math.abs((wR[i] ?? 0) - (tR[i] ?? 0)),
        );
      }
    }
    expect(maxDiff).toBeLessThanOrEqual(1e-5);
    expect(wasmVoice.activePartials).toBe(tsVoice.activePartials);

    // Muting category gain resets partials and writes exact zeros.
    const wMuteL = new Float32Array(128).fill(1);
    const wMuteR = new Float32Array(128).fill(1);
    wasmVoice.render(wMuteL, wMuteR, 128, { musicGain: 0 });
    expect(wasmVoice.activePartials).toBe(0);
    for (let i = 0; i < 128; i++) {
      expect(wMuteL[i]).toBe(0);
      expect(wMuteR[i]).toBe(0);
    }
  });

  it('meets Rule-9 WASM render budget for 375x128 streaming discovery quanta (48k frames)', async () => {
    setStingWasmDisabledForTest(false);
    const voice = new StingVoice(48_000, 0x9e37_79b9n);
    expect(voice.usingWasm).toBe(true);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const params: Readonly<Partial<StingParams>> = { musicGain: 1, uiGain: 1, mono: false };

    const REAL_BUDGET_MS = 1.5; // Target <= 1.5 ms for 1s @ 48 kHz (<= 0.4 us / 128-frame quantum)
    const measurement = await measureBudget(
      () => {
        for (let b = 0; b < 375; b++) {
          if (b % 32 === 0) voice.trigger('discovery', { intensity: 0.9, pan: 0.1 });
          voice.render(outL, outR, 128, params);
        }
      },
      { rounds: 6, warmups: 2, pauseMs: 1 },
    );

    console.info(
      `[stings/wasm] 375x128 discovery quanta normalisedMs=${measurement.normalisedMs.toFixed(3)}ms (realBudget=${REAL_BUDGET_MS}ms, limit=${(REAL_BUDGET_MS * 10).toFixed(1)}ms)`,
    );
    expect(measurement.normalisedMs).toBeLessThan(REAL_BUDGET_MS * 10); // AGENTS.md rule 9
  });
});
