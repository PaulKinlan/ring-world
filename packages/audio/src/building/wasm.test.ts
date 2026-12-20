import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BUDGET_BUILDING_AUDIO_BLOCK_MS,
  BUILDING_PART_AUDIO_KINDS,
  type BuildingAudioParams,
  type BuildingAudioTriggerAction,
  type BuildingPartAudioKind,
  emptyBuildingAudioParams,
} from './types.ts';
import { BuildingVoice } from './voice.ts';
import { BUILDING_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeBuildingWasmBase64,
  isBuildingWasmActive,
  resetBuildingWasmCacheForTest,
  setForceBuildingTsFallback,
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
  readonly params: Readonly<BuildingAudioParams>;
  readonly rightNull?: boolean;
  readonly triggers?: ReadonlyArray<{
    readonly kind: BuildingPartAudioKind;
    readonly action: BuildingAudioTriggerAction;
    readonly pan: number;
    readonly gain: number;
  }>;
}

function runScenario(
  forceTs: boolean,
  sampleRate: number,
  seed: number,
  blockSize: number,
  steps: ReadonlyArray<ScenarioStep>,
  initialParams?: BuildingAudioParams,
): {
  left: Float32Array;
  right: Float32Array;
  voice: BuildingVoice;
} {
  setForceBuildingTsFallback(forceTs);
  const voice = new BuildingVoice(sampleRate, seed, initialParams);
  const total = steps.length * blockSize;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(blockSize);
  const br = new Float32Array(blockSize);

  for (let b = 0; b < steps.length; b++) {
    const step = steps[b];
    if (!step) continue;
    if (step.triggers) {
      for (const t of step.triggers) {
        voice.trigger(t.kind, t.action, t.pan, t.gain);
      }
    }
    voice.render(bl, step.rightNull ? null : br, blockSize, step.params);
    left.set(bl, b * blockSize);
    right.set(step.rightNull ? bl : br, b * blockSize);
  }

  return { left, right, voice };
}

