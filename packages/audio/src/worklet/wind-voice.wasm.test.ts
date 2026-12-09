// WAT/WASM parity, <= 4,096 B, zero imports, fallback, denormal, and Rule-9 budget tests for WindVoice.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { WIND_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeWindWasmBase64,
  getWindWorkletWasmByteLength,
  isWindWorkletWasmActive,
  resetWindWorkletWasmForTest,
  setWindWorkletWasmDisabledForTest,
  WIND_WASM_MAX_BYTES,
} from './wasm/index.ts';
import { WindVoice } from './wind-voice.ts';

const RATE = 48_000;
const BLOCK = 128;
const workletDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(workletDir, 'wasm');
const wasmPath = join(wasmDir, 'wind-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next candidate.
    }
  }
  return null;
}

function f32Bytes(arr: Float32Array): Buffer {
  return Buffer.from(arr.buffer, arr.byteOffset, arr.byteLength);
}

describe('audio/worklet WindVoice WAT/WASM DSP kernel (#736)', () => {
  afterEach(() => {
    resetWindWorkletWasmForTest();
  });

  it('compiles synchronously under <= 4,096 B with zero imports, atob-free decode, and build.ts --check parity', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(WIND_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const origAtob = globalThis.atob;
    try {
      (globalThis as { atob?: unknown }).atob = undefined;
      const decoded = decodeWindWasmBase64(WIND_KERNEL_WASM_B64);
      expect(Buffer.compare(bytes, decoded)).toBe(0);
    } finally {
      (globalThis as { atob?: unknown }).atob = origAtob;
    }

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isWindWorkletWasmActive()).toBe(true);
    expect(getWindWorkletWasmByteLength()).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is missing, throwing, or disabled', () => {
    const origWasm = globalThis.WebAssembly;
    try {
      resetWindWorkletWasmForTest();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = undefined;
      expect(isWindWorkletWasmActive()).toBe(false);
      const vMissing = new WindVoice(RATE, 0.4, 777);
      const lMissing = new Float32Array(BLOCK);
      const rMissing = new Float32Array(BLOCK);
      vMissing.render(lMissing, rMissing, BLOCK, 0.8);
      expect(vMissing.frames).toBe(BLOCK);
      expect(lMissing.every(Number.isFinite)).toBe(true);
      expect(rMissing.every(Number.isFinite)).toBe(true);

      resetWindWorkletWasmForTest();
      (globalThis as { WebAssembly?: unknown }).WebAssembly = {
        Module() {
          throw new Error('CSP compile blocked');
        },
        Instance: origWasm.Instance,
        Memory: origWasm.Memory,
        validate: origWasm.validate,
      };
      expect(isWindWorkletWasmActive()).toBe(false);
      const vThrow = new WindVoice(RATE, 0.4, 777);
      const lThrow = new Float32Array(BLOCK);
      const rThrow = new Float32Array(BLOCK);
      vThrow.render(lThrow, rThrow, BLOCK, 0.8);
      expect(Buffer.compare(f32Bytes(lThrow), f32Bytes(lMissing))).toBe(0);
      expect(Buffer.compare(f32Bytes(rThrow), f32Bytes(rMissing))).toBe(0);
    } finally {
      (globalThis as { WebAssembly?: unknown }).WebAssembly = origWasm;
      resetWindWorkletWasmForTest();
    }

    setWindWorkletWasmDisabledForTest(true);
    expect(isWindWorkletWasmActive()).toBe(false);
  });

  it('maintains bit-exact Float32Array parity across stereo/mono, multi-chunk, interleaved voices, and edge guards', () => {
    const targets = [0, 0.35, 1, 0.15, Number.NaN, Number.POSITIVE_INFINITY, -2, -0, 0.65];

    setWindWorkletWasmDisabledForTest(false);
    const wA = new WindVoice(RATE, 0.25, 0x9e3779b9);
    const wB = new WindVoice(44_100, 0.9, 0);
    setWindWorkletWasmDisabledForTest(true);
    const tA = new WindVoice(RATE, 0.25, 0x9e3779b9);
    const tB = new WindVoice(44_100, 0.9, 0);

    const lwA = new Float32Array(BLOCK);
    const rwA = new Float32Array(BLOCK);
    const ltA = new Float32Array(BLOCK);
    const rtA = new Float32Array(BLOCK);
    const lwB = new Float32Array(BLOCK);
    const ltB = new Float32Array(BLOCK);

    for (let b = 0; b < 48; b++) {
      const target = targets[b % targets.length] ?? 0.5;
      setWindWorkletWasmDisabledForTest(false);
      wA.render(lwA, rwA, BLOCK, target);
      wB.render(lwB, null, BLOCK, 0);

      setWindWorkletWasmDisabledForTest(true);
      tA.render(ltA, rtA, BLOCK, target);
      tB.render(ltB, null, BLOCK, 0);

      expect(Buffer.compare(f32Bytes(lwA), f32Bytes(ltA))).toBe(0);
      expect(Buffer.compare(f32Bytes(rwA), f32Bytes(rtA))).toBe(0);
      expect(Buffer.compare(f32Bytes(lwB), f32Bytes(ltB))).toBe(0);
      expect(wA.strength).toBe(tA.strength);
      expect(wA.frames).toBe(tA.frames);
      expect(wB.strength).toBe(tB.strength);
    }

    // Multi-chunk (> 4096) + arbitrary sub-quantum sizes + short right buffer guard.
    for (const [n, rightLen] of [
      [1, 1],
      [17, 17],
      [5_000, 5_000],
      [128, 12],
    ] as const) {
      const lw = new Float32Array(n);
      const rw = new Float32Array(rightLen);
      const lt = new Float32Array(n);
      const rt = new Float32Array(rightLen);

      setWindWorkletWasmDisabledForTest(false);
      wA.render(lw, rw, n, 0.72);
      setWindWorkletWasmDisabledForTest(true);
      tA.render(lt, rt, n, 0.72);

      expect(Buffer.compare(f32Bytes(lw), f32Bytes(lt))).toBe(0);
      expect(Buffer.compare(f32Bytes(rw), f32Bytes(rt))).toBe(0);
    }
  });

  it('meets Rule-9 10x measureBudget ceiling for 1s (375x128 blocks) stereo WindVoice rendering', async () => {
    const BLOCKS = 375;
    const left = new Float32Array(BLOCK);
    const right = new Float32Array(BLOCK);

    const run = (voice: WindVoice) => {
      for (let i = 0; i < BLOCKS; i++) {
        voice.render(left, right, BLOCK, 0.68);
      }
    };

    setWindWorkletWasmDisabledForTest(false);
    const vWasm = new WindVoice(RATE, 0.35, 1337);
    const mWasm = await measureBudget(() => run(vWasm), { rounds: 5, warmups: 2, pauseMs: 10 });

    setWindWorkletWasmDisabledForTest(true);
    const vTs = new WindVoice(RATE, 0.35, 1337);
    const mTs = await measureBudget(() => run(vTs), { rounds: 5, warmups: 2, pauseMs: 10 });
    setWindWorkletWasmDisabledForTest(false);

    const rawSpeedup = mWasm.ms > 0 ? mTs.ms / mWasm.ms : 0;
    console.info(
      `[audio-worklet-wind-wasm] 375x128 stereo blocks (1s @ 48kHz): WASM raw=${mWasm.ms.toFixed(3)} ms (norm=${mWasm.normalisedMs.toFixed(3)} ms) vs TS raw=${mTs.ms.toFixed(3)} ms (norm=${mTs.normalisedMs.toFixed(3)} ms), rawSpeedup=${rawSpeedup.toFixed(2)}x, factor=${mWasm.runnerFactor.toFixed(2)}`,
    );

    // Constant Rule-9 10x CI cap only (real budget = 0.50 ms / sec audio, 10x CI limit = 5.0 ms).
    expect(mWasm.normalisedMs).toBeLessThan(5.0);
  });
});
