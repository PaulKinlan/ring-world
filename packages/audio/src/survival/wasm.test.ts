import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUDGET_SURVIVAL_AUDIO_BLOCK_MS,
  emptySurvivalAudioParams,
  SURVIVAL_CUE_KINDS,
  type SurvivalAudioParams,
  type SurvivalCueKind,
} from './types.ts';
import { SurvivalVoice } from './voice.ts';
import { SURVIVAL_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeSurvivalWasmBase64,
  isSurvivalWasmActive,
  resetSurvivalWasmCacheForTest,
  setForceSurvivalTsFallback,
} from './wasm/index.ts';

const HERE = dirname(fileURLToPath(import.meta.url));
const BLOCK = 128;
const RATE = 48_000;

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

interface ScenarioStep {
  readonly params: Readonly<SurvivalAudioParams>;
  readonly triggers?: ReadonlyArray<{
    readonly kind: SurvivalCueKind;
    readonly pan: number;
    readonly gain: number;
    readonly mono?: boolean;
  }>;
  readonly drainExternal?: boolean;
}

function runScenario(
  forceTs: boolean,
  sampleRate: number,
  seed: number,
  blockSize: number,
  steps: ReadonlyArray<ScenarioStep>,
  initialParams?: SurvivalAudioParams,
): {
  left: Float32Array;
  right: Float32Array;
  voice: SurvivalVoice;
} {
  setForceSurvivalTsFallback(forceTs);
  const voice = new SurvivalVoice(sampleRate, seed, initialParams);
  const total = steps.length * blockSize;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(blockSize);
  const br = new Float32Array(blockSize);

  for (let b = 0; b < steps.length; b++) {
    const step = steps[b];
    if (!step) continue;
    if (step.triggers) {
      for (const trig of step.triggers) {
        voice.trigger(trig.kind, trig.pan, trig.gain, trig.mono);
      }
    }
    if (step.drainExternal) {
      voice.drainExternalTriggers();
    }
    voice.render(bl, br, blockSize, step.params);
    left.set(bl, b * blockSize);
    right.set(br, b * blockSize);
  }

  return { left, right, voice };
}

