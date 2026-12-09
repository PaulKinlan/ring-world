// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-voice interleaving, mid-stream TS fallback, and Rule-9 budget tests
// for `packages/audio/src/echo-stones/wasm/` (zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ECHO_CADENCES,
  ECHO_TIMBRES,
  type EchoStonePlaybackParams,
  emptyEchoStoneRenderFrame,
} from './types.ts';
import { EchoStoneVoice } from './voice.ts';
import { ECHO_STONES_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeEchoStonesWasmBase64,
  ECHO_STONES_WASM_MAX_BYTES,
  getEchoStonesWasmKernel,
  resetEchoStonesWasmForTests,
  setForceEchoStonesTsFallback,
} from './wasm/index.ts';

const echoStonesDir = dirname(fileURLToPath(import.meta.url));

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

function runSequence(
  sr: number,
  blockSize: number,
  blocks: number,
  timbre: EchoStonePlaybackParams['timbre'],
  cadence: EchoStonePlaybackParams['cadence'],
  seed: number,
  params: EchoStonePlaybackParams,
  stopAtBlock = -1,
  withRight = true,
): {
  left: Float32Array;
  right: Float32Array | null;
  frames: ReturnType<EchoStoneVoice['render']>[];
} {
  const voice = new EchoStoneVoice(sr, params);
  voice.trigger(timbre, cadence, seed, params.patina);
  const left = new Float32Array(blocks * blockSize);
  const right = withRight ? new Float32Array(blocks * blockSize) : null;
  const bL = new Float32Array(blockSize);
  const bR = withRight ? new Float32Array(blockSize) : null;
  const frames: ReturnType<EchoStoneVoice['render']>[] = [];
  for (let b = 0; b < blocks; b++) {
    if (b === stopAtBlock) voice.stop();
    const fr = emptyEchoStoneRenderFrame();
    voice.render(bL, bR, blockSize, params, fr);
    left.set(bL, b * blockSize);
    if (right && bR) right.set(bR, b * blockSize);
    frames.push(fr);
  }
  return { left, right, frames };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/echo-stones WASM kernel (#736)', () => {
  afterEach(() => {
    resetEchoStonesWasmForTests();
  });

  it('stays <= 4,096 B, zero-import, AudioWorklet-safe without atob, and matches committed .wat/.wasm', () => {
    const origAtob = globalThis.atob;
    // Simulate AudioWorkletGlobalScope lacking global `atob`.
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeEchoStonesWasmBase64(ECHO_STONES_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(ECHO_STONES_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeEchoStonesWasmBase64('!!!')).toHaveLength(0);
    expect(decodeEchoStonesWasmBase64('éééé')).toHaveLength(0);
    expect(decodeEchoStonesWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(echoStonesDir, 'wasm', 'echo-stones-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const kernel = getEchoStonesWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(echoStonesDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('clamps out-of-range frame counts and huge $sin phases without trapping', () => {
    const kernel = getEchoStonesWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.stateF64.fill(0);
    kernel.stateI32.fill(0);
    kernel.stateI32[7] = 1; // playing
    kernel.stateI32[11] = 10_000; // totalPlaySamples
    kernel.stateF64[23] = 4e9; // huge hum phase that previously overflowed i32.trunc_f64_s
    kernel.stateF64[24] = 0.01;
    kernel.stateF64[25] = 0.01;
    kernel.stateF64[26] = 0.01;

    expect(() => kernel.renderBlock(0, 3)).not.toThrow();
    expect(() => kernel.renderBlock(-8, 3)).not.toThrow();

    kernel.outR4096[0] = 0.25;
    expect(() => kernel.renderBlock(20_000, 0)).not.toThrow();
    expect(kernel.outR4096[0]).toBe(0.25);
    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL4096[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly compilation is disallowed (workerd)', () => {
    resetEchoStonesWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(getEchoStonesWasmKernel()).toBeNull();
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS Float32 parity <= 1e-6 across all 4 timbres, 6 cadences, patina, pan, and stop() fadeout', () => {
    for (const [ti, timbre] of ECHO_TIMBRES.entries()) {
      for (const [ci, cadence] of ECHO_CADENCES.entries()) {
        const patina = (ti * 0.27 + ci * 0.11) % 1;
        const params: EchoStonePlaybackParams = {
          active: true,
          timbre,
          cadence,
          seed: 1_000 + ti * 97 + ci * 31,
          patina,
          distanceM: 4.5 + ti * 3,
          pan: -0.75 + ci * 0.3,
          airDensity: 1,
          mono: false,
          gain: 0.9,
        };

        setForceEchoStonesTsFallback(false);
        const wasmOut = runSequence(48_000, 128, 40, timbre, cadence, params.seed, params, 10);
        setForceEchoStonesTsFallback(true);
        const tsOut = runSequence(48_000, 128, 40, timbre, cadence, params.seed, params, 10);

        expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
        expect(wasmOut.right).not.toBeNull();
        expect(tsOut.right).not.toBeNull();
        if (wasmOut.right && tsOut.right) {
          expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
        }
        const wLast = wasmOut.frames.at(-1);
        const tLast = tsOut.frames.at(-1);
        expect(wLast).toBeDefined();
        expect(tLast).toBeDefined();
        if (wLast && tLast) {
          expect(Math.abs(wLast.duckGain - tLast.duckGain)).toBeLessThanOrEqual(1e-7);
          expect(Math.abs(wLast.humLevel - tLast.humLevel)).toBeLessThanOrEqual(1e-6);
          expect(Math.abs(wLast.activeProgress - tLast.activeProgress)).toBeLessThanOrEqual(1e-7);
          expect(wLast.direction).toBe(tLast.direction);
        }
      }
    }
  });

  it('handles 5,000-frame chunks, 480 Hz / 96 kHz rates, 193-sample mono/null-right, dual voices, and mid-stream TS toggle', () => {
    const baseParams: EchoStonePlaybackParams = {
      active: true,
      timbre: 'brass',
      cadence: 'welcome',
      seed: 77_777,
      patina: 0.45,
      distanceM: 5,
      pan: 0.4,
      airDensity: 1,
      mono: false,
      gain: 1,
    };

    // 1. 5,000-frame multi-chunk render + note transitions across 48 kHz and 96 kHz / 480 Hz.
    for (const sr of [480, 48_000, 96_000]) {
      setForceEchoStonesTsFallback(false);
      const wBig = runSequence(sr, 5_000, 3, 'reed', 'mystery', 9_999, baseParams);
      setForceEchoStonesTsFallback(true);
      const tBig = runSequence(sr, 5_000, 3, 'reed', 'mystery', 9_999, baseParams);
      expect(maxAbsDiff(wBig.left, tBig.left)).toBeLessThanOrEqual(1e-6);
      expect(wBig.right).not.toBeNull();
      expect(tBig.right).not.toBeNull();
      if (wBig.right && tBig.right) {
        expect(maxAbsDiff(wBig.right, tBig.right)).toBeLessThanOrEqual(1e-6);
      }
    }

    // 2. 193-sample odd blocks with right === null & mono collapse.
    const monoParams = { ...baseParams, mono: true };
    setForceEchoStonesTsFallback(false);
    const wOdd = runSequence(48_000, 193, 12, 'basalt', 'warning', 12_345, monoParams, -1, false);
    setForceEchoStonesTsFallback(true);
    const tOdd = runSequence(48_000, 193, 12, 'basalt', 'warning', 12_345, monoParams, -1, false);
    expect(maxAbsDiff(wOdd.left, tOdd.left)).toBeLessThanOrEqual(1e-6);

    // 3. Interleaved dual voices sharing singleton WASM instance & mid-stream TS toggle.
    setForceEchoStonesTsFallback(false);
    const vA = new EchoStoneVoice(48_000, baseParams);
    const vB = new EchoStoneVoice(48_000, baseParams);
    vA.trigger('crystal', 'wonder', 101, 0.2);
    vB.trigger('basalt', 'farewell', 202, 0.8);

    const pA: EchoStonePlaybackParams = {
      ...baseParams,
      timbre: 'crystal',
      cadence: 'wonder',
      patina: 0.2,
    };
    const pB: EchoStonePlaybackParams = {
      ...baseParams,
      timbre: 'basalt',
      cadence: 'farewell',
      patina: 0.8,
      pan: -0.6,
    };

    const outAL = new Float32Array(128 * 20);
    const outAR = new Float32Array(128 * 20);
    const outBL = new Float32Array(128 * 20);
    const outBR = new Float32Array(128 * 20);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);
    for (let b = 0; b < 20; b++) {
      // Mid-stream switch to TS for blocks 8..13, then back to WASM!
      setForceEchoStonesTsFallback(b >= 8 && b <= 13);
      vA.render(bufL, bufR, 128, pA);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      vB.render(bufL, bufR, 128, pB);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceEchoStonesTsFallback(true);
    const refA = runSequence(48_000, 128, 20, 'crystal', 'wonder', 101, pA);
    const refB = runSequence(48_000, 128, 20, 'basalt', 'farewell', 202, pB);
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(refA.right).not.toBeNull();
    if (refA.right) {
      expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    }
    expect(maxAbsDiff(outBL, refB.left)).toBeLessThanOrEqual(1e-6);
    expect(refB.right).not.toBeNull();
    if (refB.right) {
      expect(maxAbsDiff(outBR, refB.right)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('meets Rule-9 block render budget', async () => {
    const params: EchoStonePlaybackParams = {
      active: true,
      timbre: 'crystal',
      cadence: 'wonder',
      seed: 42_424,
      patina: 0.35,
      distanceM: 6,
      pan: 0.3,
      airDensity: 1,
      mono: false,
      gain: 1,
    };
    const left = new Float32Array(128);
    const right = new Float32Array(128);
    const frame = emptyEchoStoneRenderFrame();
    const voiceWasm = new EchoStoneVoice(48_000, params);
    const voiceTs = new EchoStoneVoice(48_000, params);
    const N = 400;

    setForceEchoStonesTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        voiceWasm.trigger('crystal', 'wonder', 42_424, 0.35);
        for (let i = 0; i < N; i++) voiceWasm.render(left, right, 128, params, frame);
      },
      { rounds: 6, warmups: 2, pauseMs: 15 },
    );

    setForceEchoStonesTsFallback(true);
    const mTs = await measureBudget(
      () => {
        voiceTs.trigger('crystal', 'wonder', 42_424, 0.35);
        for (let i = 0; i < N; i++) voiceTs.render(left, right, 128, params, frame);
      },
      { rounds: 6, warmups: 2, pauseMs: 15 },
    );

    const wasmUs = (mWasm.ms / N) * 1000;
    const tsUs = (mTs.ms / N) * 1000;
    const normMs = mWasm.normalisedMs / N;
    console.info(
      `[echo-stones-wasm] block(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.10 ms per 128-frame block; Rule-9 ceiling 10x = 1.0 ms.
    expect(normMs).toBeLessThan(1.0);
  });
});
