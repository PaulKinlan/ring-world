// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests
// for `packages/audio/src/water-acoustics/wasm/` (zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { WaterAcousticsEngine } from './engine.ts';
import type { WaterAcousticsSample } from './types.ts';
import { AUDIO_WATER_ACOUSTICS_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeWaterAcousticsWasmBase64,
  getWaterAcousticsWasmBytes,
  getWaterAcousticsWasmKernel,
  getWaterAcousticsWasmModule,
  isWaterAcousticsWasmActive,
  resetWaterAcousticsWasmForTests,
  setForceWaterAcousticsTsFallback,
  WATER_ACOUSTICS_WASM_MAX_BYTES,
  WATER_ACOUSTICS_WASM_MAX_PAGES,
} from './wasm/index.ts';

const waterAcousticsDir = dirname(fileURLToPath(import.meta.url));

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
  sample: Readonly<Partial<WaterAcousticsSample>>,
  patchAtBlock?: { block: number; patch: Readonly<Partial<WaterAcousticsSample>> },
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<WaterAcousticsEngine['getStats']>;
  sawBubbles: boolean;
  sawWhale: boolean;
} {
  const engine = new WaterAcousticsEngine(sr, sample);
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  let sawBubbles = false;
  let sawWhale = false;
  for (let b = 0; b < blocks; b++) {
    if (patchAtBlock && b === patchAtBlock.block) {
      engine.setSample(patchAtBlock.patch);
    }
    engine.processBlock(bL, bR);
    left.set(bL, b * blockSize);
    right.set(bR, b * blockSize);
    const st = engine.getStats();
    if (st.activeBubbles > 0) sawBubbles = true;
    if (st.whaleActive) sawWhale = true;
  }
  return { left, right, stats: engine.getStats(), sawBubbles, sawWhale };
}

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let worst = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > worst) worst = d;
  }
  return worst;
}

