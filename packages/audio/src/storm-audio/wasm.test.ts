// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/audio/src/storm-audio/wasm/`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { WeatherAudioEngine } from './engine.ts';
import type { WeatherAudioParams } from './types.ts';
import { STORM_AUDIO_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  createStormAudioWasmViews,
  decodeStormAudioWasmBase64,
  isStormAudioWasmActive,
  resetStormAudioWasmForTests,
  STORM_AUDIO_WASM_MAX_BYTES,
  STORM_AUDIO_WASM_MAX_FRAMES,
  setForceStormAudioTsFallback,
} from './wasm/runtime.ts';

const stormAudioDir = dirname(fileURLToPath(import.meta.url));

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Try next candidate.
    }
  }
  return null;
}

interface SequenceStep {
  readonly blocks: number;
  readonly blockSize?: number;
  readonly thunder?: {
    readonly distanceM: number;
    readonly azimuthRad: number;
    readonly intensity: number;
  };
  readonly patch: Readonly<Partial<WeatherAudioParams>>;
}

function runSequence(
  sr: number,
  seed: number,
  steps: readonly SequenceStep[],
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<WeatherAudioEngine['getStats']>;
} {
  const engine = new WeatherAudioEngine(sr, {
    precipitation: 'rain',
    intensity: 0.9,
    windSpeedMps: 20,
    seed,
  });
  const chunksL: Float32Array[] = [];
  const chunksR: Float32Array[] = [];
  let total = 0;

  for (const step of steps) {
    engine.setParams(step.patch);
    if (step.thunder) {
      engine.triggerThunder(
        step.thunder.distanceM,
        step.thunder.azimuthRad,
        step.thunder.intensity,
      );
    }
    const len = step.blockSize ?? 128;
    for (let b = 0; b < step.blocks; b++) {
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      engine.processBlock(l, r);
      chunksL.push(l);
      chunksR.push(r);
      total += len;
    }
  }

  const left = new Float32Array(total);
  const right = new Float32Array(total);
  let pos = 0;
  for (let i = 0; i < chunksL.length; i++) {
    const l = chunksL[i] ?? new Float32Array(0);
    const r = chunksR[i] ?? new Float32Array(0);
    left.set(l, pos);
    right.set(r, pos);
    pos += l.length;
  }
  return { left, right, stats: engine.getStats() };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/storm-audio WASM DSP kernel', () => {
  afterEach(() => {
    resetStormAudioWasmForTests();
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B, zero-import, static-memory Wasm decoded without atob/Buffer matching .wat/.wasm', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeStormAudioWasmBase64(STORM_AUDIO_KERNEL_WASM_B64);
    vi.unstubAllGlobals();

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(STORM_AUDIO_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeStormAudioWasmBase64('!!!')).toHaveLength(0);
    expect(decodeStormAudioWasmBase64('éééé')).toHaveLength(0);
    expect(decodeStormAudioWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(stormAudioDir, 'wasm', 'storm-audio-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const views = createStormAudioWasmViews();
    expect(isStormAudioWasmActive()).toBe(true);
    expect(views.wasmByteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
    expect(views.mem.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(stormAudioDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches TS Float32 output <= 1e-6 across rain/snow/dust, 4 thunder slots, shelter, mono, reducedMotion, vacuum, and >4,096 chunking', () => {
    const steps: SequenceStep[] = [
      // Rain curtain + droplets + near panned thunder.
      {
        blocks: 35,
        thunder: { distanceM: 120, azimuthRad: -0.7, intensity: 0.95 },
        patch: {
          precipitation: 'rain',
          intensity: 0.9,
          windSpeedMps: 22,
          airDensity: 1,
          shelter: 0,
          gain: 1.1,
          mono: false,
          reducedMotion: false,
        },
      },
      // Snow squall + sub-2kHz howl + overlapping second thunder strike + shelter.
      {
        blocks: 30,
        thunder: { distanceM: 34.3, azimuthRad: 0.9, intensity: 0.85 },
        patch: {
          precipitation: 'snow',
          windSpeedMps: 28,
          shelter: 0.35,
        },
      },
      // Dust abrasive grit + 3rd & 4th thunder slots + mono collapse.
      {
        blocks: 20,
        thunder: { distanceM: 900, azimuthRad: 0.25, intensity: 0.9 },
        patch: {
          precipitation: 'dust',
          mono: true,
        },
      },
      // Reduced motion calm softening + slot wraparound (5th strike steals oldest).
      {
        blocks: 16,
        thunder: { distanceM: 50, azimuthRad: -0.4, intensity: 1 },
        patch: {
          precipitation: 'rain',
          mono: false,
          reducedMotion: true,
        },
      },
      // Odd 193-sample block & >4,096-frame multi-chunk block.
      {
        blocks: 2,
        blockSize: 193,
        patch: { reducedMotion: false, shelter: 0.1 },
      },
      {
        blocks: 2,
        blockSize: STORM_AUDIO_WASM_MAX_FRAMES + 904,
        patch: { intensity: 0.8 },
      },
      // Calm + vacuum cutoff silence.
      {
        blocks: 32,
        patch: { intensity: 0 },
      },
      {
        blocks: 4,
        patch: { airDensity: 0 },
      },
    ];

    for (const sr of [44_100, 48_000, 96_000]) {
      setForceStormAudioTsFallback(false);
      const wasmOut = runSequence(sr, 0x6a09_e667, steps);
      setForceStormAudioTsFallback(true);
      const tsOut = runSequence(sr, 0x6a09_e667, steps);

      expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(wasmOut.stats.activeThunder).toBe(tsOut.stats.activeThunder);
      expect(wasmOut.stats.pendingThunder).toBe(tsOut.stats.pendingThunder);
      expect(
        Math.abs(wasmOut.stats.precipEnvelope - tsOut.stats.precipEnvelope),
      ).toBeLessThanOrEqual(1e-7);
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports isolated dual engines, mid-stream TS fallback toggle, and clamped/zero counts', () => {
    setForceStormAudioTsFallback(false);
    const pA: Partial<WeatherAudioParams> = {
      precipitation: 'rain',
      intensity: 0.9,
      windSpeedMps: 24,
      seed: 11_111,
    };
    const pB: Partial<WeatherAudioParams> = {
      precipitation: 'snow',
      intensity: 0.85,
      windSpeedMps: 30,
      seed: 22_222,
    };

    const engA = new WeatherAudioEngine(48_000, pA);
    const engB = new WeatherAudioEngine(48_000, pB);
    expect(engA.usesWasm).toBe(true);
    expect(engB.usesWasm).toBe(true);
    engA.triggerThunder(0, -0.5, 0.9);
    engB.triggerThunder(0, 0.5, 0.9);

    const outAL = new Float32Array(128 * 30);
    const outAR = new Float32Array(128 * 30);
    const outBL = new Float32Array(128 * 30);
    const outBR = new Float32Array(128 * 30);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceStormAudioTsFallback(b >= 10 && b <= 19);
      engA.processBlock(bufL, bufR);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      engB.processBlock(bufL, bufR);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceStormAudioTsFallback(true);
    const refA = runSequence(48_000, 11_111, [
      { blocks: 30, thunder: { distanceM: 0, azimuthRad: -0.5, intensity: 0.9 }, patch: pA },
    ]);
    const refBEng = new WeatherAudioEngine(48_000, pB);
    refBEng.triggerThunder(0, 0.5, 0.9);
    const refBL = new Float32Array(128 * 30);
    const refBR = new Float32Array(128 * 30);
    for (let b = 0; b < 30; b++) {
      refBEng.processBlock(bufL, bufR);
      refBL.set(bufL, b * 128);
      refBR.set(bufR, b * 128);
    }
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBL, refBL)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBR, refBR)).toBeLessThanOrEqual(1e-6);

    const views = createStormAudioWasmViews();
    expect(() => views.renderBlock?.(0)).not.toThrow();
    expect(() => views.renderBlock?.(-8)).not.toThrow();
    expect(() => views.renderBlock?.(20_000)).not.toThrow();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isStormAudioWasmActive()).toBe(false);
    const engMissing = new WeatherAudioEngine(48_000, {
      precipitation: 'dust',
      intensity: 0.9,
      windSpeedMps: 25,
    });
    expect(engMissing.usesWasm).toBe(false);
    engMissing.triggerThunder(0, 0, 1);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engMissing.processBlock(l, r);
    expect(l.some((v) => v !== 0)).toBe(true);

    vi.unstubAllGlobals();
    resetStormAudioWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(isStormAudioWasmActive()).toBe(false);
      const engWorkerd = new WeatherAudioEngine(48_000, { precipitation: 'rain', intensity: 0.8 });
      expect(engWorkerd.usesWasm).toBe(false);
      engWorkerd.processBlock(l, r);
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('meets Rule-9 128-frame rain+4-thunder stereo block CPU budget', async () => {
    const activeParams: Partial<WeatherAudioParams> = {
      precipitation: 'rain',
      intensity: 1,
      windSpeedMps: 28,
      airDensity: 1,
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const N = 200;

    setForceStormAudioTsFallback(false);
    const wasmEng = new WeatherAudioEngine(48_000, activeParams);
    for (let k = 0; k < 4; k++) wasmEng.triggerThunder(0, k * 0.4, 1);
    for (let i = 0; i < 40; i++) wasmEng.processBlock(l, r);

    setForceStormAudioTsFallback(true);
    const tsEng = new WeatherAudioEngine(48_000, activeParams);
    for (let k = 0; k < 4; k++) tsEng.triggerThunder(0, k * 0.4, 1);
    for (let i = 0; i < 40; i++) tsEng.processBlock(l, r);

    setForceStormAudioTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) wasmEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceStormAudioTsFallback(true);
    const mTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) tsEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    const wasmUs = (mWasm.ms / N) * 1000;
    const tsUs = (mTs.ms / N) * 1000;
    const normMs = mWasm.normalisedMs / N;
    console.info(
      `[storm-audio-wasm] rain+4-thunder(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.25 ms per 128-frame block; Rule-9 ceiling 10x = 2.50 ms.
    expect(normMs).toBeLessThan(2.5);
  });
});
