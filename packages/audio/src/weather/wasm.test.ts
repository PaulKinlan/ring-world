import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyWeatherParams, type WeatherParams } from './types.ts';
import { WeatherVoice } from './voice.ts';
import { WEATHER_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  createWeatherKernelViews,
  decodeWeatherBase64,
  isWeatherWasmActive,
  setWeatherWasmDisabled,
  WEATHER_KERNEL_MAX_BLOCK,
  WEATHER_WASM_MAX_BYTES,
} from './wasm/runtime.ts';

const SAMPLE_RATE = 48_000;
const BLOCK = 128;

interface ScenarioStep {
  readonly blocks: number;
  readonly blockSize?: number;
  readonly strike?: {
    readonly distanceM: number;
    readonly pan: number;
    readonly intensity: number;
  };
  readonly params: Readonly<Partial<WeatherParams>>;
  readonly monoNullRight?: boolean;
}

function runVoiceSequence(
  useWasm: boolean,
  steps: readonly ScenarioStep[],
): {
  leftSamples: Float32Array[];
  rightSamples: Float32Array[];
  totalDrops: number;
  activeDrops: number;
  activeThunder: number;
  totalThunderArrived: number;
  frames: number;
} {
  setWeatherWasmDisabled(!useWasm);
  const voice = new WeatherVoice(SAMPLE_RATE, 0x1234_5678, { rainIntensity: 0.7 });
  const leftSamples: Float32Array[] = [];
  const rightSamples: Float32Array[] = [];

  for (const step of steps) {
    if (step.strike) {
      voice.scheduleStrike(step.strike.distanceM, step.strike.pan, step.strike.intensity);
    }
    const len = step.blockSize ?? BLOCK;
    for (let b = 0; b < step.blocks; b++) {
      const l = new Float32Array(len);
      const r = step.monoNullRight ? null : new Float32Array(len);
      voice.render(l, r, len, step.params);
      leftSamples.push(l);
      rightSamples.push(r ?? new Float32Array(0));
    }
  }

  return {
    leftSamples,
    rightSamples,
    totalDrops: voice.totalDropsTriggered,
    activeDrops: voice.activeDrops,
    activeThunder: voice.activeThunderVoices,
    totalThunderArrived: voice.totalThunderArrived,
    frames: voice.frames,
  };
}