describe('SurvivalVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setForceSurvivalTsFallback(false);
    resetSurvivalWasmCacheForTest();
  });

  it('ships a <= 4,096 byte zero-import synchronous WebAssembly module', () => {
    const wasmBytes = readFileSync(resolve(HERE, 'wasm/survival-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);

    const nodeDecoded = Buffer.from(SURVIVAL_KERNEL_WASM_B64, 'base64');
    const jsDecoded = decodeSurvivalWasmBase64(SURVIVAL_KERNEL_WASM_B64);
    expect(nodeDecoded.equals(wasmBytes)).toBe(true);
    expect(Buffer.from(jsDecoded).equals(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isSurvivalWasmActive()).toBe(true);
  });

  it('matches TS reference within <= 1e-6 across respiration, lub-dub heart, shelter, cues, vacuum, and mono', () => {
    const base = emptySurvivalAudioParams();
    const coldStressParams: Readonly<SurvivalAudioParams> = {
      ...base,
      airDensity: 1.2,
      pressurized: true,
      shelterEnclosure: 0.85,
      warmth: 0.12,
      exertion: 0.9,
      oxygen: 0.2,
      mono: false,
    };
    const vacuumPressurized: Readonly<SurvivalAudioParams> = {
      ...coldStressParams,
      airDensity: 0,
      pressurized: true,
      shelterEnclosure: 0.6,
    };
    const vacuumUnpressurized: Readonly<SurvivalAudioParams> = {
      ...base,
      airDensity: 0,
      pressurized: false,
      shelterEnclosure: 0,
      warmth: 0.9,
      exertion: 0,
      oxygen: 1,
      mono: false,
    };

    // Exercise sustained phases (~2s breath, ~1s heart, shelter drone) + all 6 cues + slot stealing + vacuum.
    const steps: ScenarioStep[] = [];
    for (let b = 0; b < 1000; b++) {
      let triggers: ScenarioStep['triggers'];
      if (b === 0) {
        // Trigger 10 cues back-to-back to exercise slot stealing (> POOL_SIZE = 8).
        triggers = [
          ...SURVIVAL_CUE_KINDS.map((kind, idx) => ({
            kind,
            pan: (idx - 2.5) * 0.35,
            gain: 0.7 + idx * 0.08,
          })),
          { kind: 'visor-seal', pan: -0.9, gain: 1.1 },
          { kind: 'pressurize', pan: 0.8, gain: 0.9 },
          { kind: 'depressurize', pan: -0.6, gain: 0.85 },
          { kind: 'hypothermia-chime', pan: 0.4, gain: 0.95 },
        ];
      } else if (b === 300) {
        // External + internal trigger right before transitioning into vacuum.
        triggers = [
          { kind: 'shelter-warmth', pan: -0.7, gain: 0.9 },
          { kind: 'stamina-recover', pan: 0.3, gain: 0.8 },
        ];
      } else if (b === 600) {
        triggers = [{ kind: 'hypothermia-chime', pan: 0, gain: 1, mono: true }];
      }

      const params =
        b < 320
          ? coldStressParams
          : b < 520
            ? vacuumPressurized
            : b < 640
              ? { ...coldStressParams, mono: true }
              : vacuumUnpressurized;

      steps.push({ params, triggers });
    }

    const wasmRes = runScenario(false, RATE, 0x517c_c1b7, BLOCK, steps);
    const tsRes = runScenario(true, RATE, 0x517c_c1b7, BLOCK, steps);

    const diffL = maxAbsDiff(wasmRes.left, tsRes.left);
    const diffR = maxAbsDiff(wasmRes.right, tsRes.right);
    expect(diffL).toBeLessThanOrEqual(1e-6);
    expect(diffR).toBeLessThanOrEqual(1e-6);
    expect(wasmRes.voice.activeTriggers).toBe(tsRes.voice.activeTriggers);
    expect(wasmRes.voice.totalTriggers).toBe(tsRes.voice.totalTriggers);

    // Non-empty active span + exact vacuum silence tail after envelope decay.
    let activeEnergy = 0;
    for (let i = 0; i < 320 * BLOCK; i++) {
      activeEnergy += Math.abs(wasmRes.left[i] ?? 0);
    }
    expect(activeEnergy).toBeGreaterThan(10);

    let tailPeak = 0;
    for (let i = 960 * BLOCK; i < wasmRes.left.length; i++) {
      tailPeak = Math.max(
        tailPeak,
        Math.abs(wasmRes.left[i] ?? 0),
        Math.abs(wasmRes.right[i] ?? 0),
      );
    }
    expect(tailPeak).toBe(0);
  });

  it('handles odd block sizes, multi-chunk (> 4096) renders, low sample rates, interleaved voices, and mid-stream fallback toggle', () => {
    const activeParams: Readonly<SurvivalAudioParams> = {
      ...emptySurvivalAudioParams(),
      airDensity: 1.4,
      pressurized: true,
      shelterEnclosure: 0.7,
      warmth: 0.2,
      exertion: 0.8,
      oxygen: 0.25,
    };

    // Multi-chunk 5000-sample block + odd sizes (1, 17, 513) at 480 Hz sample rate.
    for (const blockSize of [1, 17, 513, 5000]) {
      const steps: ScenarioStep[] = [
        {
          params: activeParams,
          triggers: [
            { kind: 'pressurize', pan: -0.4, gain: 0.9 },
            { kind: 'depressurize', pan: 0.6, gain: 0.8 },
          ],
        },
        { params: { ...activeParams, mono: true } },
      ];
      const wasmRes = runScenario(false, blockSize === 5000 ? 480 : RATE, 777, blockSize, steps);
      const tsRes = runScenario(true, blockSize === 5000 ? 480 : RATE, 777, blockSize, steps);
      expect(maxAbsDiff(wasmRes.left, tsRes.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmRes.right, tsRes.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmRes.voice.activeTriggers).toBe(tsRes.voice.activeTriggers);
    }

    // Interleaved dual voices + mid-stream WASM <-> TS toggle must stay bit-sync without bleeding state.
    const lA = new Float32Array(BLOCK);
    const rA = new Float32Array(BLOCK);
    const lB = new Float32Array(BLOCK);
    const rB = new Float32Array(BLOCK);
    const refL = new Float32Array(BLOCK);
    const refR = new Float32Array(BLOCK);

    setForceSurvivalTsFallback(false);
    const interleaved = new SurvivalVoice(RATE, 4242, activeParams);
    const distractor = new SurvivalVoice(RATE, 9999, activeParams);
    interleaved.trigger('visor-seal', -0.5, 0.9);
    distractor.trigger('depressurize', 0.9, 1.0);

    setForceSurvivalTsFallback(true);
    const ref = new SurvivalVoice(RATE, 4242, activeParams);
    ref.trigger('visor-seal', -0.5, 0.9);

    for (let step = 0; step < 12; step++) {
      // Flip between WASM (even) and TS (odd) on the SAME voice instance while distractor runs in WASM.
      setForceSurvivalTsFallback(false);
      distractor.render(lB, rB, BLOCK, activeParams);

      setForceSurvivalTsFallback(step % 2 === 1);
      interleaved.render(lA, rA, BLOCK, activeParams);

      setForceSurvivalTsFallback(true);
      ref.render(refL, refR, BLOCK, activeParams);

      expect(maxAbsDiff(lA, refL)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(rA, refR)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports AudioWorklet atob-free decode and falls back cleanly when WebAssembly is unavailable', () => {
    const descAtob = Object.getOwnPropertyDescriptor(globalThis, 'atob');
    const descWasm = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    try {
      Object.defineProperty(globalThis, 'atob', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSurvivalWasmCacheForTest();
      expect(isSurvivalWasmActive()).toBe(true);

      const bl = new Float32Array(BLOCK);
      const br = new Float32Array(BLOCK);
      const vNoAtob = new SurvivalVoice(RATE, 314);
      vNoAtob.trigger('pressurize', 0.2, 0.9);
      vNoAtob.render(bl, br, BLOCK, {
        ...emptySurvivalAudioParams(),
        pressurized: true,
        exertion: 0.7,
      });
      let energy = 0;
      for (let i = 0; i < BLOCK; i++) energy += Math.abs(bl[i] ?? 0);
      expect(energy).toBeGreaterThan(0);

      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSurvivalWasmCacheForTest();
      expect(isSurvivalWasmActive()).toBe(false);

      const vNoWasm = new SurvivalVoice(RATE, 314);
      vNoWasm.trigger('hypothermia-chime', -0.4, 0.8);
      vNoWasm.render(bl, br, BLOCK, {
        ...emptySurvivalAudioParams(),
        pressurized: true,
        warmth: 0.1,
      });
      for (let i = 0; i < BLOCK; i++) {
        expect(Number.isFinite(bl[i])).toBe(true);
        expect(Number.isFinite(br[i])).toBe(true);
      }
    } finally {
      if (descAtob) Object.defineProperty(globalThis, 'atob', descAtob);
      if (descWasm) Object.defineProperty(globalThis, 'WebAssembly', descWasm);
      resetSurvivalWasmCacheForTest();
    }
  });

  it('meets Rule-9 SurvivalVoice.render() 128-frame WASM DSP budget via measureBudget', async () => {
    setForceSurvivalTsFallback(false);
    expect(isSurvivalWasmActive()).toBe(true);

    const voice = new SurvivalVoice(RATE, 999);
    const L = new Float32Array(BLOCK);
    const R = new Float32Array(BLOCK);
    const params: Readonly<SurvivalAudioParams> = {
      ...emptySurvivalAudioParams(),
      airDensity: 1.2,
      pressurized: true,
      shelterEnclosure: 0.8,
      warmth: 0.2,
      exertion: 0.85,
      oxygen: 0.25,
    };
    voice.trigger('pressurize', 0.2, 0.9);
    voice.trigger('hypothermia-chime', -0.4, 0.8);

    const N = 200;
    const stats = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) {
          voice.render(L, R, BLOCK, params);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 5 },
    );
    const perBlockNormMs = stats.normalisedMs / N;
    console.info(
      `[audio-survival-wasm] block(128): norm=${perBlockNormMs.toFixed(4)} ms/block (factor ${stats.runnerFactor.toFixed(2)}, real budget ${BUDGET_SURVIVAL_AUDIO_BLOCK_MS} ms)`,
    );
    // Real budget: <= 0.25 ms; 10x CI ceiling per Rule 9.
    expect(perBlockNormMs).toBeLessThan(BUDGET_SURVIVAL_AUDIO_BLOCK_MS * 10);
  });
});
