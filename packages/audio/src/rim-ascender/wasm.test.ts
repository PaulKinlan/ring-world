// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS <-> WASM toggle, and Rule-9 budget tests
// for `packages/audio/src/rim-ascender/wasm/` (Refs #173 Mechanic #3, zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { RimAscenderSynth } from './synth.ts';
import type { RimAscenderSample } from './types.ts';
import { AUDIO_RIM_ASCENDER_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeRimAscenderWasmBase64,
  getRimAscenderWasmBytes,
  getRimAscenderWasmKernel,
  getRimAscenderWasmModule,
  isRimAscenderWasmActive,
  RIM_ASCENDER_WASM_MAX_BYTES,
  RIM_ASCENDER_WASM_MAX_PAGES,
  resetRimAscenderWasmForTests,
  setForceRimAscenderTsFallback,
} from './wasm/index.ts';

const rimAscenderDir = dirname(fileURLToPath(import.meta.url));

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
  sample: Readonly<Partial<RimAscenderSample>>,
  patchAtBlock?: { block: number; patch: Readonly<Partial<RimAscenderSample>> },
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<RimAscenderSynth['getStats']>;
} {
  const synth = new RimAscenderSynth(sr, sample);
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    if (patchAtBlock && b === patchAtBlock.block) {
      synth.setSample(patchAtBlock.patch);
    }
    synth.processBlock(bL, bR);
    left.set(bL, b * blockSize);
    right.set(bR, b * blockSize);
  }
  return { left, right, stats: synth.getStats() };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/rim-ascender WASM DSP kernel (#173)', () => {
  afterEach(() => {
    resetRimAscenderWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet-safe without atob/Buffer, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    // Simulate AudioWorkletGlobalScope lacking global `atob` and Node `Buffer`.
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array<ArrayBuffer>;
    try {
      bytes = decodeRimAscenderWasmBase64(AUDIO_RIM_ASCENDER_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(RIM_ASCENDER_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeRimAscenderWasmBase64('!!!')).toHaveLength(0);
    expect(decodeRimAscenderWasmBase64('éééé')).toHaveLength(0);
    expect(decodeRimAscenderWasmBase64('A')).toHaveLength(0);

    const helperBytes = getRimAscenderWasmBytes();
    const committed = new Uint8Array(
      readFileSync(join(rimAscenderDir, 'wasm', 'rim-ascender-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, helperBytes)).toBe(0);

    const mod = getRimAscenderWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);
    }

    const watSource = readFileSync(join(rimAscenderDir, 'wasm', 'rim-ascender-kernel.wat'), 'utf8');
    const watCodeOnly = watSource.replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getRimAscenderWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isRimAscenderWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outL4096.buffer.byteLength).toBe(RIM_ASCENDER_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(rimAscenderDir, 'wasm', 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('clamps out-of-range frame counts cleanly without trapping or corrupting memory', () => {
    const kernel = getRimAscenderWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.stateF64.fill(0);
    kernel.stateI32.fill(0);
    kernel.stateI32[0] = 9876;
    kernel.stateF64[0] = 0.8; // tRail
    kernel.stateF64[1] = 0.7; // tHarm
    kernel.stateF64[2] = 0.5; // tSleeper
    kernel.stateF64[3] = 0.6; // tCabin
    kernel.stateF64[7] = 0.5; // tMaster
    kernel.stateF64[8] = Math.SQRT1_2;
    kernel.stateF64[9] = Math.SQRT1_2;
    kernel.stateF64[10] = 0.05; // rampAlpha
    kernel.stateF64[11] = 220 / 48_000;
    kernel.stateF64[12] = 110 / 48_000;
    kernel.stateF64[13] = 10 / 48_000;
    kernel.stateF64[14] = 112 / 48_000;
    kernel.stateF64[23] = 0.8; // railEnv
    kernel.stateF64[26] = 0.5; // masterEnv

    kernel.outL4096[0] = 0.25;
    kernel.outR4096[0] = -0.25;
    expect(() => kernel.renderBlock(0, 1)).not.toThrow();
    expect(() => kernel.renderBlock(-16, 1)).not.toThrow();
    expect(kernel.outL4096[0]).toBe(0.25);
    expect(kernel.outR4096[0]).toBe(-0.25);

    expect(() => kernel.renderBlock(20_000, 1)).not.toThrow();
    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL4096[i])).toBe(true);
      expect(Number.isFinite(kernel.outR4096[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    resetRimAscenderWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getRimAscenderWasmModule()).toBeNull();
      expect(isRimAscenderWasmActive()).toBe(false);
      const synth = new RimAscenderSynth(48_000, { speedMps: 240, railEngagement: 1 });
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      synth.processBlock(l, r);
      expect(synth.getStats().usingWasm).toBe(false);
      expect(Number.isFinite(l[64])).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetRimAscenderWasmForTests();
    }

    const brokenWasm = {
      Module: () => {
        throw new Error('CSP disallow wasm');
      },
    };
    Object.defineProperty(globalThis, 'WebAssembly', { value: brokenWasm, configurable: true });
    try {
      expect(getRimAscenderWasmModule()).toBeNull();
      expect(isRimAscenderWasmActive()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetRimAscenderWasmForTests();
    }
  });

  it('matches pure TS reference within < 1e-6 across all climb, thinning-air, vacuum sky-track, reentry regimes and block sizes', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      sr: number;
      blockSize: number;
      blocks: number;
      sample: Readonly<Partial<RimAscenderSample>>;
      patchAtBlock?: { block: number; patch: Readonly<Partial<RimAscenderSample>> };
    }> = [
      {
        name: 'maglev-rail-climb',
        sr: 48_000,
        blockSize: 128,
        blocks: 32,
        sample: { speedMps: 180, airDensity: 1.0, railEngagement: 1, trackPan: -0.35, seed: 1001 },
      },
      {
        name: 'thin-air-ascent',
        sr: 48_000,
        blockSize: 128,
        blocks: 32,
        sample: { speedMps: 360, airDensity: 0.22, railEngagement: 1, trackPan: 0.55, seed: 2002 },
      },
      {
        name: 'vacuum-skytrack-cruise',
        sr: 48_000,
        blockSize: 128,
        blocks: 36,
        sample: { speedMps: 1_800, airDensity: 0.0, railEngagement: 1, trackPan: 0.65, seed: 3003 },
      },
      {
        name: 'spill-mountain-reentry',
        sr: 44_100,
        blockSize: 256,
        blocks: 20,
        sample: {
          speedMps: 980,
          airDensity: 0.72,
          railEngagement: 0.25,
          reentryDecelG: 2.8,
          machNumber: 6.2,
          gain: 1.4,
          seed: 4004,
        },
      },
      {
        name: 'mono-reduced-motion-vacuum-transition',
        sr: 48_000,
        blockSize: 64,
        blocks: 40,
        sample: {
          speedMps: 420,
          airDensity: 0.85,
          railEngagement: 1,
          reentryDecelG: 1.1,
          machNumber: 2.1,
          monoAudio: true,
          reducedMotion: true,
          seed: 5005,
        },
        patchAtBlock: {
          block: 18,
          patch: { airDensity: 0.0, reentryDecelG: 0, machNumber: 0 },
        },
      },
      {
        name: 'multi-chunk-5000-frames',
        sr: 48_000,
        blockSize: 5_000,
        blocks: 2,
        sample: {
          speedMps: 650,
          airDensity: 0.55,
          railEngagement: 0.9,
          reentryDecelG: 2.1,
          machNumber: 4.5,
          seed: 6006,
        },
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setForceRimAscenderTsFallback(false);
      expect(isRimAscenderWasmActive()).toBe(true);
      const wasmRes = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, sc.patchAtBlock);
      expect(wasmRes.stats.usingWasm).toBe(true);

      setForceRimAscenderTsFallback(true);
      const tsRes = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, sc.patchAtBlock);
      expect(tsRes.stats.usingWasm).toBe(false);

      const diffL = maxAbsDiff(wasmRes.left, tsRes.left);
      const diffR = maxAbsDiff(wasmRes.right, tsRes.right);
      const worst = Math.max(diffL, diffR);
      if (worst > globalMaxDiff) globalMaxDiff = worst;
      expect(worst, `scenario ${sc.name}`).toBeLessThan(1e-6);
      expect(Math.abs(wasmRes.stats.peakAbs - tsRes.stats.peakAbs)).toBeLessThan(1e-6);
    }
    console.log(
      `[audio rim-ascender wasm] differential parity maxAbsDiff=${globalMaxDiff.toExponential(3)} (limit=1.000e-6)`,
    );
  });

  it('isolates interleaved engines and handles mid-stream TS <-> WASM toggle without drift', () => {
    const sampleA: Partial<RimAscenderSample> = {
      speedMps: 220,
      airDensity: 0.0,
      railEngagement: 1,
      seed: 101,
    };
    const sampleB: Partial<RimAscenderSample> = {
      speedMps: 880,
      airDensity: 0.68,
      railEngagement: 0.7,
      reentryDecelG: 2.4,
      machNumber: 5.0,
      seed: 202,
    };

    const blocks = 24;
    const soloA = runSequence(48_000, 128, blocks, sampleA);
    const soloB = runSequence(48_000, 128, blocks, sampleB);

    const engA = new RimAscenderSynth(48_000, sampleA);
    const engB = new RimAscenderSynth(48_000, sampleB);
    const interAL = new Float32Array(blocks * 128);
    const interAR = new Float32Array(blocks * 128);
    const interBL = new Float32Array(blocks * 128);
    const interBR = new Float32Array(blocks * 128);
    const tmpL = new Float32Array(128);
    const tmpR = new Float32Array(128);

    for (let b = 0; b < blocks; b++) {
      engA.processBlock(tmpL, tmpR);
      interAL.set(tmpL, b * 128);
      interAR.set(tmpR, b * 128);
      engB.processBlock(tmpL, tmpR);
      interBL.set(tmpL, b * 128);
      interBR.set(tmpR, b * 128);
    }

    expect(maxAbsDiff(interAL, soloA.left)).toBe(0);
    expect(maxAbsDiff(interAR, soloA.right)).toBe(0);
    expect(maxAbsDiff(interBL, soloB.left)).toBe(0);
    expect(maxAbsDiff(interBR, soloB.right)).toBe(0);

    setForceRimAscenderTsFallback(true);
    const refTs = runSequence(48_000, 128, 32, sampleB);

    const toggled = new RimAscenderSynth(48_000, sampleB);
    const togL = new Float32Array(32 * 128);
    const togR = new Float32Array(32 * 128);
    for (let b = 0; b < 32; b++) {
      setForceRimAscenderTsFallback(b % 2 === 1);
      toggled.processBlock(tmpL, tmpR);
      togL.set(tmpL, b * 128);
      togR.set(tmpR, b * 128);
    }
    expect(maxAbsDiff(togL, refTs.left)).toBeLessThan(1e-6);
    expect(maxAbsDiff(togR, refTs.right)).toBeLessThan(1e-6);
  });

  it('meets Rule-9 AudioWorklet CPU budget (<= 0.05 ms real / 0.50 ms 10x CI cap) in WASM and measures TS baseline', async () => {
    const stressSample: Partial<RimAscenderSample> = {
      speedMps: 620,
      airDensity: 0.65,
      railEngagement: 1,
      reentryDecelG: 2.5,
      machNumber: 5.5,
      trackPan: 0.35,
      gain: 1,
      seed: 7_777,
    };
    const wasmSynth = new RimAscenderSynth(48_000, stressSample);
    const tsSynth = new RimAscenderSynth(48_000, stressSample);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 40;

    setForceRimAscenderTsFallback(false);
    expect(isRimAscenderWasmActive()).toBe(true);
    for (let i = 0; i < 64; i++) wasmSynth.processBlock(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) wasmSynth.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceRimAscenderTsFallback(true);
    for (let i = 0; i < 64; i++) tsSynth.processBlock(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) tsSynth.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmBlockRaw = wasmBudget.ms / BLOCKS;
    const wasmBlockNorm = wasmBudget.normalisedMs / BLOCKS;
    const tsBlockRaw = tsBudget.ms / BLOCKS;
    const tsBlockNorm = tsBudget.normalisedMs / BLOCKS;
    const ratio = wasmBlockNorm > 0 ? tsBlockNorm / wasmBlockNorm : 1;

    // Real budget: <= 0.05 ms per 128-frame block; 10x CI guard: 0.50 ms (AGENTS.md Rule 9).
    console.log(
      `[audio rim-ascender wasm] wasm=${wasmBlockRaw.toFixed(4)} ms (norm=${wasmBlockNorm.toFixed(4)} ms) vs ts=${tsBlockRaw.toFixed(4)} ms (norm=${tsBlockNorm.toFixed(4)} ms) speedup=${ratio.toFixed(2)}x factor=${wasmBudget.runnerFactor.toFixed(2)}`,
    );
    expect(wasmBlockNorm).toBeLessThan(0.5);
  });
});
