// WAT/WASM parity, size <= 4,096 B, fallback, denormal, and Rule-9 budget tests for CaveReverb.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { CAVE_REVERB_MAX_BYTES, CaveReverb } from '../reverb.ts';
import { REVERB_KERNEL_WASM_B64 } from './bytes.ts';
import {
  getCaveReverbWasmByteLength,
  isCaveReverbWasmActive,
  REVERB_WASM_MAX_BYTES,
  setCaveReverbWasmDisabledForTest,
} from './index.ts';

const RATE = 48_000;
const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'reverb-kernel.wasm');

function resolveWat2Wasm(): string | null {
  for (const candidate of ['wat2wasm', '/opt/homebrew/bin/wat2wasm']) {
    try {
      execFileSync(candidate, ['--version'], { stdio: 'ignore' });
      return candidate;
    } catch {
      // Check next binary location.
    }
  }
  return null;
}

describe('audio/soundscape CaveReverb WAT/WASM DSP kernel', () => {
  afterEach(() => {
    setCaveReverbWasmDisabledForTest(false);
  });

  it('compiles synchronously under <= 4,096 B with zero imports, byte parity, and clean fallback toggle', () => {
    const bytes = new Uint8Array(readFileSync(wasmPath));
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(REVERB_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const decoded = Uint8Array.from(atob(REVERB_KERNEL_WASM_B64), (ch) => ch.charCodeAt(0));
    expect(Buffer.compare(bytes, decoded)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);

    expect(isCaveReverbWasmActive()).toBe(true);
    expect(getCaveReverbWasmByteLength()).toBe(bytes.byteLength);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(wasmDir, 'build.ts'), '--check'], { stdio: 'pipe' });
    }

    setCaveReverbWasmDisabledForTest(true);
    expect(isCaveReverbWasmActive()).toBe(false);
  });

  it('matches pure-TS CaveReverb within <= 1e-6 across impulse, decay, canyon slapback, metallic hall, mono, and tail drain', () => {
    const scenarios = [
      {
        name: 'deep-cave-stereo',
        rate: 48_000,
        frames: 96_000,
        wet: 0.85,
        depth: 0.9,
        mono: false,
        slap: 0,
        metal: 0,
      },
      {
        name: 'canyon-slapback',
        rate: 44_100,
        frames: 44_100,
        wet: 0.7,
        depth: 0.4,
        mono: false,
        slap: 1,
        metal: 0,
      },
      {
        name: 'builders-hall-metallic',
        rate: 48_000,
        frames: 144_000,
        wet: 0.95,
        depth: 0.8,
        mono: false,
        slap: 0,
        metal: 1,
      },
      {
        name: 'mono-hall-96k',
        rate: 96_000,
        frames: 48_000,
        wet: 0.65,
        depth: 0.6,
        mono: true,
        slap: 0.25,
        metal: 0.75,
      },
      {
        name: 'edge-192k',
        rate: 192_000,
        frames: 16_384,
        wet: 0.8,
        depth: 0.5,
        mono: false,
        slap: 0.5,
        metal: 0.5,
      },
    ] as const;

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setCaveReverbWasmDisabledForTest(false);
      const revW = new CaveReverb(sc.rate);
      setCaveReverbWasmDisabledForTest(true);
      const revT = new CaveReverb(sc.rate);

      expect(revW.delaySamples).toEqual(revT.delaySamples);
      expect(revW.memoryBytes).toBe(revT.memoryBytes);
      expect(revW.memoryBytes).toBeLessThan(CAVE_REVERB_MAX_BYTES);

      const lw = new Float32Array(sc.frames);
      const rw = new Float32Array(sc.frames);
      const lt = new Float32Array(sc.frames);
      const rt = new Float32Array(sc.frames);
      for (let i = 0; i < Math.min(2048, sc.frames); i++) {
        const sL = Math.sin(i * 0.13) * (i === 0 ? 1.4 : 0.35 * Math.exp(-i * 0.004));
        const sR = Math.cos(i * 0.17) * (i === 1 ? -1.4 : 0.35 * Math.exp(-i * 0.004));
        lw[i] = sL;
        rw[i] = sR;
        lt[i] = sL;
        rt[i] = sR;
      }

      // Process in mixed 128-frame AudioWorklet chunks + large chunks to exercise cross-chunk boundaries.
      let off = 0;
      let chunkIdx = 0;
      while (off < sc.frames) {
        const size =
          chunkIdx % 5 === 0 ? Math.min(128, sc.frames - off) : Math.min(4321, sc.frames - off);
        const subLw = new Float32Array(lw.buffer, off * 4, size);
        const subRw = new Float32Array(rw.buffer, off * 4, size);
        const subLt = new Float32Array(lt.buffer, off * 4, size);
        const subRt = new Float32Array(rt.buffer, off * 4, size);
        const wet = off > sc.frames * 0.7 ? 0 : sc.wet;
        revW.processBlock(subLw, subRw, size, wet, sc.depth, sc.mono, sc.slap, sc.metal);
        revT.processBlock(subLt, subRt, size, wet, sc.depth, sc.mono, sc.slap, sc.metal);
        expect(revW.isActive).toBe(revT.isActive);
        off += size;
        chunkIdx++;
      }

      let maxDiff = 0;
      for (let i = 0; i < sc.frames; i++) {
        const dl = Math.abs((lw[i] ?? 0) - (lt[i] ?? 0));
        const dr = Math.abs((rw[i] ?? 0) - (rt[i] ?? 0));
        if (dl > maxDiff) maxDiff = dl;
        if (dr > maxDiff) maxDiff = dr;
      }
      globalMaxDiff = Math.max(globalMaxDiff, maxDiff);
      expect(maxDiff, `${sc.name} maxDiff=${maxDiff}`).toBeLessThanOrEqual(1e-6);
    }
    console.log(
      `[audio/soundscape-reverb-wasm] parity maxDiff=${globalMaxDiff.toExponential(3)} (<= 1e-6 across all 5 sweeps)`,
    );
    expect(globalMaxDiff).toBeLessThanOrEqual(1e-6);
  });

  it('matches pure-TS stepSample, right===null, non-finite inputs, extreme drives, and denormal edges', () => {
    setCaveReverbWasmDisabledForTest(false);
    const revW = new CaveReverb(RATE);
    setCaveReverbWasmDisabledForTest(true);
    const revT = new CaveReverb(RATE);

    const inputs: readonly [number, number, number, number, boolean, number, number][] = [
      [1e-25, -1e-25, 0.8, 0.5, false, 0, 0],
      [15.0, -15.0, 0.9, 0.8, false, 0.2, 1.0],
      [Number.NaN, Number.POSITIVE_INFINITY, 0.7, 0.6, false, 0, 0],
      [0.03, -0.02, 0.5, 0.4, true, 0.5, 0.5],
      [1e-22, 1e-22, 0.0, 0.4, false, 0, 0],
    ];
    for (const [l, r, wet, depth, mono, slap, metal] of inputs) {
      for (let step = 0; step < 32; step++) {
        const il = step === 0 ? l : step * 1e-18;
        const ir = step === 0 ? r : -step * 1e-18;
        revW.processSample(il, ir, wet, depth, mono, slap, metal);
        revT.processSample(il, ir, wet, depth, mono, slap, metal);
        expect(Math.abs(revW.outL - revT.outL)).toBeLessThanOrEqual(1e-6);
        expect(Math.abs(revW.outR - revT.outR)).toBeLessThanOrEqual(1e-6);
        expect(revW.isActive).toBe(revT.isActive);
      }
    }

    // Subnormal excitation flushes cleanly to exact 0 across reset + dry drain + right===null path.
    revW.reset();
    revT.reset();
    const sW = new Float32Array(RATE);
    const sT = new Float32Array(RATE);
    sW[0] = 1e-19;
    sT[0] = 1e-19;
    revW.processBlock(sW, null, RATE, 0.8, 0.3, false);
    revT.processBlock(sT, null, RATE, 0.8, 0.3, false);
    expect(sW[RATE - 1]).toBe(0);
    expect(sT[RATE - 1]).toBe(0);
    for (let i = 0; i < 4096; i++) {
      expect(Math.abs((sW[i] ?? 0) - (sT[i] ?? 0))).toBeLessThanOrEqual(1e-6);
    }
  });

  it('meets Rule-9 constant 10x CI budget for 375 AudioWorklet 128-frame blocks/sec (~48,000 samples)', async () => {
    const blocksPerSec = 375;
    const framesPerBlock = 128;
    const inL = new Float32Array(framesPerBlock);
    const inR = new Float32Array(framesPerBlock);
    for (let i = 0; i < framesPerBlock; i++) {
      inL[i] = Math.sin(i * 0.11) * 0.25;
      inR[i] = Math.cos(i * 0.19) * 0.25;
    }

    setCaveReverbWasmDisabledForTest(false);
    const revW = new CaveReverb(RATE);
    // Prime wet state once before steady-state benchmark.
    revW.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);

    const mWasm = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          inL[0] = 0.2;
          inR[0] = -0.2;
          revW.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    setCaveReverbWasmDisabledForTest(true);
    const revT = new CaveReverb(RATE);
    revT.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);

    const mTs = await measureBudget(
      () => {
        for (let b = 0; b < blocksPerSec; b++) {
          inL[0] = 0.2;
          inR[0] = -0.2;
          revT.processBlock(inL, inR, framesPerBlock, 0.75, 0.8, false, 0.2, 0.6);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const speedup = mTs.normalisedMs / Math.max(1e-6, mWasm.normalisedMs);

    const bufL = new Float32Array(RATE);
    const bufR = new Float32Array(RATE);
    setCaveReverbWasmDisabledForTest(false);
    const blockW = new CaveReverb(RATE);
    blockW.processBlock(bufL, bufR, 128, 0.75, 0.8, false, 0.2, 0.6);
    const mBlockWasm = await measureBudget(
      () => {
        bufL[0] = 0.2;
        bufR[0] = -0.2;
        blockW.processBlock(bufL, bufR, RATE, 0.75, 0.8, false, 0.2, 0.6);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    setCaveReverbWasmDisabledForTest(true);
    const blockT = new CaveReverb(RATE);
    blockT.processBlock(bufL, bufR, 128, 0.75, 0.8, false, 0.2, 0.6);
    const mBlockTs = await measureBudget(
      () => {
        bufL[0] = 0.2;
        bufR[0] = -0.2;
        blockT.processBlock(bufL, bufR, RATE, 0.75, 0.8, false, 0.2, 0.6);
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );
    const blockSpeedup = mBlockTs.normalisedMs / Math.max(1e-6, mBlockWasm.normalisedMs);
    console.log(
      `[audio/soundscape-reverb-wasm] 375x128 blocks (1s @ 48kHz): WASM=${mWasm.normalisedMs.toFixed(3)} ms vs TS=${mTs.normalisedMs.toFixed(3)} ms (${speedup.toFixed(2)}x); 48k-block: WASM=${mBlockWasm.normalisedMs.toFixed(3)} ms vs TS=${mBlockTs.normalisedMs.toFixed(3)} ms (${blockSpeedup.toFixed(2)}x) [budget <= 2.5 ms, 10x CI cap = 25.0 ms]`,
    );

    // Real 48 kHz 1-second reverb CPU budget <= 2.5 ms; Rule-9 10x CI ceiling = 25.0 ms.
    expect(Number.isFinite(mTs.normalisedMs)).toBe(true);
    expect(Number.isFinite(mBlockTs.normalisedMs)).toBe(true);
    expect(mWasm.normalisedMs).toBeLessThan(25.0);
    expect(mBlockWasm.normalisedMs).toBeLessThan(25.0);
  });
});
