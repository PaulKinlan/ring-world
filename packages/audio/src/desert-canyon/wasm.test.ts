// Parity, fallback, binary hygiene, and Rule-9 budget tests for the
// `DesertCanyonEngine` linear-memory WAT/WASM DSP kernel (`#736`, `#2219`).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it } from 'vitest';
import { DesertCanyonEngine } from './engine.ts';
import type { DesertCanyonSampleInput } from './types.ts';
import { resolveWat2Wasm } from './wasm/build.ts';
import {
  decodeDesertCanyonKernelBytes,
  resetDesertCanyonWasmModuleCache,
  setForceDesertCanyonTsFallback,
} from './wasm/runtime.ts';

const dir = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(dir, '../../../..');

function maxAbsDiff(a: Float32Array, b: Float32Array): number {
  let max = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

afterEach(() => {
  setForceDesertCanyonTsFallback(false);
  resetDesertCanyonWasmModuleCache();
});

describe('audio/desert-canyon WASM DSP kernel', () => {
  it('stays <= 4,096 B, zero-import, AudioWorklet-safe without atob/Buffer, and matches committed .wat/.wasm', () => {
    const wasmBytes = new Uint8Array(readFileSync(join(dir, 'wasm/desert-canyon-kernel.wasm')));
    expect(wasmBytes.byteLength).toBeGreaterThan(0);
    expect(wasmBytes.byteLength).toBeLessThanOrEqual(4_096);
    expect(WebAssembly.validate(wasmBytes)).toBe(true);

    const origAtob = globalThis.atob;
    Object.defineProperty(globalThis, 'atob', { value: undefined, configurable: true });
    let decoded: Uint8Array;
    try {
      decoded = decodeDesertCanyonKernelBytes();
    } finally {
      Object.defineProperty(globalThis, 'atob', { value: origAtob, configurable: true });
    }
    expect(Buffer.compare(Buffer.from(decoded), Buffer.from(wasmBytes))).toBe(0);
    expect(decodeDesertCanyonKernelBytes('!!!').byteLength).toBe(0);
    expect(decodeDesertCanyonKernelBytes('A').byteLength).toBe(0);

    const mod = new WebAssembly.Module(wasmBytes);
    expect(WebAssembly.Module.imports(mod)).toEqual([]);
    const exportNames = WebAssembly.Module.exports(mod)
      .map((e) => e.name)
      .sort();
    expect(exportNames).toEqual(['mem', 'renderBlock']);

    const instance = new WebAssembly.Instance(mod, {});
    const mem = instance.exports.mem as WebAssembly.Memory;
    const renderBlock = instance.exports.renderBlock as (n: number) => void;
    expect(mem.buffer.byteLength).toBe(65_536);

    // Verify out-of-range block sizes clamp safely without trapping or growing memory.
    renderBlock(0);
    renderBlock(-8);
    renderBlock(20_000);
    expect(mem.buffer.byteLength).toBe(65_536);

    expect(() => mem.grow(1)).toThrow();

    const watSrc = readFileSync(join(dir, 'wasm/desert-canyon-kernel.wat'), 'utf8');
    expect(watSrc).toContain('(memory (export "mem") 1 1)');
    expect(watSrc).not.toContain('memory.grow');

    const runtimeSrc = readFileSync(join(dir, 'wasm/runtime.ts'), 'utf8');
    const engineSrc = readFileSync(join(dir, 'engine.ts'), 'utf8');
    expect(runtimeSrc).not.toMatch(/\batob\b/);
    expect(runtimeSrc).not.toMatch(/\bBuffer\b/);
    expect(engineSrc).not.toMatch(/\batob\b/);
    expect(engineSrc).not.toMatch(/\bBuffer\b/);

    if (resolveWat2Wasm() !== null) {
      execFileSync(process.execPath, [join(dir, 'wasm/build.ts'), '--check'], {
        cwd: repoRoot,
        stdio: 'pipe',
      });
    }
  });

  it('matches pure-TS fallback within <= 1e-6 across all 4 arid layers, 44.1/48/96 kHz, chunking, mono, reducedMotion, vacuum fade, dual engines, and mid-stream switching', () => {
    const scenarios: ReadonlyArray<{
      name: string;
      sr: number;
      blockLen: number;
      blocks: number;
      sample: DesertCanyonSampleInput;
      manualCrackleBlock?: number;
      vacuumAtBlock?: number;
    }> = [
      {
        name: 'dune-rich-48k',
        sr: 48_000,
        blockLen: 128,
        blocks: 80,
        sample: {
          generatorId: 'desert-dunes-v1',
          altitudeM: 10,
          groundH: 6,
          windSpeedMps: 16,
          duneProximity: 0.9,
          slotEnclosure: 0.5,
          sunIntensity: 0.9,
          seed: 0x0102_0304_cafe_baben,
        },
        vacuumAtBlock: 40,
      },
      {
        name: 'canyon-rich-96k-mono',
        sr: 96_000,
        blockLen: 193,
        blocks: 35,
        sample: {
          generatorId: 'badlands-hoodoos-v1',
          altitudeM: 45,
          groundH: 10,
          windSpeedMps: 19,
          slotEnclosure: 0.92,
          monoAudio: true,
          reducedMotion: true,
          seed: 0x9988_7766,
        },
      },
      {
        name: 'salar-rich-44k1-crackles',
        sr: 44_100,
        blockLen: 128,
        blocks: 260,
        sample: {
          generatorId: 'salt-flats-v1',
          altitudeM: 8,
          groundH: 6,
          windSpeedMps: 7,
          sunIntensity: 0.98,
          seed: 'salar-uyuni-test',
        },
        manualCrackleBlock: 12,
      },
      {
        name: 'large-5k-chunking',
        sr: 48_000,
        blockLen: 5_000,
        blocks: 5,
        sample: {
          generatorId: 'canyon-rift-v1',
          altitudeM: 18,
          groundH: 6,
          windSpeedMps: 15,
          slotEnclosure: 0.8,
          duneProximity: 0.4,
          sunIntensity: 0.85,
          seed: 0xfeed_f00d,
        },
      },
    ];

    let globalMaxDiff = 0;
    for (const sc of scenarios) {
      setForceDesertCanyonTsFallback(false);
      const wasmEng = new DesertCanyonEngine(sc.sr, sc.sample);
      expect(wasmEng.usesWasm).toBe(true);

      setForceDesertCanyonTsFallback(true);
      const tsEng = new DesertCanyonEngine(sc.sr, sc.sample);
      expect(tsEng.usesWasm).toBe(false);

      const lW = new Float32Array(sc.blockLen);
      const rW = new Float32Array(sc.blockLen);
      const lT = new Float32Array(sc.blockLen);
      const rT = new Float32Array(sc.blockLen);

      let scenarioMax = 0;
      let wasmEnergy = 0;
      for (let b = 0; b < sc.blocks; b++) {
        if (sc.manualCrackleBlock === b) {
          expect(wasmEng.triggerCrackle(0.85, -0.35)).toBe(true);
          expect(tsEng.triggerCrackle(0.85, -0.35)).toBe(true);
        }
        if (sc.vacuumAtBlock === b) {
          wasmEng.setSample({ airDensity: 0 });
          tsEng.setSample({ airDensity: 0 });
        }
        setForceDesertCanyonTsFallback(false);
        wasmEng.renderBlock(lW, rW);
        setForceDesertCanyonTsFallback(true);
        tsEng.renderBlock(lT, rT);

        scenarioMax = Math.max(scenarioMax, maxAbsDiff(lW, lT), maxAbsDiff(rW, rT));
        for (let i = 0; i < sc.blockLen; i++) {
          expect(Number.isFinite(lW[i])).toBe(true);
          expect(Number.isFinite(rW[i])).toBe(true);
          wasmEnergy += Math.abs(lW[i] ?? 0) + Math.abs(rW[i] ?? 0);
        }
      }
      expect(wasmEnergy).toBeGreaterThan(0);
      expect(scenarioMax, sc.name).toBeLessThanOrEqual(1e-6);
      globalMaxDiff = Math.max(globalMaxDiff, scenarioMax);

      const sw = wasmEng.stats();
      const st = tsEng.stats();
      expect(sw.blocks).toBe(st.blocks);
      expect(sw.crackleCount).toBe(st.crackleCount);
      expect(sw.activeCrackles).toBe(st.activeCrackles);
      expect(Math.abs(sw.duneEnv - st.duneEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(sw.whistleEnv - st.whistleEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(sw.saltationEnv - st.saltationEnv)).toBeLessThanOrEqual(1e-6);
      expect(Math.abs(sw.peakAbs - st.peakAbs)).toBeLessThanOrEqual(1e-6);
    }

    // Interleaved dual engines + mid-stream WASM <-> TS switching.
    setForceDesertCanyonTsFallback(false);
    const engA = new DesertCanyonEngine(48_000, {
      generatorId: 'desert-dunes-v1',
      windSpeedMps: 15,
      seed: 101,
    });
    const engB = new DesertCanyonEngine(48_000, {
      generatorId: 'salt-flats-v1',
      windSpeedMps: 6,
      sunIntensity: 0.95,
      seed: 202,
    });
    const refB = new DesertCanyonEngine(48_000, {
      generatorId: 'salt-flats-v1',
      windSpeedMps: 6,
      sunIntensity: 0.95,
      seed: 202,
    });

    const lA = new Float32Array(128);
    const rA = new Float32Array(128);
    const lB = new Float32Array(128);
    const rB = new Float32Array(128);
    const lRef = new Float32Array(128);
    const rRef = new Float32Array(128);

    for (let b = 0; b < 30; b++) {
      setForceDesertCanyonTsFallback(b % 2 === 1);
      engA.renderBlock(lA, rA);
      engB.renderBlock(lB, rB);
      setForceDesertCanyonTsFallback(false);
      refB.renderBlock(lRef, rRef);
      expect(maxAbsDiff(lB, lRef)).toBeLessThanOrEqual(1e-6);
      expect(maxAbsDiff(rB, rRef)).toBeLessThanOrEqual(1e-6);
    }

    console.info(
      `[desert-canyon-wasm] maxFloat32Diff=${globalMaxDiff.toExponential(3)} (budget <= 1e-6)`,
    );
  });

  it('degrades transparently to pure-TS when WebAssembly is undefined or WebAssembly.Module throws', () => {
    const origWa = globalThis.WebAssembly;
    const sample: DesertCanyonSampleInput = {
      generatorId: 'desert-dunes-v1',
      altitudeM: 10,
      groundH: 6,
      windSpeedMps: 14,
      duneProximity: 0.85,
      seed: 0x3344_5566,
    };

    try {
      // Case 1: WebAssembly missing (undefined)
      resetDesertCanyonWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', { value: undefined, configurable: true });
      const noWaEng = new DesertCanyonEngine(48_000, sample);
      expect(noWaEng.usesWasm).toBe(false);
      const l1 = new Float32Array(128);
      const r1 = new Float32Array(128);
      for (let i = 0; i < 16; i++) noWaEng.renderBlock(l1, r1);
      expect(l1.some((x) => Math.abs(x) > 1e-4)).toBe(true);

      // Case 2: WebAssembly.Module throws synchronously
      resetDesertCanyonWasmModuleCache();
      Object.defineProperty(globalThis, 'WebAssembly', {
        value: {
          ...origWa,
          Module: function ThrowingModule() {
            throw new Error('CSP wasm-eval disabled');
          },
        },
        configurable: true,
      });
      const throwEng = new DesertCanyonEngine(48_000, sample);
      expect(throwEng.usesWasm).toBe(false);
      const l2 = new Float32Array(128);
      const r2 = new Float32Array(128);
      for (let i = 0; i < 16; i++) throwEng.renderBlock(l2, r2);
      expect(maxAbsDiff(l1, l2)).toBe(0);
      expect(maxAbsDiff(r1, r2)).toBe(0);
    } finally {
      Object.defineProperty(globalThis, 'WebAssembly', { value: origWa, configurable: true });
      resetDesertCanyonWasmModuleCache();
    }
  });

  it('meets Rule-9 128-frame stereo block CPU budget via measureBudget', async () => {
    const sample: DesertCanyonSampleInput = {
      generatorId: 'desert-dunes-v1',
      altitudeM: 10,
      groundH: 6,
      windSpeedMps: 18,
      duneProximity: 0.9,
      slotEnclosure: 0.85,
      sunIntensity: 0.95,
    };

    setForceDesertCanyonTsFallback(false);
    const wasmEng = new DesertCanyonEngine(48_000, sample);
    expect(wasmEng.usesWasm).toBe(true);
    setForceDesertCanyonTsFallback(true);
    const tsEng = new DesertCanyonEngine(48_000, sample);

    const outL = new Float32Array(128);
    const outR = new Float32Array(128);
    for (let i = 0; i < 64; i++) {
      setForceDesertCanyonTsFallback(false);
      wasmEng.renderBlock(outL, outR);
      setForceDesertCanyonTsFallback(true);
      tsEng.renderBlock(outL, outR);
    }
    wasmEng.triggerCrackle(0.8, -0.4);
    wasmEng.triggerCrackle(0.7, 0.5);
    tsEng.triggerCrackle(0.8, -0.4);
    tsEng.triggerCrackle(0.7, 0.5);

    const blocksPerCall = 64;
    setForceDesertCanyonTsFallback(false);
    const wasmRes = await measureBudget(
      () => {
        for (let i = 0; i < blocksPerCall; i++) wasmEng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    setForceDesertCanyonTsFallback(true);
    const tsRes = await measureBudget(
      () => {
        for (let i = 0; i < blocksPerCall; i++) tsEng.renderBlock(outL, outR);
      },
      { rounds: 5, warmups: 1, pauseMs: 10 },
    );

    const wasmUs = (wasmRes.ms / blocksPerCall) * 1_000;
    const tsUs = (tsRes.ms / blocksPerCall) * 1_000;
    const wasmNormMs = wasmRes.normalisedMs / blocksPerCall;
    const ratio = tsUs / Math.max(0.01, wasmUs);
    console.info(
      `[desert-canyon-wasm] block(128): WASM=${wasmUs.toFixed(2)} us vs TS=${tsUs.toFixed(2)} us (${ratio.toFixed(2)}x), norm=${(wasmNormMs * 1_000).toFixed(2)} us`,
    );
    // Real budget: < 0.05 ms / block; Rule-9 10x CI failure cap = 0.50 ms.
    expect(wasmNormMs).toBeLessThan(0.5);
  });
});
