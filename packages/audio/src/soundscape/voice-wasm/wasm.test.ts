import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { emptySoundscapeParams, type SoundscapeParams } from '../params.ts';
import { SoundscapeVoice } from '../voice.ts';
import { SOUNDSCAPE_VOICE_KERNEL_WASM_B64 } from './bytes.ts';
import {
  isSoundscapeVoiceWasmActive,
  resetSoundscapeVoiceWasmCacheForTest,
  setForceSoundscapeVoiceTsFallback,
} from './index.ts';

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

function runScenario(
  forceTs: boolean,
  sampleRate: number,
  seed: number,
  blockSize: number,
  blocks: number,
  paramsList: ReadonlyArray<{
    heightM: number;
    speedMps: number;
    windOverride: number;
    params: Readonly<SoundscapeParams>;
    monoOnly?: boolean;
  }>,
): {
  left: Float32Array;
  right: Float32Array;
  voice: SoundscapeVoice;
} {
  setForceSoundscapeVoiceTsFallback(forceTs);
  const first = paramsList[0];
  if (!first) throw new Error('Expected at least one param step');
  const voice = new SoundscapeVoice(
    sampleRate,
    seed,
    first.params,
    first.heightM,
    first.speedMps,
    first.windOverride,
  );
  const total = blocks * blockSize;
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const bl = new Float32Array(blockSize);
  const br = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    const step = paramsList[Math.min(b, paramsList.length - 1)] ?? first;
    voice.render(
      bl,
      step.monoOnly ? null : br,
      blockSize,
      step.heightM,
      step.speedMps,
      step.params,
      step.windOverride,
    );
    left.set(bl, b * blockSize);
    if (!step.monoOnly) {
      right.set(br, b * blockSize);
    } else {
      right.set(bl, b * blockSize);
    }
  }
  return { left, right, voice };
}

