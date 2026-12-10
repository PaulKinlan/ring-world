// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS <-> WASM toggle, and Rule-9 budget tests
// for `packages/audio/src/tidal-estuary/wasm/` (zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { TidalEstuaryEngine } from './engine.ts';
import { TIDAL_ESTUARY_MODES, type TidalEstuarySampleInput } from './types.ts';
import { AUDIO_TIDAL_ESTUARY_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  decodeTidalEstuaryWasmBase64,
  getTidalEstuaryWasmBytes,
  getTidalEstuaryWasmKernel,
  getTidalEstuaryWasmModule,
  isTidalEstuaryWasmAvailable,
  isTidalEstuaryWasmEnabled,
  resetTidalEstuaryWasmForTests,
  setTidalEstuaryWasmEnabled,
  TIDAL_ESTUARY_WASM_MAX_BYTES,
  TIDAL_ESTUARY_WASM_MAX_PAGES,
} from './wasm/index.ts';

const tidalEstuaryDir = dirname(fileURLToPath(import.meta.url));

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
  sample: Readonly<TidalEstuarySampleInput>,
  opts?: {
    triggerInitial?: boolean;
    patchAtBlock?: { block: number; patch: Readonly<TidalEstuarySampleInput> };
    aliasMono?: boolean;
  },
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<TidalEstuaryEngine['stats']>;
} {
  const engine = new TidalEstuaryEngine(sr, sample);
  if (opts?.triggerInitial) {
    engine.triggerMudBubble(0.9, -0.55, 1.15);
    engine.triggerMarshCall(0.85, 0.45, 0.92);
  }
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    if (opts?.patchAtBlock && b === opts.patchAtBlock.block) {
      engine.setSample(opts.patchAtBlock.patch);
    }
    if (opts?.aliasMono) {
      engine.process(bL, bL);
      left.set(bL, b * blockSize);
      right.set(bL, b * blockSize);
    } else {
      engine.process(bL, bR);
      left.set(bL, b * blockSize);
      right.set(bR, b * blockSize);
    }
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

describe('audio/tidal-estuary WASM DSP kernel', () => {
  afterEach(() => {
    resetTidalEstuaryWasmForTests();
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
      bytes = decodeTidalEstuaryWasmBase64(AUDIO_TIDAL_ESTUARY_KERNEL_WASM_B64);
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
      Object.defineProperty(globalThis, 'Buffer', { value: origBuffer, configurable: true });
    }

    expect(bytes.byteLength).toBeGreaterThan(0);
    expect(bytes.byteLength).toBeLessThanOrEqual(TIDAL_ESTUARY_WASM_MAX_BYTES);
    expect(WebAssembly.validate(bytes)).toBe(true);
    expect(decodeTidalEstuaryWasmBase64('!!!')).toHaveLength(0);
    expect(decodeTidalEstuaryWasmBase64('éééé')).toHaveLength(0);
    expect(decodeTidalEstuaryWasmBase64('A')).toHaveLength(0);

    const helperBytes = getTidalEstuaryWasmBytes();
    const committed = new Uint8Array(
      readFileSync(join(tidalEstuaryDir, 'wasm', 'tidal-estuary-kernel.wasm')),
    );
    expect(Buffer.compare(committed, bytes)).toBe(0);
    expect(Buffer.compare(committed, helperBytes)).toBe(0);

    const mod = getTidalEstuaryWasmModule();
    expect(mod).not.toBeNull();
    if (mod) {
      expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
      expect(WebAssembly.Module.exports(mod).map((e) => e.name)).toEqual(['mem', 'renderBlock']);
    }

    const watSource = readFileSync(
      join(tidalEstuaryDir, 'wasm', 'tidal-estuary-kernel.wat'),
      'utf8',
    );
    const watCodeOnly = watSource.replace(/;;.*$/gm, '');
    expect(watCodeOnly).toContain('(memory (export "mem") 1 1)');
    expect(watCodeOnly).not.toContain('memory.grow');

    const kernel = getTidalEstuaryWasmKernel();
    expect(kernel).not.toBeNull();
    expect(isTidalEstuaryWasmAvailable()).toBe(true);
    expect(isTidalEstuaryWasmEnabled()).toBe(true);
    expect(kernel?.wasmByteLength).toBe(bytes.byteLength);
    expect(kernel?.outL4096.buffer.byteLength).toBe(TIDAL_ESTUARY_WASM_MAX_PAGES * 65_536);

    if (resolveWat2Wasm() !== null) {
      execFileSync(
        process.execPath,
        ['--experimental-strip-types', join(tidalEstuaryDir, 'wasm', 'build.ts'), '--check'],
        { stdio: 'pipe' },
      );
    }
  });

  it('clamps out-of-range frame counts cleanly without trapping or corrupting memory', () => {
    const kernel = getTidalEstuaryWasmKernel();
    expect(kernel).not.toBeNull();
    if (!kernel) return;

    kernel.stateF64.fill(0);
    kernel.stateI32.fill(0);
    kernel.vActive.fill(0);
    kernel.stateI32[0] = 9876;
    kernel.stateF64[0] = 0.25;
    kernel.stateF64[1] = 0.25;
    kernel.stateF64[2] = 0.8;
    kernel.stateF64[3] = 0.05;
    kernel.stateF64[6] = 1 / 48_000;
    kernel.stateF64[7] = 48_000;
    kernel.stateF64[16] = 0.85;
    kernel.stateF64[17] = 0.08;
    kernel.stateF64[18] = 0.01;
    kernel.stateF64[19] = 0.85;
    kernel.stateF64[20] = 0.08;
    kernel.stateF64[21] = 0.01;
    kernel.stateF64[28] = 0.25;
    kernel.stateF64[29] = 0.25;
    kernel.stateF64[30] = 0.8;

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

  it('falls back cleanly to pure TS when WebAssembly is disabled, undefined, or Module() throws', () => {
    setTidalEstuaryWasmEnabled(false);
    expect(isTidalEstuaryWasmEnabled()).toBe(false);
    expect(getTidalEstuaryWasmKernel()).toBeNull();
    setTidalEstuaryWasmEnabled(true);
    expect(isTidalEstuaryWasmEnabled()).toBe(true);
    expect(getTidalEstuaryWasmKernel()).not.toBeNull();

    resetTidalEstuaryWasmForTests();
    const g = globalThis as { WebAssembly?: unknown };
    const origWasm = g.WebAssembly;
    Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
    try {
      expect(getTidalEstuaryWasmModule()).toBeNull();
      expect(isTidalEstuaryWasmAvailable()).toBe(false);
      const engine = new TidalEstuaryEngine(48_000, {
        wetlandPresence: 0.9,
        tideSurge: 0.7,
        windSpeedMps: 10,
      });
      const l = new Float32Array(128);
      const r = new Float32Array(128);
      engine.process(l, r);
      expect(Number.isFinite(l[64])).toBe(true);
      expect(Number.isFinite(r[64])).toBe(true);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetTidalEstuaryWasmForTests();
    }

    const brokenWasm = {
      Module: () => {
        throw new Error('CSP disallow wasm');
      },
    };
    Object.defineProperty(globalThis, 'WebAssembly', { value: brokenWasm, configurable: true });
    try {
      expect(getTidalEstuaryWasmModule()).toBeNull();
      expect(isTidalEstuaryWasmAvailable()).toBe(false);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWasm, configurable: true });
      resetTidalEstuaryWasmForTests();
    }
  });

  it('matches pure TS reference within < 1e-6 across all 4 modes, autonomous/manual voices, mono/reducedMotion, vacuum/Option B silence, and multi-chunk buffers', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      sr: number;
      blockSize: number;
      blocks: number;
      sample: Readonly<TidalEstuarySampleInput>;
      triggerInitial?: boolean;
      patchAtBlock?: { block: number; patch: Readonly<TidalEstuarySampleInput> };
      aliasMono?: boolean;
    }> = [
      ...TIDAL_ESTUARY_MODES.map((mode, idx) => ({
        name: `mode-${mode}`,
        sr: 48_000,
        blockSize: 128,
        blocks: 160,
        sample: {
          mode,
          wetlandPresence: 0.92,
          tideSurge: 0.85,
          windSpeedMps: 14,
          duskFactor: 0.9,
          airDensity: 1.0,
          gain: 0.95,
          seed: 1001 + idx * 777,
        },
        triggerInitial: true,
      })),
      {
        name: 'mono-reduced-motion-fade-to-vacuum',
        sr: 44_100,
        blockSize: 64,
        blocks: 60,
        sample: {
          mode: 'salt-marsh',
          wetlandPresence: 0.85,
          tideSurge: 0.7,
          windSpeedMps: 12,
          duskFactor: 0.8,
          monoAudio: true,
          reducedMotion: true,
          gain: 1.35,
          seed: 5005,
        },
        triggerInitial: true,
        patchAtBlock: { block: 30, patch: { airDensity: 0.0 } },
      },
      {
        name: 'aliased-mono-buffer-option-b-cutoff',
        sr: 48_000,
        blockSize: 256,
        // 120 * 256 = 30,720 frames (> 24,000) so autonomous voices trigger while outR === outL && !monoAudio.
        blocks: 120,
        sample: {
          mode: 'cenote-basin',
          wetlandPresence: 0.9,
          tideSurge: 0.65,
          windSpeedMps: 8,
          duskFactor: 0.75,
          monoAudio: false,
          seed: 6006,
        },
        triggerInitial: true,
        aliasMono: true,
        patchAtBlock: { block: 112, patch: { inOptionBWindow: true } },
      },
      {
        name: 'multi-chunk-5000-frames',
        sr: 48_000,
        blockSize: 5_000,
        blocks: 3,
        sample: {
          mode: 'tidal-flats',
          wetlandPresence: 1.0,
          tideSurge: 0.95,
          windSpeedMps: 18,
          duskFactor: 0.85,
          gain: 1.2,
          seed: 7007,
        },
        triggerInitial: true,
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setTidalEstuaryWasmEnabled(true);
      expect(isTidalEstuaryWasmAvailable()).toBe(true);
      const wasmRes = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, {
        triggerInitial: sc.triggerInitial,
        patchAtBlock: sc.patchAtBlock,
        aliasMono: sc.aliasMono,
      });

      setTidalEstuaryWasmEnabled(false);
      const tsRes = runSequence(sc.sr, sc.blockSize, sc.blocks, sc.sample, {
        triggerInitial: sc.triggerInitial,
        patchAtBlock: sc.patchAtBlock,
        aliasMono: sc.aliasMono,
      });

      const diffL = maxAbsDiff(wasmRes.left, tsRes.left);
      const diffR = maxAbsDiff(wasmRes.right, tsRes.right);
      const worst = Math.max(diffL, diffR);
      if (worst > globalMaxDiff) globalMaxDiff = worst;
      expect(worst, `scenario ${sc.name}`).toBeLessThan(1e-6);
      expect(wasmRes.stats.bubbleCount, `bubbleCount ${sc.name}`).toBe(tsRes.stats.bubbleCount);
      expect(wasmRes.stats.callCount, `callCount ${sc.name}`).toBe(tsRes.stats.callCount);
      expect(Math.abs(wasmRes.stats.peakAbs - tsRes.stats.peakAbs)).toBeLessThan(1e-6);
      expect(Math.abs(wasmRes.stats.tideEnv - tsRes.stats.tideEnv)).toBeLessThan(1e-6);
      expect(Math.abs(wasmRes.stats.reedEnv - tsRes.stats.reedEnv)).toBeLessThan(1e-6);
    }
    console.log(
      `[audio tidal-estuary wasm] differential parity maxAbsDiff=${globalMaxDiff.toExponential(3)} (limit=1.000e-6)`,
    );
  });

  it('isolates interleaved engines and handles mid-stream TS <-> WASM toggle without drift', () => {
    const sampleA: TidalEstuarySampleInput = {
      mode: 'mangrove-delta',
      wetlandPresence: 0.9,
      tideSurge: 0.75,
      windSpeedMps: 11,
      duskFactor: 0.7,
      seed: 101,
    };
    const sampleB: TidalEstuarySampleInput = {
      mode: 'tidal-flats',
      wetlandPresence: 0.85,
      tideSurge: 0.9,
      windSpeedMps: 15,
      duskFactor: 0.85,
      seed: 202,
    };

    const blocks = 48;
    const soloA = runSequence(48_000, 128, blocks, sampleA, { triggerInitial: true });
    const soloB = runSequence(48_000, 128, blocks, sampleB, { triggerInitial: true });

    const engA = new TidalEstuaryEngine(48_000, sampleA);
    const engB = new TidalEstuaryEngine(48_000, sampleB);
    engA.triggerMudBubble(0.9, -0.55, 1.15);
    engA.triggerMarshCall(0.85, 0.45, 0.92);
    engB.triggerMudBubble(0.9, -0.55, 1.15);
    engB.triggerMarshCall(0.85, 0.45, 0.92);

    const interAL = new Float32Array(blocks * 128);
    const interAR = new Float32Array(blocks * 128);
    const interBL = new Float32Array(blocks * 128);
    const interBR = new Float32Array(blocks * 128);
    const tmpL = new Float32Array(128);
    const tmpR = new Float32Array(128);

    for (let b = 0; b < blocks; b++) {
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

    setTidalEstuaryWasmEnabled(false);
    const refTs = runSequence(48_000, 128, 64, sampleB, { triggerInitial: true });

    const toggled = new TidalEstuaryEngine(48_000, sampleB);
    toggled.triggerMudBubble(0.9, -0.55, 1.15);
    toggled.triggerMarshCall(0.85, 0.45, 0.92);
    const togL = new Float32Array(64 * 128);
    const togR = new Float32Array(64 * 128);
    for (let b = 0; b < 64; b++) {
      setTidalEstuaryWasmEnabled(b % 2 === 0);
      toggled.process(tmpL, tmpR);
      togL.set(tmpL, b * 128);
      togR.set(tmpR, b * 128);
    }
    expect(maxAbsDiff(togL, refTs.left)).toBeLessThan(1e-6);
    expect(maxAbsDiff(togR, refTs.right)).toBeLessThan(1e-6);
  });

  it('meets Rule-9 AudioWorklet CPU budget (<= 0.05 ms real / 0.50 ms 10x CI cap) in WASM and measures TS baseline', async () => {
    const stressSample: TidalEstuarySampleInput = {
      mode: 'mangrove-delta',
      wetlandPresence: 1,
      tideSurge: 0.9,
      windSpeedMps: 16,
      duskFactor: 1,
      airDensity: 1,
      gain: 0.95,
      seed: 7_777,
    };
    const wasmEng = new TidalEstuaryEngine(48_000, stressSample);
    const tsEng = new TidalEstuaryEngine(48_000, stressSample);
    // Saturate all 6 voices (3 bubbles + 3 marsh calls) for realistic worst-case AudioWorklet load.
    for (let i = 0; i < 3; i++) {
      wasmEng.triggerMudBubble(0.9, -0.6 + i * 0.6, 0.9 + i * 0.15);
      wasmEng.triggerMarshCall(0.85, -0.5 + i * 0.5, 0.95 + i * 0.1);
      tsEng.triggerMudBubble(0.9, -0.6 + i * 0.6, 0.9 + i * 0.15);
      tsEng.triggerMarshCall(0.85, -0.5 + i * 0.5, 0.95 + i * 0.1);
    }

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    const BLOCKS = 40;

    setTidalEstuaryWasmEnabled(true);
    expect(isTidalEstuaryWasmAvailable()).toBe(true);
    for (let i = 0; i < 32; i++) wasmEng.process(outL, outR);
    const wasmBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          if (b % 8 === 0) {
            wasmEng.triggerMudBubble(0.8, 0.2, 1.0);
            wasmEng.triggerMarshCall(0.8, -0.2, 1.0);
          }
          wasmEng.process(outL, outR);
        }
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setTidalEstuaryWasmEnabled(false);
    for (let i = 0; i < 32; i++) tsEng.process(outL, outR);
    const tsBudget = await measureBudget(
      () => {
        for (let b = 0; b < BLOCKS; b++) {
          if (b % 8 === 0) {
            tsEng.triggerMudBubble(0.8, 0.2, 1.0);
            tsEng.triggerMarshCall(0.8, -0.2, 1.0);
          }
          tsEng.process(outL, outR);
        }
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
      `[audio tidal-estuary wasm] wasm=${wasmBlockRaw.toFixed(4)} ms (norm=${wasmBlockNorm.toFixed(4)} ms) vs ts=${tsBlockRaw.toFixed(4)} ms (norm=${tsBlockNorm.toFixed(4)} ms) speedup=${ratio.toFixed(2)}x factor=${wasmBudget.runnerFactor.toFixed(2)}`,
    );
    expect(wasmBlockNorm).toBeLessThan(0.5);
  });
});
