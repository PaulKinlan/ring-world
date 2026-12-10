// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests for
// `packages/audio/src/beacon-chimes/wasm/`.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BeaconChimesEngine } from './engine.ts';
import type { BeaconChimeParams } from './types.ts';
import { BEACON_CHIMES_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  BEACON_CHIMES_WASM_MAX_BYTES,
  BEACON_CHIMES_WASM_MAX_FRAMES,
  createBeaconChimesWasmViews,
  decodeBeaconChimesWasmBase64,
  isBeaconChimesWasmActive,
  resetBeaconChimesWasmForTests,
  setForceBeaconChimesTsFallback,
} from './wasm/runtime.ts';

const beaconDir = dirname(fileURLToPath(import.meta.url));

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
  readonly patch: Readonly<Partial<BeaconChimeParams>>;
}

function runSequence(
  sr: number,
  initial: Readonly<Partial<BeaconChimeParams>>,
  steps: readonly SequenceStep[],
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<BeaconChimesEngine['getStats']>;
} {
  const engine = new BeaconChimesEngine(sr, initial);
  const chunksL: Float32Array[] = [];
  const chunksR: Float32Array[] = [];
  let total = 0;

  for (const step of steps) {
    engine.setParams(step.patch);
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

describe('audio/beacon-chimes WASM DSP kernel', () => {
  afterEach(() => {
    resetBeaconChimesWasmForTests();
    vi.unstubAllGlobals();
  });

  it('ships <= 4,096 B, zero-import, static-memory Wasm decoded without atob/Buffer matching .wat/.wasm', () => {
    vi.stubGlobal('atob', undefined);
    vi.stubGlobal('Buffer', undefined);
    const bytes = decodeBeaconChimesWasmBase64(BEACON_CHIMES_KERNEL_WASM_B64);
    vi.unstubAllGlobals();

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(BEACON_CHIMES_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeBeaconChimesWasmBase64('!!!')).toHaveLength(0);
    expect(decodeBeaconChimesWasmBase64('éééé')).toHaveLength(0);
    expect(decodeBeaconChimesWasmBase64('A')).toHaveLength(0);

    const committed = new Uint8Array(
      readFileSync(join(beaconDir, 'wasm', 'beacon-chimes-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);

    const mod = new WebAssembly.Module(bytes);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);

    const views = createBeaconChimesWasmViews();
    expect(isBeaconChimesWasmActive()).toBe(true);
    expect(views.wasmByteLength).toBe(bytes.byteLength);
    expect(views.renderBlock).not.toBeNull();
    expect(views.mem.byteLength).toBe(65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(beaconDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('matches TS Float32 output <= 1e-6 across all 4 categories, Doppler, mono, reducedMotion, vacuum decay, and >4,096 chunking', () => {
    const initial: Partial<BeaconChimeParams> = {
      airDensity: 1,
      gain: 1.15,
      seed: 0x2468_ace0,
      sources: [
        { id: 1, category: 'ruin', distanceM: 35, azimuthRad: -0.9, radialVelocityMps: -25 },
        { id: 2, category: 'station', distanceM: 60, azimuthRad: -0.2, radialVelocityMps: 15 },
        { id: 3, category: 'cairn', distanceM: 90, azimuthRad: 0.4, radialVelocityMps: 0 },
        { id: 4, category: 'portal', distanceM: 120, azimuthRad: 1.1, radialVelocityMps: -45 },
      ],
    };

    const steps: SequenceStep[] = [
      // Stereo active spatial beds + initial triggered crystalline chime rings.
      { blocks: 60, patch: {} },
      // MonoAudio fold-down + dynamic source pan/Doppler ramp.
      {
        blocks: 20,
        patch: {
          monoAudio: true,
          sources: [
            { id: 1, category: 'portal', distanceM: 25, azimuthRad: 0.8, radialVelocityMps: 40 },
            { id: 2, category: 'cairn', distanceM: 70, azimuthRad: -0.6, radialVelocityMps: -10 },
          ],
        },
      },
      // Reduced motion calm shimmer & sparser chime cadence.
      {
        blocks: 24,
        patch: {
          monoAudio: false,
          reducedMotion: true,
        },
      },
      // Odd 193-sample block + >4,096-frame multi-chunk block.
      {
        blocks: 2,
        blockSize: 193,
        patch: { reducedMotion: false },
      },
      {
        blocks: 2,
        blockSize: BEACON_CHIMES_WASM_MAX_FRAMES + 904,
        patch: {},
      },
      // Airless decay to strict 0.0000 fast path.
      {
        blocks: 80,
        patch: { airDensity: 0 },
      },
    ];

    for (const sr of [44_100, 48_000, 96_000]) {
      setForceBeaconChimesTsFallback(false);
      const wasmOut = runSequence(sr, initial, steps);
      setForceBeaconChimesTsFallback(true);
      const tsOut = runSequence(sr, initial, steps);

      expect(maxAbsDiff(wasmOut.left, tsOut.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(wasmOut.stats.activeSources).toBe(tsOut.stats.activeSources);
      expect(wasmOut.stats.ringingChimes).toBe(tsOut.stats.ringingChimes);
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports isolated dual engines, mid-stream TS fallback toggle, and clamped/zero counts', () => {
    setForceBeaconChimesTsFallback(false);
    const pA: Partial<BeaconChimeParams> = {
      seed: 12_345,
      sources: [
        { id: 1, category: 'ruin', distanceM: 30, azimuthRad: -0.7 },
        { id: 2, category: 'portal', distanceM: 55, azimuthRad: 0.6 },
      ],
    };
    const pB: Partial<BeaconChimeParams> = {
      seed: 54_321,
      sources: [
        { id: 3, category: 'station', distanceM: 45, azimuthRad: 0.9 },
        { id: 4, category: 'cairn', distanceM: 80, azimuthRad: -0.4 },
      ],
    };

    const engA = new BeaconChimesEngine(48_000, pA);
    const engB = new BeaconChimesEngine(48_000, pB);
    expect(engA.usesWasm).toBe(true);
    expect(engB.usesWasm).toBe(true);

    const outAL = new Float32Array(128 * 30);
    const outAR = new Float32Array(128 * 30);
    const outBL = new Float32Array(128 * 30);
    const outBR = new Float32Array(128 * 30);
    const bufL = new Float32Array(128);
    const bufR = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceBeaconChimesTsFallback(b >= 10 && b <= 19);
      engA.processBlock(bufL, bufR);
      outAL.set(bufL, b * 128);
      outAR.set(bufR, b * 128);
      engB.processBlock(bufL, bufR);
      outBL.set(bufL, b * 128);
      outBR.set(bufR, b * 128);
    }

    setForceBeaconChimesTsFallback(true);
    const refA = runSequence(48_000, pA, [{ blocks: 30, patch: {} }]);
    const refB = runSequence(48_000, pB, [{ blocks: 30, patch: {} }]);
    expect(maxAbsDiff(outAL, refA.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outAR, refA.right)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBL, refB.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(outBR, refB.right)).toBeLessThanOrEqual(1e-6);

    const views = createBeaconChimesWasmViews();
    expect(() => views.renderBlock?.(0)).not.toThrow();
    expect(() => views.renderBlock?.(-8)).not.toThrow();
    expect(() => views.renderBlock?.(20_000)).not.toThrow();
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    vi.stubGlobal('WebAssembly', undefined);
    expect(isBeaconChimesWasmActive()).toBe(false);
    const engMissing = new BeaconChimesEngine(48_000, {
      sources: [{ id: 1, category: 'portal', distanceM: 25, azimuthRad: 0.4 }],
    });
    expect(engMissing.usesWasm).toBe(false);
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    engMissing.processBlock(l, r);
    expect(r.some((v) => v !== 0)).toBe(true);

    vi.unstubAllGlobals();
    resetBeaconChimesWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(isBeaconChimesWasmActive()).toBe(false);
      const engWorkerd = new BeaconChimesEngine(48_000, {
        sources: [{ id: 2, category: 'station', distanceM: 30, azimuthRad: -0.5 }],
      });
      expect(engWorkerd.usesWasm).toBe(false);
      engWorkerd.processBlock(l, r);
      expect(Number.isFinite(l[0] ?? 0)).toBe(true);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('meets Rule-9 128-frame 4-voice stereo block CPU budget', async () => {
    const activeParams: Partial<BeaconChimeParams> = {
      airDensity: 1,
      gain: 1,
      sources: [
        { id: 1, category: 'ruin', distanceM: 35, azimuthRad: -0.9, radialVelocityMps: -20 },
        { id: 2, category: 'station', distanceM: 60, azimuthRad: -0.2, radialVelocityMps: 15 },
        { id: 3, category: 'cairn', distanceM: 90, azimuthRad: 0.4, radialVelocityMps: 0 },
        { id: 4, category: 'portal', distanceM: 120, azimuthRad: 1.1, radialVelocityMps: -45 },
      ],
    };
    const l = new Float32Array(128);
    const r = new Float32Array(128);
    const N = 200;

    setForceBeaconChimesTsFallback(false);
    const wasmEng = new BeaconChimesEngine(48_000, activeParams);
    for (let i = 0; i < 40; i++) wasmEng.processBlock(l, r);

    setForceBeaconChimesTsFallback(true);
    const tsEng = new BeaconChimesEngine(48_000, activeParams);
    for (let i = 0; i < 40; i++) tsEng.processBlock(l, r);

    setForceBeaconChimesTsFallback(false);
    const mWasm = await measureBudget(
      () => {
        for (let i = 0; i < N; i++) wasmEng.processBlock(l, r);
      },
      { rounds: 6, warmups: 2, pauseMs: 5 },
    );

    setForceBeaconChimesTsFallback(true);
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
      `[beacon-chimes-wasm] 4-voice(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${(tsUs / wasmUs).toFixed(2)}x), norm=${(normMs * 1000).toFixed(2)} us`,
    );
    // Real budget: < 0.25 ms per 128-frame block; Rule-9 ceiling 10x = 2.50 ms.
    expect(normMs).toBeLessThan(2.5);
  });
});
