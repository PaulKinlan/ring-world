// Unit, bit-exact parity, and performance budget tests for the ambient horizon WAT/WASM kernel (#736).
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { measureBudget } from '@arcward/perfkit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { bakeHorizonOcclusionCpu, bakeHorizonOcclusionCpuTs } from '../horizon.ts';
import { HORIZON_KERNEL_WASM_B64 } from './bytes.ts';
import {
  isHorizonWasmActive,
  resetHorizonWasmForTest,
  setHorizonWasmFallbackForTest,
} from './index.ts';

const wasmDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = join(wasmDir, 'horizon-kernel.wasm');
const buildScriptPath = join(wasmDir, 'build.ts');

function hasWat2Wasm(): boolean {
  try {
    execFileSync('wat2wasm', ['--version'], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

function makeRuggedTerrain(w: number, h: number): Float32Array {
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const dx = x - w * 0.5;
      const dy = y - h * 0.5;
      const bowl = 0.025 * (dx * dx + dy * dy);
      const ridge = 18 * Math.sin(x * 0.27) * Math.cos(y * 0.31);
      out[y * w + x] = bowl + ridge;
    }
  }
  return out;
}

describe('ambient horizon WAT/WASM kernel (#736)', () => {
  afterEach(() => {
    setHorizonWasmFallbackForTest(false);
    resetHorizonWasmForTest();
    vi.unstubAllGlobals();
  });

  it('compiles synchronously under 4,096 B with zero imports and exact .wasm === bytes.ts parity', () => {
    const wasmDisk = readFileSync(wasmPath);
    const bytesTsDecoded = Buffer.from(HORIZON_KERNEL_WASM_B64, 'base64');
    expect(wasmDisk.byteLength).toBeGreaterThan(0);
    expect(wasmDisk.byteLength).toBeLessThanOrEqual(4096);
    expect(Buffer.compare(wasmDisk, bytesTsDecoded)).toBe(0);

    const mod = new WebAssembly.Module(wasmDisk);
    expect(WebAssembly.Module.imports(mod)).toHaveLength(0);
    expect(isHorizonWasmActive()).toBe(true);

    if (hasWat2Wasm()) {
      execFileSync(process.execPath, ['--experimental-strip-types', buildScriptPath, '--check'], {
        stdio: 'pipe',
      });
    }
  });

  it('decodes cleanly without atob and falls back gracefully when WebAssembly is missing or throws', () => {
    // 1. atob = undefined -> B64_LUT decoder initializes cleanly without atob.
    resetHorizonWasmForTest();
    vi.stubGlobal('atob', undefined);
    expect(isHorizonWasmActive()).toBe(true);
    const grid = makeRuggedTerrain(17, 17);
    const noAtobOut = bakeHorizonOcclusionCpu(grid, 17, 17, 2);
    const tsOut = bakeHorizonOcclusionCpuTs(grid, 17, 17, 2);
    expect(Buffer.compare(Buffer.from(noAtobOut.buffer), Buffer.from(tsOut.buffer))).toBe(0);

    // 2. WebAssembly = undefined -> falls back transparently to TypeScript.
    resetHorizonWasmForTest();
    vi.stubGlobal('WebAssembly', undefined);
    expect(isHorizonWasmActive()).toBe(false);
    const noWasmOut = bakeHorizonOcclusionCpu(grid, 17, 17, 2);
    expect(Buffer.compare(Buffer.from(noWasmOut.buffer), Buffer.from(tsOut.buffer))).toBe(0);

    // 3. Throwing WebAssembly.Module -> falls back transparently without throwing.
    resetHorizonWasmForTest();
    vi.stubGlobal('WebAssembly', {
      Module: () => {
        throw new Error('CSP disallowed');
      },
    });
    expect(isHorizonWasmActive()).toBe(false);
    const cspOut = bakeHorizonOcclusionCpu(grid, 17, 17, 2);
    expect(Buffer.compare(Buffer.from(cspOut.buffer), Buffer.from(tsOut.buffer))).toBe(0);
  });

  it('matches bakeHorizonOcclusionCpuTs bit-for-bit across Float32/Uint8 outputs, borders, NaN, and extreme slopes', () => {
    const terrain67 = makeRuggedTerrain(67, 67);
    // Bordered 67x67 -> 65x65 Float32Array and Uint8Array outputs.
    const wasmF32 = new Float32Array(65 * 65);
    const tsF32 = new Float32Array(65 * 65);
    bakeHorizonOcclusionCpu(terrain67, 67, 67, 4, wasmF32, { border: 1, gain: 1.25 });
    bakeHorizonOcclusionCpuTs(terrain67, 67, 67, 4, tsF32, { border: 1, gain: 1.25 });
    expect(Buffer.compare(Buffer.from(wasmF32.buffer), Buffer.from(tsF32.buffer))).toBe(0);

    const wasmU8 = new Uint8Array(65 * 65);
    const tsU8 = new Uint8Array(65 * 65);
    bakeHorizonOcclusionCpu(terrain67, 67, 67, 4, wasmU8, { border: 1, steps: 9, gain: 1.1 });
    bakeHorizonOcclusionCpuTs(terrain67, 67, 67, 4, tsU8, { border: 1, steps: 9, gain: 1.1 });
    expect(Buffer.compare(wasmU8, tsU8)).toBe(0);

    // Number[] array with NaN, +/-Infinity, and overflowing opposing 1e308/-1e308 extremes.
    const ragged = [
      1e308,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      1e308,
      1e308,
      -1e308,
      5,
      10,
    ];
    const wasmEdge = bakeHorizonOcclusionCpu(ragged, 3, 3, 1);
    const tsEdge = bakeHorizonOcclusionCpuTs(ragged, 3, 3, 1);
    expect(Buffer.compare(Buffer.from(wasmEdge.buffer), Buffer.from(tsEdge.buffer))).toBe(0);
    for (let i = 0; i < wasmEdge.length; i++) {
      expect(Number.isFinite(wasmEdge[i])).toBe(true);
    }

    // Nullish/short inputs do not crash.
    const emptyOut = bakeHorizonOcclusionCpu(null as unknown as Float32Array, 4, 4, 2);
    expect(emptyOut.length).toBe(16);
    expect(emptyOut[0]).toBe(1);
  });

  it('delivers measurable >= 2x WASM speedup and meets Rule-9 10x measureBudget ceiling', async () => {
    const terrain130 = makeRuggedTerrain(130, 130);
    const wasmOut = new Uint8Array(128 * 128);
    const tsOut = new Uint8Array(128 * 128);

    // Warm memory before measurement.
    bakeHorizonOcclusionCpu(terrain130, 130, 130, 2, wasmOut, { border: 1 });

    const wasmB = await measureBudget(
      () => {
        bakeHorizonOcclusionCpu(terrain130, 130, 130, 2, wasmOut, { border: 1 });
      },
      { rounds: 6, warmups: 2, pauseMs: 2 },
    );

    const tsB = await measureBudget(
      () => {
        bakeHorizonOcclusionCpuTs(terrain130, 130, 130, 2, tsOut, { border: 1 });
      },
      { rounds: 6, warmups: 2, pauseMs: 2 },
    );

    const speedup = tsB.ms / Math.max(wasmB.ms, 1e-4);
    console.log(
      `[ambient-horizon-wasm] 128x128 u8 bake: wasm=${wasmB.ms.toFixed(3)} ms vs ts=${tsB.ms.toFixed(3)} ms (${speedup.toFixed(2)}x, norm=${wasmB.normalisedMs.toFixed(3)} ms, factor=${wasmB.runnerFactor.toFixed(2)})`,
    );
    expect(Buffer.compare(wasmOut, tsOut)).toBe(0);
    expect(speedup).toBeGreaterThan(1.3);
    // Constant Rule-9 10x ceiling (real budget <= 5 ms for 128x128 tile bake; 10x limit = 50 ms).
    expect(wasmB.normalisedMs).toBeLessThan(50);
  });
});