describe('BuildingVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setForceBuildingTsFallback(false);
    resetBuildingWasmCacheForTest();
  });

  it('ships a <= 4,096 byte zero-import synchronous WebAssembly module', () => {
    const wasmBytes = readFileSync(resolve(HERE, 'wasm/building-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);

    const nodeDecoded = Buffer.from(BUILDING_KERNEL_WASM_B64, 'base64');
    const jsDecoded = decodeBuildingWasmBase64(BUILDING_KERNEL_WASM_B64);
    expect(nodeDecoded.equals(wasmBytes)).toBe(true);
    expect(Buffer.from(jsDecoded).equals(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isBuildingWasmActive()).toBe(true);
  });

  it('matches TS reference within <= 1e-6 across all part kinds, place/remove, shelter wind/hearth, mono, and vacuum', () => {
    const base = emptyBuildingAudioParams();
    const openWind: Readonly<BuildingAudioParams> = {
      ...base,
      windStrength: 0.92,
      shelterEnclosure: 0.05,
      beaconWarmth: 0,
      airDensity: 1.0,
      mono: false,
    };
    const enclosedSanctuary: Readonly<BuildingAudioParams> = {
      ...base,
      windStrength: 0.85,
      shelterEnclosure: 0.96,
      beaconWarmth: 0.88,
      airDensity: 1.1,
      mono: false,
    };
    const vacuum: Readonly<BuildingAudioParams> = {
      ...enclosedSanctuary,
      airDensity: 0,
    };

    const steps: ScenarioStep[] = [];
    for (let b = 0; b < 500; b++) {
      let triggers: ScenarioStep['triggers'];
      if (b === 0) {
        // Trigger > POOL_SIZE (8) cues back-to-back across both 'place' and 'remove' to exercise stealing & clipping.
        triggers = [
          ...BUILDING_PART_AUDIO_KINDS.map((kind, idx) => ({
            kind,
            action: 'place' as const,
            pan: (idx - 2) * 0.45,
            gain: 1.15,
          })),
          ...BUILDING_PART_AUDIO_KINDS.map((kind, idx) => ({
            kind,
            action: 'remove' as const,
            pan: (2 - idx) * 0.4,
            gain: 0.9,
          })),
        ];
      } else if (b === 200) {
        triggers = [
          { kind: 'alloy-strut', action: 'place', pan: -0.75, gain: 0.95 },
          { kind: 'shelter-beacon', action: 'remove', pan: 0.65, gain: 0.85 },
          { kind: 'arch', action: 'place', pan: 0.25, gain: 0.9 },
          { kind: 'lamp', action: 'remove', pan: -0.35, gain: 0.8 },
        ];
      } else if (b === 340) {
        triggers = [
          { kind: 'roof-slate', action: 'place', pan: -0.5, gain: 1.0 },
          { kind: 'railing', action: 'place', pan: 0.4, gain: 0.9 },
          { kind: 'canopy', action: 'remove', pan: 0.0, gain: 0.85 },
        ];
      }

      const params =
        b < 160
          ? openWind
          : b < 300
            ? enclosedSanctuary
            : b < 420
              ? { ...enclosedSanctuary, mono: b < 380 }
              : vacuum;
      steps.push({ params, rightNull: b >= 380 && b < 420, triggers });
    }

    const wasmRes = runScenario(false, RATE, 0x517c_c1b7, BLOCK, steps, openWind);
    const tsRes = runScenario(true, RATE, 0x517c_c1b7, BLOCK, steps, openWind);

    expect(maxAbsDiff(wasmRes.left, tsRes.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(wasmRes.right, tsRes.right)).toBeLessThanOrEqual(1e-6);
    expect(wasmRes.voice.activeTriggers).toBe(tsRes.voice.activeTriggers);
    expect(wasmRes.voice.totalTriggers).toBe(tsRes.voice.totalTriggers);

    // Vacuum region drains active cues cleanly to exact 0.
    let vacuumPeak = 0;
    for (let i = 420 * BLOCK; i < wasmRes.left.length; i++) {
      vacuumPeak = Math.max(
        vacuumPeak,
        Math.abs(wasmRes.left[i] ?? 0),
        Math.abs(wasmRes.right[i] ?? 0),
      );
    }
    expect(vacuumPeak).toBe(0);
  });

  it('handles odd block sizes, multi-chunk (> 4096) renders, low sample rates, interleaved voices, and mid-stream fallback toggle', () => {
    const active: Readonly<BuildingAudioParams> = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.8,
      shelterEnclosure: 0.65,
      beaconWarmth: 0.75,
      airDensity: 1.2,
    };

    for (const blockSize of [1, 17, 513, 5000]) {
      const steps: ScenarioStep[] = [
        {
          params: active,
          triggers: [
            { kind: 'stone-wall', action: 'place', pan: -0.6, gain: 0.9 },
            { kind: 'timber-beam', action: 'remove', pan: 0.5, gain: 0.85 },
          ],
        },
        { params: { ...active, mono: true } },
      ];
      const wasmRes = runScenario(false, blockSize === 5000 ? 480 : RATE, 9001, blockSize, steps);
      const tsRes = runScenario(true, blockSize === 5000 ? 480 : RATE, 9001, blockSize, steps);
      expect(maxAbsDiff(wasmRes.left, tsRes.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmRes.right, tsRes.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmRes.voice.activeTriggers).toBe(tsRes.voice.activeTriggers);
    }

    // Interleaved dual voices + mid-stream WASM <-> TS toggle stay locked within <= 1e-6.
    const lA = new Float32Array(BLOCK);
    const rA = new Float32Array(BLOCK);
    const lB = new Float32Array(BLOCK);
    const rB = new Float32Array(BLOCK);
    const refL = new Float32Array(BLOCK);
    const refR = new Float32Array(BLOCK);

    setForceBuildingTsFallback(false);
    const interleaved = new BuildingVoice(RATE, 3333, active);
    const distractor = new BuildingVoice(RATE, 7777, active);
    interleaved.trigger('alloy-strut', 'place', -0.35, 0.9);
    distractor.trigger('shelter-beacon', 'remove', 0.8, 1.0);

    setForceBuildingTsFallback(true);
    const ref = new BuildingVoice(RATE, 3333, active);
    ref.trigger('alloy-strut', 'place', -0.35, 0.9);

    for (let step = 0; step < 12; step++) {
      setForceBuildingTsFallback(false);
      distractor.render(lB, rB, BLOCK, active);

      setForceBuildingTsFallback(step % 2 === 1);
      interleaved.render(lA, rA, BLOCK, active);

      setForceBuildingTsFallback(true);
      ref.render(refL, refR, BLOCK, active);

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
      resetBuildingWasmCacheForTest();
      expect(isBuildingWasmActive()).toBe(true);

      const bl = new Float32Array(BLOCK);
      const br = new Float32Array(BLOCK);
      const vNoAtob = new BuildingVoice(RATE, 555);
      vNoAtob.trigger('roof-slate', 'place', 0.25, 0.9);
      vNoAtob.render(bl, br, BLOCK, {
        ...emptyBuildingAudioParams(),
        windStrength: 0.7,
        shelterEnclosure: 0.5,
      });
      let energy = 0;
      for (let i = 0; i < BLOCK; i++) energy += Math.abs(bl[i] ?? 0);
      expect(energy).toBeGreaterThan(0);

      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetBuildingWasmCacheForTest();
      expect(isBuildingWasmActive()).toBe(false);

      const vNoWasm = new BuildingVoice(RATE, 555);
      vNoWasm.trigger('timber-beam', 'place', -0.3, 0.85);
      vNoWasm.render(bl, br, BLOCK, {
        ...emptyBuildingAudioParams(),
        windStrength: 0.8,
        beaconWarmth: 0.9,
        shelterEnclosure: 0.7,
      });
      for (let i = 0; i < BLOCK; i++) {
        expect(Number.isFinite(bl[i])).toBe(true);
        expect(Number.isFinite(br[i])).toBe(true);
      }
    } finally {
      if (descAtob) Object.defineProperty(globalThis, 'atob', descAtob);
      if (descWasm) Object.defineProperty(globalThis, 'WebAssembly', descWasm);
      resetBuildingWasmCacheForTest();
    }
  });

  it('meets Rule-9 BuildingVoice.render() 128-frame WASM DSP budget via measureBudget', async () => {
    setForceBuildingTsFallback(false);
    expect(isBuildingWasmActive()).toBe(true);

    const params: Readonly<BuildingAudioParams> = {
      ...emptyBuildingAudioParams(),
      windStrength: 0.85,
      shelterEnclosure: 0.75,
      beaconWarmth: 0.9,
      airDensity: 1.0,
    };
    const voice = new BuildingVoice(RATE, 444, params);
    const L = new Float32Array(BLOCK);
    const R = new Float32Array(BLOCK);
    voice.trigger('alloy-strut', 'place', 0.25, 0.95);
    voice.trigger('stone-wall', 'remove', -0.4, 0.85);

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
      `[audio-building-wasm] block(128): norm=${perBlockNormMs.toFixed(4)} ms/block (factor ${stats.runnerFactor.toFixed(2)}, real budget ${BUDGET_BUILDING_AUDIO_BLOCK_MS} ms)`,
    );
    // Real budget: <= 0.25 ms; 10x CI ceiling per Rule 9.
    expect(perBlockNormMs).toBeLessThan(BUDGET_BUILDING_AUDIO_BLOCK_MS * 10);
  });
});