describe('audio/water-acoustics WASM kernel (#736)', () => {
  afterEach(() => {
    resetWaterAcousticsWasmForTests();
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
      bytes = decodeWaterAcousticsWasmBase64(AUDIO_WATER_ACOUSTICS_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(WATER_ACOUSTICS_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeWaterAcousticsWasmBase64('!!!')).toHaveLength(0);
    expect(decodeWaterAcousticsWasmBase64('éééé')).toHaveLength(0);
    expect(decodeWaterAcousticsWasmBase64('A')).toHaveLength(0);

    const helperBytes = getWaterAcousticsWasmBytes();
    const committed = new Uint8Array(
      readFileSync(join(waterAcousticsDir, 'wasm', 'water-acoustics-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, helperBytes)).toBe(0);

    const mod = getWaterAcousticsWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);
    }

    const watSource = readFileSync(
      join(waterAcousticsDir, 'wasm', 'water-acoustics-kernel.wat'),
      'utf8',
    );
    const watCodeOnly = watSource.replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getWaterAcousticsWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isWaterAcousticsWasmActive()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outL4096.buffer.byteLength).toBe(WATER_ACOUSTICS_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(waterAcousticsDir, 'wasm', 'build.ts'), '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('clamps out-of-range frame counts cleanly without trapping or corrupting memory', () => {
    const kernel = getWaterAcousticsWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.stateF64.fill(0);
    kernel.stateI32.fill(0);
    kernel.stateI32[0] = 4242; // rngState
    kernel.stateF64[4] = 0.8; // cascadeHiss
    kernel.stateF64[5] = 0.5; // targetMaster
    kernel.stateF64[6] = 0.05; // rampAlpha
    kernel.stateF64[12] = 0.35; // casF
    kernel.stateF64[13] = 0.036; // casBodyCoeff
    kernel.stateF64[16] = 1 / 48_000;
    kernel.stateF64[17] = 48_000;
    kernel.stateF64[21] = 0.8; // cascadeEnv
    kernel.stateF64[22] = 0.5; // masterEnv

    kernel.outL4096[0] = 0.125;
    kernel.outR4096[0] = -0.125;
    expect(() => kernel.renderBlock(0, 1)).not.toThrow();
    expect(() => kernel.renderBlock(-16, 1)).not.toThrow();
    expect(kernel.outL4096[0]).toBe(0.125);
    expect(kernel.outR4096[0]).toBe(-0.125);

    expect(() => kernel.renderBlock(20_000, 1)).not.toThrow();
    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL4096[i])).toBe(true);
      expect(Number.isFinite(kernel.outR4096[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined or Module() throws', () => {
    resetWaterAcousticsWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getWaterAcousticsWasmModule()).toBeNull();
      expect(getWaterAcousticsWasmKernel()).toBeNull();
      expect(isWaterAcousticsWasmActive()).toBe(false);
      const tsOut = runSequence(48_000, 128, 4, {
        altitudeM: -8,
        oceanFraction: 0.8,
        airDensity: 1,
      });
      expect(tsOut.stats.blocks).toBe(4);
      expect(tsOut.stats.peakAbs).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
    }

    resetWaterAcousticsWasmForTests();
    const origModule = WebAssembly.Module;
    Object.defineProperty(WebAssembly, 'Module', {
      value: function ThrowingModule() {
        throw new Error('CompileError: Wasm code generation disallowed');
      },
      configurable: true,
    });
    try {
      expect(getWaterAcousticsWasmKernel()).toBeNull();
      expect(isWaterAcousticsWasmActive()).toBe(false);
    } finally {
      Object.defineProperty(WebAssembly, 'Module', { value: origModule, configurable: true });
    }
  });

  it('matches TS Float32 parity <= 1e-6 across submerged, cascade, monoAudio, reducedMotion, silence, and >4096 chunking', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      sr: number;
      blockSize: number;
      blocks: number;
      sample: Readonly<Partial<WaterAcousticsSample>>;
      patchAtBlock?: { block: number; patch: Readonly<Partial<WaterAcousticsSample>> };
      requireEvents?: boolean;
    }> = [
      {
        name: 'submerged hydrophone + bubbles + whale + decay',
        sr: 48_000,
        blockSize: 128,
        blocks: 1_500,
        sample: {
          altitudeM: -18,
          submerged: true,
          oceanFraction: 1,
          airDensity: 1,
          waveEnergy: 0.7,
          seed: 64,
        },
        patchAtBlock: { block: 1_400, patch: { oceanFraction: 0 } },
        requireEvents: true,
      },
      {
        name: 'above-water waterfall cascade + shoreline wave-lap + soft-knee saturation',
        sr: 48_000,
        blockSize: 128,
        blocks: 64,
        sample: {
          altitudeM: 4,
          cascadeProximity: 1,
          shoreProximity: 0.9,
          waveEnergy: 1,
          oceanFraction: 0.9,
          airDensity: 1,
          gain: 2,
          seed: 99,
        },
      },
      {
        name: 'monoAudio fold-down + submerged',
        sr: 44_100,
        blockSize: 128,
        blocks: 24,
        sample: {
          altitudeM: -6,
          oceanFraction: 0.8,
          waveEnergy: 0.6,
          airDensity: 1,
          monoAudio: true,
          seed: 1_999,
        },
      },
      {
        name: 'reducedMotion calm mode',
        sr: 48_000,
        blockSize: 128,
        blocks: 24,
        sample: {
          altitudeM: 2,
          oceanFraction: 0.85,
          cascadeProximity: 0.5,
          shoreProximity: 0.8,
          waveEnergy: 0.7,
          airDensity: 1,
          reducedMotion: true,
          seed: 3_131,
        },
      },
      {
        name: 'chunked >4096-frame block',
        sr: 48_000,
        blockSize: 5_000,
        blocks: 2,
        sample: {
          altitudeM: -10,
          oceanFraction: 0.85,
          cascadeProximity: 0.65,
          waveEnergy: 0.8,
          airDensity: 1,
          seed: 8_888,
        },
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setForceWaterAcousticsTsFallback(false);
      expect(isWaterAcousticsWasmActive()).toBe(true);
      const wasmOut = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, sc.patchAtBlock);
      setForceWaterAcousticsTsFallback(true);
      expect(isWaterAcousticsWasmActive()).toBe(false);
      const tsOut = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, sc.patchAtBlock);

      const diffL = maxAbsDiff(wasmOut.left, tsOut.left);
      const diffR = maxAbsDiff(wasmOut.right, tsOut.right);
      const worst = Math.max(diffL, diffR);
      if (worst > globalMaxDiff) globalMaxDiff = worst;

      expect(worst, sc.name).toBeLessThanOrEqual(1e-6);
      expect(wasmOut.stats.blocks).toBe(tsOut.stats.blocks);
      expect(wasmOut.stats.activeBubbles).toBe(tsOut.stats.activeBubbles);
      expect(wasmOut.stats.whaleActive).toBe(tsOut.stats.whaleActive);
      expect(Math.abs(wasmOut.stats.hydrophoneEnv - tsOut.stats.hydrophoneEnv)).toBeLessThanOrEqual(
        1e-9,
      );
      expect(Math.abs(wasmOut.stats.cascadeEnv - tsOut.stats.cascadeEnv)).toBeLessThanOrEqual(1e-9);
      expect(Math.abs(wasmOut.stats.peakAbs - tsOut.stats.peakAbs)).toBeLessThanOrEqual(1e-6);

      if (sc.requireEvents) {
        expect(wasmOut.sawBubbles, `${sc.name} sawBubbles`).toBe(true);
        expect(wasmOut.sawWhale, `${sc.name} sawWhale`).toBe(true);
        expect(tsOut.sawBubbles).toBe(true);
        expect(tsOut.sawWhale).toBe(true);
      }

      if (sc.sample.monoAudio) {
        for (let i = 0; i < wasmOut.left.length; i++) {
          expect(wasmOut.left[i]).toBe(wasmOut.right[i]);
        }
      }
    }

    setForceWaterAcousticsTsFallback(false);
    const silent = runSequence(48_000, 128, 4, {
      oceanFraction: 0,
      cascadeProximity: 0,
      airDensity: 0,
    });
    for (let i = 0; i < silent.left.length; i++) {
      expect(Object.is(silent.left[i], 0)).toBe(true);
      expect(Object.is(silent.right[i], 0)).toBe(true);
    }

    console.log(
      `[audio water-acoustics wasm] differential parity maxAbsDiff=${globalMaxDiff.toExponential(3)} (limit=1.000e-6)`,
    );
  });

  it('isolates interleaved engines and handles mid-stream TS <-> WASM toggle without drift', () => {
    const sampleA: Partial<WaterAcousticsSample> = {
      altitudeM: -12,
      oceanFraction: 0.9,
      waveEnergy: 0.6,
      airDensity: 1,
      seed: 101,
    };
    const sampleB: Partial<WaterAcousticsSample> = {
      altitudeM: 3,
      cascadeProximity: 0.85,
      waveEnergy: 0.75,
      airDensity: 1,
      seed: 202,
    };

    const blocks = 24;
    const soloA = runSequence(48_000, 128, blocks, sampleA);
    const soloB = runSequence(48_000, 128, blocks, sampleB);

    const engA = new WaterAcousticsEngine(48_000, sampleA);
    const engB = new WaterAcousticsEngine(48_000, sampleB);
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

    setForceWaterAcousticsTsFallback(true);
    const refTs = runSequence(48_000, 128, 32, sampleA);

    const toggled = new WaterAcousticsEngine(48_000, sampleA);
    const togL = new Float32Array(32 * 128);
    const togR = new Float32Array(32 * 128);
    for (let b = 0; b < 32; b++) {
      setForceWaterAcousticsTsFallback(b % 2 === 1);
      toggled.processBlock(tmpL, tmpR);
      togL.set(tmpL, b * 128);
      togR.set(tmpR, b * 128);
    }
    expect(maxAbsDiff(togL, refTs.left)).toBeLessThanOrEqual(1e-6);
    expect(maxAbsDiff(togR, refTs.right)).toBeLessThanOrEqual(1e-6);
  });

  it('meets Rule-9 AudioWorklet CPU budget (< 0.25 ms real / 2.5 ms 10x CI guard) in WASM and measures TS baseline', async () => {
    const stressSample: Partial<WaterAcousticsSample> = {
      altitudeM: -10,
      oceanFraction: 0.9,
      cascadeProximity: 0.85,
      waveEnergy: 1,
      airDensity: 1,
      seed: 5_555,
    };
    const wasmEngine = new WaterAcousticsEngine(48_000, stressSample);
    const tsEngine = new WaterAcousticsEngine(48_000, stressSample);
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);

    setForceWaterAcousticsTsFallback(false);
    expect(isWaterAcousticsWasmActive()).toBe(true);
    for (let i = 0; i < 64; i++) wasmEngine.processBlock(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        for (let b = 0; b < 40; b++) wasmEngine.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceWaterAcousticsTsFallback(true);
    for (let i = 0; i < 64; i++) tsEngine.processBlock(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        for (let b = 0; b < 40; b++) tsEngine.processBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmBlockRaw = wasmBudget.ms / 40;
    const wasmBlockNorm = wasmBudget.normalisedMs / 40;
    const tsBlockRaw = tsBudget.ms / 40;
    const tsBlockNorm = tsBudget.normalisedMs / 40;
    const speedup = wasmBlockNorm > 0 ? tsBlockNorm / wasmBlockNorm : 1;

    // Real budget: < 0.25 ms per 128-frame block; 10x CI guard: 2.5 ms (AGENTS.md Rule 9).
    console.log(
      `[audio water-acoustics wasm] wasm=${wasmBlockRaw.toFixed(4)} ms (norm=${wasmBlockNorm.toFixed(4)} ms) vs ts=${tsBlockRaw.toFixed(4)} ms (norm=${tsBlockNorm.toFixed(4)} ms) speedup=${speedup.toFixed(2)}x factor=${wasmBudget.runnerFactor.toFixed(2)}`,
    );
    expect(wasmBlockNorm).toBeLessThan(2.5);
  });
});
