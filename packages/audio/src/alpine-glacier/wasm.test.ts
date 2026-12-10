// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/audio/src/alpine-glacier/wasm/`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AlpineGlacierEngine } from './engine.ts';
import { type AlpineGlacierSampleInput, emptyAlpineGlacierSample } from './types.ts';
import { ALPINE_GLACIER_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  ALPINE_GLACIER_WASM_MAX_BYTES,
  ALPINE_GLACIER_WASM_MAX_FRAMES,
  createAlpineGlacierWasmViews,
  decodeAlpineGlacierWasmBase64,
  isAlpineGlacierWasmActive,
  resetAlpineGlacierWasmForTests,
  setForceAlpineGlacierTsFallback,
} from './wasm/runtime.ts';

const glacierDir = dirname(fileURLToPath(import.meta.url));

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
  readonly calving?: { readonly strength: number; readonly pan: number };
  readonly patch: Readonly<AlpineGlacierSampleInput>;
}

function runSequence(
  sr: number,
  seed: bigint | number,
  steps: readonly SequenceStep[],
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<AlpineGlacierEngine['stats']>;
} {
  const engine = new AlpineGlacierEngine(sr, { ...emptyAlpineGlacierSample(), seed });
  const chunksL: Float32Array[] = [];
  const chunksR: Float32Array[] = [];
  let total = 0;

  for (const step of steps) {
    engine.setSample(step.patch);
    if (step.calving) {
      engine.triggerCalving(step.calving.strength, step.calving.pan);
    }
    const len = step.blockSize ?? 128;
    for (let b = 0; b < step.blocks; b++) {
      const l = new Float32Array(len);
      const r = new Float32Array(len);
      engine.renderBlock(l, r);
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
  return { left, right, stats: engine.stats() };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/alpine-glacier WASM DSP kernel', () => {
  afterEach(() => {
    resetAlpineGlacierWasmForTests();
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B, zero-import, static-memory Wasm decoded without atob/Buffer matching .wat/.wasm', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeAlpineGlacierWasmBase64(ALPINE_GLACIER_KERNEL_WASM_B64);
    vi.unstubAllGlobals();

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(ALPINE_GLACIER_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeAlpineGlacierWasmBase64('!!!')).toHaveLength(0);
    expect(decodeAlpineGlacierWasmBase64('éééé')).toHaveLength(0);
    expect(decodeAlpineGlacierWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(glacierDir, 'wasm', 'alpine-glacier-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const views = createAlpineGlacierWasmViews();
    expect(isAlpineGlacierWasmActive()).toBe(true);
    expect(views.wasmByteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
    // Static single-page linear memory (65,536 B, zero memory.grow).
    expect(views.mem.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(glacierDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches TS Float32 output <= 1e-6 across active glaciers, calving, mono, reducedMotion, Option B silence, and 5,000-frame chunks', () => {
    const steps: SequenceStep[] = [
      // Glacial-rich active regime: creaks, spindrift, stochastic calving & melt rivulets.
      {
        blocks: 80,
        calving: { strength: 0.92, pan: -0.65 },
        patch: {
          generatorId: 'glacial-icecap-v1',
          altitudeM: 24,
          groundH: 20,
          windSpeedMps: 20,
          iceCoverage: 0.95,
          calvingProximity: 0.9,
          daylight: 0.9,
          airDensity: 1,
          gain: 0.88,
          monoAudio: false,
          reducedMotion: false,
        },
      },
      // Alpine-fjord mono fold-down + second explicit calving strike.
      {
        blocks: 16,
        calving: { strength: 0.78, pan: 0.8 },
        patch: {
          generatorId: 'alpine-fjord-v1',
          monoAudio: true,
        },
      },
      // Reduced motion calm mode on Open Ring high alpine peak.
      {
        blocks: 20,
        patch: {
          generatorId: 'ring-v1',
          altitudeM: 640,
          groundH: 620,
          windSpeedMps: 22,
          iceCoverage: 0.85,
          monoAudio: false,
          reducedMotion: true,
        },
      },
      // Odd block size + large >4,096-frame multi-chunk render.
      {
        blocks: 2,
        blockSize: 193,
        patch: {
          reducedMotion: false,
          generatorId: 'glacial-icecap-v1',
          altitudeM: 24,
          groundH: 20,
        },
      },
      {
        blocks: 2,
        blockSize: ALPINE_GLACIER_WASM_MAX_FRAMES + 904,
        patch: {},
      },
      // Tail decay into Option B window & vacuum exact silence.
      {
        blocks: 40,
        patch: { ends: 'caps', bands: 3, sNorm: 0.25 },
      },
      {
        blocks: 4,
        patch: { ends: 'rim', airDensity: 0 },
      },
    ];

    for (const sr of [44_100, 48_000, 96_000]) {
      setForceAlpineGlacierTsFallback(false);
      const wasmOut = runSequence(sr, 0x0a0b_0c0d_2468_ace0n, steps);
      setForceAlpineGlacierTsFallback(true);
      const tsOut = runSequence(sr, 0x0a0b_0c0d_2468_ace0n, steps);

      expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(wasmOut.stats.calvingCount).toBe(tsOut.stats.calvingCount);
      expect(wasmOut.stats.activeRivulets).toBe(tsOut.stats.activeRivulets);
      expect(Math.abs(wasmOut.stats.creakEnv - tsOut.stats.creakEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmOut.stats.spindriftEnv - tsOut.stats.spindriftEnv)).toBeLessThanOrEqual(
        1e-6,
      );
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports isolated dual engines, mid-stream TS fallback toggle, and clamped/zero block counts', () => {
    setForceAlpineGlacierTsFallback(false);
    const sampleA: AlpineGlacierSampleInput = {
      generatorId: 'glacial-icecap-v1',
      altitudeM: 22,
      groundH: 18,
      windSpeedMps: 19,
      iceCoverage: 0.95,
      calvingProximity: 0.9,
      daylight: 0.9,
      gain: 0.9,
      seed: 10_101,
    };
    const sampleB: AlpineGlacierSampleInput = {
      ...sampleA,
      generatorId: 'alpine-fjord-v1',
      windSpeedMps: 24,
      seed: 20_202,
    };

    const engA = new AlpineGlacierEngine(48_000, sampleA);
    const engB = new AlpineGlacierEngine(48_000, sampleB);
    expect(engA.usesWasm).toBe(true);
    expect(engB.usesWasm).toBe(true);

    const outAL = new Float32Array(128 * 30);
    const outAR = new Float32Array(128 * 30);
    const outBL = new Float32Array(128 * 30);
    const outBR = new Float32Array(128 * 30);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceAlpineGlacierTsFallback(b >= 10 && b <= 19);
      engA.renderBlock(bufL, bufR);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      engB.renderBlock(bufL, bufR);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceAlpineGlacierTsFallback(true);
    const refA = runSequence(48_000, 10_101, [{ blocks: 30, patch: sampleA }]);
    const refB = runSequence(48_000, 20_202, [{ blocks: 30, patch: sampleB }]);
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBL, refB.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBR, refB.right)).toBeLessThanOrEqual(1e-6);

    // Zero/negative/oversized kernel counts must not trap.
    const views = createAlpineGlacierWasmViews();
    expect(() => views.renderBlock?.(0)).not.toThrow();
    expect(() => views.renderBlock?.(-8)).not.toThrow();
    expect(() => views.renderBlock?.(20_000)).not.toThrow();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isAlpineGlacierWasmActive()).toBe(false);
    const engMissing = new AlpineGlacierEngine(48_000, {
      generatorId: 'glacial-icecap-v1',
      altitudeM: 25,
      groundH: 20,
      windSpeedMps: 20,
      iceCoverage: 0.9,
      calvingProximity: 0.9,
      daylight: 0.8,
      gain: 0.85,
    });
    expect(engMissing.usesWasm).toBe(false);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engMissing.renderBlock(l, r);
    expect(l.some((v) => v !== 0)).toBe(true);

    vi.unstubAllGlobals();
    resetAlpineGlacierWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(isAlpineGlacierWasmActive()).toBe(false);
      const engWorkerd = new AlpineGlacierEngine(48_000, { generatorId: 'glacial-icecap-v1' });
      expect(engWorkerd.usesWasm).toBe(false);
      engWorkerd.renderBlock(l, r);
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('meets Rule-9 128-frame stereo block CPU budget with zero per-block heap growth', async () => {
    const activeSample: AlpineGlacierSampleInput = {
      ...emptyAlpineGlacierSample(),
      generatorId: 'glacial-icecap-v1',
      altitudeM: 25,
      groundH: 20,
      windSpeedMps: 22,
      iceCoverage: 1,
      calvingProximity: 1,
      daylight: 1,
      gain: 0.9,
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const N = 256;

    setForceAlpineGlacierTsFallback(false);
    const wasmEng = new AlpineGlacierEngine(48_000, activeSample);
    for (let i = 0; i < 64; i++) wasmEng.renderBlock(l, r);

    setForceAlpineGlacierTsFallback(true);
    const tsEng = new AlpineGlacierEngine(48_000, activeSample);
    for (let i = 0; i < 64; i++) tsEng.renderBlock(l, r);

    setForceAlpineGlacierTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) wasmEng.renderBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceAlpineGlacierTsFallback(true);
    const mTs = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) tsEng.renderBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    const wasmUs = (mWasm.ms / N) * 1000;
    const tsUs = (mTs.ms / N) * 1000;
    const normMs = mWasm.normalisedMs / N;
    console.info(
      `[alpine-glacier-wasm] block(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.05 ms per 128-frame stereo block; Rule-9 ceiling 10x = 0.50 ms.
    expect(normMs).toBeLessThan(0.5);
  });
});
