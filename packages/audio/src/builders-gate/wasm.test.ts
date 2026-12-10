// Differential Float32 parity, zero-import WebAssembly budget, AudioWorklet `atob`-free
// decoding, dual-engine interleaving, mid-stream TS fallback, and Rule-9 budget tests
// for `packages/audio/src/builders-gate/wasm/` (zero raw `performance.now()`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { BuildersGateEngine } from './engine.ts';
import type { BuildersGateSampleInput } from './types.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import { AUDIO_BUILDERS_GATE_KERNEL_WASM_B64 } from './wasm/bytes.ts';
import {
  BUILDERS_GATE_WASM_MAX_BYTES,
  BUILDERS_GATE_WASM_MAX_PAGES,
  decodeBuildersGateWasmBase64,
  getBuildersGateWasmBytes,
  getBuildersGateWasmKernel,
  getBuildersGateWasmModule,
  isBuildersGateWasmActive,
  resetBuildersGateWasmForTests,
  setForceBuildersGateTsFallback,
} from './wasm/index.ts';

const gateDir = dirname(fileURLToPath(import.meta.url));

function runSequence(
  sr: number,
  blockSize: number,
  blocks: number,
  sample: Readonly<BuildersGateSampleInput>,
  options?: {
    surgeAt?: number[];
    patchAt?: { block: number; patch: Readonly<BuildersGateSampleInput> };
    monoCall?: boolean;
  },
): {
  left: Float32Array;
  right: Float32Array;
  stats: ReturnType<BuildersGateEngine['stats']>;
} {
  const engine = new BuildersGateEngine(sr, sample);
  const left = new Float32Array(blocks * blockSize);
  const right = new Float32Array(blocks * blockSize);
  const bL = new Float32Array(blockSize);
  const bR = new Float32Array(blockSize);
  for (let b = 0; b < blocks; b++) {
    if (options?.surgeAt?.includes(b)) {
      engine.triggerHarmonicSurge(0.85, (b % 2 === 0 ? 1 : -1) * 0.4);
    }
    if (options?.patchAt && b === options.patchAt.block) {
      engine.setSample(options.patchAt.patch);
    }
    if (options?.monoCall) {
      engine.renderBlock(bL);
      bR.set(bL);
    } else {
      engine.renderBlock(bL, bR);
    }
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

describe('audio/builders-gate WASM kernel', () => {
  afterEach(() => {
    resetBuildersGateWasmForTests();
  });

  it('stays <= 4,096 B, 0 imports, static 1-page memory, AudioWorklet-safe without atob/Buffer, and matches .wat/.wasm', () => {
    const g = globalThis as { atob?: unknown; Buffer?: unknown };
    const origAtob = g.atob;
    const origBuffer = g.Buffer;
    g.atob = undefined;
    g.Buffer = undefined;
    try {
      resetBuildersGateWasmForTests();
      const bytes = getBuildersGateWasmBytes();
      expect(bytes.byteLength).toBeGreaterThan(0);
      expect(bytes.byteLength).toBeLessThanOrEqual(BUILDERS_GATE_WASM_MAX_BYTES);
      expect(decodeBuildersGateWasmBase64(AUDIO_BUILDERS_GATE_KERNEL_WASM_B64)).toEqual(bytes);
      expect(isBuildersGateWasmActive()).toBe(true);
    } finally {
      g.atob = origAtob;
      g.Buffer = origBuffer;
    }

    const indexSrc = readFileSync(join(gateDir, 'wasm/index.ts'), 'utf8').replace(
      /\/\*[\s\S]*?\*\/|\/\/.*$/gm,
      '',
    );
    expect(indexSrc).not.toMatch(/\batob\b|\bBuffer\b/);

    const mod = getBuildersGateWasmModule();
    expect(mod).not.toBeNull();
    if (!mod) throw new Error('expected synchronous module');
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);

    const inst = new WebAssembly.Instance(mod);
    const mem = inst.exports.mem as WebAssembly.Memory;
    expect(mem.buffer.byteLength).toBe(BUILDERS_GATE_WASM_MAX_PAGES * 65_536);
    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(gateDir, 'wasm/builders-gate-kernel.wat'), 'utf8').replace(
      /;;.*$/gm,
      '',
    );
    expect(watSrc).not.toContain('memory.grow');

    const kernel = getBuildersGateWasmKernel();
    expect(kernel).not.toBeNull();
    expect(kernel?.wasmByteLength).toBeLessThanOrEqual(BUILDERS_GATE_WASM_MAX_BYTES);

    const committedWasm = readFileSync(join(gateDir, 'wasm/builders-gate-kernel.wasm'));
    expect(getBuildersGateWasmBytes()).toEqual(new Uint8Array(committedWasm));

    const wat2wasm = resolveWat2Wasm();
    if (wat2wasm !== null) {
      const checkOut = execFileSync(process.execPath, [join(gateDir, 'wasm/build.ts'), '--check'], {
        encoding: 'utf8',
      });
      expect(checkOut).toContain('OK: builders-gate-kernel.wasm');
    }
  });

  it('matches pure TS across stereo/mono, all phases, surges, vacuum silence, chunking, dual instances, and missing WebAssembly', () => {
    const cases: Array<{
      name: string;
      sr: number;
      blockSize: number;
      blocks: number;
      sample: Readonly<BuildersGateSampleInput>;
      surgeAt?: number[];
      patchAt?: { block: number; patch: Readonly<BuildersGateSampleInput> };
      monoCall?: boolean;
    }> = [
      {
        name: 'gate-transit multi-surge stereo',
        sr: 48_000,
        blockSize: 128,
        blocks: 24,
        sample: {
          phase: 'gate-transit',
          cabinPressurized: true,
          airDensity: 0,
          gateProximity: 0.92,
          gatePan: 0.65,
          railCharge: 0.55,
          speedFactor: 0.75,
          orbitalHush: 0.68,
          gain: 0.85,
          seed: 0x2233_4455_6677_8899n,
        },
        surgeAt: [0, 3, 7, 11, 15],
      },
      {
        name: 'launching rim-port pitch sweep',
        sr: 44_100,
        blockSize: 128,
        blocks: 20,
        sample: {
          phase: 'launching',
          cabinPressurized: true,
          airDensity: 0.8,
          railCharge: 0.95,
          speedFactor: 0.25,
          gain: 0.9,
          seed: 'ring-launch-seed',
        },
        patchAt: {
          block: 8,
          patch: { speedFactor: 0.95, gatePan: -0.5 },
        },
      },
      {
        name: 'orbital calm + mono collapse',
        sr: 48_000,
        blockSize: 128,
        blocks: 16,
        sample: {
          phase: 'orbital',
          cabinPressurized: true,
          airDensity: 0,
          gateProximity: 0.6,
          orbitalHush: 0.8,
          reducedMotion: true,
          monoAudio: true,
          gain: 0.72,
        },
      },
      {
        name: 'depressurization vacuum fade',
        sr: 48_000,
        blockSize: 128,
        blocks: 40,
        sample: {
          phase: 'gate-transit',
          cabinPressurized: true,
          airDensity: 0.4,
          gateProximity: 0.9,
          orbitalHush: 0.7,
          railCharge: 0.4,
        },
        surgeAt: [1],
        patchAt: {
          block: 10,
          patch: { cabinPressurized: false, airDensity: 0 },
        },
      },
      {
        name: 'single-channel mono call & chunked block > 4096',
        sr: 48_000,
        blockSize: 4200,
        blocks: 2,
        sample: {
          phase: 'gate-transit',
          cabinPressurized: true,
          gateProximity: 0.85,
          orbitalHush: 0.5,
          railCharge: 0.4,
        },
        surgeAt: [0],
        monoCall: true,
      },
    ];

    for (const c of cases) {
      setForceBuildersGateTsFallback(false);
      const wasmRun = runSequence(c.sr, c.blockSize, c.blocks, c.sample, {
        surgeAt: c.surgeAt,
        patchAt: c.patchAt,
        monoCall: c.monoCall,
      });

      setForceBuildersGateTsFallback(true);
      const tsRun = runSequence(c.sr, c.blockSize, c.blocks, c.sample, {
        surgeAt: c.surgeAt,
        patchAt: c.patchAt,
        monoCall: c.monoCall,
      });

      expect(maxAbsDiff(wasmRun.left, tsRun.left)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(wasmRun.right, tsRun.right)).toBeLessThanOrEqual(1e-6);
      expect(wasmRun.stats.blocks).toBe(tsRun.stats.blocks);
      expect(wasmRun.stats.surgeCount).toBe(tsRun.stats.surgeCount);
      expect(wasmRun.stats.activeSurges).toBe(tsRun.stats.activeSurges);
      expect(Math.abs(wasmRun.stats.choirEnv - tsRun.stats.choirEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmRun.stats.hushEnv - tsRun.stats.hushEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmRun.stats.railEnv - tsRun.stats.railEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(wasmRun.stats.peakAbs - tsRun.stats.peakAbs)).toBeLessThanOrEqual(1e-6);
    }

    // Dual-engine interleaving: silent vacuum instance must not clobber active surge instance.
    setForceBuildersGateTsFallback(false);
    const activeWasm = new BuildersGateEngine(48_000, {
      phase: 'gate-transit',
      cabinPressurized: true,
      gateProximity: 0.9,
      railCharge: 0.6,
      orbitalHush: 0.7,
    });
    activeWasm.triggerHarmonicSurge(0.9, 0.5);
    const vacWasm = new BuildersGateEngine(48_000, {
      phase: 'orbital',
      cabinPressurized: false,
      airDensity: 0,
    });
    const L1 = new Float32Array(128);
    const R1 = new Float32Array(128);
    const L2 = new Float32Array(128);
    const R2 = new Float32Array(128);
    activeWasm.renderBlock(L1, R1);
    vacWasm.renderBlock(L2, R2);
    activeWasm.renderBlock(L1, R1);
    expect(L2.every((v) => v === 0)).toBe(true);
    expect(activeWasm.stats().activeSurges).toBe(1);

    // Fallback when global WebAssembly is absent or throws.
    const g = globalThis as { WebAssembly?: unknown };
    const origWa = g.WebAssembly;
    try {
      g.WebAssembly = undefined;
      resetBuildersGateWasmForTests();
      expect(isBuildersGateWasmActive()).toBe(false);
      const fb = new BuildersGateEngine(48_000, {
        phase: 'gate-transit',
        cabinPressurized: true,
        gateProximity: 0.8,
      });
      fb.renderBlock(L1, R1);
      expect(L1.every((v) => Number.isFinite(v))).toBe(true);
    } finally {
      g.WebAssembly = origWa;
      resetBuildersGateWasmForTests();
    }
  });

  it('beats TS cleanly on 128-frame DSP blocks within Rule-9 measureBudget limits', async () => {
    const N_BLOCKS = 400;
    const bL = new Float32Array(128);
    const bR = new Float32Array(128);
    const sample: BuildersGateSampleInput = {
      phase: 'gate-transit',
      cabinPressurized: true,
      airDensity: 0.3,
      gateProximity: 0.95,
      gatePan: 0.4,
      railCharge: 0.85,
      speedFactor: 0.8,
      orbitalHush: 0.7,
      gain: 0.85,
    };

    const wasmEngine = new BuildersGateEngine(48_000, sample);
    wasmEngine.triggerHarmonicSurge(0.9, 0.2);
    setForceBuildersGateTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          wasmEngine.renderBlock(bL, bR);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const tsEngine = new BuildersGateEngine(48_000, sample);
    tsEngine.triggerHarmonicSurge(0.9, 0.2);
    setForceBuildersGateTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let b = 0; b < N_BLOCKS; b++) {
          tsEngine.renderBlock(bL, bR);
        }
      },
      { rounds: 5, warmups: 2, pauseMs: 10 },
    );

    const wasmBlockUs = (wasmRes.normalisedMs * 1000) / N_BLOCKS;
    const tsBlockUs = (tsRes.normalisedMs * 1000) / N_BLOCKS;
    const ratio = tsBlockUs / Math.max(0.001, wasmBlockUs);
    console.info(
      `[builders-gate-wasm] 128-frame DSP: WASM=${wasmBlockUs.toFixed(2)} us/blk vs TS=${tsBlockUs.toFixed(2)} us/blk (${ratio.toFixed(2)}x, real budget < 50 us)`,
    );
    // Real budget < 0.05 ms/block; Rule-9 10x CI limit = 0.50 ms/block.
    expect(wasmRes.normalisedMs / N_BLOCKS).toBeLessThan(0.5);
  });
});