describe('SoundscapeVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setForceSoundscapeVoiceTsFallback(false);
    resetSoundscapeVoiceWasmCacheForTest();
  });

  it('ships a <= 4,096 byte zero-import synchronous WebAssembly module', () => {
    const wasmBytes = readFileSync(resolve(HERE, 'soundscape-voice-kernel.wasm'));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4096);

    const decoded = Buffer.from(SOUNDSCAPE_VOICE_KERNEL_WASM_B64, 'base64');
    expect(decoded.equals(wasmBytes)).toBe(true);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isSoundscapeVoiceWasmActive()).toBe(true);
  });

  it('matches TS reference within <= 1e-6 across open-air rim, hiss, foliage, waterfall, and craft sweeps', () => {
    const base = { ...emptySoundscapeParams(), windGain: 1.1, waterGain: 0.9 };
    const openAirParams: Readonly<SoundscapeParams> = {
      ...base,
      shelter: 0.15,
      waterProximity: 0.65,
      waterFlow: 0.85,
      waterPan: -0.35,
      rimProximity: 0.92,
      rimPan: 0.45,
      highAltitude: 0.8,
      daylight: 0.72,
      rimGain: 1.2,
      foliageRustle: 0.9,
      waterfallProximity: 0.85,
      waterfallPan: -0.6,
      craftAirspeed: 0.75,
      biomeGain: 1.15,
    };
    const steps = [{ heightM: 1200, speedMps: 42, windOverride: 0.7, params: openAirParams }];

    const wasmRes = runScenario(false, RATE, 0x1234_5678, BLOCK, 64, steps);
    const tsRes = runScenario(true, RATE, 0x1234_5678, BLOCK, 64, steps);

    expect(maxAbsDiff(wasmRes.left, tsRes.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(wasmRes.right, tsRes.right)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(wasmRes.voice.rimLevel - tsRes.voice.rimLevel)).toBeLessThanOrEqual(1e-6);
    expect(
      Math.abs(wasmRes.voice.highAltitudeLevel - tsRes.voice.highAltitudeLevel),
    ).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(wasmRes.voice.foliageLevel - tsRes.voice.foliageLevel)).toBeLessThanOrEqual(
      1e-6,
    );
    expect(Math.abs(wasmRes.voice.waterfallLevel - tsRes.voice.waterfallLevel)).toBeLessThanOrEqual(
      1e-6,
    );
    expect(Math.abs(wasmRes.voice.craftLevel - tsRes.voice.craftLevel)).toBeLessThanOrEqual(1e-6);
  });

  it('matches TS reference within <= 1e-6 with cave FDN reverb, drips, and biome chorus active', () => {
    const caveParams: Readonly<SoundscapeParams> = {
      ...emptySoundscapeParams(),
      windGain: 0.5,
      waterGain: 0.7,
      shelter: 0.25,
      enclosure: 0.65,
      caveDepth: 0.75,
      dripActivity: 1,
      caveGain: 1.35,
      daylight: 0.9,
      foliageRustle: 0.65,
      biomeChorus: 1,
      biomeGain: 1.3,
      cliffEcho: 0.5,
      hallResonance: 0.6,
      rimProximity: 0.4,
      rimPan: -0.5,
      rimGain: 1,
    };
    const deepCaveParams: Readonly<SoundscapeParams> = {
      ...caveParams,
      enclosure: 0.95,
    };
    // Run ~2.67 s across mixed enclosure & deep-cave phases to spawn/overlap multiple drip & chorus grains.
    const steps = [
      ...Array.from({ length: 700 }, () => ({
        heightM: 80,
        speedMps: 4,
        windOverride: 0.3,
        params: caveParams,
      })),
      ...Array.from({ length: 300 }, () => ({
        heightM: 80,
        speedMps: 4,
        windOverride: 0.3,
        params: deepCaveParams,
      })),
    ];

    const wasmRes = runScenario(false, RATE, 0x9e37_79b9, BLOCK, steps.length, steps);
    const tsRes = runScenario(true, RATE, 0x9e37_79b9, BLOCK, steps.length, steps);

    expect(wasmRes.voice.totalDripsTriggered).toBeGreaterThan(0);
    expect(wasmRes.voice.totalChorusTriggered).toBeGreaterThan(0);
    expect(wasmRes.voice.totalDripsTriggered).toBe(tsRes.voice.totalDripsTriggered);
    expect(wasmRes.voice.totalChorusTriggered).toBe(tsRes.voice.totalChorusTriggered);
    expect(wasmRes.voice.activeDrips).toBe(tsRes.voice.activeDrips);
    expect(wasmRes.voice.activeChorusGrains).toBe(tsRes.voice.activeChorusGrains);
    expect(maxAbsDiff(wasmRes.left, tsRes.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(wasmRes.right, tsRes.right)).toBeLessThanOrEqual(1e-6);
    expect(Math.abs(wasmRes.voice.caveLevel - tsRes.voice.caveLevel)).toBeLessThanOrEqual(1e-6);
  });

  it('matches TS across mono collapse, null right, 480 Hz edge, >1024 chunks, and denormal fade', () => {
    const active: Readonly<SoundscapeParams> = {
      ...emptySoundscapeParams(),
      windGain: 1,
      waterGain: 0.8,
      rimProximity: 1,
      rimPan: -0.8,
      rimGain: 1,
      highAltitude: 0.7,
      foliageRustle: 0.8,
      biomeChorus: 0.9,
      dripActivity: 0.9,
      waterfallProximity: 0.7,
      craftAirspeed: 0.6,
      biomeGain: 1,
      daylight: 0.9,
      mono: true,
    };
    const silent: Readonly<SoundscapeParams> = {
      ...emptySoundscapeParams(),
      windGain: 0,
      waterGain: 0,
      rimGain: 0,
      caveGain: 0,
      biomeGain: 0,
      daylight: 0,
      mono: true,
    };

    const monoSteps = [
      { heightM: 500, speedMps: 20, windOverride: 0.5, params: active, monoOnly: true },
      { heightM: 500, speedMps: 20, windOverride: 0.5, params: active, monoOnly: true },
      ...Array.from({ length: 18 }, () => ({
        heightM: 0,
        speedMps: 0,
        windOverride: 0,
        params: silent,
        monoOnly: true,
      })),
    ];
    const monoWasm = runScenario(false, RATE, 42, BLOCK, monoSteps.length, monoSteps);
    const monoTs = runScenario(true, RATE, 42, BLOCK, monoSteps.length, monoSteps);
    expect(maxAbsDiff(monoWasm.left, monoTs.left)).toBeLessThanOrEqual(1e-6);
    for (let i = 0; i < monoWasm.left.length; i++) {
      expect(Number.isFinite(monoWasm.left[i])).toBe(true);
    }

    // 480 Hz sample-rate edge + > 1024-sample multi-chunk buffer.
    const lowSrSteps = [
      {
        heightM: 200,
        speedMps: 15,
        windOverride: 0.6,
        params: { ...active, mono: false },
      },
    ];
    const chunkWasm = runScenario(false, 480, 99, 2560, 2, lowSrSteps);
    const chunkTs = runScenario(true, 480, 99, 2560, 2, lowSrSteps);
    expect(maxAbsDiff(chunkWasm.left, chunkTs.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(chunkWasm.right, chunkTs.right)).toBeLessThanOrEqual(1e-6);
  });

  it('supports pure-JS AudioWorklet base64 decode without atob and clean fallback without WebAssembly', () => {
    const descAtob = Object.getOwnPropertyDescriptor(globalThis, 'atob');
    const descWasm = Object.getOwnPropertyDescriptor(globalThis, 'WebAssembly');
    try {
      Object.defineProperty(globalThis, 'atob', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSoundscapeVoiceWasmCacheForTest();
      expect(isSoundscapeVoiceWasmActive()).toBe(true);
      const bl = new Float32Array(BLOCK);
      const br = new Float32Array(BLOCK);
      const vNoAtob = new SoundscapeVoice(RATE, 777);
      vNoAtob.render(bl, br, BLOCK, 200, 10, {
        ...emptySoundscapeParams(),
        rimProximity: 0.9,
        rimGain: 1,
        foliageRustle: 0.8,
        biomeGain: 1,
      });
      let energy = 0;
      for (let i = 0; i < BLOCK; i++) energy += Math.abs(bl[i] ?? 0);
      expect(energy).toBeGreaterThan(0);

      Object.defineProperty(globalThis, 'WebAssembly', {
        value: undefined,
        configurable: true,
        writable: true,
      });
      resetSoundscapeVoiceWasmCacheForTest();
      expect(isSoundscapeVoiceWasmActive()).toBe(false);
      const vNoWasm = new SoundscapeVoice(RATE, 777);
      vNoWasm.render(bl, br, BLOCK, 200, 10, {
        ...emptySoundscapeParams(),
        enclosure: 0.8,
        caveDepth: 0.7,
        caveGain: 1,
      });
      for (let i = 0; i < BLOCK; i++) {
        expect(Number.isFinite(bl[i])).toBe(true);
        expect(Number.isFinite(br[i])).toBe(true);
      }
    } finally {
      if (descAtob) Object.defineProperty(globalThis, 'atob', descAtob);
      if (descWasm) Object.defineProperty(globalThis, 'WebAssembly', descWasm);
      resetSoundscapeVoiceWasmCacheForTest();
    }
  });

  it('meets constant Rule-9 CI timing ceiling (< 2.5 ms/128-frame block)', async () => {
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);
    const params: Readonly<SoundscapeParams> = {
      ...emptySoundscapeParams(),
      windGain: 1,
      waterGain: 0.9,
      rimProximity: 0.9,
      rimPan: 0.25,
      rimGain: 1,
      highAltitude: 0.75,
      foliageRustle: 0.8,
      biomeChorus: 0.8,
      waterfallProximity: 0.7,
      craftAirspeed: 0.6,
      biomeGain: 1,
    };
    const voice = new SoundscapeVoice(RATE, 321, params, 400, 20, 0.5);
    const res = await measureBudget(
      () => {
        voice.render(left, right, BLOCK, 400, 20, params, 0.5);
      },
      { warmups: 16, rounds: 128, pauseMs: 1 },
    );
    expect(Number.isFinite(res.normalisedMs)).toBe(true);
    expect(res.normalisedMs).toBeLessThan(2.5);
  });
});
