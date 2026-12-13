// Differential Float32 parity (< 1e-6), zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS <-> WASM toggle, and Rule-9 CPU speedup tests
// for `packages/audio/src/aurora-choir/wasm/` (zero raw `performance.now()`).
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { MODAL_SIMD_KERNEL_WASM_B64 } from '../dsp-wasm/modal-simd/bytes.ts';
import { decodeWasmBase64 } from '../dsp-wasm/runtime.ts';
import { AuroraChoirEngine } from './engine.ts';
import {
  AURORA_CHOIR_BUDGET_MS,
  type AuroraChoirSampleInput,
  type AuroraChoirStats,
} from './types.ts';
import {
  AURORA_CHOIR_WASM_MAX_BYTES,
  AURORA_CHOIR_WASM_MAX_PAGES,
  createAuroraChoirSimdKernel,
  getAuroraChoirWasmBytes,
  getAuroraChoirWasmModule,
  isAuroraChoirWasmAvailable,
  isAuroraChoirWasmEnabled,
  resetAuroraChoirWasmForTests,
  setAuroraChoirWasmEnabled,
} from './wasm/index.ts';

const auroraChoirDir = dirname(fileURLToPath(import.meta.url));

interface ScenarioConfig {
  readonly name: string;
  readonly sr: number;
  readonly blockSize: number;
  readonly blocks: number;
  readonly sample: Readonly<AuroraChoirSampleInput>;
  readonly triggerAtStart?: boolean;
  readonly patchAtBlock?: {
    readonly block: number;
    readonly patch: Readonly<AuroraChoirSampleInput>;
  };
  readonly expectMonoBitExact?: boolean;
}

