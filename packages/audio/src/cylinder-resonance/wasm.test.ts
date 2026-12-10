// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/audio/src/cylinder-resonance/wasm/`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CylinderResonanceEngine } from './engine.ts';
import type { CylinderResonanceSample } from './types.ts';
import { CYLINDER_RESONANCE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  CYLINDER_RESONANCE_WASM_MAX_BYTES,
  CYLINDER_RESONANCE_WASM_MAX_FRAMES,
  createCylinderResonanceWasmViews,
  decodeCylinderResonanceWasmBase64,
  isCylinderResonanceWasmActive,
  resetCylinderResonanceWasmForTests,
  setForceCylinderResonanceTsFallback,
} from './wasm/runtime.ts';

const cylDir = dirname(fileURLToPath(import.meta.url));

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
  readonly patch: Readonly<Partial<CylinderResonanceSample>>;
}

function runSequence(
  sr: number,
  initial: Readonly<Partial<CylinderResonanceSample>>,
  steps: readonly SequenceStep[],
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<CylinderResonanceEngine['getStats']>;
} {
  const engine = new CylinderResonanceEngine(sr, initial);
  const chunksL: Float32Array[] = [];
  const chunksR: Float32Array[] = [];
  let total = 0;

  for (const step of steps) {
    engine.setSample(step.patch);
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

describe('audio/cylinder-resonance WASM DSP kernel', () => {
  afterEach(() => {
    resetCylinderResonanceWasmForTests();
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B, zero-import, static-memory Wasm decoded without atob/Buffer matching .wat/.wasm', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeCylinderResonanceWasmBase64(CYLINDER_RESONANCE_KERNEL_WASM_B64);
    vi.unstubAllGlobals();

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(CYLINDER_RESONANCE_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeCylinderResonanceWasmBase64('!!!')).toHaveLength(0);
    expect(decodeCylinderResonanceWasmBase64('éééé')).toHaveLength(0);
    expect(decodeCylinderResonanceWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(cylDir, 'wasm', 'cylinder-resonance-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const views = createCylinderResonanceWasmViews();
    expect(isCylinderResonanceWasmActive()).toBe(true);
    expect(views.wasmByteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
    expect(views.mem.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(cylDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches TS Float32 output <= 1e-6 across land strip, Option B window, axial hub, mono, reducedMotion, vacuum decay, and >4,096 chunking', () => {
    const initial: Partial<CylinderResonanceSample> = {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 3,
      sNorm: 0.5 / 6,
      altitudeM: 10,
      airDensity: 1,
      gain: 1.1,
      seed: 0x1234_5678,
    };

    const steps: SequenceStep[] = [
      // Land strip + Coriolis bed.
      { blocks: 30, patch: {} },
      // Transition to Option B window strip + axial cavern climb.
      {
        blocks: 30,
        patch: {
          sNorm: 1.5 / 6,
          altitudeM: 2_600,
        },
      },
      // Deep 8 km cylinder mono fold-down + high gravity.
      {
        blocks: 20,
        patch: {
          radiusM: 8_000,
          gravityG: 1.4,
          monoAudio: true,
        },
      },
      // Reduced motion calm tone.
      {
        blocks: 16,
        patch: {
          monoAudio: false,
          reducedMotion: true,
        },
      },
      // Odd 193-sample block + >4,096-frame multi-chunk block.
      {
        blocks: 2,
        blockSize: 193,
        patch: { reducedMotion: false, radiusM: 3_200 },
      },
      {
        blocks: 2,
        blockSize: CYLINDER_RESONANCE_WASM_MAX_FRAMES + 904,
        patch: {},
      },
      // Vacuum silence decay.
      {
        blocks: 80,
        patch: { airDensity: 0 },
      },
    ];

    for (const sr of [44_100, 48_000, 96_000]) {
      setForceCylinderResonanceTsFallback(false);
      const wasmOut = runSequence(sr, initial, steps);
      setForceCylinderResonanceTsFallback(true);
      const tsOut = runSequence(sr, initial, steps);

      expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(Math.abs(wasmOut.stats.coriolisEnv - tsOut.stats.coriolisEnv)).toBeLessThanOrEqual(
        1e-7,
      );
      expect(Math.abs(wasmOut.stats.windowEnv - tsOut.stats.windowEnv)).toBeLessThanOrEqual(1e-7);
      expect(Math.abs(wasmOut.stats.axialEnv - tsOut.stats.axialEnv)).toBeLessThanOrEqual(1e-7);
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports isolated dual engines, mid-stream TS fallback toggle, and clamped/zero counts', () => {
    setForceCylinderResonanceTsFallback(false);
    const pA: Partial<CylinderResonanceSample> = {
      ends: 'caps',
      radiusM: 3_200,
      bands: 6,
      sNorm: 0.5 / 6,
      altitudeM: 2_600,
      seed: 10_101,
    };
    const pB: Partial<CylinderResonanceSample> = {
      ends: 'caps',
      radiusM: 8_000,
      bands: 6,
      sNorm: 1.5 / 6,
      altitudeM: 6_800,
      seed: 20_202,
    };

    const engA = new CylinderResonanceEngine(48_000, pA);
    const engB = new CylinderResonanceEngine(48_000, pB);
    expect(engA.usesWasm).toBe(true);
    expect(engB.usesWasm).toBe(true);

    const outAL = new Float32Array(128 * 30);
    const outAR = new Float32Array(128 * 30);
    const outBL = new Float32Array(128 * 30);
    const outBR = new Float32Array(128 * 30);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceCylinderResonanceTsFallback(b >= 10 && b <= 19);
      engA.processBlock(bufL, bufR);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      engB.processBlock(bufL, bufR);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceCylinderResonanceTsFallback(true);
    const refA = runSequence(48_000, pA, [{ blocks: 30, patch: {} }]);
    const refB = runSequence(48_000, pB, [{ blocks: 30, patch: {} }]);
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBL, refB.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBR, refB.right)).toBeLessThanOrEqual(1e-6);

    const views = createCylinderResonanceWasmViews();
    expect(() => views.renderBlock?.(0)).not.toThrow();
    expect(() => views.renderBlock?.(-8)).not.toThrow();
    expect(() => views.renderBlock?.(20_000)).not.toThrow();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isCylinderResonanceWasmActive()).toBe(false);
    const engMissing = new CylinderResonanceEngine(48_000, {
      ends: 'caps',
      radiusM: 3_200,
      bands: 6,
      sNorm: 1.5 / 6,
      altitudeM: 2_600,
    });
    expect(engMissing.usesWasm).toBe(false);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engMissing.processBlock(l, r);
    expect(l.some((v) => v !== 0)).toBe(true);

    vi.unstubAllGlobals();
    resetCylinderResonanceWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(isCylinderResonanceWasmActive()).toBe(false);
      const engWorkerd = new CylinderResonanceEngine(48_000, {
        ends: 'caps',
        radiusM: 3_200,
      });
      expect(engWorkerd.usesWasm).toBe(false);
      engWorkerd.processBlock(l, r);
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('meets Rule-9 128-frame stereo block CPU budget', async () => {
    const activeParams: Partial<CylinderResonanceSample> = {
      ends: 'caps',
      radiusM: 3_200,
      gravityG: 1,
      bands: 6,
      sNorm: 1.5 / 6,
      altitudeM: 2_600,
      airDensity: 1,
      gain: 1,
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const N = 200;

    setForceCylinderResonanceTsFallback(false);
    const wasmEng = new CylinderResonanceEngine(48_000, activeParams);
    for (let i = 0; i < 40; i++) wasmEng.processBlock(l, r);

    setForceCylinderResonanceTsFallback(true);
    const tsEng = new CylinderResonanceEngine(48_000, activeParams);
    for (let i = 0; i < 40; i++) tsEng.processBlock(l, r);

    setForceCylinderResonanceTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) wasmEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceCylinderResonanceTsFallback(true);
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
      `[cylinder-resonance-wasm] block(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.25 ms per 128-frame block; Rule-9 ceiling 10x = 2.50 ms.
    expect(normMs).toBeLessThan(2.5);
  });
});
