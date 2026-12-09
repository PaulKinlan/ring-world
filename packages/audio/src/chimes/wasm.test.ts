// WAT/WASM parity, <= 4,096 B, zero imports, fallback, denormal, and Rule-9 budget tests for ChimeVoice.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { CHIME_MATERIALS, CHIME_SCALES, emptyChimeParams } from './params.ts';
import { ChimeVoice } from './voice.ts';
import { CHIME_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CHIME_WASM_MAX_BYTES,
  getChimeWasmByteLength,
  isChimeWasmActive,
  setChimeWasmDisabledForTest,
} from './wasm/index.ts';

const RATE = 48_000;
const chimesDir = dirname(fileURLToPath(import.meta.url));
const wasmDir = join(chimesDir, 'wasm');
const wasmPath = join(wasmDir, 'chime-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next path.
    }
  }
  return null;
}

describe('audio/chimes ChimeVoice WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setChimeWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero imports, byte parity, build.ts --check, and TS fallback toggle', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CHIME_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = Uint8Array.from(atob(CHIME_KERNEL_WASM_B64), (ch) => ch.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isChimeWasmActive()).toBe(true);
    expect(getChimeWasmByteLength()).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setChimeWasmDisabledForTest(true);
    expect(isChimeWasmActive()).toBe(false);
  });

  it('matches pure-TS ChimeVoice within <= 1e-6 across all 4x4 scales/materials, pans, mono, right===null, large blocks, and calm decay', () => {
    let globalMaxDiff = 0;
    for (let scaleId = 0; scaleId < CHIME_SCALES.length; scaleId++) {
      for (let materialId = 0; materialId < CHIME_MATERIALS.length; materialId++) {
        const init = {
          ...emptyChimeParams(),
          scaleId,
          materialId,
          gain: 0.9,
          pan: (scaleId - 1.5) * 0.5,
          windStrength: 0.88,
          gustStrength: 0.72,
          seed: 500 + scaleId * 31 + materialId * 7,
          mono: materialId === 3,
        };

        setChimeWasmDisabledForTest(false);
        const vW = new ChimeVoice(RATE, init);
        setChimeWasmDisabledForTest(true);
        const vT = new ChimeVoice(RATE, init);

        const lw = new Float32Array(128);
        const rw = new Float32Array(128);
        const lt = new Float32Array(128);
        const rt = new Float32Array(128);

        for (let b = 0; b < 64; b++) {
          const p =
            b >= 48
              ? { ...init, windStrength: 0, gustStrength: 0 }
              : b === 24
                ? { ...init, scaleId: (scaleId + 1) % 4, pan: -init.pan }
                : init;
          vW.render(lw, rw, 128, p);
          vT.render(lt, rt, 128, p);
          expect(Math.abs(vW.chimeLevel - vT.chimeLevel)).toBeLessThanOrEqual(1e-6);
          expect(vW.frames).toBe(vT.frames);
          for (let i = 0; i < 128; i++) {
            const dl = Math.abs((lw[i] ?? 0) - (lt[i] ?? 0));
            const dr = Math.abs((rw[i] ?? 0) - (rt[i] ?? 0));
            if (dl > globalMaxDiff) globalMaxDiff = dl;
            if (dr > globalMaxDiff) globalMaxDiff = dr;
            expect(dl).toBeLessThanOrEqual(1e-6);
            expect(dr).toBeLessThanOrEqual(1e-6);
          }
        }
      }
    }

    // Large multi-chunk render (> 4096) + right===null + gain-mute clear + denormal flush parity.
    const bigParams = {
      ...emptyChimeParams(),
      scaleId: 1,
      materialId: 1,
      gain: 1,
      pan: 0.75,
      windStrength: 0.95,
      gustStrength: 0.9,
      seed: 0xdead_beef,
      mono: false,
    };
    setChimeWasmDisabledForTest(false);
    const bW = new ChimeVoice(RATE, bigParams);
    setChimeWasmDisabledForTest(true);
    const bT = new ChimeVoice(RATE, bigParams);

    const bigLw = new Float32Array(10_000);
    const bigLt = new Float32Array(10_000);
    bW.render(bigLw, null, 10_000, bigParams);
    bT.render(bigLt, null, 10_000, bigParams);
    for (let i = 0; i < 10_000; i++) {
      const d = Math.abs((bigLw[i] ?? 0) - (bigLt[i] ?? 0));
      if (d > globalMaxDiff) globalMaxDiff = d;
      expect(d).toBeLessThanOrEqual(1e-6);
    }

    // Calm wind drain -> settles below energy threshold -> exact 0 with zero denormals.
    bW.render(bigLw, null, 10_000, { ...bigParams, windStrength: 0, gustStrength: 0 });
    bT.render(bigLt, null, 10_000, { ...bigParams, windStrength: 0, gustStrength: 0 });
    expect(Math.abs(bW.chimeLevel - bT.chimeLevel)).toBeLessThanOrEqual(1e-6);
    for (let i = 0; i < 10_000; i++) {
      const l = bigLw[i] ?? 0;
      if (l !== 0) expect(Math.abs(l)).toBeGreaterThanOrEqual(1e-20);
      expect(Math.abs(l - (bigLt[i] ?? 0))).toBeLessThanOrEqual(1e-6);
    }

    // Mute gain === 0 -> exact 0 silence parity.
    bW.render(bigLw, null, 256, { ...bigParams, gain: 0 });
    bT.render(bigLt, null, 256, { ...bigParams, gain: 0 });
    expect(bW.chimeLevel).toBe(0);
    for (let i = 0; i < 256; i++) {
      expect(Object.is(bigLw[i], 0)).toBe(true);
      expect(Object.is(bigLt[i], 0)).toBe(true);
    }

    console.log(
      `[audio/chimes-wasm] parity maxDiff=${globalMaxDiff.toExponential(3)} (<= 1e-6 across 16 presets + 10k multi-chunk)`,
    );
    expect(globalMaxDiff).toBeLessThanOrEqual(1e-6);
  });

  it('meets Rule-9 constant 10x CI budget for 375 AudioWorklet 128-frame blocks/sec (48,000 samples)', async () => {
    const blocksPerSec = 375;
    const framesPerBlock = 128;
    const params = {
      ...emptyChimeParams(),
      scaleId: 2,
      materialId: 0,
      gain: 1,
      pan: 0.25,
      windStrength: 0.9,
      gustStrength: 0.75,
      seed: 98765,
      mono: false,
    };
    const left = new Float32Array(framesPerBlock);
    const right = new Float32Array(framesPerBlock);

    setChimeWasmDisabledForTest(false);
    const vW = new ChimeVoice(RATE, params);
    const mWasm = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          vW.render(left, right, framesPerBlock, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setChimeWasmDisabledForTest(true);
    const vT = new ChimeVoice(RATE, params);
    const mTs = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          vT.render(left, right, framesPerBlock, params);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const speedup = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);
    console.log(
      `[audio/chimes-wasm] 375x128 blocks (1s @ 48kHz): WASM=${mWasm.normalisedMs.toFixed(3)} ms vs TS=${mTs.normalisedMs.toFixed(3)} ms (${speedup.toFixed(2)}x) [budget <= 2.0 ms, 10x CI cap = 20.0 ms]`,
    );

    // Real 48 kHz 1-second ChimeVoice CPU budget <= 2.0 ms; Rule-9 10x CI ceiling = 20.0 ms.
    expect(Number.isFinite(mTs.normalisedMs)).toBe(true);
    expect(mWasm.normalisedMs).toBeLessThan(20.0);
  });
});