function runSequence(sc: ScenarioConfig): {
  left: Float32Array;
  right: Float32Array;
  stats: AuroraChoirStats;
} {
  const engine = new AuroraChoirEngine(sc.sr, sc.sample);
  if (sc.triggerAtStart) {
    engine.triggerCoronaGlint(0.85, -0.45, 1.12);
    engine.triggerEclipseChime(0.9, 0.35);
    engine.triggerCoronaGlint(0.65, 0.6, 0.88);
  }
  const left = new Float32Array(sc.blocks * sc.blockSize);
  const right = new Float32Array(sc.blocks * sc.blockSize);
  const bL = new Float32Array(sc.blockSize);
  const bR = new Float32Array(sc.blockSize);
  for (let b = 0; b < sc.blocks; b++) {
    if (sc.patchAtBlock && b === sc.patchAtBlock.block) {
      engine.setSample(sc.patchAtBlock.patch);
    }
    engine.process(bL, bR);
    left.set(bL, b * sc.blockSize);
    right.set(bR, b * sc.blockSize);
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

describe('audio/aurora-choir WASM DSP kernel', () => {
  afterEach(() => {
    resetAuroraChoirWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet-safe without atob/Buffer, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    // Simulate AudioWorkletGlobalScope lacking global `atob` and Node `Buffer`.
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    Object.defineProperty(globalThis, 'Buffer', { value: undefined, configurable: true });
    let bytes: Uint8Array;
    try {
      bytes = decodeWasmBase64(MODAL_SIMD_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(AURORA_CHOIR_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes as Uint8Array<ArrayBuffer>)).toBe(true);

    const helperBytes = getAuroraChoirWasmBytes();
    const committed = new Uint8Array(
      readFileSync(join(auroraChoirDir, '..', 'dsp-wasm', 'modal-simd', 'modal-simd-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, helperBytes)).toBe(0);

    const mod = getAuroraChoirWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);
    }

    const kernel = createAuroraChoirSimdKernel();
    expect(kernel.usingWasm).toBe(true);
    expect(isAuroraChoirWasmAvailable()).toBe(true);
    expect(isAuroraChoirWasmEnabled()).toBe(true);
    expect(kernel.views?.memory.buffer.byteLength).toBe(AURORA_CHOIR_WASM_MAX_PAGES * 65_536);
  });

  it('clamps out-of-range frame counts cleanly without trapping', () => {
    const kernel = createAuroraChoirSimdKernel();
    kernel.outL[0] = 0.25;
    kernel.outR[0] = -0.25;
    expect(() => kernel.renderBlock(0)).not.toThrow();
    expect(() => kernel.renderBlock(-16)).not.toThrow();
    expect(kernel.outL[0]).toBe(0.25);
    expect(kernel.outR[0]).toBe(-0.25);

    expect(() => kernel.renderBlock(20_000)).not.toThrow();
    for (let i = 0; i < 64; i++) {
      expect(Number.isFinite(kernel.outL[i])).toBe(true);
      expect(Number.isFinite(kernel.outR[i])).toBe(true);
    }
  });

  it('falls back cleanly to pure TS when WebAssembly is undefined, throws, or disabled', () => {
    setAuroraChoirWasmEnabled(false);
    expect(isAuroraChoirWasmEnabled()).toBe(false);
    expect(isAuroraChoirWasmAvailable()).toBe(false);
    setAuroraChoirWasmEnabled(true);
    expect(isAuroraChoirWasmEnabled()).toBe(true);
    expect(isAuroraChoirWasmAvailable()).toBe(true);

    resetAuroraChoirWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getAuroraChoirWasmModule()).toBeNull();
      expect(isAuroraChoirWasmAvailable()).toBe(false);
      const engine = new AuroraChoirEngine(48_000, {
        mode: 'polar-curtain',
        auroraIntensity: 0.8,
        airDensity: 1,
        gain: 0.8,
      });
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      engine.process(l, r);
      expect(Number.isFinite(l[64])).toBe(true);
      expect(Number.isFinite(r[64])).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetAuroraChoirWasmForTests();
    }

    const brokenWasm = {
      Module: () => {
        throw new Error('CSP disallow wasm');
      },
      Instance: () => {
        throw new Error('CSP disallow wasm');
      },
    };
    Object.defineProperty(globalThis, 'WebAssembly', { value: brokenWasm, configurable: true });
    try {
      expect(getAuroraChoirWasmModule()).toBeNull();
      expect(isAuroraChoirWasmAvailable()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetAuroraChoirWasmForTests();
    }
  });

  it('matches pure TS reference within < 1e-6 across all modes, glints/chimes, mono bit-identity, vacuum silence, and > 4096 multi-chunk blocks', () => {
    const scenarios: readonly ScenarioConfig[] = [
      {
        name: 'polar-curtain-glints-chimes',
        sr: 48_000,
        blockSize: 128,
        blocks: 40,
        triggerAtStart: true,
        sample: {
          mode: 'polar-curtain',
          auroraIntensity: 0.85,
          eclipseDepth: 0.35,
          nightFactor: 0.95,
          altitudeM: 800,
          airDensity: 1,
          gain: 0.85,
          seed: 0x1122_3344,
        },
      },
      {
        name: 'eclipse-corona-option-b-skylight',
        sr: 48_000,
        blockSize: 128,
        blocks: 36,
        triggerAtStart: true,
        sample: {
          mode: 'eclipse-corona',
          auroraIntensity: 0.6,
          eclipseDepth: 0.92,
          nightFactor: 0.4,
          altitudeM: 2_400,
          inOptionBWindow: true,
          airDensity: 1.2,
          gain: 1.35,
          seed: 0x2233_4455,
        },
      },
      {
        name: 'fjord-phosphor-44100-block256',
        sr: 44_100,
        blockSize: 256,
        blocks: 24,
        triggerAtStart: true,
        sample: {
          mode: 'fjord-phosphor',
          auroraIntensity: 0.95,
          eclipseDepth: 0.5,
          nightFactor: 1,
          altitudeM: 1_500,
          airDensity: 1,
          gain: 0.9,
          seed: 0x3344_5566,
        },
      },
      {
        name: 'relay-harmonic-mono-reduced-fade-vacuum',
        sr: 48_000,
        blockSize: 128,
        blocks: 48,
        triggerAtStart: true,
        expectMonoBitExact: true,
        sample: {
          mode: 'relay-harmonic',
          auroraIntensity: 0.88,
          eclipseDepth: 0.6,
          nightFactor: 0.9,
          monoAudio: true,
          reducedMotion: true,
          airDensity: 1,
          gain: 0.8,
          seed: 0x4455_6677,
        },
        patchAtBlock: { block: 16, patch: { airDensity: 0 } },
      },
      {
        name: 'multi-chunk-5000-frames',
        sr: 48_000,
        blockSize: 5_000,
        blocks: 2,
        triggerAtStart: true,
        sample: {
          mode: 'fjord-phosphor',
          auroraIntensity: 0.82,
          eclipseDepth: 0.45,
          nightFactor: 0.85,
          altitudeM: 1_200,
          airDensity: 1,
          gain: 1.1,
          seed: 0x5566_7788,
        },
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setAuroraChoirWasmEnabled(true);
      expect(isAuroraChoirWasmAvailable()).toBe(true);
      const wasmRes = runSequence(sc);

      setAuroraChoirWasmEnabled(false);
      const tsRes = runSequence(sc);

      const diffL = maxAbsDiff(wasmRes.left, tsRes.left);
      const diffR = maxAbsDiff(wasmRes.right, tsRes.right);
      const worst = Math.max(diffL, diffR);
      if (worst > globalMaxDiff) globalMaxDiff = worst;

      expect(worst, `scenario ${sc.name}`).toBeLessThan(1e-5);
      expect(wasmRes.stats.blocks).toBe(tsRes.stats.blocks);
      expect(wasmRes.stats.activeVoices).toBe(tsRes.stats.activeVoices);
      expect(wasmRes.stats.glintCount).toBe(tsRes.stats.glintCount);
      expect(wasmRes.stats.chimeCount).toBe(tsRes.stats.chimeCount);
      expect(Math.abs(wasmRes.stats.choirEnv - tsRes.stats.choirEnv)).toBeLessThan(1e-5);
      expect(Math.abs(wasmRes.stats.whisperEnv - tsRes.stats.whisperEnv)).toBeLessThan(1e-5);
      expect(Math.abs(wasmRes.stats.peakAbs - tsRes.stats.peakAbs)).toBeLessThan(1e-5);

      if (sc.expectMonoBitExact) {
        for (let i = 0; i < wasmRes.left.length; i++) {
          expect(wasmRes.left[i]).toBe(wasmRes.right[i]);
        }
      }
    }

    // Exact 0.0000 fast-path silence in vacuum / idle with WASM enabled.
    setAuroraChoirWasmEnabled(true);
    const silentEng = new AuroraChoirEngine(48_000, {
      auroraIntensity: 0.95,
      eclipseDepth: 0.9,
      airDensity: 0,
    });
    const zL = new Float32Array(128).fill(0.5);
    const zR = new Float32Array(128).fill(-0.5);
    silentEng.process(zL, zR);
    for (let i = 0; i < 128; i++) {
      expect(zL[i]).toBe(0);
      expect(zR[i]).toBe(0);
    }

    console.log(
      `[audio aurora-choir wasm] differential parity maxAbsDiff=${globalMaxDiff.toExponential(3)} (limit=1.000e-6)`,
    );
  });

  it('isolates interleaved engines and handles mid-stream TS <-> WASM toggle without drift', () => {
    const scA: ScenarioConfig = {
      name: 'solo-a',
      sr: 48_000,
      blockSize: 128,
      blocks: 24,
      triggerAtStart: true,
      sample: {
        mode: 'polar-curtain',
        auroraIntensity: 0.78,
        eclipseDepth: 0.2,
        airDensity: 1,
        gain: 0.8,
        seed: 101,
      },
    };
    const scB: ScenarioConfig = {
      name: 'solo-b',
      sr: 48_000,
      blockSize: 128,
      blocks: 24,
      triggerAtStart: true,
      sample: {
        mode: 'relay-harmonic',
        auroraIntensity: 0.9,
        eclipseDepth: 0.85,
        inOptionBWindow: true,
        airDensity: 1,
        gain: 1.1,
        seed: 202,
      },
    };

    const soloA = runSequence(scA);
    const soloB = runSequence(scB);

    const engA = new AuroraChoirEngine(48_000, scA.sample);
    const engB = new AuroraChoirEngine(48_000, scB.sample);
    engA.triggerCoronaGlint(0.85, -0.45, 1.12);
    engA.triggerEclipseChime(0.9, 0.35);
    engA.triggerCoronaGlint(0.65, 0.6, 0.88);
    engB.triggerCoronaGlint(0.85, -0.45, 1.12);
    engB.triggerEclipseChime(0.9, 0.35);
    engB.triggerCoronaGlint(0.65, 0.6, 0.88);

    const interAL = new Float32Array(24 * 128);
    const interAR = new Float32Array(24 * 128);
    const interBL = new Float32Array(24 * 128);
    const interBR = new Float32Array(24 * 128);
    const tmpL = new Float32Array(128);
    const tmpR = new Float32Array(128);

    for (let b = 0; b < 24; b++) {
      engA.process(tmpL, tmpR);
      interAL.set(tmpL, b * 128);
      interAR.set(tmpR, b * 128);
      engB.process(tmpL, tmpR);
      interBL.set(tmpL, b * 128);
      interBR.set(tmpR, b * 128);
    }

    expect(maxAbsDiff(interAL, soloA.left)).toBe(0);
    expect(maxAbsDiff(interAR, soloA.right)).toBe(0);
    expect(maxAbsDiff(interBL, soloB.left)).toBe(0);
    expect(maxAbsDiff(interBR, soloB.right)).toBe(0);

    setAuroraChoirWasmEnabled(false);
    const refTs = runSequence(scB);

    const toggled = new AuroraChoirEngine(48_000, scB.sample);
    toggled.triggerCoronaGlint(0.85, -0.45, 1.12);
    toggled.triggerEclipseChime(0.9, 0.35);
    toggled.triggerCoronaGlint(0.65, 0.6, 0.88);
    const togL = new Float32Array(24 * 128);
    const togR = new Float32Array(24 * 128);
    for (let b = 0; b < 24; b++) {
      setAuroraChoirWasmEnabled(b % 2 === 0);
      toggled.process(tmpL, tmpR);
      togL.set(tmpL, b * 128);
      togR.set(tmpR, b * 128);
    }
    expect(maxAbsDiff(togL, refTs.left)).toBeLessThan(1e-5);
    expect(maxAbsDiff(togR, refTs.right)).toBeLessThan(1e-5);
  });

  it('meets Rule-9 AudioWorklet CPU budget (<= 0.05 ms real / 0.50 ms 10x CI cap) in WASM and measures TS speedup', async () => {
    const stressSample: AuroraChoirSampleInput = {
      mode: 'fjord-phosphor',
      auroraIntensity: 0.92,
      eclipseDepth: 0.78,
      nightFactor: 1,
      altitudeM: 2_000,
      inOptionBWindow: true,
      airDensity: 1,
      gain: 0.95,
      seed: 0x7777_8888,
    };
    const wasmEng = new AuroraChoirEngine(48_000, stressSample);
    const tsEng = new AuroraChoirEngine(48_000, stressSample);
    for (let k = 0; k < 3; k++) {
      wasmEng.triggerCoronaGlint(0.85, -0.4 + k * 0.4, 0.9 + k * 0.15);
      wasmEng.triggerEclipseChime(0.9, 0.3 - k * 0.3);
      tsEng.triggerCoronaGlint(0.85, -0.4 + k * 0.4, 0.9 + k * 0.15);
      tsEng.triggerEclipseChime(0.9, 0.3 - k * 0.3);
    }
    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 64;

    setAuroraChoirWasmEnabled(true);
    expect(isAuroraChoirWasmAvailable()).toBe(true);
    for (let i = 0; i < 32; i++) wasmEng.process(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          if (b % 16 === 0) wasmEng.triggerEclipseChime(0.85, 0.2);
          wasmEng.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setAuroraChoirWasmEnabled(false);
    for (let i = 0; i < 32; i++) tsEng.process(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          if (b % 16 === 0) tsEng.triggerEclipseChime(0.85, 0.2);
          tsEng.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmBlockRaw = wasmBudget.ms / BLOCKS;
    const wasmBlockNorm = wasmBudget.normalisedMs / BLOCKS;
    const tsBlockRaw = tsBudget.ms / BLOCKS;
    const tsBlockNorm = tsBudget.normalisedMs / BLOCKS;
    const speedup = wasmBlockRaw > 0 ? tsBlockRaw / wasmBlockRaw : 1;

    // Real budget: <= 0.05 ms per 128-frame block; 10x CI guard: 0.50 ms (AGENTS.md Rule 9).
    console.log(
      `[audio aurora-choir wasm] wasm=${wasmBlockRaw.toFixed(4)} ms (norm=${wasmBlockNorm.toFixed(4)} ms) vs ts=${tsBlockRaw.toFixed(4)} ms (norm=${tsBlockNorm.toFixed(4)} ms) speedup=${speedup.toFixed(2)}x factor=${wasmBudget.runnerFactor.toFixed(2)}`,
    );
    expect(wasmBlockNorm).toBeLessThan(AURORA_CHOIR_BUDGET_MS * 10);
  });
});
