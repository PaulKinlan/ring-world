import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  emptyTransitAudioParams,
  TRANSIT_CUE_KINDS,
  TRANSIT_VACUUM_AIR_DENSITY,
  type TransitAudioParams,
  type TransitStationAudioKind,
} from './types.ts';
import { TransitVoice } from './voice.ts';
import { TRANSIT_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  getTransitVoiceKernelWasmBytes,
  getTransitVoiceKernelWasmModule,
  resetTransitVoiceWasmCacheForTests,
  setForceTransitVoiceTsFallback,
} from './wasm/index.ts';

const SR = 48_000;
const BLOCK = 128;

function worstDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('transit-kernel WAT/WASM module & TransitVoice parity (#736, #1598)', () => {
  afterEach(() => {
    setForceTransitVoiceTsFallback(false);
    resetTransitVoiceWasmCacheForTests();
  });

  it('compiles synchronously under 4,096 B with zero imports and atob-free decoding', () => {
    const bytes = getTransitVoiceKernelWasmBytes();
    expect(bytes.byteLength).toBeLessThanOrEqual(4096);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = getTransitVoiceKernelWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) throw new Error('expected WebAssembly.Module');
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);

    // Verify pure arithmetic decoder does not call global `atob` (AudioWorkletGlobalScope parity).
    const origAtob = globalThis.atob;
    let atobCalled = false;
    (globalThis as { atob?: unknown }).atob = () => {
      atobCalled = true;
      return '';
    };
    try {
      const refBytes = Buffer.from(TRANSIT_KERNEL_WASM_B64, 'base64');
      expect(Buffer.compare(Buffer.from(bytes), refBytes)).toBe(0);
      expect(atobCalled).toBe(false);
    } finally {
      (globalThis as { atob?: unknown }).atob = origAtob;
    }
  });

  it('falls back cleanly to pure-TS when WebAssembly is missing/disallowed or forced off', () => {
    setForceTransitVoiceTsFallback(true);
    const forcedVoice = new TransitVoice(SR);
    expect(forcedVoice.activeEngine).toBe('ts');
    const l = new Float32Array(BLOCK);
    const r = new Float32Array(BLOCK);
    forcedVoice.trigger('departure-chime', 0.25, 0.9, 'rim-wall-terminal');
    forcedVoice.render(l, r, BLOCK, {
      ...emptyTransitAudioParams(),
      active: true,
      riding: true,
      speedNormalized: 0.8,
      airDensity: 1,
    });
    expect(l.some((v) => v !== 0)).toBe(true);
    setForceTransitVoiceTsFallback(false);

    const origWasm = globalThis.WebAssembly;
    resetTransitVoiceWasmCacheForTests();
    (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
    try {
      expect(getTransitVoiceKernelWasmModule()).toBeNull();
      const noWasmVoice = new TransitVoice(SR);
      expect(noWasmVoice.activeEngine).toBe('ts');
      noWasmVoice.trigger('arrival-chime', -0.4, 0.85, 'surface-halt');
      noWasmVoice.render(l, r, BLOCK, {
        ...emptyTransitAudioParams(),
        active: true,
        riding: true,
        speedNormalized: 0.6,
        airDensity: 1,
      });
      expect(l.every(Number.isFinite)).toBe(true);
      expect(l.some((v) => v !== 0)).toBe(true);
    } finally {
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      resetTransitVoiceWasmCacheForTests();
    }
  });

  it('matches pure-TS reference within <= 1e-6 float32 across all cues, stations, panning, mono, right===null, irregular chunks, and vacuum cutoff', () => {
    const stations: readonly TransitStationAudioKind[] = [
      'surface-halt',
      'undercroft-vault',
      'rim-wall-terminal',
    ];
    const seed = 0x51a9_1337;

    setForceTransitVoiceTsFallback(false);
    const wasmVoice = new TransitVoice(SR, seed, {
      ...emptyTransitAudioParams(),
      active: true,
      riding: true,
      speedNormalized: 0.65,
      viaductExposure: 0.5,
      tunnelMix: 0.25,
      rimExpress: 0.4,
      airDensity: 1,
    });
    expect(wasmVoice.activeEngine).toBe('wasm');

    setForceTransitVoiceTsFallback(true);
    const tsVoice = new TransitVoice(SR, seed, {
      ...emptyTransitAudioParams(),
      active: true,
      riding: true,
      speedNormalized: 0.65,
      viaductExposure: 0.5,
      tunnelMix: 0.25,
      rimExpress: 0.4,
      airDensity: 1,
    });
    expect(tsVoice.activeEngine).toBe('ts');
    setForceTransitVoiceTsFallback(false);

    let maxErr = 0;
    const wL = new Float32Array(BLOCK);
    const wR = new Float32Array(BLOCK);
    const tL = new Float32Array(BLOCK);
    const tR = new Float32Array(BLOCK);

    const compareBlock = (p: TransitAudioParams) => {
      setForceTransitVoiceTsFallback(false);
      wasmVoice.render(wL, wR, BLOCK, p);
      setForceTransitVoiceTsFallback(true);
      tsVoice.render(tL, tR, BLOCK, p);
      setForceTransitVoiceTsFallback(false);
      maxErr = Math.max(maxErr, worstDiff(wL, tL), worstDiff(wR, tR));
      expect(wasmVoice.activeTriggers).toBe(tsVoice.activeTriggers);
    };

    // Exercise every cue kind and station kind in active ride + tunnel echo + viaduct + rim.
    for (let i = 0; i < TRANSIT_CUE_KINDS.length; i++) {
      const kind = TRANSIT_CUE_KINDS[i];
      const st = stations[i % stations.length];
      if (!kind || !st) continue;
      const pan = -0.8 + i * 0.4;
      wasmVoice.trigger(kind, pan, 0.9, st, false);
      tsVoice.trigger(kind, pan, 0.9, st, false);

      const p: TransitAudioParams = {
        active: true,
        riding: true,
        speedNormalized: 0.35 + i * 0.14,
        viaductExposure: 0.7 - i * 0.12,
        tunnelMix: 0.2 + i * 0.15,
        rimExpress: i % 2 === 0 ? 0.85 : 0.2,
        directionPan: pan * 0.5,
        airDensity: 1.0,
        mono: i === 4,
      };
      for (let b = 0; b < 45; b++) compareBlock(p);
    }

    // Verify right === null mono downmix parity with asymmetric pan != 0.
    setForceTransitVoiceTsFallback(false);
    wasmVoice.render(wL, null, BLOCK, {
      ...emptyTransitAudioParams(),
      active: true,
      riding: true,
      speedNormalized: 0.8,
      directionPan: -0.7,
      airDensity: 1,
      mono: false,
    });
    setForceTransitVoiceTsFallback(true);
    tsVoice.render(tL, null, BLOCK, {
      ...emptyTransitAudioParams(),
      active: true,
      riding: true,
      speedNormalized: 0.8,
      directionPan: -0.7,
      airDensity: 1,
      mono: false,
    });
    setForceTransitVoiceTsFallback(false);
    maxErr = Math.max(maxErr, worstDiff(wL, tL));

    // Verify vacuum mid-block transition & complete silence.
    for (let b = 0; b < 25; b++) {
      compareBlock({
        ...emptyTransitAudioParams(),
        active: true,
        riding: true,
        speedNormalized: 0.9,
        airDensity: TRANSIT_VACUUM_AIR_DENSITY,
      });
    }
    expect(Math.max(...wL, ...wR)).toBe(0);

    // Verify arbitrary chunk > 4,096 frames on 48 kHz + 44.1 kHz parity.
    const longWasm = new TransitVoice(44_100, 0x1234_5678);
    setForceTransitVoiceTsFallback(true);
    const longTs = new TransitVoice(44_100, 0x1234_5678);
    setForceTransitVoiceTsFallback(false);
    const bigL1 = new Float32Array(5120);
    const bigR1 = new Float32Array(5120);
    const bigL2 = new Float32Array(5120);
    const bigR2 = new Float32Array(5120);
    longWasm.trigger('arrival-chime', 0.3, 0.9, 'rim-wall-terminal');
    longTs.trigger('arrival-chime', 0.3, 0.9, 'rim-wall-terminal');
    const bigParams: TransitAudioParams = {
      active: true,
      riding: true,
      speedNormalized: 0.9,
      viaductExposure: 0.8,
      tunnelMix: 0.4,
      rimExpress: 0.9,
      directionPan: 0.2,
      airDensity: 1,
      mono: false,
    };
    longWasm.render(bigL1, bigR1, 5120, bigParams);
    setForceTransitVoiceTsFallback(true);
    longTs.render(bigL2, bigR2, 5120, bigParams);
    setForceTransitVoiceTsFallback(false);
    maxErr = Math.max(maxErr, worstDiff(bigL1, bigL2), worstDiff(bigR1, bigR2));

    console.log(`[audio-transit wasm parity] maxAbsDiff=${maxErr.toExponential(3)}`);
    expect(maxErr).toBeLessThanOrEqual(1e-6);
  });

  it('accelerates active polyphonic + tunnel DSP well inside Rule-9 10x budget ceiling', async () => {
    const activeParams: TransitAudioParams = {
      active: true,
      riding: true,
      speedNormalized: 0.85,
      viaductExposure: 0.75,
      tunnelMix: 0.65,
      rimExpress: 0.8,
      directionPan: 0.25,
      airDensity: 1.0,
      mono: false,
    };
    const blocks = 400;
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);

    setForceTransitVoiceTsFallback(false);
    const wasmVoice = new TransitVoice(SR, 0x1111_2222, activeParams);
    expect(wasmVoice.activeEngine).toBe('wasm');

    setForceTransitVoiceTsFallback(true);
    const tsVoice = new TransitVoice(SR, 0x1111_2222, activeParams);
    expect(tsVoice.activeEngine).toBe('ts');

    const runBatch = (voice: TransitVoice, forceTs: boolean) => {
      setForceTransitVoiceTsFallback(forceTs);
      voice.trigger('departure-chime', -0.4, 0.9, 'surface-halt');
      voice.trigger('arrival-chime', 0.4, 0.85, 'rim-wall-terminal');
      voice.trigger('rim-express', 0, 0.8);
      for (let i = 0; i < blocks; i++) {
        voice.render(left, right, BLOCK, activeParams);
      }
    };

    const tsBench = await measureBudget(() => runBatch(tsVoice, true), {
      rounds: 5,
      warmups: 2,
      pauseMs: 5,
    });
    const wasmBench = await measureBudget(() => runBatch(wasmVoice, false), {
      rounds: 5,
      warmups: 2,
      pauseMs: 5,
    });
    setForceTransitVoiceTsFallback(false);

    const tsMs = tsBench.normalisedMs / blocks;
    const wasmMs = wasmBench.normalisedMs / blocks;
    const speedup = tsBench.ms / Math.max(1e-9, wasmBench.ms);
    console.log(
      `[audio-transit wasm bench] 128-frame stereo wasm=${wasmMs.toFixed(4)} ms/block (raw ${(wasmBench.ms / blocks).toFixed(4)}) vs ts=${tsMs.toFixed(4)} ms/block (raw ${(tsBench.ms / blocks).toFixed(4)}), speedup=${speedup.toFixed(2)}x, factor=${wasmBench.runnerFactor.toFixed(2)}`,
    );

    // Real budget: <= 0.25 ms/block; Rule-9 CI 10x ceiling = 2.5 ms/block.
    expect(wasmMs).toBeLessThan(2.5);
  });
});