describe('WeatherVoice WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    setWeatherWasmDisabled(false);
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B zero-import synchronous Wasm decoded without atob/Buffer globals', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeWeatherBase64(WEATHER_KERNEL_WASM_B64);
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(WEATHER_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(isWeatherWasmActive()).toBe(true);

    // Works inside AudioWorkletGlobalScope where `atob` and `Buffer` are undefined.
    const views = createWeatherKernelViews();
    expect(views.byteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
  });

  it('matches TS output within <= 1e-6 across clear, rain, shelter, thunder, mono, vacuum, and >512 chunking', () => {
    const steps: ScenarioStep[] = [
      // Clear idle silence.
      { blocks: 4, params: { rainIntensity: 0 } },
      // Light rain ramp + droplet spawns + near panned thunder.
      {
        blocks: 20,
        strike: { distanceM: 12, pan: -0.65, intensity: 0.95 },
        params: { rainIntensity: 0.45, shelter: 0 },
      },
      // Heavy storm + overlapping second thunder voice.
      {
        blocks: 30,
        strike: { distanceM: 8, pan: 0.8, intensity: 0.88 },
        params: { rainIntensity: 1.0, rainGain: 1.4, thunderGain: 1.2, shelter: 0.1 },
      },
      // Sheltered + partially submerged muffling.
      {
        blocks: 20,
        params: { rainIntensity: 0.85, shelter: 0.9, submerged: 0.5 },
      },
      // Mono collapse & null right channel across active thunder.
      {
        blocks: 10,
        params: { rainIntensity: 0.7, mono: true },
      },
      {
        blocks: 6,
        monoNullRight: true,
        params: { rainIntensity: 0.7 },
      },
      // Multi-chunk block > WEATHER_KERNEL_MAX_BLOCK (512).
      {
        blocks: 2,
        blockSize: WEATHER_KERNEL_MAX_BLOCK * 2 + 173,
        params: { rainIntensity: 0.9, shelter: 0.2 },
      },
      // Rain decay into subnormal floor & vacuum instant cut.
      {
        blocks: 80,
        params: { rainIntensity: 0, shelter: 0 },
      },
      {
        blocks: 4,
        strike: { distanceM: 4, pan: 0, intensity: 1 },
        params: { rainIntensity: 0.9, airDensity: 0 },
      },
    ];

    const wasmOut = runVoiceSequence(true, steps);
    const tsOut = runVoiceSequence(false, steps);
    setWeatherWasmDisabled(false);

    expect(wasmOut.frames).toBe(tsOut.frames);
    expect(wasmOut.totalDrops).toBe(tsOut.totalDrops);
    expect(wasmOut.activeDrops).toBe(tsOut.activeDrops);
    expect(wasmOut.activeThunder).toBe(tsOut.activeThunder);
    expect(wasmOut.totalThunderArrived).toBe(tsOut.totalThunderArrived);

    let maxAbsDiff = 0;
    let totalSamples = 0;
    for (let k = 0; k < wasmOut.leftSamples.length; k++) {
      const wl = wasmOut.leftSamples[k] ?? new Float32Array(0);
      const tl = tsOut.leftSamples[k] ?? new Float32Array(0);
      const wr = wasmOut.rightSamples[k] ?? new Float32Array(0);
      const tr = tsOut.rightSamples[k] ?? new Float32Array(0);
      expect(wl.length).toBe(tl.length);
      for (let i = 0; i < wl.length; i++) {
        const sL = wl[i] ?? 0;
        expect(Number.isFinite(sL)).toBe(true);
        expect(Math.abs(sL)).toBeLessThanOrEqual(0.9001);
        maxAbsDiff = Math.max(maxAbsDiff, Math.abs(sL - (tl[i] ?? 0)));
        totalSamples++;
      }
      for (let i = 0; i < wr.length; i++) {
        const sR = wr[i] ?? 0;
        expect(Number.isFinite(sR)).toBe(true);
        expect(Math.abs(sR)).toBeLessThanOrEqual(0.9001);
        maxAbsDiff = Math.max(maxAbsDiff, Math.abs(sR - (tr[i] ?? 0)));
      }
    }

    expect(totalSamples).toBeGreaterThan(20_000);
    expect(maxAbsDiff).toBeLessThanOrEqual(1e-6);
  });

  it('falls back transparently to pure TypeScript when WebAssembly is missing or throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isWeatherWasmActive()).toBe(false);

    const fallbackVoice = new WeatherVoice(SAMPLE_RATE, 99, { rainIntensity: 0.8 });
    fallbackVoice.scheduleStrike(6, 0.2, 0.9);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    let energy = 0;
    for (let b = 0; b < 20; b++) {
      fallbackVoice.render(l, r, BLOCK, { rainIntensity: 0.8 });
      for (let i = 0; i < BLOCK; i++) {
        const v = l[i] ?? 0;
        expect(Number.isFinite(v)).toBe(true);
        energy += v * v;
      }
    }
    expect(energy).toBeGreaterThan(0.05);
  });

  it('handles zero/non-finite frame counts and stays well within Rule-9 constant CPU ceiling', async () => {
    setWeatherWasmDisabled(false);
    const params = { ...emptyWeatherParams(), rainIntensity: 0.9, shelter: 0.1 };
    const voice = new WeatherVoice(SAMPLE_RATE, 555, params);
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);

    voice.render(l, r, Number.NaN, params);
    voice.render(l, r, -16, params);
    expect(voice.frames).toBe(0);

    voice.scheduleStrike(5, -0.4, 1);
    voice.scheduleStrike(10, 0.6, 0.85);
    const QUANTA = 200;

    const wasmBench = await measureBudget(
      () => {
        for (let i = 0; i < QUANTA; i++) {
          if (i % 80 === 0) voice.scheduleStrike(5, 0.3, 0.9);
          voice.render(l, r, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const perQuantumNormMs = wasmBench.normalisedMs / QUANTA;
    console.info(
      `[weather wasm bench] 128-frame stereo rain+thunder norm=${perQuantumNormMs.toFixed(4)} ms/block (raw=${(wasmBench.ms / QUANTA).toFixed(4)} ms)`,
    );
    // Real budget: 0.15 ms/quantum; Rule-9 10x CI cap = 1.5 ms.
    expect(perQuantumNormMs).toBeLessThan(1.5);
  });
});
