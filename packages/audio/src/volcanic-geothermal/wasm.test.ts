// Differential Float32 parity, zero-import <= 4,096 B WebAssembly budget, AudioWorklet `atob`-free
// decoding, multi-engine interleaving, mid-stream TS fallback, and Rule-9 measureBudget tests
// for `packages/audio/src/volcanic-geothermal/wasm/` (Paul Request #13, Refs #736).
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VolcanicGeothermalEngine } from './engine.ts';
import type { VolcanicGeothermalSample } from './types.ts';
import {
  createVolcanicGeothermalNsvf,
  isVolcanicGeothermalWasmAvailable,
  noiseSvfSimdLoader,
  resetVolcanicGeothermalWasmForTests,
  setForceVolcanicGeothermalTsFallback,
  VOLCANIC_GEOTHERMAL_WASM_MAX_BYTES,
  VOLCANIC_GEOTHERMAL_WASM_MAX_PAGES,
} from './wasm/index.ts';

function runEngineBlocks(
  sr: number,
  blockSize: number,
  blocks: number,
  sample: Partial<VolcanicGeothermalSample>,
  patchAtBlock?: { readonly block: number; readonly patch: Partial<VolcanicGeothermalSample> },
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<VolcanicGeothermalEngine['stats']>;
} {
  const engine = new VolcanicGeothermalEngine(sr, sample);
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    if (patchAtBlock && b === patchAtBlock.block) {
      engine.setSample(patchAtBlock.patch);
    }
    engine.renderBlock(bL, bR);
    left.set(bL, b * blockSize);
    right.set(bR, b * blockSize);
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

describe('audio/volcanic-geothermal shared noise-svf-simd kernel (Refs #736)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    resetVolcanicGeothermalWasmForTests();
  });

  it('is valid, <= 4,096 B, zero-import, bounded 1-page memory via noise-svf-simd', () => {
    const bytes = noiseSvfSimdLoader.getBytes();
    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(VOLCANIC_GEOTHERMAL_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);

    const mod = noiseSvfSimdLoader.getModule();
    expect(mod).not.toBeNull();
    expect(WebAssembly.Module.imports(mod as WebAssembly.Module)).toHaveLength(0);
    expect(WebAssembly.Module.exports(mod as WebAssembly.Module).map((e) => e.name)).toContain(
      'mem',
    );

    const kernel = createVolcanicGeothermalNsvf(1337);
    expect(isVolcanicGeothermalWasmAvailable()).toBe(true);
    expect(kernel.outL.buffer.byteLength).toBeLessThanOrEqual(
      VOLCANIC_GEOTHERMAL_WASM_MAX_PAGES * 65_536,
    );
  });

  it('clamps out-of-range frame counts cleanly without trapping', () => {
    const kernel = createVolcanicGeothermalNsvf(1337);
    expect(() => kernel.renderBlock(0)).not.toThrow();
    expect(() => kernel.renderBlock(-16)).not.toThrow();
    expect(() => kernel.renderBlock(20_000)).not.toThrow();

    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL[i])).toBe(true);
      expect(Number.isFinite(kernel.outR[i])).toBe(true);
    }
  });

  it('falls back transparently to pure TS when WebAssembly is undefined or disallowed', () => {
    const sample: Partial<VolcanicGeothermalSample> = {
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 0.9,
      springProximity: 0.9,
      calderaActivity: 0.85,
      altitudeM: 25,
      airDensity: 1,
      gain: 1,
      seed: 1337,
    };
    const wasmRun = runEngineBlocks(48_000, 128, 30, sample);

    resetVolcanicGeothermalWasmForTests();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isVolcanicGeothermalWasmAvailable()).toBe(false);
    const fallbackRun = runEngineBlocks(48_000, 128, 30, sample);

    expect(maxAbsDiff(wasmRun.left, fallbackRun.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(wasmRun.right, fallbackRun.right)).toBeLessThanOrEqual(1e-6);
  });

  it('matches TS Float32 parity <= 1e-6 across active fumaroles, bubble spawns, tremor, mono, reducedMotion, seed changes & large blocks', () => {
    const cases: readonly {
      readonly name: string;
      readonly sr: number;
      readonly blockSize: number;
      readonly blocks: number;
      readonly sample: Partial<VolcanicGeothermalSample>;
      readonly patchAtBlock?: {
        readonly block: number;
        readonly patch: Partial<VolcanicGeothermalSample>;
      };
    }[] = [
      {
        name: 'full stereo caldera + fumarole + hydrothermal bubbles (many spawns)',
        sr: 48_000,
        blockSize: 128,
        blocks: 80,
        sample: {
          generatorId: 'volcanic-caldera-v1',
          ventProximity: 0.95,
          springProximity: 0.95,
          calderaActivity: 0.9,
          altitudeM: 12,
          airDensity: 1,
          gain: 1,
          seed: 42_001,
        },
      },
      {
        name: 'mono + reducedMotion + live seed & vacuum fadeout transition',
        sr: 44_100,
        blockSize: 128,
        blocks: 70,
        sample: {
          generatorId: 'volcanic-caldera-v1',
          ventProximity: 0.8,
          springProximity: 0.85,
          calderaActivity: 0.75,
          altitudeM: 40,
          airDensity: 0.92,
          gain: 0.9,
          monoAudio: true,
          reducedMotion: true,
          seed: 7_777,
        },
        patchAtBlock: {
          block: 35,
          patch: { airDensity: 0, seed: 9_999 },
        },
      },
      {
        name: 'chunked > 4096-frame block size',
        sr: 48_000,
        blockSize: 5_000,
        blocks: 2,
        sample: {
          generatorId: 'volcanic-caldera-v1',
          ventProximity: 0.8,
          springProximity: 0.9,
          calderaActivity: 0.7,
          altitudeM: 18,
          airDensity: 1,
          gain: 1,
          seed: 12_345,
        },
      },
    ];

    for (const c of cases) {
      setForceVolcanicGeothermalTsFallback(false);
      const wasmOut = runEngineBlocks(c.sr, c.blockSize, c.blocks, c.sample, c.patchAtBlock);
      setForceVolcanicGeothermalTsFallback(true);
      const tsOut = runEngineBlocks(c.sr, c.blockSize, c.blocks, c.sample, c.patchAtBlock);
      setForceVolcanicGeothermalTsFallback(false);

      expect(maxAbsDiff(wasmOut.left, tsOut.left), `${c.name} L`).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmOut.right, tsOut.right), `${c.name} R`).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.activeBubbles, `${c.name} bubbles`).toBe(tsOut.stats.activeBubbles);
      expect(Math.abs(wasmOut.stats.steamEnv - tsOut.stats.steamEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmOut.stats.tremorEnv - tsOut.stats.tremorEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('supports interleaved independent engines and mid-stream WASM <-> TS switching', () => {
    const sampleA: Partial<VolcanicGeothermalSample> = {
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 0.9,
      springProximity: 0.9,
      calderaActivity: 0.9,
      altitudeM: 15,
      airDensity: 1,
      gain: 1,
      seed: 101,
    };
    const sampleB: Partial<VolcanicGeothermalSample> = {
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 0.3,
      springProximity: 0.8,
      calderaActivity: 0.5,
      altitudeM: 60,
      airDensity: 0.85,
      gain: 0.8,
      monoAudio: true,
      seed: 202,
    };

    const aWasm = new VolcanicGeothermalEngine(48_000, sampleA);
    const bWasm = new VolcanicGeothermalEngine(48_000, sampleB);
    const aTs = new VolcanicGeothermalEngine(48_000, sampleA);
    const bTs = new VolcanicGeothermalEngine(48_000, sampleB);
    const wL = new Float32Array(128);
    const wR = new Float32Array(128);
    const tL = new Float32Array(128);
    const tR = new Float32Array(128);

    for (let block = 0; block < 40; block++) {
      // Switch engine A mid-stream from WASM to TS at block 20 and back at block 30.
      setForceVolcanicGeothermalTsFallback(block >= 20 && block < 30);
      aWasm.renderBlock(wL, wR);
      setForceVolcanicGeothermalTsFallback(true);
      aTs.renderBlock(tL, tR);
      expect(maxAbsDiff(wL, tL)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wR, tR)).toBeLessThanOrEqual(1e-6);

      setForceVolcanicGeothermalTsFallback(false);
      bWasm.renderBlock(wL, wR);
      setForceVolcanicGeothermalTsFallback(true);
      bTs.renderBlock(tL, tR);
      expect(maxAbsDiff(wL, tL)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wR, tR)).toBeLessThanOrEqual(1e-6);
    }
  });

  it('meets Rule-9 10x normalisedMs 128-frame quantum budget via @arcward/perfkit measureBudget', async () => {
    const sample: Partial<VolcanicGeothermalSample> = {
      generatorId: 'volcanic-caldera-v1',
      ventProximity: 0.95,
      springProximity: 0.95,
      calderaActivity: 0.9,
      altitudeM: 12,
      airDensity: 1,
      gain: 1,
      seed: 90_001,
    };
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    setForceVolcanicGeothermalTsFallback(false);
    const wasmEng = new VolcanicGeothermalEngine(48_000, sample);
    for (let i = 0; i < 40; i++) wasmEng.renderBlock(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) wasmEng.renderBlock(outL, outR);
      },
      { rounds: 8, warmups: 2 },
    );

    setForceVolcanicGeothermalTsFallback(true);
    const tsEng = new VolcanicGeothermalEngine(48_000, sample);
    for (let i = 0; i < 40; i++) tsEng.renderBlock(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        for (let b = 0; b < 64; b++) tsEng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1 },
    );
    setForceVolcanicGeothermalTsFallback(false);

    const perBlockWasmUs = (wasmBudget.ms / 64) * 1000;
    const perBlockTsUs = (tsBudget.ms / 64) * 1000;
    const infoSpeedup = tsBudget.ms / Math.max(1e-6, wasmBudget.ms);
    console.info(
      `[volcanic-geothermal-wasm] 64x128 frames: wasm=${wasmBudget.ms.toFixed(3)} ms (${perBlockWasmUs.toFixed(2)} us/block, norm=${wasmBudget.normalisedMs.toFixed(3)} ms) vs ts=${tsBudget.ms.toFixed(3)} ms (${perBlockTsUs.toFixed(2)} us/block, ~${infoSpeedup.toFixed(2)}x info; real budget 2 ms, Rule-9 10x cap 20 ms)`,
    );

    // Rule-9 absolute normalisedMs cap only (real budget 2 ms for 64 blocks -> 10x CI cap 20 ms).
    expect(wasmBudget.normalisedMs).toBeLessThan(20);
  });
});
